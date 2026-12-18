import express, { type NextFunction, type Request, type Response } from "express"
import { createHash } from "crypto"
import cors from "cors"
import multer from "multer"
import path from "path"
import fs from "fs"
import { runRecognition, getPersistentDetections, clearPersistentDetections } from "./ai.js"
import {
  routeChat,
  routeChatStream,
  routeVision,
  getStatus as getLLMStatus,
  isConfigured as isLLMConfigured,
  isVisionConfigured as isLLMVisionConfigured,
  setProviderEnabled,
  canToggleProvider,
  stripCodeFence,
  TEMPERATURE_FACTUAL,
  TEMPERATURE_REPORT,
  type ChatMessage,
  type ContentPart,
} from "./llm.js"
import {
  auditLogs,
  dashboardCharts,
  decisionData,
  detections,
  dimensions,
  emissions,
  kpis,
  measureData,
  models,
  processes,
  reportHistory,
  reportQueue,
  reportTemplates,
  statsData,
  taskDetail,
  taskFlows,
  tasks,
} from "./data.js"
import {
  PUBLIC_SYSTEM_PROMPT,
  LOCAL_QA,
  LOCAL_FALLBACK,
  FEATURE_HINTS,
  answerQuestion,
  buildSystemPrompt,
  guardAnswer,
  withCitation,
  snippetsToContext,
  KB_STATS,
  fixAsrErrors,
  cantoneseToMandarin,
} from "./kb/index.js"
import { parseStructured, validateCitations, STRUCTURED_RULE, AnswerStreamExtractor } from "./kb/structured.js"
import { contextualizeQuery } from "./kb/context.js"
import { normalizeQuery } from "./normalize.js"
import { adaptAnswer, emergencyAnswer } from "./audience.js"
import { aiRateLimit, getRateLimitInfo } from "./rateLimit.js"
import type {
  DiseaseType,
  EmissionFactor,
  InferenceModel,
  ProcessItem,
  ReportJob,
  TaskCreatePayload,
  TaskItem,
  TaskStatus,
  TaskFlow,
  Grade,
  MeasureMode,
  SchemeItem,
} from "./types.js"

const now = () => new Date().toISOString().slice(0, 16).replace("T", " ")

function ok(res: Response, data: unknown) {
  res.json({ code: 0, data, message: "success" })
}

function fail(res: Response, message: string, code = 400) {
  res.status(code).json({ code, data: null, message })
}

function queryString(req: Request, key: string): string {
  const value = req.query[key]
  return typeof value === "string" ? value : ""
}

function bodyString(body: unknown, key: string): string {
  if (body && typeof body === "object") {
    const v = (body as Record<string, unknown>)[key]
    return typeof v === "string" ? v : ""
  }
  return ""
}

// ── 上传配置 ──────────────────────────────

const UPLOAD_DIR = path.resolve(process.cwd(), "uploads")
if (!fs.existsSync(UPLOAD_DIR)) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true })
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, UPLOAD_DIR)
  },
  filename: (_req, file, cb) => {
    const unique = `${Date.now()}-${Math.round(Math.random() * 1e9)}${path.extname(file.originalname)}`
    cb(null, unique)
  },
})

const upload = multer({
  storage,
  limits: { fileSize: 20 * 1024 * 1024 }, // 20MB
  fileFilter: (_req, file, cb) => {
    const allowed = [".jpg", ".jpeg", ".png", ".bmp", ".webp"]
    const ext = path.extname(file.originalname).toLowerCase()
    if (allowed.includes(ext)) cb(null, true)
    else cb(new Error(`不支持的文件类型: ${ext}`))
  },
})

// ── 全局当前激活模型 ─────────────────────
let currentModelId: InferenceModel = (process.env.DEFAULT_MODEL_ID as InferenceModel) || "MDL-B1"

// ── AI 助手提示词与上下文 ─────────────────

/** 汇总某任务的业务上下文，供 AI 回答时引用真实数据 */
function buildTaskContext(taskId?: string): string {
  if (!taskId) return "（用户未指定任务，按通用养护知识回答）"
  const task = tasks.find((t) => t.id === taskId)
  const dets = getPersistentDetections(taskId)
  if (!task && dets.length === 0) return `（未找到任务 ${taskId} 的数据）`
  const typeCount: Record<string, number> = {}
  dets.forEach((d) => { typeCount[d.label] = (typeCount[d.label] || 0) + 1 })
  const typeText = Object.entries(typeCount).map(([k, v]) => `${k} ${v} 处`).join("、") || "暂无病害记录"
  return [
    `任务编号：${task?.id || taskId}`,
    `任务名称：${task?.name || "未知"}`,
    `路段/县域：${task?.road || "未知"} / ${task?.county || "未知"}`,
    `影像数量：${task?.imageCount ?? "未知"} 张`,
    `识别病害：共 ${dets.length} 处（${typeText}）`,
    `当前状态：${task?.status || "未知"}`,
  ].join("\n")
}

/**
 * 本地知识库问答（未配置 AI Key 时使用）：加权打分匹配可信的大白话回答。
 *
 * 两路识别：
 * 1. 关键词表 LOCAL_QA——覆盖专业术语与常见问法（核心词 +2，同义词 +1）。
 * 2. 特征表 FEATURE_HINTS——覆盖「像龟壳一样裂成一块块」这类只会描述形状的口语。
 *
 * 裁决：命中多个形状特征（≥2）或问题里没有明确专业词时，优先特征答案
 * （它会点明可能的病害并反问细节）；否则走关键词表。都没命中给兜底引导。
 */
/**
 * 本地匹配：委托给 kb 模块（意图分流 + 算量通道 + 三级检索 + 出处）。
 * 保留函数名与返回结构，调用点（localAnswer / answerFromKb）不用改。
 */
function matchLocal(question: string): { answer: string; strong: boolean; domain: string } {
  const result = answerQuestion(question)
  return { answer: result.answer, strong: result.strong, domain: result.domain }
}

function localAnswerRaw(question: string): string {
  return matchLocal(question).answer
}

function localAnswer(question: string): string {
  // 第一优先：紧急情况先救人、先报警，不让市民先看到「这是什么病害」
  const emergency = emergencyAnswer(question)
  if (emergency) return emergency
  // 第二优先：按问话人类型改写（老人/孩子/着急/需要大白话/懂行的人）
  return adaptAnswer(localAnswerRaw(question), question)
}

/** 知识库直答（含人群改写）：strong 为真时可以直接返回给用户，不花模型额度 */
function answerFromKb(question: string): { answer: string; strong: boolean } {
  const match = matchLocal(question)
  return { answer: adaptAnswer(match.answer, question), strong: match.strong }
}

// ── 回答缓存 + 模型每日额度 ────────────────────────────────────────────
// 目的：同一个问题被一万个人问时，只回答第一次，其余直接复用（含模型答案）。
const QA_CACHE_TTL_MS = Number(process.env.AI_CACHE_TTL_MS || 600000)
const QA_CACHE_MAX = Number(process.env.AI_CACHE_MAX || 500)
/** 知识库优先开关：true = 有把握的问题不问模型（省钱、抗并发） */
const KB_FIRST = (process.env.AI_KB_FIRST || "true").trim().toLowerCase() !== "false"
/** 模型每日调用上限，0 = 不限。超了自动回落到知识库，防止被刷爆 */
const LLM_DAILY_LIMIT = Number(process.env.AI_LLM_DAILY_LIMIT || 0)

const qaCache = new Map<string, { text: string; source: string; expire: number }>()
let quotaDay = ""
let quotaUsed = 0

function cacheKeyOf(question: string): string {
  return question.replace(/\s+/g, "").trim().toLowerCase()
}

function cacheGet(question: string): { text: string; source: string } | null {
  const key = cacheKeyOf(question)
  const hit = qaCache.get(key)
  if (!hit) return null
  if (hit.expire < Date.now()) {
    qaCache.delete(key)
    return null
  }
  return hit
}

function cacheSet(question: string, text: string, source: string): void {
  if (QA_CACHE_TTL_MS <= 0 || QA_CACHE_MAX <= 0) return
  const key = cacheKeyOf(question)
  if (qaCache.size >= QA_CACHE_MAX && !qaCache.has(key)) {
    const oldest = qaCache.keys().next()
    if (!oldest.done) qaCache.delete(oldest.value)
  }
  qaCache.set(key, { text, source, expire: Date.now() + QA_CACHE_TTL_MS })
}

function quotaExhausted(): boolean {
  if (LLM_DAILY_LIMIT <= 0) return false
  const today = new Date().toISOString().slice(0, 10)
  if (quotaDay !== today) {
    quotaDay = today
    quotaUsed = 0
  }
  return quotaUsed >= LLM_DAILY_LIMIT
}

function quotaConsume(): void {
  const today = new Date().toISOString().slice(0, 10)
  if (quotaDay !== today) {
    quotaDay = today
    quotaUsed = 0
  }
  quotaUsed += 1
}


/** 文本能力未配置时的确定性降级文案 */
function fallbackText(kind: "chat" | "advice" | "report", question = ""): string {
  if (kind === "chat") return localAnswer(question)
  if (kind === "advice") return "【演示模式】推荐预防性灌缝：材料用量低、服务期长，周期累计碳排处于最低水平（配置免费 AI Key 后可生成结合实时参数的定制理由）。"
  return "【演示模式】本报告正文由系统模板生成。配置免费 AI Key 后可基于任务病害数据与碳排参数自动生成专业化报告正文。"
}

// ── 路由 ──────────────────────────────────

const router = express.Router()

