/**
 * 结构化回答的解析与引用校验。
 *
 * 为什么需要这一层：
 * 旧链路是「模型自由生成 → 事后正则闸」。事后闸只能删改，**不能阻止模型一开始就编**——
 * 它先把内容生成出来，我们再检查有没有假标准号。检查通过的那些句子，依然可能是模型
 * 凭训练记忆补出来的，压根没用到我们注入的知识片段。
 *
 * 改成结构化输出后，模型必须显式交代「我依据了哪几条片段」。这个字段可以被机器校验：
 * 引用的编号不在本次注入的片段里，就说明它在编——这是事前约束，不是事后补救。
 *
 * 兼容策略：不是所有 OpenAI 兼容端点都支持 `response_format: json_object`，
 * 所以这里对解析失败保持宽容——宁可退回纯文本路径，也不要因为格式问题丢掉一个内容正确的回答。
 */

export interface StructuredAnswer {
  /** 回答正文 */
  answer: string
  /** 模型声称依据的片段编号，如 ["K1", "K3"] */
  citations: string[]
}

export interface ParseResult {
  ok: boolean
  data?: StructuredAnswer
  /** 解析失败的原因，用于重试时反馈给模型 */
  error?: string
}

/**
 * 从模型输出里提取 JSON。
 *
 * 容忍三种情况，按可靠性排序尝试：
 * 1. 整段就是 JSON（开了 jsonMode 的正常情况）
 * 2. 包在 ```json 代码块里（模型没开 jsonMode 但听话）
 * 3. JSON 前后夹着解释文字（模型不完全听话）
 */
export function parseStructured(raw: string): ParseResult {
  const text = (raw || '').trim()
  if (!text) return { ok: false, error: '输出为空' }

  const candidates: string[] = [text]

  // 代码块围栏
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenced?.[1]) candidates.push(fenced[1].trim())

  // 首尾大括号之间的子串（模型在 JSON 前后加了说明）
  const first = text.indexOf('{')
  const last = text.lastIndexOf('}')
  if (first !== -1 && last > first) candidates.push(text.slice(first, last + 1))

  let lastError = '不是 JSON'
  for (const candidate of candidates) {
    let parsed: unknown
    try {
      parsed = JSON.parse(candidate)
    } catch (error) {
      lastError = error instanceof Error ? error.message : 'JSON 语法错误'
      continue
    }

    // 语法合法但结构不对：必须在这里终止，不能继续去括号里抠一个对象出来。
    // 否则模型输出一组候选（[{...},{...}]）时，我们会静默只取第一个、把其余内容丢掉。
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: '顶层不是 JSON 对象' }
    }

    const obj = parsed as Record<string, unknown>
    const answer = typeof obj.answer === 'string' ? obj.answer.trim() : ''
    if (!answer) {
      lastError = '缺少非空的 answer 字段'
      continue
    }

    // citations 容忍三种写法：数组 / 逗号分隔字符串 / 缺失
    let citations: string[] = []
    if (Array.isArray(obj.citations)) {
      citations = obj.citations.filter((c): c is string => typeof c === 'string').map((c) => c.trim())
    } else if (typeof obj.citations === 'string') {
      citations = obj.citations.split(/[,，\s]+/).filter(Boolean)
    }

    return { ok: true, data: { answer, citations } }
  }

  return { ok: false, error: lastError }
}

export interface CitationCheck {
  /** 合法的引用编号 */
  valid: string[]
  /** 不存在于本次注入片段里的编号——模型在编 */
  invalid: string[]
}

/**
 * 校验引用是否都来自本次注入的片段。
 *
 * 大小写与空格做归一（模型常写 "k1" / "K1 "），但编号本身不模糊匹配：
 * 「K5」不会因为「K4」存在而被放行，那正是我们要抓的越界引用。
 */
