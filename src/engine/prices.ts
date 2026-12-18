/**
 * 低碳决策使用的材料单价口径（江门）。
 *
 * 为什么要有这张表，而不是把价格散在 factors.ts 的 cost 字段里：
 *   1. 决策页给用户看的是「这套方案要多少钱」，钱必须能说清是哪一年的哪份价；
 *      散在因子表里的裸数字，三个月后没人记得来源。
 *   2. 造价专业上，含税/除税、堆方/压实方、出厂/到场，差价能有 15%~30%。
 *      口径不写清楚，数字再准也是错的。
 *   3. 更换价格只需改这一处，`factors.ts` 与决策页同步生效。
 *
 * 数据来源与 server/src/kb/data/prices.ts 同源（AI 问答侧只读副本），
 * 两边必须保持数值一致，改价时同时改。
 *
 * 维护：每季度核对一次，改 `period` 与 `value`。
 */

export interface PriceBasis {
  key: string
  name: string
  /** 因子表里的计量单位 */
  unit: string
  /** 已换算到因子表单位的单价 */
  value: number
  /** 原始报价与换算过程，写清楚才经得起问 */
  basis: string
  source: string
  period: string
  /** 是否江门本地口径 */
  local: boolean
}

export const PRICE_REGION = "江门市"
export const PRICE_PERIOD = "2025-Q4"

export const JM_PRICES: Record<string, PriceBasis> = {
  bitumen: {
    key: "bitumen",
    name: "道路石油沥青 70#-A",
    unit: "元/t",
    value: 2900,
    basis: "广东市场 2850–2900 元/t（含税），取上限。江门无本地炼厂，到场价与省口径同",
    source: "广东沥青市场价 2025-12",
    period: "2025-12",
    local: false,
  },
  aggregate: {
    key: "aggregate",
    name: "碎石 5–40mm",
    unit: "元/t",
    value: 148,
    basis: "江门台山 196.67 元/m³（除税、堆方）÷ 1.5 t/m³ × 1.13（增值税）= 148 元/t（含税）",
    source: "江门台山市砂石信息价 2025-09",
    period: "2025-09",
    local: true,
  },
  cement: {
    key: "cement",
    name: "普通硅酸盐水泥 P.O42.5 袋装",
    unit: "元/t",
    value: 335,
    basis: "江门 335 元/t（含税、袋装）。散装 285–332 元/t，用袋装价偏保守",
    source: "江门市 2025 年 12 月下半月水泥市场参考价",
    period: "2025-12",
    local: true,
  },
  asphaltMix: {
    key: "asphaltMix",
    name: "改性沥青混合料 AC-13C",
    unit: "元/t",
    value: 480,
    basis: "江门市市区公路局养护中心采购公告限价 ≤480 元/t（含税含运），取上限。实际成交常见下浮 0~15%",
    source: "S270 线路面改造沥青混合料采购公告 2025-09",
    period: "2025-09",
    local: true,
  },
  sealant: {
    key: "sealant",
    name: "路面密封胶（热熔型）",
    unit: "元/t",
    value: 4100,
    basis: "广东市场 2700–5500 元/t，取中值 4100。品牌与改性程度差异大，正式报价必须询价",
    source: "广东灌缝胶市场价 2025-11",
    period: "2025-11",
    local: false,
  },
}

/** 决策页展示用的紧凑摘要：口径 + 主材单价，避免一屏堆六条标签 */
export function priceChips(): { name: string; value: string; source: string }[] {
  const labels: [string, string][] = [
    ["asphaltMix", "混合料"],
    ["bitumen", "沥青"],
    ["cement", "水泥"],
    ["aggregate", "碎石"],
  ]
  const main = labels.map(([k, label]) => `${label} ${JM_PRICES[k].value}`).join(" / ")
  return [
    { name: "价格口径", value: `${PRICE_REGION} · ${PRICE_PERIOD}`, source: "prices.ts" },
    { name: "主材单价", value: `${main}（元/t）`, source: "含税到场" },
  ]
}