// 健康检查
router.get("/health", (_req, res) => {
  const aiMode = process.env.AI_RECOGNITION_ENABLED === "true" ? "remote" : "local-python"
  ok(res, {
    status: "alive",
    time: now(),
    aiMode,
    currentModel: models.find((m) => m.id === currentModelId),
    deepseek: getLLMStatus(),
    rateLimit: getRateLimitInfo(),
  })
})

// ── AI（多模型路由）────────────────────────

// 查询模型路由配置状态，供前端决定展示真实 AI 还是降级提示
router.get("/ai/status", (_req, res) => {
  ok(res, getLLMStatus())
})

// 知识库体检：条目数、领域分布、出处覆盖率、去重结果
// 用途：① 前端展示"知识库多大"；② 每次改库后快速自查有没有把条目写重复
router.get("/ai/kb/stats", (_req, res) => {
  ok(res, KB_STATS)
})

// ── 本地离线语音识别（Whisper，跑在本机 3100 端口，不联网、不烧额度）──
const ASR_URL = (process.env.ASR_URL || "http://127.0.0.1:3100").replace(/\/+$/, "")

router.get("/ai/asr/status", async (_req, res) => {
  try {
    const r = await fetch(`${ASR_URL}/health`, { signal: AbortSignal.timeout(3000) })
    const data = (await r.json()) as {
      ok?: boolean
      engine?: string
      whisper_model?: string
      model?: string
      loaded?: boolean
      whisper_loaded?: boolean
      sensevoice_available?: boolean
      degraded?: boolean
      phonetic?: boolean
      phonetic_terms?: number
    }
    ok(res, {
      up: !!data.ok,
      // 引擎名与模型分开报：前端要显示「本机识别 · whisper small」还是「SenseVoice」
      engine: data.engine || "whisper",
      model: data.whisper_model || data.model || "",
      loaded: !!(data.whisper_loaded ?? data.loaded),
      sensevoice: !!data.sensevoice_available,
      degraded: !!data.degraded,
      phonetic: !!data.phonetic,
      phoneticTerms: Number(data.phonetic_terms) || 0,
    })
  } catch {
    ok(res, { up: false, engine: "", model: "", loaded: false, sensevoice: false, degraded: false })
  }
})

router.post("/ai/asr", async (req, res) => {
  const audio = req.body as Buffer
  if (!audio || !audio.length) {
    fail(res, "没有收到录音")
    return
  }
  const lang = String(req.query.lang || "zh")
  const form = new FormData()
  form.append(
    "file",
    new Blob([new Uint8Array(audio)], { type: String(req.headers["content-type"] || "audio/webm") }),
    "voice.webm"
  )
  form.append("lang", lang)
  try {
    const r = await fetch(`${ASR_URL}/asr`, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(120000)
    })
    if (!r.ok) throw new Error(`识别服务返回 ${r.status}`)
    const data = (await r.json()) as {
      text?: string
      text_zh?: string
      text_raw?: string
      lang?: string
      seconds?: number
      confidence?: number
      low_conf?: boolean
      engine?: string
      error?: string
    }

    // 两轨文本的用途不同，这里必须都往后传：
    //   text    用户原话（粤语模式下是粤语用字）—— 填进输入框，让用户确认「我说的是这个」
    //   text_zh 普通话等价版本 —— 真正拿去做知识库匹配与大模型提问
    const rawText = data.text || ""
    const zhText = data.text_zh || rawText
    // 服务端再过一遍同音纠错：ASR 模型换了、热词改了，这一层仍然兜得住已知错字
    const corrected = fixAsrErrors(zhText)
    // 粤语用字 → 普通话，供检索用（「水氹」要能匹配到「积水」）
    const normalized = cantoneseToMandarin(corrected)

    ok(res, {
      text: rawText,
      textZh: normalized,
      textRaw: data.text_raw || rawText,
      corrected: normalized !== rawText,
      lang: data.lang || "",
      seconds: data.seconds || 0,
      confidence: typeof data.confidence === "number" ? data.confidence : 0,
      lowConf: !!data.low_conf,
      engine: data.engine || "",
      error: data.error || ""
    })
  } catch (error) {
    fail(
      res,
      `本机语音识别没响应（${(error as Error).message}）。请确认 asr 服务在 3100 端口运行，或先打字提问`
    )
  }
})

// ── 翻译：把一条回答翻成英文（或把英文回答翻回中文） ────────────────
//
// 为什么要服务端做：翻译要术语一致（坑槽=pothole、龟裂=alligator cracking、
// 铣刨重铺=milling and resurfacing），还要把 JTG 5142 这类标准号原样保下来。
// 交给浏览器里的翻译插件，术语每次都不一样，数字还容易被改写。

interface TranslateEntry {
  text: string
  provider: string
  model: string
  at: number
}

const TRANSLATE_CACHE = new Map<string, TranslateEntry>()
const TRANSLATE_MAX = 200

const TRANSLATE_EN_PROMPT = [
  "你是道路工程与养护领域的中英翻译。把用户给的中文回答翻译成英文。",
  "硬性要求：",
  "1. 术语用行业通用英文：坑槽 pothole、龟裂 alligator cracking、车辙 rutting、横向裂缝 transverse crack、",
  "   纵向裂缝 longitudinal crack、沉陷 depression、松散 raveling、泛油 bleeding、灌缝 crack sealing、",
  "   微表处 micro-surfacing、稀浆封层 slurry seal、铣刨重铺 milling and resurfacing、压实度 compaction degree。",
  "2. 数字、单位、标准号（如 JTG 5142）、电话（12345）、地名（Jiangmen、Pengjiang District）原样保留，一个都不许改。",
  "3. 保留原文的分点、小标题与顺序，不要合并段落。",
  "4. 只输出英文译文，不要解释、不要加“Here is the translation”。",
].join("\n")

const TRANSLATE_ZH_PROMPT = [
  "你是道路工程与养护领域的中英翻译。把用户给的英文回答翻译成简体中文书面语。",
  "硬性要求：",
  "1. 术语按中国行业习惯译：pothole=坑槽、alligator cracking=龟裂、rutting=车辙、raveling=松散。",
  "2. 数字、单位、标准号、电话、地名原样保留，不改写。",
  "3. 保留原文的分点与顺序。",
  "4. 只输出中文译文，不要解释。",
].join("\n")

router.post("/ai/translate", async (req, res) => {
  const body = req.body as { text?: string; target?: string }
  const text = bodyString(body, "text").trim()
  if (!text) {
    fail(res, "没有要翻译的内容")
    return
  }
  if (text.length > 4000) {
    fail(res, "这段太长了（超过 4000 字），先复制出去再翻")
    return
  }
  const target = bodyString(body, "target").toLowerCase() === "zh" ? "zh" : "en"
  const key = `${target}:${text.length}:${createHash("sha1").update(text).digest("hex")}`
  const hit = TRANSLATE_CACHE.get(key)
  if (hit && Date.now() - hit.at < 6 * 3600_000) {
    ok(res, { text: hit.text, provider: hit.provider, model: hit.model, cached: true })
    return
  }

  if (!isLLMConfigured() || quotaExhausted()) {
    fail(res, "大模型未配置或今日额度已用完，暂时不能翻译；可以先复制原文给别人看", 503)
    return
  }

  try {
    quotaConsume()
    const result = await routeChat(
      [
        { role: "system", content: target === "en" ? TRANSLATE_EN_PROMPT : TRANSLATE_ZH_PROMPT },
        { role: "user", content: text },
      ],
      { temperature: 0.1 },
    )
    const out = stripCodeFence(result.text).trim()
    if (!out) throw new Error("模型没有返回译文")
    TRANSLATE_CACHE.set(key, { text: out, provider: result.providerName, model: result.model, at: Date.now() })
    if (TRANSLATE_CACHE.size > TRANSLATE_MAX) {
      const oldest = [...TRANSLATE_CACHE.entries()].sort((a, b) => a[1].at - b[1].at)[0]
      if (oldest) TRANSLATE_CACHE.delete(oldest[0])
    }
    ok(res, { text: out, provider: result.providerName, model: result.model, cached: false })
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    fail(res, `翻译失败：${msg}`, 502)
  }
})

// ── 语音合成：把一条回答念出来 ────────────────────────────────
//
// 走本机 ASR 服务里的 edge-tts（Neural 音色，普通话/粤语/英文都有），
// 拿不到音频时前端自动退回浏览器 speechSynthesis——所以这里失败不是致命错误。
const TTS_VOICES = new Set([
  "zh-CN-XiaoxiaoNeural",
  "zh-CN-XiaoyiNeural",
  "zh-CN-YunxiNeural",
  "zh-CN-YunjianNeural",
  "zh-HK-HiuGaaiNeural",
  "zh-HK-WanLungNeural",
  "en-US-AriaNeural",
  "en-US-GuyNeural",
])

const TTS_CACHE = new Map<string, Buffer>()
const TTS_CACHE_MAX = 40

