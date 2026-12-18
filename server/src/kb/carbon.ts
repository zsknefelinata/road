/**
 * 碳核算通道：把「某工艺排多少碳」从模型自由发挥，改成确定性计算。
 *
 * 为什么要有这条通道：碳数字最怕模型"估"。问「开槽灌缝一延米排多少碳」，
 * 模型给一个看起来合理的数，没人能复核；给一个算出来的数，每一段都能对上
 * 因子、用量、公式。这与工程量通道（intent.ts 的 calcQuantity）是同一套路子。
 *
 * ── 接管边界（很重要，别放宽） ──
 * carbon 意图的正则只认「碳」字：`/(碳|减排|降碳|...)/`，几乎所有带碳字的问句
 * 都会落到这个意图。所以本模块的触发条件必须是「双命中」：
 *   (A) 有量化/比选诉求（多少碳、算一下、哪个更低碳…），且
 *   (B) 能定位对象（具体工艺，或至少知道是什么病害）
 * 只满足一个就返回 undefined，交给知识卡或模型——「碳排放因子是什么」
 * 「边界怎么划」这类问题不该走计算。
 */

import {
  CARBON_SCHEMES,
  SCHEME_MAP,
  CARBON_FACTOR_MAP,
  PROXY_FACTORS,
  MODEL_DECLARATIONS,
  computeScheme,
  paretoOf,
  monteCarlo,
  type CarbonScheme,
  type SchemeResult,
  type Band,
} from "./data/carbon.js"

/** 量化诉求：问具体数字 */
const WANTS_NUMBER: RegExp[] = [
  /(多少|几)\s*(公斤|千克|吨|克)?\s*(碳|co2|二氧化碳)/i,
  /(碳|co2|二氧化碳)\s*(排放)?\s*(量|总量|数)?\s*(是)?\s*(多少|多大|几)/i,
  /排(放)?\s*(多少|几)/,
  /算(一下|一算|出来|下)|核算一下|测算|帮我算/,
  /多少\s*(碳|co2)/i,
]

/** 比选诉求：问哪个方案好 */
const WANTS_COMPARE: RegExp[] = [
  /比选/,
  /对比(一下)?/,
  // 「比较」单独放出去会误伤：「缝比较宽要不要开槽」里它是程度副词，不是比较诉求。
  // 实测这条把 PRC-002（缝宽要不要开槽）抢成了碳计算，所以要求后面必须跟比较动作。
  /比较(一下|下|哪个|两种|哪个好)/,
  /比一下|比一比/,
  /哪个\s*(方案|工艺|做法|方式)?\s*(更|最)?\s*(低碳|省碳|减排|划算|值得)/,
  /(选|用)\s*哪个\s*(方案|工艺|做法)/,
  /哪个方案好|怎么选方案|方案推荐/,
  /减排\s*(多少|效果|比例|潜力)/,
]

/** 病害对象（只提到病害、没提工艺时用） */
const DISTRESS_CRACK = /(裂缝|横缝|纵缝|裂纹|缝宽|灌缝|封缝|填缝)/
const DISTRESS_PATCH = /(坑槽|网裂|龟裂|沉陷|车辙|松散|拥包|块状|挖补|罩面|铣刨)/

export interface CarbonResult {
  ok: boolean
  summary: string
  steps: string[]
  /** 计算用到的因子 id，便于溯源 */
  basis: string[]
  /** 参与计算的方案 key */
  schemes: string[]
  /** 总长（延米） */
  lengthM: number
  /** 是否指定了长度（false = 按 1 延米默认） */
  lengthGiven: boolean
  results: SchemeResult[]
  pareto: { key: string; dominated: boolean }[]
  bands: Record<string, Band>
  /** 是否是比较类问法 */
  compare: boolean
}

/** 从问句解析长度（米）。只认长度，不认面积——面积的宽度假设是臆造 */
export function parseLength(question: string): number | undefined {
  const re = /(\d+(?:\.\d+)?)\s*(公里|千米|km|延米|米|m(?![²³23a-z]))/gi
  let best: number | undefined
  let m: RegExpExecArray | null
  while ((m = re.exec(question)) !== null) {
    const v = Number(m[1])
    if (!Number.isFinite(v) || v <= 0) continue
    const km = /^(公里|千米|km)$/i.test(m[2])
    const meters = km ? v * 1000 : v
    if (best === undefined || meters > best) best = meters
  }
  return best
}

