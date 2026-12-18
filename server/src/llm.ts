/**
 * 多模型智能路由层（OpenAI 兼容协议）。
 *
 * 设计目标：
 * 1. 可同时配置多家大模型（智谱 / 豆包 / DeepSeek / 任何 OpenAI 兼容端点），
 *    按策略选用；某家失败（限流、超时、报错、空回复）自动转移给下一家。
 * 2. 全部失败时由上层路由落到本地知识库兜底——不花钱的那层永远在。
 * 3. API Key 只存在服务端 .env，绝不下发浏览器。
 *
 * 配置方式（server/.env）：
 *   LLM1_ID=zhipu / LLM1_NAME=智谱GLM / LLM1_BASE_URL=... /
 *   LLM1_API_KEY=... / LLM1_MODEL=... / LLM1_VISION_MODEL=... / LLM1_ENABLED=true
 *   依次可配 LLM2 / LLM3 / LLM4。
 *   LLM_ROUTE_STRATEGY=priority（默认，免费优先、失败才切备用）
 *                    | roundrobin（轮流分摊，配置了付费模型会花钱，慎用）
 *
 * 兼容：未配置任何 LLM* 槽位时，自动用旧的 DEEPSEEK_* 单模型配置建一个 provider。
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string | ContentPart[]
}

export interface ContentPart {
  type: 'text' | 'image_url'
  text?: string
  image_url?: { url: string; detail?: 'auto' | 'low' | 'high' }
}

export interface ChatOptions {
  /** 覆盖 provider 的默认模型 */
  model?: string
  temperature?: number
  /** 核采样，默认 0.8（事实问答不需要长尾词） */
  topP?: number
  /**
   * 固定随机种子：同问题同 seed → 同输出，用于一致性要求高的场景。
   * 不是所有 OpenAI 兼容端点都认这个字段，所以默认不传，
   * 需要时设 LLM_USE_SEED=true 打开（见 callProvider）。
   */
  seed?: number
  maxTokens?: number
  timeoutMs?: number
  jsonMode?: boolean
  /** 优先使用的 provider id（如 'deepseek'）；该家不可用时照常按原顺序兜底 */
  preferProvider?: string
}

/**
 * 采样温度分档。
 *
 * 旧版默认 0.7 是「聊天」的默认值，用在事实问答上意味着同一个问题问两次，
 * 措辞和数值取舍都可能不同——这是「输出不稳定」最直接的原因。
 *
 * 0.15 足够表达专业回答的句式变化，又不会让同一问题每次换一种说法。
 * 报告类略放宽到 0.3：长文需要一点措辞弹性，但仍要可控。
 */
export const TEMPERATURE_FACTUAL = 0.15
export const TEMPERATURE_REPORT = 0.3

/** 是否向 provider 传 seed：多数端点支持，个别会 400，用环境变量兜住 */
const USE_SEED = (process.env.LLM_USE_SEED || '').trim().toLowerCase() === 'true'

export type RouteStrategy = 'priority' | 'roundrobin'

export interface LLMProvider {
  id: string
  name: string
  baseUrl: string
  apiKey: string
  model: string
  /** 同一家 provider 的备用文本模型（主模型限流时自动换，不额外花钱） */
  fallbackModels: string[]
  visionModel: string
  /** 同一家 provider 的备用视觉模型 */
  visionFallbackModels: string[]
  /** 每天最多成功调用多少次（0 = 不限）；付费备份建议设个小数字，防某家挂掉时静默烧钱 */
  dailyLimit: number
  enabled: boolean
}

export interface ProviderStatus {
  id: string
  name: string
  model: string
  visionModel: string
  enabled: boolean
  /** 是否允许在页面上自主启停（主模型常开，付费兜底可关） */
  toggleable?: boolean
  configured: boolean
  /** 每日上限（0 = 不限） */
  dailyLimit: number
  /** 今天已用次数 */
  usedToday: number
}

export interface LLMStatus {
  configured: boolean
  strategy: RouteStrategy
  providers: ProviderStatus[]
  /** 兼容旧字段：首个 provider 的模型名 */
  model: string
  baseUrl: string
  visionConfigured: boolean
  visionModel: string
  message: string
}

export interface RouteResult {
  text: string
  providerId: string
  providerName: string
  model: string
  /** 实际发起的调用次数（1 = 首选一次成功；>1 = 发生过重试/模型或厂商转移） */
  attempts: number
  /** 每家尝试的失败原因（成功那家不在此列） */
  failures: string[]
}