/** 念之前先洗一遍 Markdown：星号、井号、反引号念出来都是噪音 */
function ttsClean(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/^\s{0,3}#{1,6}\s*/gm, "")
    .replace(/^\s*[-*>]\s+/gm, "")
    .replace(/[*_`~]/g, "")
    .replace(/\u2014\u2014/g, "，")
    .replace(/\n{2,}/g, "。\n")
    .replace(/\n/g, "。")
    .replace(/。{2,}/g, "。")
    .replace(/^[。，、；]+/, "")
    .trim()
}

router.post("/ai/tts", async (req, res) => {
  const body = req.body as { text?: string; voice?: string; rate?: string }
  const raw = bodyString(body, "text")
  const text = ttsClean(raw)
  if (!text) {
    fail(res, "没有要念的内容")
    return
  }
  if (text.length > 1200) {
    fail(res, "这段太长了，一次念不完；点段落中间的朗读键分段听")
    return
  }
  const voice = TTS_VOICES.has(bodyString(body, "voice")) ? bodyString(body, "voice") : "zh-CN-XiaoxiaoNeural"
  const rate = /^[+-]\d{1,2}%$/.test(bodyString(body, "rate")) ? bodyString(body, "rate") : "+0%"
  const key = `${voice}|${rate}|${createHash("sha1").update(text).digest("hex")}`
  const cached = TTS_CACHE.get(key)
  if (cached) {
    res.setHeader("Content-Type", "audio/mpeg")
    res.setHeader("X-TTS-Cache", "hit")
    res.send(cached)
    return
  }

  // 合成服务内部已经重试两次、每次只等「首块音频 10 秒」；前端失败后自己也还会再要一次。
  // 这里不再重复重试——原来「服务端 3 次 × 后端 2 次 × 前端 3 次」叠起来，
  // 上游抖动时能把一段 4 秒的合成拖成 48 秒，用户等的是三层重试的总和。
  let lastError: unknown = null
  for (let attempt = 0; attempt < 1; attempt += 1) {
    try {
      const r = await fetch(`${ASR_URL}/tts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, voice, rate }),
        signal: AbortSignal.timeout(45000),
      })
      if (!r.ok) throw new Error(`合成服务返回 ${r.status}`)
      const buf = Buffer.from(await r.arrayBuffer())
      if (!buf.length) throw new Error("合成结果是空的")
      TTS_CACHE.set(key, buf)
      if (TTS_CACHE.size > TTS_CACHE_MAX) {
        const oldest = TTS_CACHE.keys().next()
        if (!oldest.done) TTS_CACHE.delete(oldest.value)
      }
      res.setHeader("Content-Type", "audio/mpeg")
      res.setHeader("X-TTS-Cache", attempt === 0 ? "miss" : "retry")
      res.send(buf)
      return
    } catch (error) {
      lastError = error
      if (attempt === 0) await new Promise((r) => setTimeout(r, 400))
    }
  }
  {
    const msg = lastError instanceof Error ? lastError.message : String(lastError)
    res.status(503).json({
      code: 503,
      data: null,
      message: `本机语音合成不可用（${msg}），已改用浏览器朗读`,
    })
    return
  }
})

// 自主启停兜底模型（豆包 / DeepSeek）。主模型与知识库不受影响。
// 关掉后该家不再被调用、也不消耗额度；状态存 .llm-toggles.json，重启保持。
router.post("/ai/provider-toggle", (req, res) => {
  const body = req.body as { id?: string; enabled?: boolean }
  const id = bodyString(body, "id").trim()
  if (!id) {
    fail(res, "缺少模型 id")
    return
  }
  if (!canToggleProvider(id)) {
    fail(res, "该模型不允许关闭（主模型常开，保证基础问答可用）")
    return
  }
  if (typeof body.enabled !== "boolean") {
    fail(res, "enabled 必须是 true 或 false")
    return
  }
  const result = setProviderEnabled(id, body.enabled)
  if (!result.ok) {
    fail(res, result.message)
    return
  }
  ok(res, { message: result.message, status: getLLMStatus() })
})

// ── 结构化生成：让模型交代「依据了哪几条片段」，并校验这个交代 ──
//
// 旧链路是「自由生成 → 事后正则闸」，闸门只能删改已经写出来的东西：
// 模型凭训练记忆补出来的一句话，只要没踩到标准号/数字的规则，就原样放行。
// 这里把校验前移——模型必须显式列出 citations，引用的编号不在本次注入的片段里，
// 就说明它在编，给一次带错误反馈的重试。
//
// 宽容原则：格式不对但内容对时，绝不丢掉回答。解析失败就退回纯文本路径，照样走规则闸。
interface StructuredRun {
  text: string
  model: string
  providerName: string
  attempts: number
  /** 是否真的拿到了结构化输出 */
  structured: boolean
  /** 模型交代依据的合法片段编号 */
  citations: string[]
  /** 越界的引用编号（重试后仍存在才会留在这里） */
  invalidCitations: string[]
}

async function askStructured(messages: ChatMessage[], validIds: string[]): Promise<StructuredRun> {
  const first = await routeChat(messages, { temperature: TEMPERATURE_FACTUAL, jsonMode: true })
  const parsed = parseStructured(first.text)

  // 解析失败（多半是 provider 不支持 jsonMode）：按纯文本处理，不重试——重试它也还是不会给 JSON
  if (!parsed.ok || !parsed.data) {
    return {
      text: first.text,
      model: first.model,
      providerName: first.providerName,
      attempts: first.attempts,
      structured: false,
      citations: [],
      invalidCitations: [],
    }
  }

  const check = validateCitations(parsed.data.citations, validIds)
  if (check.invalid.length === 0) {
    return {
      text: parsed.data.answer,
      model: first.model,
      providerName: first.providerName,
      attempts: first.attempts,
      structured: true,
      citations: check.valid,
      invalidCitations: [],
    }
  }

  // 引用越界：带错误反馈重试一次，让模型自己把编号改对
  quotaConsume()
  const retryMessages: ChatMessage[] = [
    ...messages,
    { role: "assistant", content: first.text },
    {
      role: "user",
      content: `你引用了不存在的片段编号：${check.invalid.join("、")}。本次可用片段只有 ${
        validIds.join("、")
      } 这几条。请重新输出同一个 JSON 结构，citations 只写你真正依据的编号；确实一条都没依据就写 []。`,
    },
  ]
  try {
    const second = await routeChat(retryMessages, { temperature: TEMPERATURE_FACTUAL, jsonMode: true })
    const retry = parseStructured(second.text)
    if (retry.ok && retry.data) {
      const recheck = validateCitations(retry.data.citations, validIds)
      return {
        text: retry.data.answer,
        model: second.model,
        providerName: second.providerName,
        attempts: first.attempts + second.attempts,
        structured: true,
        citations: recheck.valid,
        invalidCitations: recheck.invalid,
      }
    }
    // 重试没给合法 JSON，但第一次的正文是好的：沿用第一次的正文，剔除非法引用
  } catch (error) {
    console.warn("[LLM] 结构化重试失败，沿用首次正文：", error instanceof Error ? error.message : error)
  }

  return {
    text: parsed.data.answer,
    model: first.model,
    providerName: first.providerName,
    attempts: first.attempts,
    structured: true,
    citations: check.valid,
    invalidCitations: check.invalid,
  }
}

// ── 多轮上下文：把「这个」「它」还原成上一轮问的东西 ──
// 实现与单测见 kb/context.ts

// ── SSE：让用户尽快看到字，而不是盯着转圈等全文 ──
//
// 为什么不用流式就拿不到引用校验：流式下没有完整 JSON，无法先校验再展示。
// 折中做法是「正文边流边推、引用流结束后校验」——
// 前端先看到 answer 的增量，done 事件里再带上校验结果与闸门处理后的最终文本。
function openSse(res: Response) {
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8")
  res.setHeader("Cache-Control", "no-cache, no-transform")
  res.setHeader("Connection", "keep-alive")
  // 反向代理（Nginx）默认会缓冲整个响应，开这一行才能真正逐块到达
  res.setHeader("X-Accel-Buffering", "no")
  res.flushHeaders?.()

  let closed = false
  const write = (event: string, data: unknown) => {
    if (closed) return
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
  }
  return {
    send: write,
    done(data: unknown) {
      if (closed) return
      closed = true
      res.write(`event: done\ndata: ${JSON.stringify(data)}\n\n`)
      res.end()
    },
    fail(message: string) {
      if (closed) return
      closed = true
      res.write(`event: error\ndata: ${JSON.stringify({ message })}\n\n`)
      res.end()
    },
    close() {
      closed = true
    },
  }
}

// 通用问答助手
// 顺序很关键：紧急话术 → 缓存 → 知识库（有把握就直答）→ 大模型 → 知识库兜底。
// 这样大量重复问题与常见问题根本不进模型，高峰期不会被免费额度卡死。
/**
 * 按输入语言追加一条回答口径。
 *
 * 粤语：只影响「怎么说」，不影响「答什么」——正文仍用规范书面中文，
 * 因为很多人会讲粤语但看粤语字吃力（唔、咩、嘅、咗），写成书面语他们才看得懂。
 * 英语：先英文、再给中文对照，数字与出处必须一致，不允许两套数字。
 */
function langRule(lang: string): string {
  if (lang === "yue") {
    return "【回答语言】用户是用粤语口语提问。请用规范现代汉语书面语（简体中文）作答，不要在正文中使用粤语口语字（唔、咩、嘅、咗、喺、啲、嗰、嚟、乜、嘢、咁、冇）。可以在引号内复述用户原话，但解释必须写成书面语。"
  }
  if (lang === "en") {
    return [
      "【回答语言】用户是用英语提问。回答必须分成两部分，缺一不可：",
      "① 第一部分用英语写结论与要点；",
      "② 第二部分另起一行写「中文对照」，再用简体中文把同样内容写一遍。",
      "两部分里的数字、单位、标准号、地名必须完全一致，不要出现两套数字。",
      "不要只给英文、也不要只给中文——现场是中外同事一起看同一条回答。",
    ].join("")
  }
  return ""
}

/**
 * 英语提问时，先把问题折成中文再检索。
 *
 * 知识库是中文的：BM25 对英文句子几乎命中不了，反而会靠字母的模糊匹配
 * 抓一张不相关的卡——实测「How should I repair a pothole on a municipal road…」
 * 被答成「RAP 再生料怎么降碳」，答非所问，而且还是中文。
 * 折成中文再检索，命中的才是该答的那张卡。
 */
