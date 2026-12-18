/**
 * AI 接口限流（面向公众开放时防止单个来源刷爆免费模型额度）。
 *
 * 设计取舍：
 * - 只拦截 /api/ai 下的「写」接口（chat / decision-advice / report / vision / translate）；
 *   /api/ai/status 与 /api/ai/tts 是零成本接口，放行（朗读不花模型额度）。
 * - 按来源 IP 做固定窗口计数，纯内存、无需 Redis，单实例部署够用。
 * - 不做「前端令牌鉴权」：公众服务没有登录体系，任何写在前端的令牌
 *   都能从网页源码里看到，形同虚设。真正的防刷靠频率限制 + 后续登录体系。
 *
 * 环境变量（server/.env）：
 *   AI_RATE_LIMIT_ENABLED          默认 true
 *   AI_RATE_LIMIT_WINDOW_MS        默认 60000（1 分钟）
 *   AI_RATE_LIMIT_MAX              默认 30（每 IP 每窗口最多 30 次 AI 请求）
 *   AI_RATE_LIMIT_SKIP_LOCALHOST   默认 false（公网部署保持 false；本地调试可设 true）
 *   AI_RATE_LIMIT_TRUST_PROXY      默认 false；仅在「可信反向代理」后设为 true，
 *                                  才会采信 X-Forwarded-For。随意开启会被伪造头绕过。
 */

import type { NextFunction, Request, Response } from "express"

const ENABLED = (process.env.AI_RATE_LIMIT_ENABLED || "true").trim().toLowerCase() !== "false"
const WINDOW_MS = Math.max(1000, Number(process.env.AI_RATE_LIMIT_WINDOW_MS || 60000))
const MAX = Math.max(1, Number(process.env.AI_RATE_LIMIT_MAX || 30))
const SKIP_LOCALHOST = (process.env.AI_RATE_LIMIT_SKIP_LOCALHOST || "false").trim().toLowerCase() === "true"
const TRUST_PROXY = (process.env.AI_RATE_LIMIT_TRUST_PROXY || "false").trim().toLowerCase() === "true"

interface Bucket {
  count: number
  resetAt: number
}

const buckets = new Map<string, Bucket>()
/** 防止极端情况下 Map 无限增长 */
const MAX_TRACKED_IPS = 10000

function isLocalhost(ip: string): boolean {
  return ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1" || ip.startsWith("::ffff:127.")
}

function clientIp(req: Request): string {
  if (TRUST_PROXY) {
    const xff = req.headers["x-forwarded-for"]
    if (typeof xff === "string" && xff.trim()) return xff.split(",")[0].trim()
    if (Array.isArray(xff) && xff.length) return xff[0].trim()
  }
  return req.ip || req.socket?.remoteAddress || "unknown"
}

/** 惰性清理过期桶，避免内存泄漏 */
function sweep(now: number): void {
  if (buckets.size <= MAX_TRACKED_IPS) return
  for (const [ip, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(ip)
  }
  // 仍超限则整体清空（宁可短暂放行，也不让内存失控）
  if (buckets.size > MAX_TRACKED_IPS) buckets.clear()
}

export interface RateLimitInfo {
  enabled: boolean
  windowMs: number
  max: number
  skipLocalhost: boolean
  trustProxy: boolean
  trackedIps: number
}

export function getRateLimitInfo(): RateLimitInfo {
  return {
    enabled: ENABLED,
    windowMs: WINDOW_MS,
    max: MAX,
    skipLocalhost: SKIP_LOCALHOST,
    trustProxy: TRUST_PROXY,
    trackedIps: buckets.size,
  }
}

/**
 * Express 中间件；挂载在 /api/ai 前缀上。
 * 超限返回 HTTP 429，附带 Retry-After 秒数，前端可据此提示"稍后再问"。
 */
export function aiRateLimit(req: Request, res: Response, next: NextFunction): void {
  if (!ENABLED) {
    next()
    return
  }
  // 状态查询零成本，不占用配额
  if (req.method === "GET" && (req.path === "/status" || req.path === "/")) {
    next()
    return
  }
  // 只管写接口，其他方法放行
  if (req.method !== "POST") {
    next()
    return
  }
  // 朗读是本地语音合成：不调大模型、不花钱，也不该占用「每分钟能问几次」的额度
  // （一条长回答要分 5~8 段合成，算进提问次数会把人挡在门外）
  if (req.path === "/tts") {
    next()
    return
  }

  const ip = clientIp(req)
  if (SKIP_LOCALHOST && isLocalhost(ip)) {
    next()
    return
  }

  const now = Date.now()
  sweep(now)
  let bucket = buckets.get(ip)
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + WINDOW_MS }
    buckets.set(ip, bucket)
  }
  bucket.count += 1

  if (bucket.count > MAX) {
    const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000))
    res.setHeader("Retry-After", String(retryAfter))
    res.status(429).json({
      code: 429,
      data: null,
      message: `咨询太频繁啦，请 ${retryAfter} 秒后再问（每人每分钟最多 ${MAX} 次）`,
    })
    return
  }
  next()
}