const DEFAULT_TIMEOUT = Number(process.env.LLM_TIMEOUT_MS || process.env.DEEPSEEK_TIMEOUT_MS || 45000)
const STRATEGY: RouteStrategy = (process.env.LLM_ROUTE_STRATEGY || 'priority').trim().toLowerCase() === 'roundrobin'
  ? 'roundrobin'
  : 'priority'

/** 轮询起点计数器（仅 roundrobin 策略使用） */
let rrCursor = 0

function env(name: string): string {
  return (process.env[name] || '').trim()
}

function readProviders(): LLMProvider[] {
  const list: LLMProvider[] = []
  for (let n = 1; n <= 4; n++) {
    const p = `LLM${n}`
    const id = env(`${p}_ID`)
    const baseUrl = env(`${p}_BASE_URL`)
    const apiKey = env(`${p}_API_KEY`)
    const model = env(`${p}_MODEL`)
    // 空槽位跳过；信息不全的槽位也跳过，避免用坏配置污染路由
    // 注意：只要填了 ID/地址/模型就纳入状态展示（哪怕还没填 Key），
    // 这样前端能看到"豆包/DeepSeek 已预留、待填 Key"；没有 Key 的不会被调用。
    if (!id || !baseUrl || !model) continue
    list.push({
      id,
      name: env(`${p}_NAME`) || id,
      baseUrl,
      apiKey,
      model,
      fallbackModels: env(`${p}_FALLBACK_MODELS`).split(/[,，\s]+/).filter(Boolean),
      visionModel: env(`${p}_VISION_MODEL`),
      visionFallbackModels: env(`${p}_VISION_FALLBACK_MODELS`).split(/[,，\s]+/).filter(Boolean),
      dailyLimit: Math.max(0, Number(env(`${p}_DAILY_LIMIT`)) || 0),
      enabled: env(`${p}_ENABLED`).toLowerCase() !== 'false',
    })
  }

  // 兼容旧的单模型配置：没配任何 LLM 槽位时，用 DEEPSEEK_* 建一个 provider
  if (list.length === 0) {
    const legacyKey = env('DEEPSEEK_API_KEY')
    const legacyBase = env('DEEPSEEK_BASE_URL') || 'https://open.bigmodel.cn/api/paas/v4'
    const legacyModel = env('DEEPSEEK_MODEL') || 'glm-4.7-flash'
    if (legacyKey) {
      list.push({
        id: 'legacy',
        name: '默认模型',
        baseUrl: legacyBase,
        apiKey: legacyKey,
        model: legacyModel,
        fallbackModels: [],
        visionModel: env('DEEPSEEK_VISION_MODEL') || 'glm-4.6v-flash',
        visionFallbackModels: [],
        dailyLimit: 0,
        enabled: true,
      })
    }
  }
  return list
}

const PROVIDERS = readProviders()

/* ── 自主开关：豆包 / DeepSeek 可以随时启停，不碰知识库与智谱 ───────────────
 * 槽位 1（智谱，免费主干）锁定为常开；其余付费兜底允许用户在页面上勾选。
 * 状态写进 server/.llm-toggles.json，重启后保持；文件损坏就回落到 .env 默认值。
 */
const LOCKED_PROVIDER_IDS = new Set<string>(PROVIDERS.length ? [PROVIDERS[0].id] : [])

const TOGGLE_FILE = resolve(dirname(fileURLToPath(import.meta.url)), '..', '.llm-toggles.json')

function loadToggles(): void {
  try {
    const saved = JSON.parse(readFileSync(TOGGLE_FILE, 'utf8')) as Record<string, boolean>
    for (const p of PROVIDERS) {
      if (typeof saved[p.id] === 'boolean' && !LOCKED_PROVIDER_IDS.has(p.id)) p.enabled = saved[p.id]
    }
  } catch {
    /* 首次运行没有该文件，按 .env 默认值 */
  }
}
loadToggles()

function saveToggles(): void {
  const data: Record<string, boolean> = {}
  for (const p of PROVIDERS) {
    if (!LOCKED_PROVIDER_IDS.has(p.id)) data[p.id] = p.enabled
  }
  try {
    writeFileSync(TOGGLE_FILE, JSON.stringify(data, null, 2), 'utf8')
  } catch (error) {
    console.warn('[LLM] 开关状态保存失败（本次运行仍然生效）：', error)
  }
}

/** 该模型是否允许用户启停 */
export function canToggleProvider(id: string): boolean {
  return PROVIDERS.some((p) => p.id === id) && !LOCKED_PROVIDER_IDS.has(id)
}