const ZH_QUERY_CACHE = new Map<string, string>()

async function toChineseQuery(question: string): Promise<string> {
  const hit = ZH_QUERY_CACHE.get(question)
  if (hit) return hit
  if (!isLLMConfigured() || quotaExhausted()) return ""
  try {
    quotaConsume()
    const r = await routeChat(
      [
        {
          role: "system",
          content:
            "把用户这句道路养护相关的英文问题翻译成一句简洁的中文检索问句。只输出中文问句，不要解释，也不要回答问题。",
        },
        { role: "user", content: question },
      ],
      { temperature: 0 },
    )
    const zh = stripCodeFence(r.text).trim().replace(/\s+/g, "")
    if (!zh) return ""
    ZH_QUERY_CACHE.set(question, zh)
    if (ZH_QUERY_CACHE.size > 200) {
      const oldest = ZH_QUERY_CACHE.keys().next()
      if (!oldest.done) ZH_QUERY_CACHE.delete(oldest.value)
    }
    return zh
  } catch {
    // 折句失败就用原句检索：宁可检索差一点，也不能因为这一步把问答卡死
    return ""
  }
}

router.post("/ai/chat", async (req, res) => {
  const body = req.body as {
    question?: string
    history?: ChatMessage[]
    taskId?: string
    stream?: boolean
    /** 输入语言：zh 普通话 / yue 粤语 / en 英语。只影响回答口径，不影响检索 */
    lang?: string
  }
  const question = bodyString(body, "question").trim()
  const inputLang = bodyString(body, "lang").toLowerCase()
  if (!question) {
    fail(res, "问题不能为空")
    return
  }

  // 请求了流式就统一走 SSE，哪怕最后没调模型（知识库直答）也用 done 事件一次发完，
  // 这样前端只需要处理一种响应形态。
  const sse = body.stream === true ? openSse(res) : null
  const reply = (data: Record<string, unknown>) => (sse ? sse.done(data) : ok(res, data))
  // 监听 res 而不是 req：Node 16+ 里 req 的 close 在请求体读完就触发，
  // 拿它判断「客户端断开」会把 SSE 立刻标记成已关闭，后续写入全部被跳过（实测空响应）。
  res.on("close", () => sse?.close())

  // 1. 紧急情况：先救人、先报警，不走缓存也不走模型
  const emergency = emergencyAnswer(question)
  if (emergency) {
    reply({ answer: emergency, source: "local", urgent: true })
    return
  }

  // 客户端传来的 history 不可信：可能是 null、数字、超长内容或缺 role/content。
  // 以前直接塞进 contextualizeQuery / 模型消息里，遇到 [null] 会抛未捕获异常把整个后端进程带崩；
  // 这里统一收成合法的 user/assistant 文本轮次，最多保留最近 8 轮。
  const history: ChatMessage[] = (Array.isArray(body.history) ? body.history : [])
    .filter(
      (m): m is ChatMessage =>
        !!m &&
        typeof m === "object" &&
        ((m as ChatMessage).role === "user" || (m as ChatMessage).role === "assistant") &&
        typeof (m as ChatMessage).content === "string",
    )
    .map((m) => ({ role: m.role, content: m.content as string }))
    .slice(-8)
  // 检索用补全后的问句（把「这个」还原成上一轮问的东西）；
  // 紧急判断、缓存 key 与发给模型的用户消息仍用原话，避免上下文带偏语义。
  // 英语提问先折成中文再检索（知识库是中文的，否则会命中不相关的卡）
  const zhQuery = inputLang === "en" ? await toChineseQuery(question) : ""
  const searchQuery = contextualizeQuery(zhQuery || question, history)

  // 2. 缓存：同一个问题被反复问，直接复用，不再消耗额度
  //    （带对话历史时不走缓存，避免答非所问）
  if (history.length === 0) {
    const cached = cacheGet(inputLang ? `${inputLang}::${question}` : question)
    if (cached) {
      reply({ answer: cached.text, source: cached.source, cached: true })
      return
    }
  }

  // 3. 知识库优先：有把握的问题不问模型，零成本、不排队
  //    同时完成意图分流：算量走计算通道、超域直接拒答，避免「3 公里 7 米宽 4cm 多少吨」被知识库抢答
  const kb = answerQuestion(searchQuery)
  const taskContext = buildTaskContext(body.taskId)
  const modelAvailable = isLLMConfigured() && !quotaExhausted()
  // 英语提问不走知识库直答：直答的正文是中文写好的，回了也不是英文。
  // 交给模型一次，它会把中文片段翻成「英文 + 中文对照」两面。
  if ((KB_FIRST && kb.strong && inputLang !== "en") || !modelAvailable) {
    // 碳核算不走受众适配：adaptAnswer 对普通市民/老人会 condense 成「前两个列表项 + 400 字」，
    // 把三段拆解和三句模型声明直接砍掉。而这两块是碳数字能被复核的前提——
    // 宁可长一点，也不能给一个没有边界声明的碳数字。
    const text = kb.carbon ? kb.answer : adaptAnswer(kb.answer, question)
    if (history.length === 0) cacheSet(inputLang ? `${inputLang}::${question}` : question, text, "local")
    reply({
      answer: text,
      source: "local",
      match: kb.strong ? "strong" : "weak",
      intent: kb.intent,
      citations: kb.citations,
      ...(modelAvailable ? {} : { reason: isLLMConfigured() ? "quota" : "no-key" }),
    })
    return
  }

  // 4. 交给大模型：把检索到的片段显式编号注入，要求只能依据片段回答
  const systemPrompt = buildSystemPrompt(taskContext, kb.cards)
  // 英文回答要写两遍（英文 + 中文对照），1200 字的上限会把中文半边直接截掉
  const guardOptions = inputLang === "en" ? { maxLength: 2600 } : undefined
  // buildSystemPrompt 只注入前 4 条片段，所以模型能引用的编号就是 K1~K4
  const validIds = kb.cards.slice(0, 4).map((_, i) => `K${i + 1}`)
  const messages: ChatMessage[] = [
    { role: "system", content: systemPrompt },
    // 让模型自己把「查得到的」与「凭经验推的」分开，并给出处；知识库直答不需要这条
    { role: "system", content: evidenceRule(true) },
    // 强制结构化：模型必须交代依据了哪几条片段，这个字段可以被机器校验
    { role: "system", content: STRUCTURED_RULE },
    // 英文提问：把折好的中文题意一并交给模型，避免它把「pothole」对到别的病害上
    ...(zhQuery ? [{ role: "system" as const, content: `【用户问题的中文题意】${zhQuery}` }] : []),
    // 语言口径放在最靠近用户提问的位置：放前面会被长提示词稀释，实测模型会漏掉中文对照
    ...(langRule(inputLang) ? [{ role: "system" as const, content: langRule(inputLang) }] : []),
    ...history,
    { role: "user", content: question },
  ]
  try {
    quotaConsume()
    const cards = kb.cards.map((h) => h.card)
    const guardContext = snippetsToContext(kb.cards, taskContext)

    if (sse) {
      // 流式：正文边流边推给前端，引用与闸门在流结束后再处理。
      // 这里不能像 askStructured 那样重试——重试会让用户看到重复或拼接错乱的文字，
      // 所以引用越界时只剔除并标记，不重来。
      const extractor = new AnswerStreamExtractor()
      const result = await routeChatStream(
        messages,
        { temperature: TEMPERATURE_FACTUAL, jsonMode: true },
        (delta) => {
          const text = extractor.push(delta)
          if (text) sse.send("delta", { text })
        },
      )
      const parsed = parseStructured(result.text)
      const rawText = parsed.ok && parsed.data ? parsed.data.answer : result.text
      const check = parsed.ok && parsed.data
        ? validateCitations(parsed.data.citations, validIds)
        : { valid: [], invalid: [] }
      const guarded = guardAnswer(rawText, guardContext, guardOptions)
      const text = withCitation(guarded.text, cards)
      if (history.length === 0) cacheSet(inputLang ? `${inputLang}::${question}` : question, text, "deepseek")
      sse.done({
        answer: text,
        labeled: /【事实】|【推测】/.test(text),
        source: "deepseek",
        model: result.model,
        provider: result.providerName,
        attempts: result.attempts,
        intent: kb.intent,
        citations: kb.citations,
        structured: parsed.ok,
        streamed: true,
        ...(check.valid.length ? { usedFragments: check.valid } : {}),
        ...(check.invalid.length ? { invalidCitations: check.invalid } : {}),
        ...(guarded.issues.length ? { guarded: guarded.issues } : {}),
      })
      return
    }

    const result = await askStructured(messages, validIds)
    // 输出闸门（规则，不再二次调模型）：标准号白名单、数字核对、措辞、长度
    const guarded = guardAnswer(result.text, guardContext, guardOptions)
    const text = withCitation(guarded.text, cards)
    if (history.length === 0) cacheSet(inputLang ? `${inputLang}::${question}` : question, text, "deepseek")
    reply({
      answer: text,
      labeled: /【事实】|【推测】/.test(text),
      source: "deepseek",
      model: result.model,
      provider: result.providerName,
      attempts: result.attempts,
      intent: kb.intent,
      citations: kb.citations,
      structured: result.structured,
      ...(result.citations.length ? { usedFragments: result.citations } : {}),
      ...(result.invalidCitations.length ? { invalidCitations: result.invalidCitations } : {}),
      ...(guarded.issues.length ? { guarded: guarded.issues } : {}),
    })
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    console.error("[LLM] chat all providers failed:", msg)
    // 大模型全部不可用时静默降级到本地知识库，不把底层报错甩给普通市民。
    // 流式下前端可能已经收到部分增量，done 事件里的 answer 会覆盖掉它。
    reply({ answer: adaptAnswer(kb.answer, question), source: "local", citations: kb.citations, degraded: true })
  }
})