/**
 * 识别问句指向哪些方案。
 *
 * 顺序有讲究：「不开槽灌缝」里含「开槽」，先判「不开槽」再判「开槽」，
 * 否则细缝会被算成开槽灌缝，工程量差 2.5 倍。
 */
export function detectSchemes(question: string): CarbonScheme[] {
  const q = question
  const picked = new Set<string>()

  if (/冷补|应急补|临时补/.test(q)) picked.add("D")
  if (/挖补|铣刨|铺一层|补一块|重做|块状|罩面/.test(q)) picked.add("C")
  if (/不开槽|免开槽|不扩缝|细缝/.test(q)) picked.add("A")
  else if (/开槽|扩缝|宽缝/.test(q)) picked.add("B")

  // 泛称「灌缝」不指定缝宽：给 A / B 两个对比——缝宽正是选 A 还是 B 的判据
  if (!picked.size && /灌缝|封缝|填缝|密封胶|灌缝胶/.test(q)) {
    picked.add("A")
    picked.add("B")
  }
  // 只提病害：裂缝给灌缝两类，坑槽网裂给挖补 + 冷补应急
  if (!picked.size && DISTRESS_CRACK.test(q)) {
    picked.add("A")
    picked.add("B")
  }
  if (!picked.size && DISTRESS_PATCH.test(q)) {
    picked.add("C")
    picked.add("D")
  }

  return CARBON_SCHEMES.filter((s) => picked.has(s.key))
}

const fmt = (v: number, d = 4) => v.toFixed(d)

/**
 * 碳核算入口。返回 undefined 表示「不归这条通道管」。
 */
export function calcCarbon(question: string): CarbonResult | undefined {
  const wantsNumber = WANTS_NUMBER.some((re) => re.test(question))
  const wantsCompare = WANTS_COMPARE.some((re) => re.test(question))
  if (!wantsNumber && !wantsCompare) return undefined

  const schemes = detectSchemes(question)
  // 定位不到对象就不接管：交给知识卡回答「碳怎么算」「因子是什么」
  if (!schemes.length) return undefined

  const given = parseLength(question)
  const lengthM = given ?? 1
  const results = schemes.map((s) => computeScheme(s, lengthM))
  const pareto = paretoOf(results)

  // 只给单方案时算区间；多方案时也算——4 个方案 1000 次抽样只需几毫秒
  const bands: Record<string, Band> = {}
  for (const s of schemes) bands[s.key] = monteCarlo(s, lengthM, 1000)

  const lines = buildAnswer({ question, results, pareto, bands, lengthM, lengthGiven: given !== undefined, compare: wantsCompare })
  const basis = Array.from(new Set(schemes.flatMap((s) => [
    ...s.materials.map((m) => m.fid),
    ...s.trans.map((t) => t.fid),
    ...s.shift.map((x) => x.fid),
    "ENE-DSL-001",
  ])))

  return {
    ok: true,
    summary: results.length === 1
      ? `${results[0].name} 碳强度 ${fmt(results[0].intensity)} kgCO₂e/(m·a)`
      : `${results.length} 个方案比选，碳最低 ${fmt(pickMin(results).intensity)} kgCO₂e/(m·a)`,
    steps: lines,
    basis,
    schemes: schemes.map((s) => s.key),
    lengthM,
    lengthGiven: given !== undefined,
    results,
    pareto,
    bands,
    compare: wantsCompare || results.length > 1,
  }
}

function pickMin(results: SchemeResult[]): SchemeResult {
  return results.reduce((a, b) => (b.intensity < a.intensity ? b : a), results[0])
}

