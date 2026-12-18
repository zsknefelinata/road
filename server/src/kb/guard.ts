/**
 * 输出闸门：用规则拦幻觉，不再靠“再调一次模型自检”。
 *
 * 为什么改：旧版 `labelEvidence()` 的做法是把模型答案再喂给模型重排一遍，
 * 既多花一次额度，又引入二次幻觉（重排时可能“顺手”补上原文没有的内容）。
 * 规则闸的好处是确定性、可单测、零成本，出问题能一眼定位是哪条规则。
 *
 * 五道闸：
 *   1. 标准号闸 —— 不在白名单的标准号直接删（防「JT/T 1492-2023」这类假标准）
 *   2. 数字闸   —— 具体数值必须在注入片段/因子库/工程量表里出现过，否则标注“需核实"
 *   3. 措辞闸   —— 去掉“作为AI""根据我的经验”这类不可信的表述
 *   4. 长度闸   —— 事实问答过长时截断，避免把结论埋在废话里
 *   5. 出处闸   —— 统一在结尾附上依据，让每条回答都能溯源
 */

import type { KnowledgeCard } from "./types.js"
import { isKnownStandard } from "./data/standards.js"
import { factorNumbers } from "./data/factors.js"
import { quantityNumbers } from "./data/quantities.js"
import { looksCantonese, yueToWritten } from "./yue.js"

export interface GuardIssue {
  kind: "standard" | "number" | "wording" | "length" | "dialect"
  detail: string
}

export interface GuardResult {
  text: string
  issues: GuardIssue[]
  /** 是否改动过原文 */
  changed: boolean
}

const STANDARD_RE = /((?:JTG\/T|JTG|JT\/T|T\/CHTS|DB\d+\/T|GB\/T|GB|CJJ)\s?\d+(?:\.\d+)?(?:\s?[-—–]\s?\d{2,4})?)/g

const UNIT_RE =
  /(\d+(?:\.\d+)?)(?:\s*[-–~至到]\s*(\d+(?:\.\d+)?))?\s*(毫米|厘米|平方米|立方米|公里|千米|小时|分钟|公斤|千克|mm|cm|km|m²|m³|m2|m3|kg|℃|吨|元|%|度|年|天|m|t)/gi

/** 金额与年份单独看：这两类编错的后果最严重（报价、建成年份） */
const MONEY_RE = /(\d+(?:\.\d+)?)\s*(元|块钱|万元)/g
const YEAR_RE = /((?:19|20)\d{2})\s*年/g

const BANNED: [RegExp, string][] = [
  [/作为(一个)?(AI|人工智能|语言模型)[，,。]?/g, ""],
  [/我是(一个)?(AI|人工智能|语言模型)[，,。]?/g, ""],
  [/根据我的经验[，,]?/g, "按常规做法，"],
  [/大概是|应该是吧|可能吧|差不多吧/g, "需现场核实"],
  [/希望能帮到你[。！]?/g, ""],
  [/以下是(我的)?(回答|分析)[：:]?/g, ""],
]

function collectNumbers(context: string): Set<string> {
  const set = new Set<string>()
  const push = (n: number) => {
    if (!Number.isFinite(n)) return
    set.add(String(n))
    // 容差必须跟量级走。原实现对每个数都加 toFixed(1)，
    // 于是 0.179 被粗化成 "0.2"，把 0.214 这种完全不相干的数也放行了——
    // 碳排因子全是 0.x~3.x 的小数，这条口子正好开在最要紧的地方。
    if (n >= 100) set.add(String(Math.round(n)))
    if (n >= 10) set.add(n.toFixed(1))
    set.add(n.toFixed(2))
  }
  for (const m of context.matchAll(/\d+(?:\.\d+)?/g)) push(Number(m[0]))
  for (const n of factorNumbers()) push(n)
  for (const n of quantityNumbers()) push(n)
  return set
}

/**
 * 判断某个数值是否在素材里出现过。
 *
 * `strict` 的用途：小整数豁免（0–20 视为列表序号/条数）只对**不带单位**的裸数字成立。
 * 「分 3 步」「4 个原因」不该拦；但「铺 17 厘米厚」「间隔 5 米」这种带单位的数值
 * 一旦豁免，就等于放行了凭空编的厚度与间距——而厚度恰好是造价和碳排的乘数。
 */
function isAllowed(value: string, allowed: Set<string>, strict = false): boolean {
  if (allowed.has(value)) return true
  const n = Number(value)
  if (!Number.isFinite(n)) return false
  if (!strict && Number.isInteger(n) && n >= 0 && n <= 20) return true
  // 同上：一位小数的容差只给两位数以上的量，避免 0.2x 互相顶替
  if (n >= 10 && allowed.has(n.toFixed(1))) return true
  if (allowed.has(n.toFixed(2))) return true
  return false
}

export interface GuardOptions {
  /** 长度上限；传 0 表示不截断（报告类需要） */
  maxLength?: number
  /**
   * 是否核对带单位的数值。
   * 看图/看视频的回答要关掉：裂缝条数、面积这类数字是模型“看图数出来的”，
   * 素材里本来就没有，硬核会把正常描述全部打成「需现场核实」，反而看不出真问题。
   */
  checkNumbers?: boolean
}