// 低碳决策：生成定制推荐理由
router.post("/ai/decision-advice", async (req, res) => {
  const body = req.body as { taskId?: string; params?: unknown; schemes?: unknown }
  if (!isLLMConfigured()) {
    ok(res, { text: fallbackText("advice"), source: "fallback" })
    return
  }
  const prompt = `你是道路低碳养护决策专家。请根据以下任务参数与养护方案数据，写一段 120 字以内的中文推荐理由。
要求：指出推荐哪种工艺、为什么碳排更低/服务期更长、减排幅度，语气专业简洁，不要输出 Markdown 标题或列表符号，直接输出一段话。

【任务】${body.taskId || "未知"}
【参数】${JSON.stringify(body.params || {})}
【方案】${JSON.stringify(body.schemes || [])}`
  try {
    const result = await routeChat([{ role: "user", content: prompt }], { temperature: TEMPERATURE_REPORT })
    // 推荐理由最容易编的就是「减排 XX%」「省 XX 元」——素材就是传进来的参数与方案
    const guarded = guardAnswer(stripCodeFence(result.text).replace(/\s+/g, " "), JSON.stringify(body.params || {}) + JSON.stringify(body.schemes || []), {
      maxLength: 600,
    })
    ok(res, {
      text: guarded.text,
      source: "deepseek",
      model: result.model,
      provider: result.providerName,
      ...(guarded.issues.length ? { guarded: guarded.issues } : {}),
    })
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    console.error("[LLM] decision-advice failed:", msg)
    ok(res, { text: fallbackText("advice"), source: "error", error: msg })
  }
})

// 报告中心：生成报告正文（Markdown）
router.post("/ai/report", async (req, res) => {
  const body = req.body as { templateType?: string; templateName?: string; taskId?: string }
  const templateName = body.templateName || body.templateType || "养护报告"
  if (!isLLMConfigured()) {
    ok(res, { content: fallbackText("report"), source: "fallback" })
    return
  }
  const prompt = `你是道路养护报告撰写专家。请基于以下信息撰写一份中文「${templateName}」正文，输出 Markdown。
结构包含：一、巡检概况；二、病害情况；三、养护建议；四、低碳效益分析。每段 100-150 字，数据以给定信息为准，不得编造具体数值。

【任务上下文】
${buildTaskContext(body.taskId)}`
  try {
    const result = await routeChat([{ role: "user", content: prompt }], { temperature: TEMPERATURE_REPORT, maxTokens: 1600 })
    // 报告不截断（maxLength: 0），但标准号与数值仍要核——报告里的假标准号最难被发现
    const guarded = guardAnswer(stripCodeFence(result.text), buildTaskContext(body.taskId), { maxLength: 0 })
    ok(res, {
      content: guarded.text,
      source: "deepseek",
      model: result.model,
      provider: result.providerName,
      ...(guarded.issues.length ? { guarded: guarded.issues } : {}),
    })
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    console.error("[LLM] report failed:", msg)
    ok(res, { content: fallbackText("report"), source: "error", error: msg })
  }
})

// 通用报告生成：按用户一句话需求判断该出哪种报告，再按对应体裁成文
// 与 /ai/report 的区别：那个读系统里的任务数据，这个读人写的需求描述，什么报告都能出。
function kbHints(text: string, limit = 3): string[] {
  const q = normalizeQuery(text).toLowerCase()
  return LOCAL_QA.map((item) => {
    let score = 0
    for (const kw of item.keywords) if (q.includes(kw.toLowerCase())) score += 2 + Math.min(kw.length, 8) * 0.4
    for (const kw of item.synonyms || []) if (q.includes(kw.toLowerCase())) score += 1
    return { answer: item.answer, score }
  })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.answer.replace(/\s+/g, " ").slice(0, 220))
}

interface ReportInput {
  request: string
  subject: string
  place: string
  time: string
  facts: string
}

/** 模型全挂时的确定性骨架：不猜内容，只给结构 + 已知事实，避免编造 */
function localReportSkeleton(input: ReportInput, hints: string[]): string {
  const lines: string[] = []
  const title = input.subject || input.request.slice(0, 24) || "工作报告"
  lines.push(`# ${title}`, "")
  lines.push("> 当前可用模型均未响应，以下为报告框架，具体内容需人工补充后使用。", "")
  lines.push("## 一、事项与依据", "")
  lines.push(`- 需求描述：${input.request}`)
  if (input.subject) lines.push(`- 对象/事项：${input.subject}`)
  if (input.place) lines.push(`- 位置/路段：${input.place}`)
  if (input.time) lines.push(`- 时间范围：${input.time}`)
  lines.push("", "## 二、已知事实", "")
  lines.push(input.facts || "（未提供，需补充：发现时间、现场现象、已采取措施、涉及数量或里程）")
  lines.push("", "## 三、分析", "")
  lines.push("1. 现象与可能原因（需现场核实，逐条给判断依据）：")
  lines.push("2. 影响范围与风险（是否影响通行安全、是否涉及结构或排水）：")
  lines.push("3. 需进一步查证的信息：")
  lines.push("", "## 四、处置或工作建议", "")
  lines.push("1. 立即措施（当日可执行）：")
  lines.push("2. 计划措施（列入计划、明确责任与时限）：")
  lines.push("3. 验收与复查要求：")
  lines.push("", "## 五、费用与资源", "")
  lines.push("按实际工程量与当地当期定额核算，具体金额由造价人员核定。")
  if (hints.length) {
    lines.push("", "## 附：知识库参考要点", "")
    hints.forEach((h, i) => lines.push(`${i + 1}. ${h}`))
  }
  lines.push("", "> 本框架由系统在模型不可用时生成，仅保证结构完整，不替代技术判断。")
  return lines.join("\n")
}

router.post("/ai/report-gen", async (req, res) => {
  const body = (req.body || {}) as Record<string, unknown>
  const s = (k: string) => bodyString(body, k).trim()
  const input: ReportInput = {
    request: s("request"),
    subject: s("subject"),
    place: s("place"),
    time: s("time"),
    facts: s("facts"),
  }
  if (!input.request) {
    fail(res, "请先说明你要什么报告")
    return
  }
  const hints = kbHints(`${input.request} ${input.subject} ${input.facts}`, 3)
  if (!isLLMConfigured()) {
    ok(res, { content: localReportSkeleton(input, hints), source: "local", hints })
    return
  }
  const prompt = `你是市级公路养护中心的技术负责人，擅长把现场情况和工作要求写成能直接上报的公文或技术报告。请根据下面的需求，写一份中文 Markdown 报告。

【用户需求（最重要，决定报告体裁与重点）】
${input.request}

【可补充信息】
- 对象/事项：${input.subject || "未提供"}
- 位置/路段：${input.place || "未提供"}
- 时间范围：${input.time || "未提供"}
- 已知事实与数据：${input.facts || "未提供"}

【知识库参考（可作技术依据；与用户描述冲突时以用户描述为准）】
${hints.length ? hints.map((h, i) => `${i + 1}. ${h}`).join("\n") : "（无直接匹配条目）"}

【第一步：先判断体裁，不要把判断过程写出来】
按需求自行判断属于哪一类，并采用该类公文/技术文件通行的结构：
- 单一病害或缺陷的处治（怎么修、用什么材料、可能成因、低碳比选）
- 巡查 / 检查 / 检测报告（范围、方法、发现、结论）
- 隐患整改或情况说明（经过、原因、责任、措施、时限）
- 施工组织或技术方案（工序、材料、机具、工期、交通组织、质量安全）
- 阶段性或年度工作总结（完成情况、成效、问题、下步计划）
- 请示、汇报、建议、通知类公文（背景、事项、理由、请求事项）
- 其他：按行业惯例选择最合适的结构

【第二步：写作硬性要求】
1. 结构必须贴合体裁，不要套用固定模板；标题层级用 "## 一、" 这种格式。
2. 用户明确问到的每一件事都要逐条回答，不能只给个方案名称就带过。例如问"怎么修、用什么材料、什么原因、怎么低碳"，就必须分别写清：工序→材料→成因→低碳做法。
3. 成因每条按这个格式写：「原因——判断依据是（引用用户给的现场事实）——如果这条成立，现场还应看到（可验证的现象）」。不要写"路面老化""基层强度不足"这种没有依据的空话。
4. 凡是用户没给的具体数值（温度、厚度、配比、单价、精确减排量、数量、里程），一律写"需现场取样 / 按规范与当地定额确定"，不得编造。
5. 涉及方案选择时给 2-3 个方案比选，比选维度限定为：技术可行性、耐久性、低碳、造价影响、施工干扰；最后必须给出唯一推荐，并说明推荐理由与适用条件。
6. 用户提出低碳诉求时，推荐方案必须本身是低碳方案（如温拌、厂拌热再生、冷补应急），不能一边强调低碳、一边推荐常规热拌；低碳比较按"拌合或生产温度—运输距离—使用寿命"三个维度展开，量化只给区间量级并标注为估算。
7. 涉及处治或施工时，必须包含：工序顺序、材料类别与规格范围、主要机具、质量控制与验收、安全与交通组织。
8. 全文 1200-2000 字，工程或公文语气；不出现"作为AI""以下是""希望能帮到你"这类表述。
9. 结尾一句："本报告依据用户提供的现场描述与现行规范编制，具体参数以现场复核和主管部门审批为准。"

直接输出报告正文。`
  try {
    const result = await routeChat(
      [
        {
          role: "system",
          content:
            "你是注册道路工程师，兼任单位技术负责人，公文与技术报告都能写；写作严谨，从不编造具体数值，无法确定的一律写明需现场确定。",
        },
        { role: "user", content: prompt },
      ],
      // 长文写作优先豆包 mini：非推理模型、出文快、262k 上下文；它不可用时按顺序回落智谱/DeepSeek。
      // 不用 DeepSeek V4.1 经济版打头：它带推理链，长文容易把 token 耗在思考上，正文被截空。
      { temperature: TEMPERATURE_REPORT, maxTokens: 3200, preferProvider: "doubao", timeoutMs: 120000 },
    )
    // 报告不截断；标准号与数值按用户给的事实 + 知识库片段核对
    const guarded = guardAnswer(stripCodeFence(result.text), `${input.facts}\n${hints.join("\n")}`, { maxLength: 0 })
    ok(res, {
      content: guarded.text,
      source: "deepseek",
      model: result.model,
      provider: result.providerName,
      hints,
      ...(guarded.issues.length ? { guarded: guarded.issues } : {}),
    })
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    console.error("[LLM] report-gen failed:", msg)
    ok(res, { content: localReportSkeleton(input, hints), source: "local", hints, error: msg })
  }
})