/** 启用 / 停用某家兜底模型；停用后不会再被调用，也不再计入"已配置模型" */
export function setProviderEnabled(id: string, enabled: boolean): { ok: boolean; message: string } {
  const provider = PROVIDERS.find((p) => p.id === id)
  if (!provider) return { ok: false, message: `没有名为 ${id} 的模型` }
  if (LOCKED_PROVIDER_IDS.has(id)) {
    return { ok: false, message: '主模型为免费主干，保持常开（知识库与它都不受影响）' }
  }
  provider.enabled = enabled
  saveToggles()
  return { ok: true, message: `${provider.name} 已${enabled ? '启用' : '停用'}` }
}

/**
 * 每家 provider 当天成功调用计数（进程内，重启清零）。
 * 用途：付费备份（豆包/DeepSeek）只在"主力挂了"时兜底，
 * 但若主力整天挂，兜底会静默把钱烧掉——所以给它一个每日上限，到点自动停。
 */
const dailyUsage = new Map<string, { day: string; count: number }>()

function today(): string {
  const d = new Date()
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`
}

function usedToday(p: LLMProvider): number {
  const rec = dailyUsage.get(p.id)
  return rec && rec.day === today() ? rec.count : 0
}

function quotaLeft(p: LLMProvider): number {
  if (!p.dailyLimit) return Number.POSITIVE_INFINITY
  return Math.max(0, p.dailyLimit - usedToday(p))
}

function consumeQuota(p: LLMProvider): void {
  if (!p.dailyLimit) return
  const day = today()
  const rec = dailyUsage.get(p.id)
  if (!rec || rec.day !== day) dailyUsage.set(p.id, { day, count: 1 })
  else rec.count += 1
}

/**
 * 占位符或残缺的模型名（如 ep-你的接入点ID）不能真的拿去调用。
 * 否则每次兜底都会 404（豆包必须先开通模型或创建推理接入点），白白浪费一次切换。
 */
function isPlaceholderModel(model: string): boolean {
  const m = (model || '').trim()
  return !m || m.includes('你的') || m.includes('xxx') || m.includes('填入')
}

function usableProviders(forVision: boolean): LLMProvider[] {
  const pool = PROVIDERS.filter(
    (p) => p.enabled && p.apiKey && !isPlaceholderModel(p.model) && (!forVision || p.visionModel),
  )
  if (STRATEGY === 'roundrobin' && pool.length > 1) {
    const start = rrCursor++ % pool.length
    return [...pool.slice(start), ...pool.slice(0, start)]
  }
  return pool
}

function endpoint(baseUrl: string): string {
  const base = baseUrl.replace(/\/+$/, '')
  return base.endsWith('/chat/completions') ? base : `${base}/chat/completions`
}

/** 调用单家 provider；失败抛错，由路由层决定转移 */
async function callProvider(provider: LLMProvider, messages: ChatMessage[], options: ChatOptions): Promise<string> {
  const model = options.model || provider.model
  const body: Record<string, unknown> = {
    model,
    messages,
    temperature: options.temperature ?? TEMPERATURE_FACTUAL,
    top_p: options.topP ?? 0.8,
    stream: false,
  }
  // 免费 Flash 模型默认带「思考」，输出上限给小了会被思考吃光导致正文为空；给足默认上限
  body.max_tokens = options.maxTokens ?? 2048
  if (options.jsonMode) body.response_format = { type: 'json_object' }
  if (USE_SEED && typeof options.seed === 'number') body.seed = options.seed

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs || DEFAULT_TIMEOUT)
  try {
    const response = await fetch(endpoint(provider.baseUrl), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${provider.apiKey}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
    const raw = await response.text()
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${extractError(raw).slice(0, 120)}`)
    }
    let payload: any
    try {
      payload = JSON.parse(raw)
    } catch {
      throw new Error('返回内容不是合法 JSON')
    }
    const content = payload?.choices?.[0]?.message?.content
    if (typeof content !== 'string' || !content.trim()) {
      throw new Error('返回内容为空')
    }
    return content.trim()
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new Error('请求超时')
    }
    throw error
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 流式调用单家 provider。
 *
 * 与非流式的区别：body.stream = true，响应是 SSE，逐块回调增量，最后返回拼好的全文。
 * 调用方拿到的仍然是完整文本——流式只改变「什么时候看到字」，不改变最终能拿到什么，
 * 所以流结束后照样可以做完整解析与引用校验。
 */