/**
 * 校验并修正一段回答。
 * @param text 待校验文本
 * @param context 本次注入给模型的全部素材（知识片段 + 任务上下文）
 * @param options 闸门开关（报告不截断、看图不核数）
 */
export function guardAnswer(text: string, context: string, options: GuardOptions = {}): GuardResult {
  const issues: GuardIssue[] = []
  let out = text
  const allowed = collectNumbers(context)
  const maxLength = options.maxLength ?? 1200
  const checkNumbers = options.checkNumbers ?? true

  // 1. 标准号闸
  out = out.replace(STANDARD_RE, (raw) => {
    if (isKnownStandard(raw)) return raw
    issues.push({ kind: "standard", detail: `删除未登记标准号：${raw.trim()}` })
    return "（标准号需核实）"
  })

  if (checkNumbers) {
    // 2a. 金额闸：任何金额都必须能在素材里找到
    out = out.replace(MONEY_RE, (raw, val: string) => {
      if (allowed.has(val)) return raw
      issues.push({ kind: "number", detail: `金额未在素材中出现：${raw}` })
      return "（金额需按当地定额核定）"
    })

    // 2b. 年份闸：19xx/20xx 年必须是素材里出现过的
    out = out.replace(YEAR_RE, (raw, year: string) => {
      if (allowed.has(year)) return raw
      issues.push({ kind: "number", detail: `年份未在素材中出现：${raw}` })
      return "（年份需查证）"
    })

    // 2c. 带单位的数值闸（strict：带单位的数字不享受小整数豁免）
    out = out.replace(UNIT_RE, (raw, a: string, b: string | undefined) => {
      const okA = isAllowed(a, allowed, true)
      const okB = b === undefined ? true : isAllowed(b, allowed, true)
      if (okA && okB) return raw
      issues.push({ kind: "number", detail: `数值未在素材中出现：${raw.trim()}` })
      return "（数值需现场核实）"
    })
  }

  // 3. 措辞闸
  for (const [re, to] of BANNED) {
    if (re.test(out)) {
      issues.push({ kind: "wording", detail: `替换不可信表述：${re.source.slice(0, 24)}` })
      out = out.replace(re, to)
    }
  }

  // 3.5 书面语闸（第 6 道）：
  //     粤语用户「会讲不会写」，模型如果顺着粤语问句用「唔、咩、嘅、咗、喺」作答，
  //     能听懂的人反而看不懂。这里统一转成规范现代汉语书面语，引号内的用户原话保留。
  if (looksCantonese(out)) {
    const written = yueToWritten(out)
    if (written && written !== out) {
      issues.push({ kind: "dialect", detail: "回答含粤语口语用字，已转为规范书面中文" })
      out = written
    }
  }

  // 4. 长度闸：事实问答超过上限就截断（报告类传 maxLength: 0 跳过）
  if (maxLength > 0 && out.length > maxLength) {
    issues.push({ kind: "length", detail: `回答过长（${out.length} 字），已截断` })
    out = `${out.slice(0, maxLength - 20)}…`
  }

  out = out.replace(/\n{3,}/g, "\n\n").trim()
  return { text: out, issues, changed: out !== text }
}

/**
 * 出处闸：统一在结尾附依据。
 * 有标准就写标准，没有标准就写知识库条目号——总之让读者知道“这句话从哪来”。
 */
/**
 * 渲染一条出处。
 *
 * 数据里 code 与 name 两个字段都保留，但相当一部分卡片填的是同一个值
 * （实测 585 条非 KB 出处里 316 条如此），直接拼成 `code《name》` 会输出
 * 「公路安全保护条例《公路安全保护条例》」「JTG 5142《JTG 5142》」这种废话。
 * 所以一方包含另一方时只留信息量更大的那个。
 */
function formatRef(code: string, name: string): string {
  const c = (code || "").trim()
  const n = (name || "").trim()
  if (!n) return c
  if (!c) return n
  if (c === n) return c
  if (n.includes(c)) return n // 「中华人民共和国公路法」已含「公路法」
  if (c.includes(n)) return c
  return `${c}《${n}》`
}

export function withCitation(text: string, cards: KnowledgeCard[], extra?: string): string {
  if (!cards.length) return extra ? `${text}\n\n${extra}` : text

  const refs: string[] = []
  for (const c of cards) {
    for (const r of c.refs) {
      if (r.code === "KB") continue
      const label = formatRef(r.code, r.name)
      if (label && !refs.includes(label)) refs.push(label)
    }
  }
  const ids = cards.map((c) => c.id).join("、")
  const lines: string[] = []
  if (refs.length) lines.push(`依据：${refs.slice(0, 3).join("；")}`)
  lines.push(`知识库：${ids}`)
  if (extra) lines.push(extra)

  const highRisk = cards.some((c) => c.risk === "high")
  if (highRisk) lines.push("（涉及安全或法规，具体以现场核实与主管部门认定为准）")

  return `${text}\n\n———\n${lines.join("\n")}`
}

/** 超域拒答模板：不装懂，给方向 */
export const OUT_OF_DOMAIN_ANSWER = [
  "这个问题超出我的范围了——我只懂道路这一块（病害判断、养护工艺、材料、费用、法规、碳核算、平台操作）。",
  "",
  "如果你是想问路上看到的情况，可以直接描述给我，比如「路面裂成网状还往下陷」「井盖边上翘起来了」，我帮你判断是什么病害、该找谁。",
].join("\n")
