/**
 * 养护方案碳核算：因子库 + 候选方案 + 计算内核。
 *
 * 数值来源：`路面养护低碳决策工作台 v1.0`（单文件原型，由团队提供）。
 * 这里**原样搬运**它的因子与方案定义，不"优化"任何一个数——改了就跟工作台
 * 对不上，评审时两边数字打架，比没有功能更糟。
 *
 * ⚠️ 数据状态：全部因子 `verified: false`。
 * 工作台标注的来源（GB/T 51366-2019 附录 D/E/A/C、T/CHTS 10219-2025、
 * 《沥青路面预防养护工程的碳排放分析》）中，标准本身我已核实存在，
 * 但**没有核对到条款级的每一个数值**。所以：
 *   1. `card()` 里的 refs 只能引用白名单登记过的标准；
 *   2. 回答里必须带「数值未核对原文」的提示；
 *   3. 不要把这里的数当成报告正文的权威因子。
 *
 * ── 与 data/factors.ts 的关系（2026-12-14 已对齐，不再是两套数） ──
 *   - factors.ts（EF-001~005）是系统设置 emissions 表的只读副本，用于**报告正文**的粗略核算。
 *   - 本文件是**方案比选**专用，比 EF 多了边界、分配方法、不确定度、类型四项溯源信息。
 *   - 2026-12-14 之前两者差 5.6 倍（EF-001 214 vs MAT-MIX-001 38.07），当时的注释写的是
 *     「差异来自边界口径不同（EF-001 疑含更宽边界）」——**那是在替自己找台阶，不是分析结论**。
 *     实情是 EF-001 那个数没有可回查来源，来源栏写的「IPCC 2024 默认值」是我编的（IPCC 无此条目）。
 *     现已把 EF-001 改为本文件同一套派生口径（0.03807 tCO2e/t），两表口径一致。
 *   - 口径选择：全模块统一用 GB/T 51366-2019 的取值体系（附录 A 能源、附录 D 建材、附录 E 运输），
 *     叠加《沥青路面预防养护工程的碳排放分析》表 1/表 2 的材料与台班因子。运输四档
 *     （0.286 / 0.179 / 0.129 / 0.078）已与附录 E 表 E.0.1 逐条对上，可直接引用。
 */

export type FactorType = "direct" | "derived" | "proxy" | "gap"

export interface CarbonFactor {
  id: string
  name: string
  value: number
  unit: string
  /** 核算边界 */
  boundary: string
  region: string
  source: string
  version: string
  /** 相对不确定度（0.15 = ±15%），用于三角分布 */
  unc: number
  type: FactorType
  /** 分配方法，再生料必填 */
  alloc: string
  /** 数值是否已对照标准原文核验 */
  verified: boolean
  note?: string
}

/**
 * 18 条因子。`type` 的含义：
 *   direct  直接引用标准/文献值
 *   derived 由其他量派生计算（如柴油由热值×含碳量×氧化率推出）
 *   proxy   行业无独立词条，用近似物代替（灌缝胶用 SBS 改性沥青）
 *   gap     缺口自建
 */
