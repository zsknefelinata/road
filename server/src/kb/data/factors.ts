/**
 * 排放因子库（AI 侧只读副本）。
 *
 * 唯一来源：`server/src/data.ts` 的 `emissions`（系统设置 → 排放因子库）。
 * 这里不新增、不“优化”任何数值——AI 回答里出现的碳数字必须能回到这张表的某一行，
 * 否则报告里「碳排可溯源率 100%」就是空话。
 *
 * 要加因子：先在 data.ts 的 emissions 里加（带 source / year / version），再同步到这里。
 */

export interface FactorEntry {
  id: string
  name: string
  value: number
  unit: string
  source: string
  year: number
  version: string
  /**
   * 取值等级。写清楚是为了防止把「算出来的」说成「标准规定的」：
   *   standard = 标准原文某附录/表里直接写着（可翻书对照）
   *   derived  = 由标准里的参数按公式算出（可用计算器复算）
   * 两者都会被引用，但回答里不能把 derived 说成「标准规定值」。
   */
  evidence: "standard" | "derived"
  /** 可用于回答的量级提示（只写区间量级，不写精确值） */
  hint?: string
}

export const FACTOR_VERSION = "2026.1"

export const FACTORS: FactorEntry[] = [
  {
    id: "EF-001",
    name: "沥青混合料（AC-13 派生）",
    value: 0.03807,
    unit: "t CO2e/t",
    source: "派生：GB/T 51366-2019 附录D（沥青5.5%/矿粉2.5%/集料92%）+ 拌合台班 17325.88 kg/台班 ÷ 960 t/台班",
    year: 2019,
    version: "2026.1",
    evidence: "derived",
    hint: "每吨混合料约 38 公斤二氧化碳当量（生产阶段，含拌合）",
  },
  {
    id: "EF-002",
    name: "普通硅酸盐水泥",
    value: 0.735,
    unit: "t CO2e/t",
    source: "GB/T 51366-2019 附录D 表D.0.1（市场平均 735 kgCO2e/t）",
    year: 2019,
    version: "2026.1",
    evidence: "standard",
    hint: "水泥排放强度约为沥青混合料的二十倍量级",
  },
  {
    id: "EF-003",
    name: "柴油（施工机械）",
    value: 3.1451,
    unit: "t CO2e/t",
    source: "GB/T 51366-2019 附录A（43.33 GJ/t × 20.2 tC/TJ × 98% × 44/12）",
    year: 2019,
    version: "2026.1",
    evidence: "derived",
    hint: "一吨柴油燃烧约 3.1 吨二氧化碳，密度 0.84 则每升约 2.64 公斤",
  },
  {
    id: "EF-004",
    name: "公路货运（吨公里）",
    value: 0.179,
    unit: "kg CO2e/t·km",
    source: "GB/T 51366-2019 附录E 表E.0.1（中型柴油货车 载重8t）",
    year: 2019,
    version: "2026.1",
    evidence: "standard",
    hint: "8 吨货车运 1 吨材料 10 公里约 1.8 公斤二氧化碳当量",
  },
  {
    id: "EF-005",
    name: "电网电力（施工）",
    value: 0.5306,
    unit: "t CO2e/MWh",
    source: "生态环境部、国家统计局《2023年电力二氧化碳排放因子》表1 全国电力平均 0.5306 kgCO2/kWh",
    year: 2023,
    version: "2023.1",
    evidence: "standard",
    hint: "一度电约半公斤二氧化碳，按全国平均电网计",
  },
]

const BY_ID = new Map(FACTORS.map((f) => [f.id, f]))

export function factorOf(id: string): FactorEntry | undefined {
  return BY_ID.get(id)
}

/** 供数字闸门使用：所有因子数值都视为「允许出现的数字」 */
export function factorNumbers(): number[] {
  return FACTORS.flatMap((f) => [f.value, Number(f.value.toFixed(2))])
}

/** 生成回答尾部的一句出处说明 */
export function factorCitation(): string {
  const ids = FACTORS.map((f) => f.id).join("/")
  return `排放因子取自系统因子库 ${FACTOR_VERSION}（${ids}）`
}
