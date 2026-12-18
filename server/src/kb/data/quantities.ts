/**
 * 工程量映射表（几何量 → 材料用量）。
 *
 * ⚠️ 数据状态：结构来自《项目报告》表 6-2，数值为报告标注的「待核对」区间。
 * `verified: false` 表示尚未按现行定额原文核对，AI 回答引用时必须同时给出
 * 「以现行定额为准」的提示——宁可说清楚不确定，也不给一个看起来精确的假数。
 *
 * 核对流程：拿到当地养护定额后，逐条替换 unitMin/unitMax 与 basis，把 verified 改 true。
 */

export interface QuantityRule {
  id: string
  /** 适用病害 */
  distress: string
  /** 判据（缝宽、面积等） */
  criteria: string
  /** 几何量口径：延米 / 面积 / 面积乘深度 */
  geometry: "延米" | "面积" | "面积×深度"
  /** 推荐工艺 */
  process: string
  /** 单位用量下限 */
  unitMin: number
  /** 单位用量上限 */
  unitMax: number
  /** 单位用量的单位，如 kg/m、kg/(m²·cm)、t/m³ */
  unit: string
  /** 定额条目号（待填） */
  basis: string
  verified: boolean
  note?: string
}

export const QUANTITY_RULES: QuantityRule[] = [
  {
    id: "Q-001",
    distress: "纵向裂缝、横向裂缝（细缝）",
    criteria: "缝宽小于 3 毫米",
    geometry: "延米",
    process: "灌缝（不开槽）",
    unitMin: 0.3,
    unitMax: 0.5,
    unit: "kg/m",
    basis: "待按现行养护定额核对",
    verified: false,
    note: "细缝优先灌缝，属预防性养护，单位成本最低",
  },
  {
    id: "Q-002",
    distress: "横向裂缝（宽缝）",
    criteria: "缝宽不小于 3 毫米",
    geometry: "延米",
    process: "开槽灌缝",
    unitMin: 0.8,
    unitMax: 1.2,
    unit: "kg/m",
    basis: "待按现行养护定额核对",
    verified: false,
    note: "开槽后灌缝胶用量明显增加，但耐久性更好",
  },
  {
    id: "Q-003",
    distress: "龟裂",
    criteria: "面积小于 2 平方米的局部龟裂",
    geometry: "面积",
    process: "局部封层或挖补",
    unitMin: 25,
    unitMax: 30,
    unit: "kg/(m²·cm)",
    basis: "待按现行养护定额核对",
    verified: false,
    note: "单位用量随处治厚度变化，需乘实际厚度（厘米）",
  },
  {
    id: "Q-004",
    distress: "坑槽",
    criteria: "任意面积",
    geometry: "面积×深度",
    process: "挖补（切边、清理、摊铺、压实）",
    unitMin: 2.35,
    unitMax: 2.45,
    unit: "t/m³",
    basis: "待按现行定额核对",
    verified: false,
    note: "按混合料毛体积密度折算，实际密度以配合比报告为准",
  },
]

/** 沥青混合料毛体积密度区间（t/m³），用于面积×厚度 → 吨位的换算 */
export const MIX_DENSITY = { min: 2.35, max: 2.45, unit: "t/m³", source: "项目报告表 6-2（待按配合比报告核对）" }

/** 供数字闸门使用：工程量表里的数值都算「允许出现的数字」 */
export function quantityNumbers(): number[] {
  const out: number[] = []
  for (const r of QUANTITY_RULES) out.push(r.unitMin, r.unitMax)
  out.push(MIX_DENSITY.min, MIX_DENSITY.max)
  return out
}

export function quantityRuleOf(id: string): QuantityRule | undefined {
  return QUANTITY_RULES.find((r) => r.id === id)
}