export const CARBON_FACTORS: CarbonFactor[] = [
  {
    id: "MAT-ASPH-001",
    name: "SBS 改性沥青",
    value: 295.91,
    unit: "kgCO₂e/t",
    boundary: "摇篮到大门 A1–A3",
    region: "中国",
    source: "GB/T 51366-2019 附录 D 表 D.0.1",
    version: "v1.0 / 2026-12",
    unc: 0.15,
    type: "direct",
    alloc: "—",
    verified: false,
    note: "本模块权重最大的材料因子。⚠ 工作台标注为附录 D 表 D.0.1，该附录确有建材因子表，但 295.91 这个具体数值我未能核对到条文，需查原文确认。",
  },
  {
    id: "MAT-ASPH-002",
    name: "乳化沥青",
    value: 183.542,
    unit: "kgCO₂e/t",
    boundary: "摇篮到大门 A1–A3",
    region: "中国",
    source: "GB/T 51366-2019 附录 D",
    version: "v1.0 / 2026-12",
    unc: 0.18,
    type: "direct",
    alloc: "—",
    verified: false,
    note: "微表处、冷补料常用。数值低于改性沥青，因为不含大量聚合物改性剂。",
  },
  {
    id: "MAT-SEAL-001",
    name: "灌缝胶（热灌型密封胶）",
    value: 295.91,
    unit: "kgCO₂e/t",
    boundary: "摇篮到大门 A1–A3（代理）",
    region: "中国",
    source: "代理：GB/T 51366-2019 附录 D SBS 改性沥青",
    version: "v1.0-proxy / 2026-12",
    unc: 0.2,
    type: "proxy",
    alloc: "—",
    verified: false,
    note: "行业空白：GB/T 51366、天工、CPCD、ICE 均无热灌缝密封胶独立词条。用 SBS 改性沥青保守近似（密封胶聚合物含量更高，实际值可能低 10%~25%）。引用时必须声明替代关系。",
  },
  {
    id: "MAT-COLD-001",
    name: "冷补料（乳化沥青基）",
    value: 183.542,
    unit: "kgCO₂e/t",
    boundary: "摇篮到大门 A1–A3（代理）",
    region: "中国",
    source: "代理：GB/T 51366-2019 附录 D 乳化沥青",
    version: "v1.0-proxy / 2026-12",
    unc: 0.25,
    type: "proxy",
    alloc: "—",
    verified: false,
    note: "冷补料配方差异极大（溶剂型/乳化型），用乳化沥青代理属粗略近似，不确定度给到 ±25%。",
  },
  {
    id: "MAT-MIX-001",
    name: "沥青混合料 AC-13（派生）",
    value: 38.07,
    unit: "kgCO₂e/t",
    boundary: "摇篮到成品混合料（含拌合）",
    region: "中国",
    source: "派生：沥青 5.5% + 矿粉 2.5% + 集料 92% + 拌合分摊",
    version: "v1.0 / 2026-12",
    unc: 0.18,
    type: "derived",
    alloc: "—",
    verified: false,
    note: "拆解：沥青 16.28 + 矿粉 0.18 + 集料 3.56 + 拌合 18.05 = 38.07。拌合分摊 = 17325.88 kg/台班 ÷ 960 t/台班。",
  },
  {
    id: "MAT-RAP-001",
    name: "RAP 再生骨料",
    value: 0.52,
    unit: "kgCO₂e/t",
    boundary: "摇篮到大门（Cut-off 分配）",
    region: "中国",
    source: "《沥青路面预防养护工程的碳排放分析》表 1",
    version: "v1.0 / 2026-12",
    unc: 0.3,
    type: "direct",
    alloc: "Cut-off",
    verified: false,
    note: "这个数之所以极低，是因为 Cut-off 把旧料上游负担归给上一生命周期，不是它真的不排碳。换 50/50 分配会显著升高。必须在回答中声明分配方法。",
  },
  {
    id: "MAT-AGG-001",
    name: "碎石集料",
    value: 3.87,
    unit: "kgCO₂e/t",
    boundary: "摇篮到大门 A1–A3",
    region: "中国",
    source: "《沥青路面预防养护工程的碳排放分析》表 1（碎石 3.87）",
    version: "v1.0 / 2026-12",
    unc: 0.2,
    type: "direct",
    alloc: "—",
    verified: false,
    note: "单值极低但用量大（占混合料 92%），不能因为数小就省掉。⚠️ 两个候选值：本模块 3.87（论文表1，疑含开采破碎），GB/T 51366 附录D 碎石约 2.425（据二手转引，未核原文）。沿用 3.87 是为与低碳决策工作台一致，不改单值，差异在回答里如实说明。",
  },
  {
    id: "MAT-FIL-001",
    name: "矿粉",
    value: 7.36,
    unit: "kgCO₂e/t",
    boundary: "摇篮到大门 A1–A3",
    region: "中国",
    source: "《沥青路面预防养护工程的碳排放分析》表 1（矿粉 7.36）",
    version: "v1.0 / 2026-12",
    unc: 0.2,
    type: "direct",
    alloc: "—",
    verified: false,
    note: "⚠️ 前端 LCA 引擎（src/engine/factors.ts）里矿粉写的是 88，相差 12 倍。88 更接近磨细矿渣粉而非石灰石矿粉，两者不是同一物质。本模块按石灰石矿粉取 7.36；引擎那个值待确认物质口径后单独处理，不在本次改动内。",
  },
  {
    id: "ENE-DSL-001",
    name: "柴油",
    value: 2.6424,
    unit: "kgCO₂e/L",
    boundary: "燃烧（直接排放）",
    region: "中国",
    source: "GB/T 51366-2019 附录 A：3.1451 tCO₂/t × 0.84 kg/L",
    version: "v1.0 / 2026-12",
    unc: 0.05,
    type: "derived",
    alloc: "—",
    verified: false,
    note: "低位热值 43.33 GJ/t × 单位热值含碳量 20.2 tC/TJ × 氧化率 98% × 44/12 = 3.1451 tCO₂/t；密度 0.84 kg/L。忘记乘密度是常见 bug（偏大 19%）。",
  },
  {
    id: "TRA-8T-001",
    name: "中型柴油货车（载重 8 t）",
    value: 0.179,
    unit: "kgCO₂e/(t·km)",
    boundary: "车辆运行（含上游）",
    region: "中国",
    source: "GB/T 51366-2019 附录 E 表 E.0.1",
    version: "v1.0 / 2026-12",
    unc: 0.15,
    type: "direct",
    alloc: "—",
    verified: true,
    note: "县乡道路养护最常用的车型。2026-12-14 已与附录 E 表 E.0.1 核对：中型柴油货车（8 t）0.179，量纲与数值一致。",
  },
  {
    id: "TRA-18T-001",
    name: "重型柴油货车（载重 18 t）",
    value: 0.129,
    unit: "kgCO₂e/(t·km)",
    boundary: "车辆运行（含上游）",
    region: "中国",
    source: "GB/T 51366-2019 附录 E 表 E.0.1",
    version: "v1.0 / 2026-12",
    unc: 0.15,
    type: "direct",
    alloc: "—",
    verified: true,
    note: "2026-12-14 已与附录 E 表 E.0.1 核对：重型柴油货车（18 t）0.129。",
  },
  {
    id: "TRA-30T-001",
    name: "重型柴油货车（载重 30 t）",
    value: 0.078,
    unit: "kgCO₂e/(t·km)",
    boundary: "车辆运行（含上游）",
    region: "中国",
    source: "GB/T 51366-2019 附录 E 表 E.0.1",
    version: "v1.0 / 2026-12",
    unc: 0.15,
    type: "direct",
    alloc: "—",
    verified: true,
    note: "2026-12-14 已与附录 E 表 E.0.1 核对：重型柴油货车（30 t）0.078。",
  },
  {
    id: "TRA-2T-001",
    name: "轻型柴油货车（载重 2 t）",
    value: 0.286,
    unit: "kgCO₂e/(t·km)",
    boundary: "车辆运行（含上游）",
    region: "中国",
    source: "GB/T 51366-2019 附录 E 表 E.0.1",
    version: "v1.0 / 2026-12",
    unc: 0.2,
    type: "direct",
    alloc: "—",
    verified: true,
    note: "2026-12-14 已与附录 E 表 E.0.1 核对：轻型柴油货车（2 t）0.286。",
  },
  {
    id: "MAC-RLR-001",
    name: "钢轮振动压路机",
    value: 252.1,
    unit: "kgCO₂e/台班",
    boundary: "台班能耗",
    region: "中国",
    source: "《沥青路面预防养护工程的碳排放分析》表 2",
    version: "v1.0 / 2026-12",
    unc: 0.2,
    type: "direct",
    alloc: "—",
    verified: false,
    note: "台班 = 8 小时。台班因子与台班油耗是两套数，不可重复计算。",
  },
  {
    id: "MAC-DMP-001",
    name: "5 t 以内自卸汽车",
    value: 126.15,
    unit: "kgCO₂e/台班",
    boundary: "台班能耗",
    region: "中国",
    source: "《沥青路面预防养护工程的碳排放分析》表 2",
    version: "v1.0 / 2026-12",
    unc: 0.2,
    type: "direct",
    alloc: "—",
    verified: false,
  },
  {
    id: "MAC-MIX-120",
    name: "120 t/h 沥青拌合设备",
    value: 17325.88,
    unit: "kgCO₂e/台班",
    boundary: "台班能耗（含加热燃料）",
    region: "中国",
    source: "《沥青路面预防养护工程的碳排放分析》表 2",
    version: "v1.0 / 2026-12",
    unc: 0.18,
    type: "direct",
    alloc: "—",
    verified: false,
    note: "万级量级，因为要烧燃料加热骨料。台班产量 120 t/h × 8 h = 960 t，分摊 18.05 kg/t。",
  },
  {
    id: "MAC-PAV-001",
    name: "自动找平摊铺机（4.5 m 以内）",
    value: 131.23,
    unit: "kgCO₂e/台班",
    boundary: "台班能耗",
    region: "中国",
    source: "《沥青路面预防养护工程的碳排放分析》表 2",
    version: "v1.0 / 2026-12",
    unc: 0.2,
    type: "direct",
    alloc: "—",
    verified: false,
  },
  {
    id: "MAC-SLUR-001",
    name: "微表处摊铺车",
    value: 99.84,
    unit: "kgCO₂e/台班",
    boundary: "台班能耗",
    region: "中国",
    source: "《沥青路面预防养护工程的碳排放分析》表 2",
    version: "v1.0 / 2026-12",
    unc: 0.22,
    type: "direct",
    alloc: "—",
    verified: false,
  },
]