// 智能识别：DeepSeek 视觉复核（需配置视觉模型端点）
router.post("/ai/vision", async (req, res) => {
  const body = req.body as { image?: string; question?: string; taskId?: string }
  const image = typeof body.image === "string" ? body.image : ""
  if (!image) {
    fail(res, "缺少图片数据")
    return
  }
  if (!isLLMVisionConfigured()) {
    ok(res, {
      detections: [],
      summary: "未配置视觉模型，已跳过视觉复核。在 https://bigmodel.cn 免费申请 Key 并填入 server/.env 的 LLM1_API_KEY 后即可使用（glm-4.6v-flash 免费支持图像理解）。",
      source: "fallback",
    })
    return
  }
  const question = body.question?.trim() ||
    "请识别这张路面照片中的病害，指出病害类型（横向裂缝/纵向裂缝/龟裂/坑槽）、数量、严重程度和养护建议。"
  const textPart: ContentPart = { type: "text", text: question }
  const imagePart: ContentPart = { type: "image_url", image_url: { url: image, detail: "high" } }
  const messages: ChatMessage[] = [
    { role: "system", content: "你是路面病害视觉分析专家。仔细观察图片，客观描述可见病害，不要臆测。用中文分要点回答。" },
    { role: "user", content: [textPart, imagePart] },
  ]
  try {
    const result = await routeVision(messages, { temperature: 0.3, maxTokens: 1024 })
    // 看图回答不核数值：裂缝条数、面积是模型看着图数出来的，素材里没有；
    // 但标准号与「作为AI」这类措辞照旧要拦。
    const guarded = guardAnswer(stripCodeFence(result.text), "", { maxLength: 1200, checkNumbers: false })
    ok(res, {
      detections: [],
      summary: guarded.text,
      source: "deepseek",
      model: result.model,
      provider: result.providerName,
      ...(guarded.issues.length ? { guarded: guarded.issues } : {}),
    })
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    console.error("[LLM] vision all providers failed:", msg)
    // 视觉模型限流是免费模型常态，友好降级即可；病害判定始终以 YOLO 结果为准
    ok(res, { detections: [], summary: "视觉复核暂时繁忙，请稍后重试；病害判定仍以系统 YOLO 识别结果为准。", source: "fallback" })
  }
})

// ── 回答纪律：区分事实与推测，并标注出处 ──
// 说明：知识库直答本身就带出处（前端标「本地知识库」）；这条只作用于大模型生成的回答，
// 让模型自己把「看到的/查得到的」与「凭经验推的」分开，避免读的人把猜测当结论。
//
// structured=true 时去掉「不要输出 JSON」——那一条与结构化输出规则直接冲突，
// 两条同时注入模型会自相矛盾。走纯文本的链路（视觉分析）保持原样。
const evidenceRule = (structured = false) => `【回答纪律｜必须遵守】
1. 每一条结论单独成行，行首必须加标记：【事实】或【推测】。
   - 【事实】= 画面里能直接看到的、知识库/规范里明确写着的、可以复核的。
   - 【推测】= 凭经验判断的可能原因、趋势、后果，或需要现场核实才能定的。
2. 每个【事实】下面另起一行写「依据：……」，只能写三类：画面可见特征、知识库常识条目、规范名称。
   绝不能编造标准号、年份、单价、处罚金额；不确定就写「依据：经验判断，需现场核实」。
3. 每个【推测】下面另起一行写「怎么核实：……」，一句话说清现场该看什么、量什么。
4. 不要输出除【事实】【推测】以外的其它方括号标记${structured ? "" : "，不要输出 JSON"}。`

// 视觉模型有时不肯按格式标「事实/推测」，这里再用便宜的文字模型做一遍“标注”，
// 只重排原文、不新增内容；万一这步也失败，就原样返回并标记 labeled:false，前端会说明。
async function labelEvidence(text: string): Promise<{ text: string; labeled: boolean }> {
  if (/【事实】|【推测】/.test(text) || text.length < 40) return { text, labeled: /【事实】|【推测】/.test(text) }
  try {
    const prompt = `下面是一段对图片/视频的描述。请原样重排成条目式，不要新增任何原文没有的信息，也不要删掉有用的细节。
规则：
- 画面里直接能看到的、可以复核的，每条行首加【事实】，下一行写「依据：画面可见……」
- 属于判断、原因、后果、建议的，每条行首加【推测】，下一行写「怎么核实：……」
- 不编造标准号、单价、年份；拿不准就写「依据：经验判断，需现场核实」
只输出重排后的正文，不要解释你在做什么。

原文：
${text.slice(0, 2600)}`
    const result = await routeChat([{ role: "user", content: prompt }], { temperature: 0.15, maxTokens: 1200 })
    const labeledText = stripCodeFence(result.text).trim()
    if (/【事实】|【推测】/.test(labeledText)) return { text: labeledText, labeled: true }
    return { text, labeled: false }
  } catch {
    return { text, labeled: false }
  }
}

// 通用视觉分析：图片 / 手绘草图 / 表格 / PPT 截图 / 公式 / 视频抽帧，都走这里
router.post("/ai/analyze", async (req, res) => {
  const body = req.body as { images?: string[]; question?: string; kind?: string }
  const images = Array.isArray(body.images)
    ? body.images.filter((s) => typeof s === "string" && s.startsWith("data:image/")).slice(0, 6)
    : []
  if (!images.length) {
    fail(res, "没有拿到图片或视频画面")
    return
  }
  const isVideo = body.kind === "video"
  if (!isLLMVisionConfigured()) {
    ok(res, {
      answer: "视觉模型还没配置好，暂时看不了图。在 server/.env 填上智谱的 Key 后就能用（glm-4.6v-flash 免费支持图像理解）。文字提问不受影响。",
      source: "fallback",
    })
    return
  }
  const question =
    body.question?.trim() ||
    (isVideo
      ? "这是同一段现场视频按时间顺序抽出的几帧，请说明画面里发生了什么、病害怎样变化、该怎么处理。"
      : "请看清画面内容，说清楚你看到了什么、存在什么问题、该怎么处理。")
  const guide = isVideo
    ? "下面是从一段视频里按时间顺序抽出的若干帧（第1帧最早）。请把它们当成一段连续过程来读，先讲画面变化，再讲判断。"
    : "下面是用户上传的图片（可能是现场照片、手绘草图、表格、PPT 截图或公式）。若是草图/表格/PPT/公式，先用文字把内容复述清楚（表格用 Markdown 表格，公式用 LaTeX），再解读。"
  const baseText = `${question}\n\n${guide}\n\n${evidenceRule()}`
  const maxImages = isVideo ? 6 : 4
  const buildMessages = (urls: string[]): ChatMessage[] => {
    const parts: ContentPart[] = [{ type: "text", text: baseText }]
    urls.forEach((url) => parts.push({ type: "image_url", image_url: { url, detail: "high" } }))
    return [
      {
        role: "system",
        content:
          "你是道路养护领域的视觉顾问，服务对象是普通市民和基层养护人员。只描述画面里真实存在的东西，看不到就说看不到，不要脑补；专业术语后面跟一句大白话。",
      },
      { role: "user", content: parts },
    ]
  }
  try {
    // 1024 是各视觉模型都接受的公共上限（glm-4v-flash 超过 1024 会直接 400）
    let used = images.slice(0, maxImages)
    let result
    try {
      result = await routeVision(buildMessages(used), { temperature: 0.25, maxTokens: 1024 })
    } catch (first) {
      // 免费视觉模型对多图更容易限流：减少到 2 张再试一次，宁可少看几帧也别让用户白等
      const msg = first instanceof Error ? first.message : String(first)
      if (used.length <= 2) throw first
      console.warn(`[LLM] analyze 多图失败，减到 2 张重试: ${msg}`)
      used = used.slice(0, 2)
      result = await routeVision(buildMessages(used), { temperature: 0.25, maxTokens: 1024 })
    }
    // 先过规则闸（不核数值，看图数出来的数不算幻觉），再用模型自标注事实/推测
    const visionGuarded = guardAnswer(stripCodeFence(result.text), "", { maxLength: 1600, checkNumbers: false })
    const marked = await labelEvidence(visionGuarded.text)
    ok(res, {
      answer: marked.text,
      labeled: marked.labeled,
      source: "vision",
      model: result.model,
      provider: result.providerName,
      frames: used.length,
    })
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    console.error("[LLM] analyze failed:", msg)
    ok(res, {
      answer: "视觉模型这会儿忙（免费模型有并发限制），过一两分钟再发一次就行。着急的话可以直接把看到的情况用文字说给我。",
      source: "error",
      error: msg,
    })
  }
})