function buildAnswer(ctx: {
  question: string
  results: SchemeResult[]
  pareto: { key: string; dominated: boolean }[]
  bands: Record<string, Band>
  lengthM: number
  lengthGiven: boolean
  compare: boolean
}): string[] {
  const { results, pareto, bands, lengthM, lengthGiven, compare } = ctx
  const dom = new Map(pareto.map((p) => [p.key, p.dominated]))
  const scale = lengthGiven && lengthM !== 1 ? `${lengthM} 延米` : "1 延米"
  const out: string[] = []

  if (results.length === 1) {
    const r = results[0]
    out.push(`【${r.name} · ${scale}横向裂缝】`)
    out.push("")
    out.push(`适用判据：${r.criteria}（如果现场缝宽对不上，换一个方案再算）`)
    out.push("")
    out.push(`三段拆解（kgCO₂e）：`)
    out.push(`- 材料生产  ${fmt(r.mat)}`)
    for (const row of r.detail.mat) out.push(`    ${row.name}：${row.detail}`)
    out.push(`- 材料运输  ${fmt(r.tra)}`)
    for (const row of r.detail.tra) out.push(`    ${row.name}：${row.detail}`)
    out.push(`- 机械作业  ${fmt(r.mac)}`)
    for (const row of r.detail.mac) out.push(`    ${row.name}：${row.detail}`)
    out.push(`- 合计      ${fmt(r.total)}`)
    out.push("")
    out.push(`碳强度 ${fmt(r.intensity)} kgCO₂e/(m·a) —— 总量 ÷ 寿命 ${r.life} 年，这个数才反映「低碳但短命」的代价。`)
    out.push(`年均造价 ${fmt(r.annualCost, 2)} 元/(m·a)（造价 ${r.cost} 元/m，未含交通管制、安全设施、税费）`)
    const b = bands[r.key]
    if (b) {
      out.push("")
      out.push(`估算区间（三角分布 1000 次抽样，固定种子可复现）：P5 ${fmt(b.p5)} / P50 ${fmt(b.p50)} / P95 ${fmt(b.p95)}，相对离散 ±${Math.round(b.spread * 100)}%`)
    }
  } else {
    out.push(`【横向裂缝处治方案比选 · ${scale}】`)
    out.push("")
    out.push("候选工艺（判据来自方案表，判断现场属于哪一种）：")
    for (const r of results) {
      const b = bands[r.key]
      const band = b ? `，P5–P95 ${fmt(b.p5)}–${fmt(b.p95)}` : ""
      out.push(
        `- ${r.key} ${r.name}（${r.criteria}）：合计 ${fmt(r.total, 3)} kg，碳强度 ${fmt(r.intensity)} kgCO₂e/(m·a)${band}，年均造价 ${fmt(r.annualCost, 2)} 元/(m·a)，${dom.get(r.key) ? "被支配" : "前沿"}`,
      )
    }
    const front = results.filter((r) => !dom.get(r.key))
    const domed = results.filter((r) => dom.get(r.key))
    out.push("")
    out.push(
      `帕累托前沿：${front.map((r) => `${r.key} ${r.name}`).join("、")}——在碳强度、年均造价、寿命三项上都不能被其他方案全面超越。`,
    )
    if (domed.length) {
      out.push(
        `被支配：${domed.map((r) => `${r.key} ${r.name}`).join("、")}——存在另一个方案三项都不差且至少一项更好，不应推荐。`,
      )
    }
    if (compare) {
      const low = pickMin(results)
      out.push("")
      out.push(
        `按碳强度最低：${low.key} ${low.name}（${fmt(low.intensity)} kgCO₂e/(m·a)）。但选方案不能只看碳——${low.key} 的判据是「${low.criteria}」，缝宽不符就不适用；造价也是区间中值估计，仅作相对比较。`,
      )
    }
  }

  out.push("")
  out.push("模型声明（这三句必须随结果一起看）：")
  MODEL_DECLARATIONS.forEach((d, i) => out.push(`${["①", "②", "③"][i]} ${d}`))
  out.push("")
  out.push(
    `⚠ 数据状态：因子数值取自团队《路面养护低碳决策工作台 v1.0》，共 ${Object.keys(CARBON_FACTOR_MAP).length} 条，我**未逐条核对标准原文**，不要直接当结算依据。`,
  )
  out.push(
    `其中 ${PROXY_FACTORS.map((f) => f.name).join("、")} 是代理值（行业无独立词条，用近似物代替），实际值可能偏差 10%~25%。`,
  )
  out.push("寿命延长年数是文献与规范经验值，不是实测；它进分母，误差会被放大，故区间按 ±25% 计。")
  return out
}