export const CARBON_FACTOR_MAP: Record<string, CarbonFactor> = Object.fromEntries(
  CARBON_FACTORS.map((f) => [f.id, f]),
)

/** 因子库里有代理值的条目，回答里必须声明 */
export const PROXY_FACTORS = CARBON_FACTORS.filter((f) => f.type === "proxy")

/* ── 候选方案 ─────────────────────────────────────────────
 * 全部按「1 延米横向裂缝」计。materials/fuel/shift/trans 里的量都是 per 延米，
 * 所以总量 = per 延米 × 长度，线性缩放成立。
 */

export interface SchemeMaterial {
  fid: string
  qty: number
  unit: "kg" | "t"
}
export interface SchemeFuel {
  name: string
  /** 每小时油耗 L/h */
  lph: number
  /** 作业小时数（per 延米） */
  hours: number
}
export interface SchemeShift {
  fid: string
  n: number
}
export interface SchemeTrans {
  fid: string
  ton: number
  km: number
  label: string
}

export interface CarbonScheme {
  key: "A" | "B" | "C" | "D"
  name: string
  /** 适用判据，回答里要写出来让用户判断是否对得上现场 */
  criteria: string
  /** 寿命延长年数 */
  life: number
  /** 造价 元/m */
  cost: number
  materials: SchemeMaterial[]
  fuel: SchemeFuel[]
  shift: SchemeShift[]
  trans: SchemeTrans[]
}