// ── dashboard ──
router.get("/dashboard/kpi", (_req, res) => {
  ok(res, kpis)
})

router.get("/dashboard/charts", (_req, res) => {
  ok(res, dashboardCharts)
})

router.get("/dashboard/recent-tasks", (_req, res) => {
  ok(res, tasks.slice(0, 6))
})

// ── tasks ──
router.get("/tasks", (req, res) => {
  const status = queryString(req, "status")
  const roadLevel = queryString(req, "roadLevel")
  const county = queryString(req, "county")
  let list = tasks
  if (status) list = list.filter((task) => task.status === status)
  if (roadLevel) list = list.filter((task) => task.roadLevel === roadLevel)
  if (county) list = list.filter((task) => task.county === county)
  ok(res, list)
})

router.post("/tasks", (req, res) => {
  const payload = req.body as TaskCreatePayload
  if (!payload?.name || !payload?.road) {
    fail(res, "任务名称和路段不能为空")
    return
  }
  const task: TaskItem = {
    id: `RD-${Date.now()}-${Math.floor(Math.random() * 900 + 100)}`,
    name: payload.name,
    road: payload.road,
    roadLevel: payload.roadLevel || "",
    county: payload.county || "",
    imageCount: 0,
    diseaseCount: 0,
    status: "pending",
    createdAt: now(),
    updatedAt: now(),
    equipment: payload.equipment || "",
    note: payload.note || "",
  }
  tasks.unshift(task)

  // 为该任务创建专属上传子目录
  const taskUploadDir = path.join(UPLOAD_DIR, task.id)
  if (!fs.existsSync(taskUploadDir)) {
    fs.mkdirSync(taskUploadDir, { recursive: true })
  }

  ok(res, task)
})

router.get("/tasks/detail", (req, res) => {
  const id = queryString(req, "id")
  const task = tasks.find((item) => item.id === id)
  if (!task) {
    fail(res, "任务不存在")
    return
  }
  const flows: TaskFlow[] = []
  flows.push({ time: task.createdAt, event: "创建任务", operator: "当前用户", description: "新建巡检任务 " + task.name })
  if (task.imageCount > 0) {
    flows.push({ time: task.updatedAt, event: "批量上传", operator: "当前用户", description: "上传 " + task.imageCount + " 张影像" })
  }
  if (["recognizing", "reviewing", "deciding", "completed"].includes(task.status)) {
    flows.push({ time: task.updatedAt, event: "启动识别", operator: "系统", description: "进入 AI 识别流水线" })
    flows.push({ time: task.updatedAt, event: "识别完成", operator: "系统", description: "识别 " + task.diseaseCount + " 处病害" })
  }
  if (["reviewing", "deciding", "completed"].includes(task.status)) {
    flows.push({ time: task.updatedAt, event: "进入复核", operator: "当前用户", description: "开始人工复核掩码与类别" })
  }
  const taskDir = path.join(UPLOAD_DIR, id)
  let imageUrls: string[] = []
  if (fs.existsSync(taskDir)) {
    imageUrls = fs.readdirSync(taskDir)
      .filter((f) => [".jpg", ".jpeg", ".png", ".bmp", ".webp"].includes(path.extname(f).toLowerCase()))
      .sort()
      .map((f) => `/uploads/${id}/${f}`)
  }
  ok(res, { ...task, flows, imageUrls })
})

router.post("/tasks/batch", async (req, res, next) => {
  const body = req.body as { action: string; ids: string[] }
  const statusMap: Record<string, TaskStatus> = {
    start: "recognizing",
    fail: "failed",
    archive: "completed",
  }
  const ids = Array.isArray(body?.ids) ? body.ids : []

  tasks.forEach((task) => {
    if (ids.includes(task.id)) {
      task.status = statusMap[body.action] || task.status
      task.updatedAt = now()
    }
  })

  // start: async trigger real inference
  if (body.action === "start") {
    for (const id of ids) {
      const task = tasks.find((t) => t.id === id)
      if (!task) continue
      const taskDir = path.join(UPLOAD_DIR, id)
      const hasImages = fs.existsSync(taskDir) && fs.readdirSync(taskDir).length > 0
      const imageCount = hasImages
        ? fs.readdirSync(taskDir).filter((f) =>
            [".jpg", ".jpeg", ".png", ".bmp", ".webp"].includes(path.extname(f).toLowerCase())
          ).length
        : task.imageCount || 1

      // async inference (non-blocking)
      runRecognition(id, imageCount, currentModelId, hasImages ? taskDir : undefined)
        .then((result) => {
          task.diseaseCount = result.detections.length
          task.status = "reviewing"
          task.updatedAt = now()
          console.log("[Recognition] Task " + id + " done: " + result.detections.length + " detections")
        })
        .catch((err) => {
          const msg = err instanceof Error ? err.message : String(err)
          console.error("[Recognition] Task " + id + " failed: " + msg)
          task.status = "failed"
          task.updatedAt = now()
        })
    }
  }

  ok(res, { count: ids.length })
})

router.post("/tasks/upload", (req, res) => {
  const body = req.body as { taskId: string; count: number }
  const count = Number(body?.count || 0)
  const task = tasks.find((item) => item.id === body?.taskId)
  if (task) {
    task.imageCount += count
    task.updatedAt = now()
  }
  ok(res, { uploaded: count })
})

/**
 * 图片上传接口（multipart/form-data）
 * 前端通过 FormData 上传，字段名 files[]
 */
router.post(
  "/tasks/upload-image",
  upload.array("files", 50),
  (req, res) => {
    const taskId = req.body.taskId || ""
    const files = (req.files || []) as Express.Multer.File[]

    if (!taskId) {
      // 清理已上传的临时文件
      files.forEach((f) => {
        try { fs.unlinkSync(f.path) } catch { /* noop */ }
      })
      fail(res, "缺少 taskId")
      return
    }

    // 将文件移动到任务专属目录
    const taskDir = path.join(UPLOAD_DIR, taskId)
    if (!fs.existsSync(taskDir)) {
      fs.mkdirSync(taskDir, { recursive: true })
    }

    const uploadedFiles = files.map((file, index) => {
      const dest = path.join(taskDir, file.filename)
      try {
        fs.renameSync(file.path, dest)
      } catch {
        // 跨分区时 rename 失败，改用 copy + unlink
        fs.copyFileSync(file.path, dest)
        fs.unlinkSync(file.path)
      }
      return {
        index,
        path: dest,
        size: file.size,
      }
    })

    // 更新任务图片计数
    const task = tasks.find((t) => t.id === taskId)
    if (task) {
      task.imageCount += uploadedFiles.length
      task.updatedAt = now()
    }

    ok(res, {
      taskId,
      uploadedFiles,
      totalFiles: uploadedFiles.length,
    })
  }
)

// ── recognition ──
router.get("/recognition/results", (req, res) => {
  const taskId = queryString(req, "taskId")
  if (!taskId) {
    fail(res, "缺少 taskId")
    return
  }
  const task = tasks.find((t) => t.id === taskId)
  const persisted = getPersistentDetections(taskId)
  const activeDetections = persisted.length > 0 ? persisted : []
  // build image URLs from uploaded files
  const taskDir = path.join(UPLOAD_DIR, taskId)
  let imageUrls: string[] = []
  if (fs.existsSync(taskDir)) {
    imageUrls = fs.readdirSync(taskDir)
      .filter((f) => [".jpg", ".jpeg", ".png", ".bmp", ".webp"].includes(path.extname(f).toLowerCase()))
      .sort()
      .map((f) => `/uploads/${taskId}/${f}`)
  }
  // 任务对象只存在于内存种子数据里，重启后运行时新建的任务会查不到，
  // 这时按磁盘上真实存在的图片数兜底，否则前端进度条会算出 NaN%。
  const imageCount = imageUrls.length || task?.imageCount || 0
  ok(res, {
    taskId,
    totalImages: imageCount,
    completedCount: imageCount,
    detections: activeDetections,
    imageUrls,
})
})

router.post("/recognition/flag", (req, res) => {
  const body = req.body as { id: string; flag: "confirmed" | "false_positive" }
  const item = detections.find((det) => det.id === body?.id)
  if (!item) {
    fail(res, "检测记录不存在")
    return
  }
  item.status = body.flag
  ok(res, item)
})

router.post("/recognition/rerun", async (req, res, next) => {
  try {
    const body = req.body as {
      taskId: string
      imageIndex: number
      modelId?: InferenceModel
    }
    const modelId = body?.modelId || currentModelId
    const taskId = body?.taskId || taskDetail.id
    const taskDir = path.join(UPLOAD_DIR, taskId)

    // 如果本机有上传图片，走真实推理；否则计数走 mock
    const hasImages = fs.existsSync(taskDir) && fs.readdirSync(taskDir).length > 0
    const imageCount = hasImages
      ? fs.readdirSync(taskDir).filter((f) =>
          [".jpg", ".jpeg", ".png", ".bmp", ".webp"].includes(path.extname(f).toLowerCase())
        ).length
      : Number(body?.imageIndex ?? 1)

    const result = await runRecognition(
      taskId,
      imageCount,
      modelId,
      hasImages ? taskDir : undefined
    )

    // 更新任务状态与计数
    const task = tasks.find((t) => t.id === taskId)
    if (task) {
      task.diseaseCount = result.detections.length
      task.status = "reviewing"
      task.updatedAt = now()
    }

    ok(res, { ...result, modelId })
  } catch (error) {
    next(error)
  }
})

