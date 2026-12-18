/**
 * 检索引擎：三级召回 + BM25 融合。
 *
 * 为什么不能只做字符串包含（旧版的做法）：
 * 「归裂」（ASR 错字）、「路上有个窿」（粤语）、「车压出两道沟」（口语描述）
 * 都不含任何知识库关键词，旧版会直接判“没命中”，退化成兜底话术。
 *
 * 三级各管一段：
 *   L1 别名精确 —— 术语命中，最可靠，权重最高
 *   L2 模糊召回 —— 编辑距离 + 同音纠错，救 ASR 错字与粤语用字（只在 L1 不够时启动，控成本）
 *   L3 BM25    —— 字符二元组打分，救“整句描述但没命中关键词”的长问句
 *
 * 融合方式用加权分数而不是纯 RRF：RRF 丢掉了“命中了多长的词”这个信息，
 * 而“热补冷补区别”和“修”的区分度恰恰来自词长。
 */

import type { KnowledgeCard, ScoredCard } from "./types.js"
import { normalizeText, cantoneseToMandarin, fixAsrErrors, STOPWORDS } from "./lexicon.js"

interface IndexedCard {
  card: KnowledgeCard
  titleNorm: string
  aliasesNorm: string[]
  tf: Map<string, number>
  /** 归一化后的全文，用于统计别名文档频率 */
  docText: string
  length: number
  /**
   * 长卡的分段索引（只在正文超过 SEGMENT_THRESHOLD 时非空）。
   *
   * 为什么需要：BM25 会按文档长度归一化，正文越长，单个词贡献的分越低。
   * 于是「把答案写深」和「把分跑高」成了对立面——以前的卡全都卡在 200 字左右，
   * 就是因为写长会掉分。做法是长卡额外按 `\n\n` 切段，打分时取「命中最深的那一段」，
   * 段长自己归一化，全文深度不再成为负担；短卡完全走原路径，行为不变。
   */
  segments: { tf: Map<string, number>; length: number }[]
}

/** 超过这个字数才切段。短卡切了没意义，还会改变既有分数 */
const SEGMENT_THRESHOLD = 600

const K1 = 1.2
const B = 0.75

function bigrams(s: string): string[] {
  const out: string[] = []
  if (!s) return out
  if (s.length === 1) return [s]
  for (let i = 0; i + 1 < s.length; i++) out.push(s.slice(i, i + 2))
  return out
}

/** 词项只保留“有信息量”的二元组：纯停用词组合丢掉，避免「怎么」「多少」把无关条目抬上来 */
function termsOf(text: string): string[] {
  return bigrams(text).filter((g) => {
    if (g.length < 2) return false
    if (STOPWORDS.has(g)) return false
    return true
  })
}

function editDistance(a: string, b: string, max = 2): number {
  if (Math.abs(a.length - b.length) > max) return max + 1
  const prev = new Array<number>(b.length + 1)
  const cur = new Array<number>(b.length + 1)
  for (let j = 0; j <= b.length; j++) prev[j] = j
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i
    let rowMin = cur[0]
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
      if (cur[j] < rowMin) rowMin = cur[j]
    }
    if (rowMin > max) return max + 1
    for (let j = 0; j <= b.length; j++) prev[j] = cur[j]
  }
  return prev[b.length]
}

export class KbIndex {
  private docs: IndexedCard[] = []
  private df = new Map<string, number>()
  private avgLen = 1
  /** 段的平均长度，只用于长卡段打分时的长度归一化 */
  private avgSegLen = 1
  /** 别名 → 有多少张卡片正文/别名里出现过它。用来判断这个别名「有没有区分度」 */
  private aliasDf = new Map<string, number>()

  constructor(cards: KnowledgeCard[]) {
    for (const card of cards) this.add(card)
    this.finish()
  }