async function callProviderStream(
  provider: LLMProvider,
  messages: ChatMessage[],
  options: ChatOptions,
  onChunk: (delta: string) => void,
): Promise<string> {
  const model = options.model || provider.model
  const body: Record<string, unknown> = {
    model,
    messages,
    temperature: options.temperature ?? TEMPERATURE_FACTUAL,
    top_p: options.topP ?? 0.8,
    stream: true,
  }
  body.max_tokens = options.maxTokens ?? 2048
  if (options.jsonMode) body.response_format = { type: 'json_object' }
  if (USE_SEED && typeof options.seed === 'number') body.seed = options.seed

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs || DEFAULT_TIMEOUT)
  try {
    const response = await fetch(endpoint(provider.baseUrl), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${provider.apiKey}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
    if (!response.ok || !response.body) {
      const raw = await response.text().catch(() => '')
      throw new Error(`HTTP ${response.status}: ${extractError(raw).slice(0, 120)}`)
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let full = ''

    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      // SSE 以换行分隔事件，最后一段可能不完整，留到下一块
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed.startsWith('data:')) continue
        const data = trimmed.slice(5).trim()
        if (!data || data === '[DONE]') continue
        try {
          const payload = JSON.parse(data)
          const delta = payload?.choices?.[0]?.delta?.content
          if (typeof delta === 'string' && delta) {
            full += delta
            onChunk(delta)
          }
        } catch {
          /* 不完整的行或非 JSON 的心跳，忽略 */
        }
      }
    }

    if (!full.trim()) throw new Error('返回内容为空')
    return full.trim()
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new Error('请求超时')
    }
    throw error
  } finally {
    clearTimeout(timer)
  }
}

function extractError(raw: string): string {
  try {
    const parsed = JSON.parse(raw)
    return parsed?.error?.message || parsed?.message || raw
  } catch {
    return raw
  }
}

/**
 * 统一路由：按策略依次尝试 provider，第一家成功即返回；
 * 失败（限流/超时/报错/空回复）自动转移下一家；全失败才抛错。
 *
 * 免费模型常见「间歇性 429 / 访问量过大」，因此额外做两层自救：
 * 1) 同一 provider 内按 主模型 → 备用模型 依次尝试（同一个 Key、同一家、仍然免费）；
 * 2) 可重试错误（429/超时）短暂退避后自动重试一次。
 */
async function route(
  messages: ChatMessage[],
  options: ChatOptions & { vision?: boolean },
  onChunk?: (delta: string) => void,
): Promise<RouteResult> {
  const basePool = usableProviders(!!options.vision)
  if (basePool.length === 0) {
    throw new Error(options.vision ? '没有配置可用的视觉模型' : '没有配置可用的文本模型')
  }
  // 长文写作类任务更看重质量，可指定优先家（如 deepseek），
  // 但只是"排到最前"，不是"只用它"——它不可用时仍按原顺序兜底。
  const pool = options.preferProvider
    ? [
        ...basePool.filter((p) => p.id === options.preferProvider),
        ...basePool.filter((p) => p.id !== options.preferProvider),
      ]
    : basePool
  const failures: string[] = []
  let tries = 0

  /**
   * 流式特有约束：一旦已经吐过内容给前端，就不能再重试或换家——
   * 那样用户会看到重复或拼接错乱的文字。只有还没吐过任何内容（连接失败、限流）
   * 才能按原有逻辑重试。
   */
  let emitted = false
  const emit = onChunk
    ? (delta: string) => {
        emitted = true
        onChunk(delta)
      }
    : undefined

  for (const provider of pool) {
    // 付费兜底到了当日上限就不再调，直接把机会留给知识库（宁可少答，不乱花钱）
    if (quotaLeft(provider) <= 0) {
      failures.push(`${provider.name}: 已达今日上限 ${provider.dailyLimit} 次`)
      console.warn(`[LLM] ${provider.id} 今日额度已用完，跳过`)
      continue
    }
    const primary = options.model || (options.vision ? provider.visionModel : provider.model)
    const spares = options.vision ? provider.visionFallbackModels : provider.fallbackModels
    const candidates = [primary, ...spares].filter(Boolean)
    for (const model of candidates) {
      // 视觉看图更容易撞上免费模型的并发限制，多给一次机会、退避更久
      const maxAttempts = options.vision ? 3 : 2
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        tries++
        try {
          const text = emit
            ? await callProviderStream(provider, messages, { ...options, model }, emit)
            : await callProvider(provider, messages, { ...options, model })
          consumeQuota(provider)
          return {
            text,
            providerId: provider.id,
            providerName: provider.name,
            model,
            attempts: tries,
            failures,
          }
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error)
          if (emitted) {
            failures.push(`${provider.name}/${model}: ${msg}`)
            throw new Error(`流式生成中断（已输出部分内容，不能重试）：${msg}`)
          }
          const retryable = /429|访问量过大|rate.?limit|超时|timeout|空回复|返回内容为空/i.test(msg)
          if (retryable && attempt < maxAttempts - 1) {
            const wait = attempt === 0 ? 1500 : 4000
            console.warn(`[LLM] ${provider.id}/${model} 可重试失败，${wait}ms 后重试: ${msg}`)
            await new Promise((resolve) => setTimeout(resolve, wait))
            continue
          }
          failures.push(`${provider.name}/${model}: ${msg}`)
          console.warn(`[LLM] ${provider.id} 失败，转移下一候选: ${msg}`)
          // 非可重试错误（如 400 参数非法、401 鉴权失败）重发同一请求只会得到同样的错，
          // 原来这里没 break，会把同一模型白白重试满 maxAttempts 次，拖慢响应、放大日志。
          break
        }
      }
    }
  }
  throw new Error(`所有模型均失败: ${failures.join(' | ')}`)
}

