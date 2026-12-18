/**
 * 第 7 道闸：支撑度自检（groundedness）。
 *
 * 为什么前面六道闸都不够：
 *   标准号、数字、措辞、粤语用字、长度——全都在问「这句话里有没有出现不该出现的东西」，
 *   都是**字符串级**检查。没有一道在问「这句话的结论，是不是素材真的支撑」。
 *   模型完全可以用素材里出现过的每个数字，拼出一句素材根本没说过的话，六道闸一条都不响。
 *
 * 为什么不用「再调一次模型自检」：
 *   既多花一次额度（本项目额度紧张），又引入二次幻觉——自检模型本身也会编。
 *   这里用确定性算法：句子与素材做最长公共子串 + 3-gram 覆盖，两个信号取大。
 *   - 整句照抄素材 → 两个信号都接近 1
 *   - 换个说法但意思还是素材里的 → 3-gram 覆盖仍在 0.4–0.6（术语比虚词稳定）
 *   - 素材里没这句话 → 两个信号一起掉到 0.1 上下
 *
 * 判据选择「取整条最小值」而不是平均值：
 *   一条回答里有 9 句有据、1 句编的，平均值仍有 0.9，看起来很好；
 *   但用户会记住编的那一句。假完成是「一句话就能毁掉整条」，所以取最小值。
 *
 * 能力边界（必须说在前面，否则会被误当成「真伪判定器」）：
 *   这是**高精确、中召回**的表面过滤器，不是语义判定。20 条校准集上取阈值 0.20，
 *   抓到 90% 的编造句、误伤 0%。抓不到的是这种情况：**句首复述了素材里的前提，
 *   后半句接上一个素材没给的处置**（校准集里那条 0.222 就是它）。
 *   要抓这一类得上 NLI 模型，本地跑不动或性价比不划算，这里不假装能做到。
 */

export interface SentenceSupport {
  /** 该句原文（已去 Markdown 标记） */
  text: string
  /** 0–1，支撑度 */
  score: number
  /** 与素材重合的最长片段，用于人工核对为什么判低 */
  anchor: string
  /** 短于 MIN_SENTENCE 的过渡句不参与判定（「注意安全」这类没有可核查内容） */
  skipped: boolean
}

export interface GroundedResult {
  /** 整条支撑度 = 参与判定的句子里最小的那个 */
  score: number
  sentences: SentenceSupport[]
  /** 低于阈值的句子 */
  weak: SentenceSupport[]
  /** 素材里找不到的数值（金额、带单位数值、四位数年份） */
  strayNumbers: string[]
}

export interface GroundedOptions {
  /**
   * 判低阈值，默认 0.20。
   * 这个数不是拍的：20 条人工校准集上，0.20 抓到 90% 编造句、误伤 0%；
   * 提到 0.25 能全抓，但开始误伤正常改写。
   */
  threshold?: number
  /** 句长低于此值不参与判定，默认 8 */
  minSentence?: number
}