  private add(card: KnowledgeCard): void {
    // 粤语卡标题统一带「粤语：」前缀（前端分组用），但检索时要把它去掉：
    // 否则 titleNorm 变成「粤语条桥驳位好跳」，用户说「条桥驳位好跳」永远拿不到标题加成。
    const titleNorm = normalizeText(card.title.replace(/^粤语\s*[：:]\s*/, ""))
    const aliasesNorm = card.aliases.map(normalizeText).filter(Boolean)
    const docText = normalizeText(`${card.title}${card.aliases.join("")}${card.body}${card.tags.join("")}`)
    const terms = termsOf(docText)
    const tf = new Map<string, number>()
    for (const t of terms) tf.set(t, (tf.get(t) ?? 0) + 1)
    for (const t of tf.keys()) this.df.set(t, (this.df.get(t) ?? 0) + 1)

    // 长卡切段：标题与别名拼进每一段，保证「命中别名」在任意段都能体现出来。
    const segments: { tf: Map<string, number>; length: number }[] = []
    if (card.body.length > SEGMENT_THRESHOLD) {
      const head = normalizeText(`${card.title}${card.aliases.join("")}`)
      for (const part of card.body.split(/\n{2,}/)) {
        const segText = normalizeText(`${head}${part}`)
        const segTerms = termsOf(segText)
        if (!segTerms.length) continue
        const segTf = new Map<string, number>()
        for (const t of segTerms) segTf.set(t, (segTf.get(t) ?? 0) + 1)
        segments.push({ tf: segTf, length: segTerms.length })
      }
    }

    this.docs.push({ card, titleNorm, aliasesNorm, tf, docText, length: terms.length || 1, segments })
  }

  private finish(): void {
    const total = this.docs.reduce((n, d) => n + d.length, 0)
    this.avgLen = this.docs.length ? total / this.docs.length : 1

    // 段打分的长度基准要和「段的平均长度」比，不能和「整卡平均长度」比。
    // 否则一段 100 词的正文会被判成「远短于平均文档」，长度惩罚变成奖励，长卡凭空涨分。
    const allSegs = this.docs.flatMap((d) => d.segments)
    this.avgSegLen = allSegs.length ? allSegs.reduce((n, s) => n + s.length, 0) / allSegs.length : this.avgLen

    // 统计每个短别名（2~4 字）的「泛用度」：有多少张卡片的全文里出现过它。
    //
    // 为什么必须按全文而不是按别名列表：只统计别名会漏掉最危险的一类——
    // 「沥青」只在少数几张卡里被写成别名，但几十张卡的正文都在讲沥青。
    // 按别名算它显得很稀有，按全文算才看得出它是个到处都在的泛词。
    //
    // 实现用字符 n-gram 倒排：把所有卡片的 2~4 字片段各记一次，
    // 比「每个别名扫一遍全部卡片」快两个数量级，且对短词是精确的。
    const df = new Map<string, number>()
    for (const d of this.docs) {
      const text = d.docText
      const seen = new Set<string>()
      for (let n = 2; n <= 4; n++) {
        for (let i = 0; i + n <= text.length; i++) {
          const g = text.slice(i, i + n)
          if (!seen.has(g)) {
            seen.add(g)
            df.set(g, (df.get(g) ?? 0) + 1)
          }
        }
      }
    }
    for (const d of this.docs) {
      for (const a of d.aliasesNorm) {
        if (a.length >= 2 && a.length <= 4) this.aliasDf.set(a, df.get(a) ?? 0)
      }
    }
  }

  /**
   * 是不是「到处都是」的泛词。
   *
   * 判据：长度 ≤ 3 且出现在超过 4% 的卡片里。这类词单独出现时不构成有效区分
   * （用户问「裂缝」，可能是裂缝、龟裂、反射裂缝、隧道衬砌裂缝……），
   * 让它走 BM25 与其他证据一起加权，比让它单独拿满 L1 分更靠谱。
   */
  private isGenericAlias(alias: string): boolean {
    if (alias.length > 3) return false
    const df = this.aliasDf.get(alias) ?? 0
    return df > this.docs.length * 0.04
  }

  /**
   * 别名的区分度（0.15 ~ 1）。
   *
   * 为什么必须有这一层：旧版按「别名长度」给分，于是「基层」「裂缝」这种到处都有的
   * 两字词，和「错台」「唧泥」这种专有术语拿到相近的分。实测后果是
   * 「路面掉了一块，露出下面的基层」被「水稳层是什么」抢答——只因为两张卡都有「基层」。
   *
   * 做法：用别名在库内的文档频率算 IDF。只有一两张卡用的别名接近 1，
   * 上百张卡都有的别名压到 0.15，让专有术语赢。
   */
  private aliasSpecificity(alias: string): number {
    const n = this.docs.length || 1
    const df = this.aliasDf.get(alias) ?? 1
    const idf = Math.log(1 + n / (df + 0.5))
    const max = Math.log(1 + n / 1.5)
    const norm = max > 0 ? idf / max : 1
    return Math.max(0.15, Math.min(1, norm))
  }