/** 文本路由 */
export function routeChat(messages: ChatMessage[], options: ChatOptions = {}): Promise<RouteResult> {
  return route(messages, options)
}

/** 文本路由（流式）：onChunk 逐块收到增量，返回值仍是完整文本 */
export function routeChatStream(
  messages: ChatMessage[],
  options: ChatOptions,
  onChunk: (delta: string) => void,
): Promise<RouteResult> {
  return route(messages, options, onChunk)
}

/** 视觉路由：只用配了 visionModel 的 provider */
export function routeVision(messages: ChatMessage[], options: ChatOptions = {}): Promise<RouteResult> {
  // 免费视觉模型 glm-4v-flash 的 max_tokens 上限是 1024，传默认的 2048 会直接 400；
  // 主视觉模型被限流时自动转过来，结果每次都在这一层白给。统一在入口收敛上限。
  const maxTokens = Math.min(options.maxTokens ?? 1024, 1024)
  return route(messages, { ...options, maxTokens, vision: true })
}

export function isConfigured(): boolean {
  // 只有 Key 还不够：模型名是占位符时调用必然 404，不算"可用"
  return PROVIDERS.some((p) => p.enabled && p.apiKey && !isPlaceholderModel(p.model))
}

export function isVisionConfigured(): boolean {
  return PROVIDERS.some((p) => p.enabled && p.apiKey && p.visionModel)
}

export function getStatus(): LLMStatus {
  const providers: ProviderStatus[] = PROVIDERS.map((p) => ({
    id: p.id,
    name: p.name,
    model: p.model,
    visionModel: p.visionModel,
    enabled: p.enabled,
    toggleable: !LOCKED_PROVIDER_IDS.has(p.id),
    configured: !!p.apiKey,
    dailyLimit: p.dailyLimit,
    usedToday: usedToday(p),
  }))
  const configured = isConfigured()
  const visionConfigured = isVisionConfigured()
  const first = PROVIDERS[0]
  let message = ''
  if (!configured) {
    message = '未配置任何模型 Key（智谱 GLM 免费申请：https://bigmodel.cn），当前走本地知识库'
  } else if (providers.length === 1) {
    message = `已配置 1 家模型（${first.name}）${visionConfigured ? '，文本与视觉均可用' : ''}`
  } else {
    const active = providers.filter((p) => p.configured && p.enabled && !isPlaceholderModel(p.model)).length
    const paused = providers.filter((p) => p.configured && !p.enabled).length
    message = `已配置 ${active} 家模型，${STRATEGY === 'roundrobin' ? '轮流分摊' : '免费优先、失败自动转移'}${
      paused ? `（${paused} 家已按你的设置停用）` : ''
    }`
  }
  return {
    configured,
    strategy: STRATEGY,
    providers,
    model: first?.model || '',
    baseUrl: first?.baseUrl || '',
    visionConfigured,
    visionModel: first?.visionModel || '',
    message,
  }
}

/** 去掉模型输出中可能出现的 Markdown 代码块围栏 */
export function stripCodeFence(text: string): string {
  return text
    // 模型对报告类输出常写成 ```markdown / ```md，原来只认 ```json，围栏会原样显示在页面上
    .replace(/^```[a-zA-Z0-9_-]*\s*/, '')
    .replace(/\s*```$/, '')
    .trim()
}