export const CARBON_SCHEMES: CarbonScheme[] = [
  {
    key: "A",
    name: "不开槽灌缝",
    criteria: "缝宽 < 3 mm",
    life: 2.5,
    cost: 8,
    materials: [{ fid: "MAT-SEAL-001", qty: 0.4, unit: "kg" }],
    fuel: [
      { name: "灌缝机", lph: 6, hours: 0.002 },
      { name: "吹风机", lph: 2, hours: 0.002 },
    ],
    shift: [],
    trans: [{ fid: "TRA-8T-001", ton: 0.0004, km: 30, label: "灌缝胶进场" }],
  },
  {
    key: "B",
    name: "开槽灌缝",
    criteria: "缝宽 ≥ 3 mm",
    life: 4,
    cost: 18,
    materials: [{ fid: "MAT-SEAL-001", qty: 1.0, unit: "kg" }],
    fuel: [
      { name: "开槽机", lph: 3, hours: 0.003 },
      { name: "灌缝机", lph: 6, hours: 0.002 },
      { name: "吹风机", lph: 2, hours: 0.003 },
    ],
    shift: [],
    trans: [{ fid: "TRA-8T-001", ton: 0.001, km: 30, label: "灌缝胶进场" }],
  },
  {
    key: "C",
    name: "局部挖补",
    criteria: "缝宽大、伴随网裂",
    life: 6,
    cost: 120,
    materials: [{ fid: "MAT-MIX-001", qty: 0.0864, unit: "t" }],
    fuel: [
      { name: "切割机", lph: 2.5, hours: 0.05 },
      { name: "风镐", lph: 2, hours: 0.1 },
    ],
    shift: [{ fid: "MAC-RLR-001", n: 0.01 }],
    trans: [
      { fid: "TRA-8T-001", ton: 0.0864, km: 30, label: "混合料进场" },
      { fid: "TRA-8T-001", ton: 0.0864, km: 20, label: "旧料外运" },
    ],
  },
  {
    key: "D",
    name: "冷补（应急）",
    criteria: "任意缝宽，应急通行",
    life: 2,
    cost: 25,
    materials: [{ fid: "MAT-COLD-001", qty: 2.0, unit: "kg" }],
    fuel: [{ name: "人工+小型工具", lph: 1, hours: 0.004 }],
    shift: [{ fid: "MAC-DMP-001", n: 0.001 }],
    trans: [{ fid: "TRA-8T-001", ton: 0.002, km: 30, label: "冷补料进场" }],
  },
]