// ── measure ──
router.get("/measure/data", (req, res) => {
  const taskId = queryString(req, "taskId")
  const persisted = getPersistentDetections(taskId)
  const taskDir = path.join(UPLOAD_DIR, taskId)
  let imageUrls: string[] = []
  if (fs.existsSync(taskDir)) {
    imageUrls = fs.readdirSync(taskDir)
      .filter((f) => [".jpg", ".jpeg", ".png", ".bmp", ".webp"].includes(path.extname(f).toLowerCase()))
      .sort()
      .map((f) => `/uploads/${taskId}/${f}`)
  }
  const dims = persisted.map((det, idx) => {
    const areaM2 = Math.max(0.01, Math.round((det.pixelArea / 10000) * 100) / 100)
    const length = Math.round(Math.sqrt(areaM2) * 100) / 100
    const width = Math.round((areaM2 / (length || 1)) * 100) / 100
    return {
      id: "DIM-" + String(idx + 1).padStart(3, "0"),
      type: det.type,
      label: det.label,
      length,
      width,
      area: areaM2,
      density: Math.round(det.confidence * 1000) / 10,
      grade: (det.confidence > 0.7 ? "轻" : det.confidence > 0.4 ? "中" : "重") as Grade,
    }
  })
  ok(res, {
    taskId: taskId || "",
    calibration: { mode: "ruler" as MeasureMode, rulerLength: 1, scalePxPerMeter: 18.6, calibrated: true },
    dimensions: dims,
    auditCount: 0,
    imageUrls,
  })
})

router.post("/measure/save", (req, res) => {
  const body = req.body as { taskId: string; items: typeof dimensions }
  const items = Array.isArray(body?.items) ? body.items : []
  items.forEach((next) => {
    const idx = dimensions.findIndex((item) => item.id === next.id)
    if (idx >= 0) dimensions[idx] = next
  })
  ok(res, { saved: items.length, updatedAt: now() })
})

// ── decision ──
router.get("/decision/data", (req, res) => {
  const taskId = queryString(req, "taskId")
  const persisted = getPersistentDetections(taskId)
  const totalArea = persisted.reduce((sum, det) => sum + det.pixelArea, 0)
  const areaM2 = Math.max(0.1, Math.round((totalArea / 10000) * 100) / 100)
  const potholeCount = persisted.filter((d) => d.type === "pothole").length
  const alligatorCount = persisted.filter((d) => d.type === "alligator").length
  const crackCount = persisted.filter((d) => d.type === "transverse" || d.type === "longitudinal").length
  const schemes: SchemeItem[] = []

  // 传统热补永远作为「基准方案」出现：前端要靠它算「较传统热补低 X%」，
  // 少一条 repair 基准，低碳决策页的推荐理由就会是空的。
  if (potholeCount > 0 || alligatorCount > 0) {
    schemes.push({
      id: "S1", name: "传统热补", type: "repair" as const, cost: Math.round(areaM2 * 86),
      serviceYears: 3, recommended: false,
      carbon: { material: Math.round(areaM2 * 3.2), transport: Math.round(areaM2 * 0.7), machinery: Math.round(areaM2 * 2.1), other: Math.round(areaM2 * 0.3) },
      totalCo2e: Math.round(areaM2 * 6.3),
      note: "工艺成熟，但开凿作业能耗高，复修周期短。",
    })
  } else {
    // 只有裂缝的任务也要有对比基准，否则「比传统热补低多少」无从计算
    schemes.push({
      id: "S1", name: "传统热补（基准）", type: "repair" as const, cost: Math.round(areaM2 * 86),
      serviceYears: 3, recommended: false,
      carbon: { material: Math.round(areaM2 * 3.2), transport: Math.round(areaM2 * 0.7), machinery: Math.round(areaM2 * 2.1), other: Math.round(areaM2 * 0.3) },
      totalCo2e: Math.round(areaM2 * 6.3),
      note: "开槽清缝后热料回填，作为碳排基线用于对比。",
    })
  }
  if (crackCount > 0) {
    schemes.push({
      id: "S2", name: "预防性灌缝", type: "maintenance" as const, cost: Math.round(areaM2 * 32),
      serviceYears: 5, recommended: true,
      carbon: { material: Math.round(areaM2 * 1.2), transport: Math.round(areaM2 * 0.3), machinery: Math.round(areaM2 * 0.8), other: Math.round(areaM2 * 0.1) },
      totalCo2e: Math.round(areaM2 * 2.4),
      note: "材料用量低，服务期长，周期累计碳排最低。",
    })
  }

  // 第三条候选：按当前参数自由组合的封涂层养护，给决策者一个中间档
  schemes.push({
    id: "S3", name: "封涂层养护", type: "custom" as const, cost: Math.round(areaM2 * 48),
    serviceYears: 4, recommended: false,
    carbon: { material: Math.round(areaM2 * 1.8), transport: Math.round(areaM2 * 0.4), machinery: Math.round(areaM2 * 1.1), other: Math.round(areaM2 * 0.2) },
    totalCo2e: Math.round(areaM2 * 3.5),
    note: "按当前参数组合的中间方案，兼顾成本与服务期。",
  })
  ok(res, {
    taskId: taskId || "",
    params: { area: areaM2, serviceYears: 5, transportDistance: 18, materialUsage: Math.round(areaM2 * 0.1 * 10) / 10, machineryHours: Math.round(areaM2 * 0.05 * 10) / 10, fuelConsumption: Math.round(areaM2 * 0.8) },
    schemes,
  })
})

router.post("/decision/save", (req, res) => {
  const body = req.body as { taskId: string; schemes: unknown[] }
  ok(res, { saved: Array.isArray(body?.schemes) ? body.schemes.length : 0, message: "方案已保存" })
})

// ── stats ──
router.get("/stats/data", (_req, res) => {
  ok(res, statsData)
})

// ── reports ──
router.get("/reports/templates", (_req, res) => {
  ok(res, reportTemplates)
})

router.get("/reports/queue", (_req, res) => {
  ok(res, reportQueue)
})

router.get("/reports/history", (_req, res) => {
  ok(res, reportHistory)
})

router.post("/reports/generate", (req, res) => {
  const body = req.body as { templateId: string; templateType: string; taskId?: string }
  const template =
    reportTemplates.find((item) => item.id === body?.templateId) || reportTemplates[0]
  const job: ReportJob = {
    id: `JOB-${Date.now()}`,
    taskId: body?.taskId || "RD-20260902-003",
    templateType: (body?.templateType || template.type) as ReportJob["templateType"],
    templateName: template.name,
    status: "generating",
    progress: 0,
    startedAt: now(),
  }
  reportQueue.unshift(job)
  ok(res, job)
})

// ── settings ──
router.get("/settings/processes", (_req, res) => {
  ok(res, processes)
})

router.post("/settings/processes/save", (req, res) => {
  const item = req.body as ProcessItem
  if (!item?.id || !item?.name) {
    fail(res, "工艺名称不能为空")
    return
  }
  const idx = processes.findIndex((row) => row.id === item.id)
  item.updatedAt = now()
  if (idx >= 0) processes[idx] = item
  else processes.unshift(item)
  ok(res, item)
})

router.get("/settings/emissions", (_req, res) => {
  ok(res, emissions)
})

router.post("/settings/emissions/save", (req, res) => {
  const item = req.body as EmissionFactor
  if (!item?.id || !item?.name) {
    fail(res, "排放因子名称不能为空")
    return
  }
  const idx = emissions.findIndex((row) => row.id === item.id)
  item.updatedAt = now()
  if (idx >= 0) emissions[idx] = item
  else emissions.unshift(item)
  ok(res, item)
})

// 获取模型版本列表（含当前激活标记）
router.get("/settings/models", (_req, res) => {
  ok(res,
    models.map((m) => ({
      ...m,
      active: m.id === currentModelId,
    }))
  )
})

// 切换当前激活模型
router.post("/settings/models/activate", (req, res) => {
  const body = req.body as { modelId: InferenceModel }
  const modelId = body?.modelId
  const validIds: InferenceModel[] = ["MDL-B0", "MDL-B1", "MDL-B2", "MDL-B2v2", "MDL-B3"]
  if (!modelId || !validIds.includes(modelId)) {
    fail(res, "无效的模型ID")
    return
  }
  currentModelId = modelId
  ok(res, { activeModel: currentModelId })
})

router.get("/settings/audit-logs", (_req, res) => {
  ok(res, auditLogs)
})

// ── 错误处理中间件 ──

export function createApp() {
  const app = express()
  app.use(cors())
  // 语音识别传的是原始音频流，先按二进制接住，别被 JSON 解析器吃掉
  app.use("/api/ai/asr", express.raw({ type: ["audio/*", "application/octet-stream"], limit: "20mb" }))
  // /ai/vision 以 base64 传图片，默认 100kb 会让正常照片直接 500；放宽到与上传上限匹配的 20MB
  app.use(express.json({ limit: "20mb" }))
  // 面向公众的 AI 接口先过限流，防止单个来源刷爆免费模型额度
  app.use("/api/ai", aiRateLimit)
  app.use("/api", router)
  app.use("/uploads", express.static(UPLOAD_DIR))

  // multer 错误处理
  app.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (error instanceof multer.MulterError) {
      if (error.code === "LIMIT_FILE_SIZE") {
        fail(res, "单个文件大小不能超过20MB", 413)
        return
      }
      fail(res, `上传错误: ${error.message}`, 400)
      return
    }
    if (error instanceof Error && error.message.includes("不支持的文件类型")) {
      fail(res, error.message, 415)
      return
    }
    next(error)
  })

  app.use((_req, res) => {
    fail(res, "Not Found", 404)
  })

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const message = error instanceof Error ? error.message : "Internal Server Error"
    fail(res, message, 500)
  })
  return app
}