  get size(): number {
    return this.docs.length
  }

  private idf(term: string): number {
    const n = this.docs.length
    const df = this.df.get(term) ?? 0
    return Math.log(1 + (n - df + 0.5) / (df + 0.5))
  }

  /** L3：BM25 打分，返回归一化到 0..1 的相对分 */
  private bm25(queryTerms: string[]): Map<number, number> {
    const raw = new Map<number, number>()
    if (!queryTerms.length) return raw
    const uniq = [...new Set(queryTerms)]
    let max = 0
    for (let i = 0; i < this.docs.length; i++) {
      const d = this.docs[i]
      let score = 0
      if (d.segments.length) {
        // 长卡：逐段打分取最高分。命中「油石比怎么定」时只有讲油石比的那段
        // 贡献分数，讲误区、讲江门调整的段落不会因为「词没命中」而稀释它。
        for (const seg of d.segments) {
          let segScore = 0
          for (const t of uniq) {
            const f = seg.tf.get(t)
            if (!f) continue
            segScore += this.idf(t) * ((f * (K1 + 1)) / (f + K1 * (1 - B + (B * seg.length) / this.avgSegLen)))
          }
          if (segScore > score) score = segScore
        }
      } else {
        for (const t of uniq) {
          const f = d.tf.get(t)
          if (!f) continue
          score += this.idf(t) * ((f * (K1 + 1)) / (f + K1 * (1 - B + (B * d.length) / this.avgLen)))
        }
      }
      if (score > 0) {
        raw.set(i, score)
        if (score > max) max = score
      }
    }
    if (max > 0) for (const [k, v] of raw) raw.set(k, v / max)
    return raw
  }