export function validateCitations(citations: string[], validIds: string[]): CitationCheck {
  const allowed = new Map(validIds.map((id) => [id.toUpperCase(), id]))
  const valid: string[] = []
  const invalid: string[] = []
  const seen = new Set<string>()

  for (const raw of citations) {
    const key = (raw || '').trim().toUpperCase()
    if (!key || seen.has(key)) continue
    seen.add(key)
    const canonical = allowed.get(key)
    if (canonical) valid.push(canonical)
    else invalid.push(raw.trim())
  }

  return { valid, invalid }
}

/**
 * 流式提取 answer 字段的正文增量。
 *
 * 为什么需要它：流式输出下拿不到完整 JSON，就没法先校验再展示——
 * 而我们不想为了流式牺牲引用校验。折中做法是边流边把 answer 的内容推给前端，
 * 流结束后再做完整解析与引用校验，校验结果随 done 事件一起下发。
 *
 * 只做「找到 answer 的值 → 逐字符吐出 → 遇到未转义引号结束」这一件事，
 * 不处理 citations（那个留给流结束后的完整解析）。
 *
 * 已知边界：模型若把 citations 写在 answer 前面，正文会等到 answer 出现才开始吐，
 * 首字延迟仍在——这是 JSON 键顺序不保证带来的，不是提取器的问题。
 */
export class AnswerStreamExtractor {
  private buf = ""
  private state: "seek" | "in" | "done" = "seek"

  /** 喂入一个增量块，返回这一块里属于 answer 正文的文本 */
  push(chunk: string): string {
    if (this.state === "done" || !chunk) return ""
    this.buf += chunk

    if (this.state === "seek") {
      const m = this.buf.match(/"answer"\s*:\s*"/)
      if (!m || m.index === undefined) return ""
      this.buf = this.buf.slice(m.index + m[0].length)
      this.state = "in"
    }

    let out = ""
    let i = 0
    while (i < this.buf.length) {
      const ch = this.buf[i]
      if (ch === "\\") {
        // 转义序列可能跨块，末尾的 \ 等下一个块再处理
        if (i + 1 >= this.buf.length) break
        const next = this.buf[i + 1]
        if (next === "n") out += "\n"
        else if (next === "t") out += "\t"
        else if (next === "r") out += "\r"
        else if (next === "u") {
          // \uXXXX 可能跨块，凑不够 4 位就等下一块
          if (i + 6 > this.buf.length) break
          const code = Number.parseInt(this.buf.slice(i + 2, i + 6), 16)
          out += Number.isNaN(code) ? "" : String.fromCharCode(code)
          i += 6
          continue
        } else {
          out += next
        }
        i += 2
      } else if (ch === '"') {
        this.state = "done"
        this.buf = ""
        return out
      } else {
        out += ch
        i++
      }
    }

    this.buf = this.buf.slice(i)
    return out
  }

  /** 是否已经读到 answer 的结束引号 */
  get finished(): boolean {
    return this.state === "done"
  }
}

/**
 * 给模型的输出格式约束。
 *
 * 注意：它不替代【回答纪律】——answer 字段内部仍然按事实/推测的格式写，
 * JSON 只是外面那层壳，用来拿到可校验的 citations。
 */
export const STRUCTURED_RULE = `【输出格式｜必须严格遵守】
你的全部输出只能是下面这一个 JSON 对象，不要写任何解释、不要加 Markdown 代码块围栏：

{"answer": "……回答正文……", "citations": ["K1", "K3"]}

字段要求：
1. answer：按上面的回答纪律写正文（字符串，换行用 \\n）。这是用户最终看到的内容。
2. citations：字符串数组，列出你**实际依据**的片段编号，只能从本次注入的 K1~K4 里选。
   - 一条都没依据（比如纯寒暄、片段与问题无关）就写空数组 []
   - 绝不允许写不存在的编号；不确定依据哪条时宁可少写，也不要编一个
3. 不要新增其它字段。`