export const SCHEME_MAP: Record<string, CarbonScheme> = Object.fromEntries(
  CARBON_SCHEMES.map((s) => [s.key, s]),
)

/* ── 计算内核 ─────────────────────────────────────────────
 * 纯函数，无随机（随机只出现在 monteCarlo 且用固定种子）。
 * 为什么不直接用 Math.random：同一问题问两次必须给同一个区间，
 * 否则「输出稳定」这条就破了。种子固定后结果可复现、可进测试用例。
 */

/** mulberry32：小、快、够用的可播种 PRNG */
function mulberry32(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** 三角分布抽样 */
function tri(rng: () => number, lo: number, mode: number, hi: number): number {
  if (hi <= lo) return mode
  const u = rng()
  const c = (mode - lo) / (hi - lo)
  if (u < c) return lo + Math.sqrt(u * (hi - lo) * (mode - lo))
  return hi - Math.sqrt((1 - u) * (hi - lo) * (hi - mode))
}

export interface Breakdown {
  total: number
  rows: { name: string; detail: string; e: number }[]
}

export interface SchemeResult {
  key: string
  name: string
  criteria: string
  life: number
  cost: number
  /** 长度（延米） */
  lengthM: number
  mat: number
  tra: number
  mac: number
  total: number
  /** kgCO₂e/(m·a) */
  intensity: number
  /** 元/(m·a) */
  annualCost: number
  detail: { mat: Breakdown["rows"]; tra: Breakdown["rows"]; mac: Breakdown["rows"] }
}

/** 材料生产段 */
export function materialOf(s: CarbonScheme, lengthM = 1): Breakdown {
  const rows: Breakdown["rows"] = []
  let total = 0
  for (const m of s.materials) {
    const f = CARBON_FACTOR_MAP[m.fid]
    if (!f) throw new Error(`未知因子 ${m.fid}`)
    const qty = m.qty * lengthM
    // 统一口径：qty 为 kg 时因子 kgCO₂e/t 要 /1000
    const e = m.unit === "kg" ? (qty / 1000) * f.value : qty * f.value
    total += e
    rows.push({
      name: f.name,
      detail: `${qty} ${m.unit} × ${f.value} ${f.unit}${m.unit === "kg" ? " ÷ 1000" : ""} = ${e.toFixed(4)} kg`,
      e,
    })
  }
  return { total, rows }
}

/** 材料运输段 */
export function transportOf(s: CarbonScheme, lengthM = 1): Breakdown {
  const rows: Breakdown["rows"] = []
  let total = 0
  for (const t of s.trans) {
    const f = CARBON_FACTOR_MAP[t.fid]
    if (!f) throw new Error(`未知因子 ${t.fid}`)
    const ton = t.ton * lengthM
    const e = ton * t.km * f.value
    total += e
    rows.push({
      name: t.label || f.name,
      detail: `${ton} t × ${t.km} km × ${f.value} ${f.unit} = ${e.toFixed(4)} kg`,
      e,
    })
  }
  return { total, rows }
}

/** 机械作业段（油耗法 + 台班法） */
export function machineOf(s: CarbonScheme, lengthM = 1): Breakdown {
  const rows: Breakdown["rows"] = []
  let total = 0
  const diesel = CARBON_FACTOR_MAP["ENE-DSL-001"].value
  for (const m of s.fuel) {
    const hours = m.hours * lengthM
    const e = m.lph * hours * diesel
    total += e
    rows.push({
      name: m.name,
      detail: `油耗法：${m.lph} L/h × ${hours} h × ${diesel} kgCO₂e/L = ${e.toFixed(4)} kg`,
      e,
    })
  }
  for (const m of s.shift) {
    const f = CARBON_FACTOR_MAP[m.fid]
    if (!f) throw new Error(`未知因子 ${m.fid}`)
    const n = m.n * lengthM
    const e = n * f.value
    total += e
    rows.push({
      name: f.name,
      detail: `台班法：${n} 台班 × ${f.value} kgCO₂e/台班 = ${e.toFixed(4)} kg`,
      e,
    })
  }
  return { total, rows }
}

/** 一个方案的完整核算 */
export function computeScheme(s: CarbonScheme, lengthM = 1): SchemeResult {
  const mat = materialOf(s, lengthM)
  const tra = transportOf(s, lengthM)
  const mac = machineOf(s, lengthM)
  const total = mat.total + tra.total + mac.total
  const life = s.life > 0 ? s.life : 1
  return {
    key: s.key,
    name: s.name,
    criteria: s.criteria,
    life: s.life,
    cost: s.cost,
    lengthM,
    mat: mat.total,
    tra: tra.total,
    mac: mac.total,
    total,
    // 碳强度按「每延米每年」：总量 ÷ 长度 ÷ 寿命
    intensity: lengthM > 0 ? total / lengthM / life : Number.POSITIVE_INFINITY,
    annualCost: lengthM > 0 ? (s.cost * lengthM) / lengthM / life : Number.POSITIVE_INFINITY,
    detail: { mat: mat.rows, tra: tra.rows, mac: mac.rows },
  }
}

/** 非支配筛选：三目标（碳强度、年均造价）全取最小化，寿命取负 */
export function paretoOf(results: SchemeResult[]): { key: string; dominated: boolean }[] {
  return results.map((a) => {
    let dominated = false
    for (const b of results) {
      if (b === a) continue
      const betterOrEqual = b.intensity <= a.intensity && b.annualCost <= a.annualCost && b.life >= a.life
      const strictlyBetter = b.intensity < a.intensity || b.annualCost < a.annualCost || b.life > a.life
      if (betterOrEqual && strictlyBetter) {
        dominated = true
        break
      }
    }
    return { key: a.key, dominated }
  })
}

export interface Band {
  p5: number
  p50: number
  p95: number
  /** 相对离散 = 区间半宽 / 中位数 */
  spread: number
}

/**
 * 蒙特卡洛：把参数不确定性传到碳强度。
 *
 * 固定种子 → 同输入同输出。抽样口径照搬工作台：
 * 材料因子与用量、运输因子与运距、柴油因子、台班因子、寿命，全部三角分布。
 */
export function monteCarlo(s: CarbonScheme, lengthM = 1, n = 1000, seed = 20261214): Band {
  const rng = mulberry32(seed + s.key.charCodeAt(0))
  const out: number[] = []
  for (let i = 0; i < n; i++) {
    let mSum = 0
    for (const m of s.materials) {
      const f = CARBON_FACTOR_MAP[m.fid]
      const ef = tri(rng, f.value * (1 - f.unc), f.value, f.value * (1 + f.unc * 1.3))
      const qty = tri(rng, m.qty * 0.8, m.qty, m.qty * 1.2) * lengthM
      mSum += m.unit === "kg" ? (qty / 1000) * ef : qty * ef
    }
    let tSum = 0
    for (const t of s.trans) {
      const f = CARBON_FACTOR_MAP[t.fid]
      const ef = tri(rng, f.value * 0.85, f.value, f.value * 1.2)
      const km = tri(rng, t.km * 0.6, t.km, t.km * 1.5)
      tSum += t.ton * lengthM * km * ef
    }
    let cSum = 0
    for (const m of s.fuel) {
      const d = tri(rng, 2.5, 2.6424, 2.75)
      cSum += m.lph * m.hours * lengthM * d
    }
    for (const m of s.shift) {
      const f = CARBON_FACTOR_MAP[m.fid]
      cSum += m.n * lengthM * tri(rng, f.value * 0.8, f.value, f.value * 1.25)
    }
    const life = tri(rng, s.life * 0.75, s.life, s.life * 1.25)
    out.push((mSum + tSum + cSum) / lengthM / life)
  }
  out.sort((a, b) => a - b)
  const p5 = percentile(out, 0.05)
  const p50 = percentile(out, 0.5)
  const p95 = percentile(out, 0.95)
  return { p5, p50, p95, spread: p50 > 0 ? (p95 - p5) / 2 / p50 : 0 }
}

export function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0
  const idx = (sorted.length - 1) * p
  const lo = Math.floor(idx)
  const hi = Math.ceil(idx)
  if (lo === hi) return sorted[lo]
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo)
}

/**
 * 回答里必须一起出现的三句模型声明。
 *
 * ⚠ 工作台原文写的是「按 T/CHTS 10219-2025 第 3.3.2 条」，但那个**条款号我没有核对原文**。
 * 数值估不准是常态，条款号写错是造假——本项目此前就栽在编造标准号上。
 * 所以这里只保留「无法核实的部分」，去掉具体条款号，并在末尾声明待核对。
 */
export const MODEL_DECLARATIONS = [
  "核算方法为排放因子法，边界为「材料生产 + 运输 + 施工」三段，不含使用期与拆除回收。",
  "按 T/CHTS 10219-2025 关于不计入项的规定，人员生活与施工机械生产、折旧不计入（具体条款号待核对原文）。",
  "再生材料采用 Cut-off 分配（环境负担归于上一生命周期），故再生料因子显著低于原生材料。",
]

/** 引用到的标准（必须在 data/standards.ts 白名单里登记） */
export const CARBON_REF_CODES = ["GB/T 51366", "T/CHTS 10219"]
