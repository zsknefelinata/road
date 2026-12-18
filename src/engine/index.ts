/**
 * LCA 引擎入口与决策页适配层
 *
 * engine.ts 为矩阵化生命周期评价内核（Brightway 25 范式轻量复现）：
 *   x = (I - A)^-1 · f   规模向量
 *   g = B · x            清单向量
 *   score = w · g        特征化得分
 * 本层把 engine 的 OptionResult 映射成页面既有的 SchemeItem / CarbonBreakdown，
 * 使决策页在「不改 UI 结构、不改视觉风格」的前提下改用真实引擎重算。
 */
import { createRoadLCA } from './engine'
import type { Interval, OptionResult } from './engine'
import { FACTOR_VERSION } from './factors'
import type { DecisionData, SchemeItem } from '@/types'

export type { Interval, OptionResult, LcaResult } from './engine'
export { FACTOR_VERSION } from './factors'

const engine = createRoadLCA()

/** 页面方案 type → 病害 + 工艺的映射（对应 mock 里的三条候选方案） */
const SCHEME_RECIPE: Record<string, { distress: string; option: string }> = {
  S1: { distress: 'pothole', option: 'hot-patch' },      // 传统热补
  S2: { distress: 'pothole', option: 'hot-recycle' },    // 厂拌热再生（低碳推荐）
  S3: { distress: 'pothole', option: 'cold-patch' }      // 冷补料
}

const byRecipe = (scheme: SchemeItem) =>
  SCHEME_RECIPE[scheme.id] || { distress: 'pothole', option: 'hot-patch' }

/**
 * 工程量缩放：引擎 optionResult 给出「每 1 ㎡ 病害」的碳强度，
 * 乘任务实际病害规模 area 得到本任务周期碳排。
 * 原实现按 mock 基准面积 128.6 ㎡ 折算，接入真实后端后面积只有个位数平方米，
 * 折算系数被压到 0.03，取整后全部显示 0，推荐理由还会算出 NaN%。
 */
const scaleFactor = (data: DecisionData) => {
  const area = data.params.area
  return area > 0 ? area : 1
}

/**
 * 把引擎的分阶段结果归入页面既有的四项碳排构成。
 * 引擎给的是「每 1 ㎡」强度，必须乘同一个 scale 才是本任务的分阶段碳排，
 * 否则分项加起来对不上「周期累计碳排」（原来在 mock 的 128.6 ㎡ 上 scale=1，掩盖了这个问题）。
 */
const toBreakdown = (r: OptionResult, scale = 1) => {
  const st = r.byStage || {}
  const material = Number(st['材料'] || 0)
  const transport = Number(st['运输'] || 0)
  const construction = Number(st['施工'] || 0)
  const endlife = Number(st['废弃'] || 0)
  const use = Number(st['使用'] || 0)
  // 面积常在个位数，取整会把碳排放压成 0，这里保留 1 位小数
  const r1 = (value: number) => Math.round(value * scale * 10) / 10
  return {
    material: r1(material),
    transport: r1(transport),
    machinery: r1(construction),
    other: r1(endlife + use + (r.escalation?.carbon || 0))
  }
}

export interface SchemeLcaResult {
  result: OptionResult
  interval: Interval & { unit: string }
  total: number
  breakdown: ReturnType<typeof toBreakdown>
}

/** 单方案的引擎完整结果 */
export const evaluateScheme = (scheme: SchemeItem, scale = 1): SchemeLcaResult => {
  const { distress, option } = byRecipe(scheme)
  const raw = engine.optionResult(distress, option)
  const total = Math.round(raw.carbonPerUnit * scale)
  return {
    result: raw,
    interval: engine.optionInterval(distress, option, 1200),
    total,
    breakdown: toBreakdown(raw, scale)
  }
}

/**
 * 用引擎重算整张决策表：替换硬编码系数，返回新的数据对象（不改原对象）。
 * 服务期来自引擎工艺定义（life_years），成本 = 单位成本 × 工程量缩放 + 附加成本。
 */
export const recalcWithEngine = (data: DecisionData): DecisionData => {
  const scale = scaleFactor(data)
  const schemes = data.schemes.map((scheme) => {
    const { distress, option } = byRecipe(scheme)
    const r = engine.optionResult(distress, option)
    const total = Math.round(r.carbonPerUnit * scale)
    return {
      ...scheme,
      totalCo2e: total,
      carbon: toBreakdown(r, scale),
      // 服务期来自引擎工艺定义；成本保留工艺库既有报价（LCA 内核只负责环境侧）
      serviceYears: r.lifeYears,
      note: r.note
    }
  })
  return { ...data, schemes }
}

/** 主贡献归属：回答「这个数字该找谁核对」 */
export const attributionOf = (scheme: SchemeItem) => {
  const { distress, option } = byRecipe(scheme)
  const opt = engine.findOption(distress, option)
  return engine.attribution(opt.demand).slice(0, 8)
}

/** 推荐方案：优先看年均碳强度（碳排/服务期），兼顾成本 */
export const recommendByEngine = (data: DecisionData): SchemeItem | null => {
  if (!data.schemes.length) return null
  return [...data.schemes].sort((a, b) => {
    const ia = a.totalCo2e / Math.max(a.serviceYears, 1)
    const ib = b.totalCo2e / Math.max(b.serviceYears, 1)
    return ia - ib
  })[0]
}

/** 引擎元信息：写进界面脚注，保证「因子可查、版本可溯」 */
export const engineMeta = {
  version: FACTOR_VERSION,
  method: 'Leontief 逆矩阵 + GWP100 特征化',
  samples: 1200,
  seed: 20261210
}