  /**
   * 检索。返回按融合分排序的候选。
   * @param question 用户原话（可含粤语/错字）
   * @param limit 返回条数
   */
  search(question: string, limit = 5): ScoredCard[] {
    const original = question.trim()
    if (!original) return []

    // 三份查询：原话、普通话写法（粤语翻译）、纠错后（ASR 同音修正）
    const mandarin = cantoneseToMandarin(original)
    const fixed = fixAsrErrors(mandarin)
    const variants = [...new Set([original, mandarin, fixed])].map(normalizeText).filter(Boolean)
    // 全是标点/emoji 时归一化后为空——这里必须早退，否则 queryNorm 为 undefined，
    // 后面的分词会直接抛 "Cannot read properties of undefined"，把接口打成 500。
    if (!variants.length) return []
    const queryNorm = variants[variants.length - 1]

    const scores = new Map<number, { score: number; tier: 1 | 2 | 3; hits: string[] }>()

    const bump = (i: number, add: number, tier: 1 | 2 | 3, hit?: string) => {
      const rec = scores.get(i) ?? { score: 0, tier: 3 as 1 | 2 | 3, hits: [] }
      rec.score += add
      if (tier < rec.tier) rec.tier = tier
      if (hit && !rec.hits.includes(hit)) rec.hits.push(hit)
      scores.set(i, rec)
    }

    // ── L1 别名精确：只取「最长命中别名」作主分，避免嵌套别名重复计分 ──
    // 旧库有些条目把整句问法写成了关键词（如「PCI是什么」），
    // 若按命中个数累加，它会同时命中「PCI是什么」和「PCI」，分数虚高压过更精准的条目。
    let l1Hits = 0
    const hasTier1 = new Set<number>()
    for (let i = 0; i < this.docs.length; i++) {
      const d = this.docs[i]
      const matched: string[] = []
      for (const alias of d.aliasesNorm) {
        if (alias.length < 2) continue
        // 泛词过滤：短且到处都是的别名（「裂缝」「沥青」「基层」）不作为精确命中，
        // 否则「路面用久了到处都是裂缝」会被「隧道衬砌裂缝」抢答。
        // 这类词仍参与 L3 BM25，只是不再享受 L1 的高权重。
        if (this.isGenericAlias(alias)) continue
        if (variants.some((v) => v.includes(alias))) matched.push(alias)
      }

      // 标题整体命中：独立于别名判定。
      // 旧版把这一步放在「别名已命中」的分支里，导致「问句恰好等于卡片标题」的条目拿不到分
      // （CAR-010 标题就是「冷补和热补哪个碳排低」，用户原话一字不差，却排在三条无关条目之后）。
      const titleHit = d.titleNorm.length >= 3 && variants.some((v) => v.includes(d.titleNorm))
      if (titleHit) {
        bump(i, 2 + Math.min(d.titleNorm.length, 10) * 0.35, 1, `标题:${d.card.title}`)
        hasTier1.add(i)
        l1Hits += 1
      }

      if (!matched.length) continue

      matched.sort((a, b) => b.length - a.length)
      const longest = matched[0].length
      // 基础分按长度给，再乘最长别名的区分度：专有术语（错台、唧泥）拿满，
      // 泛词（基层、裂缝）被压低，避免「露出基层」被「水稳层是什么」抢答。
      let add = (2 + Math.min(longest, 8) * 0.4) * (0.45 + 0.55 * this.aliasSpecificity(matched[0]))
      if (matched.length > 1) add += Math.min(1, 0.5 * (matched.length - 1))
      bump(i, add, 1, matched.slice(0, 3).join("/"))

      hasTier1.add(i)
      l1Hits += 1
    }

    // ── L2 模糊召回：L1 命中不足时才启动（控成本），且不叠加已有 L1 的条目 ──
    if (l1Hits < 3) {
      const windows: string[] = []
      for (const v of variants) {
        for (let len = Math.min(6, v.length); len >= 3; len--) {
          for (let i = 0; i + len <= v.length; i++) windows.push(v.slice(i, i + len))
        }
      }
      const uniqWindows = [...new Set(windows)].slice(0, 120)
      for (let i = 0; i < this.docs.length; i++) {
        if (hasTier1.has(i)) continue
        const d = this.docs[i]
        let hit = ""
        outer: for (const alias of d.aliasesNorm) {
          // 容忍 1 个字：救 ASR 同音错字与手写错别字（「车折」→「车辙」）。
          // 注意这条会带来误召回（「条路好跣」→「条路好震」），
          // 所以 L2 的权重压得很低（1.2），只能进候选、不能压过 L1 的术语命中。
          // 容忍 1 个字，救 ASR 同音错字与手写错别字（「车折」→「车辙」）。
          // 代价是会误召回（「条路好跣」→「条路好震」），所以 L2 权重压得很低（1.2），
          // 只能进候选、不能压过 L1 的术语命中。
          // 试过把 4 字以下收紧成「只认完全一致」，两套评测集都变差（golden 首位 99.1%→96.8%，
          // 留出集前三 86.4%→79.5%），说明放宽容忍度带来的召回收益大于误召回损失。
          if (alias.length < 3) continue
          const tol = 1
          for (const w of uniqWindows) {
            if (Math.abs(w.length - alias.length) > tol) continue
            if (editDistance(w, alias, tol) <= tol) {
              hit = `${w}→${alias}`
              break outer
            }
          }
        }
        if (hit) bump(i, 1.2, 2, hit)
      }
    }

    // ── L3 BM25：整句描述兜底 ──
    const bm = this.bm25(termsOf(queryNorm))
    for (const [i, v] of bm) {
      // 相对分 ×3，权重低于 L1 的术语命中，高于 L2 的模糊命中
      bump(i, v * 3, 3)
    }

    const out: ScoredCard[] = []
    for (const [i, rec] of scores) {
      if (rec.score <= 0) continue
      out.push({ card: this.docs[i].card, score: Number(rec.score.toFixed(3)), tier: rec.tier, hits: rec.hits })
    }
    out.sort((a, b) => b.score - a.score || a.card.id.localeCompare(b.card.id))
    return out.slice(0, limit)
  }
}

/**
 * 判定“这条匹配够不够可靠”。
 *
 * strong = 可以直接回答用户，不再花模型额度。三个条件同时满足：
 * 1. 分数够高（≥ 4.5）——防止一条同义词就答；
 * 2. 与次优拉开差距（≥ 15%）——防止两条不相上下的条目随机选一个；
 * 3. 至少有一条别名命中（tier 1/2）——纯 BM25 命中的不算，避免“文风像”就答。
 */
export function isStrongMatch(top: ScoredCard | undefined, second: ScoredCard | undefined): boolean {
  if (!top) return false
  if (top.score < 4.5) return false
  if (top.tier === 3) return false
  if (!second) return true
  if (second.card.domain !== top.card.domain && second.score >= top.score * 0.88) return false
  return top.score >= second.score * 1.15
}
