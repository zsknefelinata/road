/**
 * 多轮上下文的指代补全。
 *
 * 检索只认字面。用户第二句问「那这个要多少钱」，知识库拿到的就是这七个字，
 * 什么都查不到——这不是知识库不行，是没给它上下文。
 *
 * 只在两种情况下补全，避免把无关的上文带进来污染检索：
 *   1. 当前问题含指代词（这个/那个/它/刚才/上面…）
 *   2. 当前问题很短（省略式追问：「多少钱」「怎么修」）
 *
 * 补进来的上文截断到 40 字，防止 BM25 被长句稀释。
 */

/** 只依赖最小结构，不耦合 llm.ts 的 ChatMessage */
export interface HistoryTurn {
  role: string
  content: string | { text?: string }[]
}

const PRONOUN_RE = /这个|那个|这种|那种|它|它们|上面|刚才|前面|之前|还有呢|那呢|同上|一样的/

/** 触发补全的短问句上限（不含空白） */
const SHORT_QUESTION_LEN = 8
/** 拼进来的上文长度上限 */
const MAX_CONTEXT_LEN = 40

export function contextualizeQuery(question: string, history: HistoryTurn[]): string {
  const q = (question || "").trim()
  if (!q) return question

  const lastUser = [...history].reverse().find((m) => !!m && typeof m === "object" && m.role === "user")
  if (!lastUser) return q

  const needsContext = PRONOUN_RE.test(q) || q.length <= SHORT_QUESTION_LEN
  if (!needsContext) return q

  // content 理论上是 string 或 ContentPart[]，但调用方可能传入任意结构，
  // 这里按运行时类型兜底，避免 map 不存在时把请求打崩。
  const rawContent = (lastUser as { content?: unknown }).content
  const prev = typeof rawContent === "string"
    ? rawContent
    : Array.isArray(rawContent)
      ? rawContent.map((p) => (p && typeof p === "object" && typeof (p as { text?: unknown }).text === "string" ? (p as { text: string }).text : "")).join(" ")
      : ""
  const trimmed = prev.trim().slice(0, MAX_CONTEXT_LEN)
  if (!trimmed) return q

  return `${trimmed} ${q}`
}