/** 参与比对时忽略的字符：标点、空白、Markdown 装饰。保留汉字、字母、数字 */
const NOISE_RE = /[\s，。、；：！？,.;:!?"'“”‘’（）()【】\[\]《》<>·—…~～|*_`#\-]/g

export const normalizeForMatch = (s: string): string => s.replace(NOISE_RE, "")

/** 去掉文末出处块：那是给人看的溯源信息，不是回答内容，参与判定只会稀释分数 */
export function stripCitationFooter(text: string): string {
  const cut = text.indexOf("\n———")
  return (cut > 0 ? text.slice(0, cut) : text).trim()
}

/**
 * 切句。
 * 中文句末标点与换行都算断开；英文句号后必须跟空白才算（否则 AC-13、JTG 5142 会被拆）。
 * 这一步和朗读用的切句是同一套判据，故意不共用实现——朗读那边为听感优化过（短标题并段），
 * 这里要的是「一句一个可核查断言」，目标不同。
 */
export function splitClaims(text: string): string[] {
  const body = stripCitationFooter(text)
  if (!body) return []
  const out: string[] = []
  for (const line of body.split(/\n+/)) {
    const t = line.replace(/^\s{0,3}#{1,6}\s*/, "").replace(/^\s*[-*>]\s+/, "").replace(/[*_`]/g, "").trim()
    if (!t) continue
    for (const seg of t.split(/(?<=[。！？；])|(?<=[.!?])(?=\s)/)) {
      const s = seg.trim()
      if (s) out.push(s)
    }
  }
  return out
}

/** 最长公共子串长度（DP，句长几十、素材一两千字，够快） */
function longestCommonSubstring(a: string, b: string): { len: number; text: string } {
  if (!a || !b) return { len: 0, text: "" }
  const n = a.length
  const m = b.length
  let prev = new Uint16Array(m + 1)
  let cur = new Uint16Array(m + 1)
  let best = 0
  let end = 0
  for (let i = 1; i <= n; i += 1) {
    cur.fill(0)
    const ca = a.charCodeAt(i - 1)
    for (let j = 1; j <= m; j += 1) {
      if (ca === b.charCodeAt(j - 1)) {
        const v = prev[j - 1] + 1
        cur[j] = v
        if (v > best) {
          best = v
          end = i
        }
      }
    }
    const swap = prev
    prev = cur
    cur = swap
  }
  return { len: best, text: a.slice(end - best, end) }
}

function trigramSet(s: string): Set<string> {
  const set = new Set<string>()
  for (let i = 0; i + 3 <= s.length; i += 1) set.add(s.slice(i, i + 3))
  return set
}

/** 句子的 3-gram 有多少比例在素材里出现过 */
function trigramCoverage(sentence: string, ctxGrams: Set<string>): number {
  if (sentence.length < 3) return 0
  let hit = 0
  let total = 0
  for (let i = 0; i + 3 <= sentence.length; i += 1) {
    total += 1
    if (ctxGrams.has(sentence.slice(i, i + 3))) hit += 1
  }
  return total ? hit / total : 0
}

/** 金额 / 带单位数值 / 四位数年份：编错的后果最重，单独查 */
const STRICT_NUM_RE =
  /(\d+(?:\.\d+)?)\s*(元|万元|块钱|毫米|厘米|平方米|立方米|公里|千米|小时|分钟|公斤|千克|mm|cm|km|m²|m³|m2|m3|kg|℃|吨|%|度)/g
const YEAR_RE = /(19|20)\d{2}\s*年/g

function strayNumbers(sentence: string, ctxNorm: string): string[] {
  const out: string[] = []
  for (const m of sentence.matchAll(STRICT_NUM_RE)) {
    const n = m[1]
    if (!ctxNorm.includes(n)) out.push(m[0].trim())
  }
  for (const m of sentence.matchAll(YEAR_RE)) {
    const y = m[0].replace(/\s*年$/, "")
    if (!ctxNorm.includes(y)) out.push(m[0].trim())
  }
  return out
}

/**
 * 校验一条回答是否被素材支撑。
 *
 * @param answer  待检回答（会自动去掉文末出处块）
 * @param context 本次真正注入给模型的全部素材（卡片正文 + 可引用数据 + 任务上下文）
 */
export function checkGrounded(answer: string, context: string, options: GroundedOptions = {}): GroundedResult {
  const threshold = options.threshold ?? 0.2
  const minSentence = options.minSentence ?? 8
  const ctxNorm = normalizeForMatch(context)
  const ctxGrams = trigramSet(ctxNorm)

  const sentences: SentenceSupport[] = []
  for (const raw of splitClaims(answer)) {
    const norm = normalizeForMatch(raw)
    if (norm.length < minSentence) {
      sentences.push({ text: raw, score: 1, anchor: "", skipped: true })
      continue
    }
    const lcs = longestCommonSubstring(norm, ctxNorm)
    const lcsRatio = lcs.len / norm.length
    const cov = trigramCoverage(norm, ctxGrams)
    let score = Math.max(lcsRatio, cov)
    // 素材里没有的数值直接把这句话压到底：数字编错比措辞走样危险得多
    if (strayNumbers(raw, ctxNorm).length) score = Math.min(score, 0.2)
    sentences.push({ text: raw, score, anchor: lcs.text, skipped: false })
  }

  const judged = sentences.filter((s) => !s.skipped)
  // 整条一句可判的都没有（例如只回了「稍等」）——按满支撑处理，不制造假告警
  const score = judged.length ? Math.min(...judged.map((s) => s.score)) : 1
  const weak = judged.filter((s) => s.score < threshold)
  const strayNumbersAll = judged.flatMap((s) => strayNumbers(s.text, ctxNorm))

  return { score, sentences, weak, strayNumbers: [...new Set(strayNumbersAll)] }
}

/** 给前端/日志用的一句话结论 */
export function groundedVerdict(r: GroundedResult): string {
  if (r.strayNumbers.length) return `支撑度 ${(r.score * 100).toFixed(0)}%，含素材外数值：${r.strayNumbers.slice(0, 3).join("、")}`
  if (r.weak.length) return `支撑度 ${(r.score * 100).toFixed(0)}%，${r.weak.length} 句无出处`
  return `支撑度 ${(r.score * 100).toFixed(0)}%，全部有出处`
}

/* ── 句子级证据链 ────────────────────────────────────────────
 * 现在的出处是**卡片级**：`依据：JTG 5142 / 知识库：LEG-446`。
 * 现场被问「你凭什么这么说」时，卡片级只答得出「凭这条」，答不出「凭哪一句」。
 * 这里把同一套匹配器反过来用：给回答的每一句，指出它在哪张卡的第几句能找到依据。
 */

export interface EvidenceRef {
  /** 回答里的这一句 */
  text: string
  /** 支撑它的卡片 id；空串表示没找到依据 */
  cardId: string
  /** 卡片原文里那一句 */
  source: string
  /** 匹配强度 0–1 */
  score: number
}

interface CardLike {
  id: string
  body: string
}

/**
 * 给每条断言配一条出处。
 *
 * 与 checkGrounded 的分工：那个只回答「这条能不能信」，这个回答「信的话，翻到哪一句」。
 * 判定门槛故意一致（同一套匹配、同一个阈值），否则会出现「判它有据、却指不出在哪」的怪结果。
 */
export function attributeEvidence(
  answer: string,
  cards: CardLike[],
  options: { threshold?: number; minSentence?: number } = {},
): EvidenceRef[] {
  const threshold = options.threshold ?? 0.2
  const minSentence = options.minSentence ?? 8
  const prepared = cards.map((c) => ({
    id: c.id,
    grams: trigramSet(normalizeForMatch(c.body)),
    norm: normalizeForMatch(c.body),
    sentences: splitClaims(c.body),
  }))

  const out: EvidenceRef[] = []
  for (const raw of splitClaims(answer)) {
    const norm = normalizeForMatch(raw)
    if (norm.length < minSentence) continue
    let best: EvidenceRef = { text: raw, cardId: "", source: "", score: 0 }
    for (const c of prepared) {
      const lcs = longestCommonSubstring(norm, c.norm)
      const s = Math.max(lcs.len / norm.length, trigramCoverage(norm, c.grams))
      if (s <= best.score) continue
      // 在卡片内定位到具体那一句：找与之重合最长的原文句子
      let src = ""
      let srcScore = 0
      for (const cs of c.sentences) {
        const cn = normalizeForMatch(cs)
        if (!cn) continue
        const l2 = longestCommonSubstring(norm, cn)
        const s2 = Math.max(l2.len / norm.length, trigramCoverage(norm, trigramSet(cn)))
        if (s2 > srcScore) {
          srcScore = s2
          src = cs
        }
      }
      best = { text: raw, cardId: c.id, source: src, score: s }
    }
    if (best.score < threshold) best = { text: raw, cardId: "", source: "", score: best.score }
    out.push(best)
  }
  return out
}

/** 渲染成给人看的一段证据链：只在需要溯源时展示，不进正文 */
export function renderEvidence(refs: EvidenceRef[]): string {
  return refs
    .map((r, i) => (r.cardId ? `${i + 1}. ${r.cardId}｜${r.source}` : `${i + 1}. （无出处）${r.text}`))
    .join("\n")
}
