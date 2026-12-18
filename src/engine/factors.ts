/**
 * 路面养护 LCA 因子库（engine.ts 的数据层）
 *
 * 与项目「系统设置 → 排放因子库」保持同源，数值与出处可逐条回查（2026-12-14 校核后）：
 *   EF-001 沥青混合料 0.03807 tCO2e/t  派生（GB/T 51366 附录D + 论文表2 拌合台班）
 *   EF-002 水泥        0.735   tCO2e/t  GB/T 51366-2019 附录D 表D.0.1
 *   EF-003 柴油        3.1451  tCO2e/t  GB/T 51366-2019 附录A（含碳量法）
 *   EF-004 公路货运    0.179 kgCO2e/t·km GB/T 51366-2019 附录E 表E.0.1（8t 柴油货车）
 *   EF-005 电网电力    0.5306 tCO2e/MWh 生态环境部《2023年电力二氧化碳排放因子》表1
 *
 * ⚠️ 本文件仍有三处未对齐，**不要当成已核实数据用**（详见 文档/AI模块完整改动报告_v1.0.md §4）：
 *   1. bitumen 石油沥青 310：来源原标「IPCC 2024 默认值」，IPCC 无此条目；论文表1 的 SBS 改性
 *      沥青为 295.91。基础沥青与改性沥青不是同一物质，未定口径前不擅自改。
 *   2. aggregate 集料 6.2：与论文表 1 的碎石 3.87、GB/T 51366 附录D 的约 2.425 三个值并存，
 *      差值来自是否含开采破碎，需定边界。
 *   3. filler 矿粉 88：比论文表 1 的 7.36 高 12 倍，88 更像磨细矿渣粉。物质口径未明，不改。
 *   另外 diesel 那一条把 CO2 2680 与 CH4 0.9、N2O 0.32 分列，其中 CH4 量级明显偏大
 *   （柴油固定燃烧 CH4 通常不到 0.01 kg/t），属气体拆分错误，需连同排放源类型一起重做。
 *
 * 过程排放按「生产 1 单位过程」的直接排放计（kg 基本流 / unit），
 * 上游消耗通过 inputs 进入技术圈矩阵 A，由 (I-A)^-1 展开为完全排放。
 * gsd 为对数正态几何标准差，用于蒙特卡洛联合抽样；配比 A 视为确定量。
 */

export type Stage = 'material' | 'transport' | 'construction' | 'use' | 'endoflife'

export interface BioFlow {
  name: string
  gwp100: number
  source: string
}

export interface EmissionDef {
  flow: string
  stage?: Stage
  amount: number
  uncertainty?: { dist: 'lognormal'; gsd: number }
}

import { JM_PRICES } from './prices'

export interface ProcessDef {
  name: string
  inputs?: Record<string, number>
  emissions?: EmissionDef[]
  cost?: number
  unit: string
  source: string
}

export interface OptionDef {
  id: string
  name: string
  demand: Record<string, number>
  extra_cost?: number
  life_years: number
  note: string
  escalation?: { to: string; option: string; area_per_unit: number }
}

export interface DistressDef {
  name: string
  unit: string
  options: OptionDef[]
}

export interface RoadModel {
  name: string
  laneKm: number
  laneWidth: number
  structure: string
}

/** 基本流与 GWP100 特征化因子（IPCC AR6） */
export const BIOSPHERE: Record<string, BioFlow> = {
  co2: { name: '二氧化碳', gwp100: 1, source: 'IPCC AR6 GWP100' },
  ch4: { name: '甲烷', gwp100: 27.9, source: 'IPCC AR6 GWP100' },
  n2o: { name: '氧化亚氮', gwp100: 273, source: 'IPCC AR6 GWP100' }
}

/** 阶段标签（用于把 byStage 的英文 key 转成中文展示） */
export const STAGE_LABEL: Record<Stage, string> = {
  material: '材料',
  transport: '运输',
  construction: '施工',
  use: '使用',
  endoflife: '废弃'
}

/**
 * 技术圈过程。inputs 为该过程生产 1 单位所需的上游过程量；
 * emissions 为直接排放；cost 为元/单位，主材单价取自 `prices.ts`（江门口径，含税到场）。
 */
export const PROCESSES: Record<string, ProcessDef> = {
  bitumen: {
    name: '石油沥青',
    unit: 't',
    source: '⚠️ 待核：原标「IPCC 2024 默认值」，IPCC 无此条目',
    emissions: [{ flow: 'co2', amount: 310, stage: 'material', uncertainty: { dist: 'lognormal', gsd: 1.22 } }],
    cost: JM_PRICES.bitumen.value
  },
  aggregate: {
    name: '集料',
    unit: 't',
    source: '省级清单指南 2021',
    emissions: [{ flow: 'co2', amount: 6.2, stage: 'material', uncertainty: { dist: 'lognormal', gsd: 1.18 } }],
    cost: JM_PRICES.aggregate.value
  },
  filler: {
    name: '矿粉填料',
    unit: 't',
    source: '中国建材碳排放因子库 2023',
    emissions: [{ flow: 'co2', amount: 88, stage: 'material', uncertainty: { dist: 'lognormal', gsd: 1.2 } }],
    cost: 260
  },
  cement: {
    name: '普通硅酸盐水泥',
    unit: 't',
    source: 'GB/T 51366-2019 附录D 表D.0.1（市场平均 735 kgCO2e/t）',
    emissions: [{ flow: 'co2', amount: 735, stage: 'material', uncertainty: { dist: 'lognormal', gsd: 1.18 } }],
    cost: JM_PRICES.cement.value
  },
  lime: {
    name: '石灰',
    unit: 't',
    source: '中国建材碳排放因子库 2023',
    emissions: [{ flow: 'co2', amount: 620, stage: 'material' }],
    cost: 410
  },
  polymer: {
    name: '聚合物改性剂',
    unit: 't',
    source: '中国建材碳排放因子库 2023',
    emissions: [{ flow: 'co2', amount: 2100, stage: 'material', uncertainty: { dist: 'lognormal', gsd: 1.28 } }],
    cost: 12000
  },
  sealant: {
    name: '路面密封胶',
    unit: 't',
    source: '中国建材碳排放因子库 2023',
    inputs: { bitumen: 0.55, polymer: 0.12, filler: 0.2 },
    emissions: [{ flow: 'co2', amount: 96, stage: 'material', uncertainty: { dist: 'lognormal', gsd: 1.24 } }],
    cost: JM_PRICES.sealant.value
  },
  asphaltMix: {
    name: '沥青混合料（含拌合）',
    unit: 't',
    source: '⚠️ 待核：原标「IPCC 2024 默认值 EF-001」，EF-001 已改为派生口径 0.03807',
    inputs: { bitumen: 0.052, aggregate: 0.918, filler: 0.03, diesel: 0.014, electricity: 0.006 },
    emissions: [{ flow: 'co2', amount: 12, stage: 'material', uncertainty: { dist: 'lognormal', gsd: 1.15 } }],
    cost: JM_PRICES.asphaltMix.value
  },
  emulsion: {
    name: '乳化沥青',
    unit: 't',
    source: '⚠️ 待核：原标「IPCC 2024 默认值」，IPCC 无此条目',
    inputs: { bitumen: 0.6, electricity: 0.018, lime: 0.01 },
    emissions: [{ flow: 'co2', amount: 42, stage: 'material', uncertainty: { dist: 'lognormal', gsd: 1.2 } }],
    cost: 2600
  },
  diesel: {
    name: '柴油（施工机械）',
    unit: 't',
    source: '生态环境部核算指南 2022 · EF-003',
    emissions: [
      { flow: 'co2', amount: 2680, stage: 'construction', uncertainty: { dist: 'lognormal', gsd: 1.25 } },
      { flow: 'ch4', amount: 0.9, stage: 'construction', uncertainty: { dist: 'lognormal', gsd: 1.4 } },
      { flow: 'n2o', amount: 0.32, stage: 'construction', uncertainty: { dist: 'lognormal', gsd: 1.4 } }
    ],
    cost: 7800
  },
  electricity: {
    name: '电网电力（施工）',
    unit: 'MWh',
    source: '生态环境部《2023年电力二氧化碳排放因子》表1（全国 0.5306 kgCO2/kWh）',
    emissions: [{ flow: 'co2', amount: 530.6, stage: 'construction', uncertainty: { dist: 'lognormal', gsd: 1.12 } }],
    cost: 780
  },
  haul: {
    name: '公路货运',
    unit: 't·km',
    source: 'GB/T 51366-2019 附录E 表E.0.1（中型柴油货车 8t）',
    emissions: [{ flow: 'co2', amount: 0.179, stage: 'transport', uncertainty: { dist: 'lognormal', gsd: 1.35 } }],
    cost: 0.62
  },
  water: {
    name: '施工用水',
    unit: 't',
    source: '省级清单指南 2021',
    emissions: [{ flow: 'co2', amount: 0.34, stage: 'construction' }],
    cost: 4.2
  },
  steel: {
    name: '钢材（井盖/构件）',
    unit: 't',
    source: '中国建材碳排放因子库 2023',
    emissions: [{ flow: 'co2', amount: 1850, stage: 'material', uncertainty: { dist: 'lognormal', gsd: 1.16 } }],
    cost: 4800
  },
  additive: {
    name: '外加剂',
    unit: 't',
    source: '中国建材碳排放因子库 2023',
    emissions: [{ flow: 'co2', amount: 1250, stage: 'material', uncertainty: { dist: 'lognormal', gsd: 1.3 } }],
    cost: 9200
  },
  wear: {
    name: '机械磨损件',
    unit: '套',
    source: '省级清单指南 2021',
    emissions: [{ flow: 'co2', amount: 46, stage: 'construction' }],
    cost: 320
  },
  disposal: {
    name: '旧料运输与处置',
    unit: 't',
    source: 'DB34/T 4990-2025',
    emissions: [{ flow: 'co2', amount: 18.5, stage: 'endoflife', uncertainty: { dist: 'lognormal', gsd: 1.3 } }],
    cost: 68
  }
}

/**
 * 病害 → 处治工艺。demand 为「每 1 单位病害」的过程需求量，
 * 数量级按 1㎡ 面积 / 1m 裂缝的工程经验取值，可按任务实测工程量替换。
 */
export const DISTRESSES: Record<string, DistressDef> = {
  pothole: {
    name: '坑槽',
    unit: '㎡',
    options: [
      {
        id: 'hot-patch',
        name: '传统热补',
        demand: { asphaltMix: 0.048, diesel: 0.0035, haul: 1.8, disposal: 0.048 },
        extra_cost: 0,
        life_years: 3,
        note: '工艺成熟，但开凿与加热能耗高、复修周期短'
      },
      {
        id: 'cold-patch',
        name: '冷补料修补',
        demand: { asphaltMix: 0.042, additive: 0.0012, haul: 1.2, wear: 0.01 },
        extra_cost: 120,
        life_years: 2,
        note: '无需加热，施工快，但耐久性差、需频繁复修'
      },
      {
        id: 'hot-recycle',
        name: '厂拌热再生',
        demand: { asphaltMix: 0.026, emulsion: 0.008, diesel: 0.0022, haul: 2.4, wear: 0.02 },
        extra_cost: 380,
        life_years: 5,
        note: '旧料再生利用，材料与弃置排放显著降低'
      }
    ]
  },
  alligator: {
    name: '龟裂',
    unit: '㎡',
    options: [
      {
        id: 'micro-surfacing',
        name: '微表处',
        demand: { emulsion: 0.013, aggregate: 0.011, filler: 0.002, water: 0.6, haul: 0.9 },
        extra_cost: 0,
        life_years: 4,
        note: '封水耐磨、施工快，适合轻中度龟裂'
      },
      {
        id: 'thin-overlay',
        name: '薄层罩面',
        demand: { asphaltMix: 0.032, emulsion: 0.004, diesel: 0.0018, haul: 1.4 },
        extra_cost: 260,
        life_years: 5,
        note: '结构补强效果好，但材料用量较高',
        escalation: { to: 'transverse', option: 'crack-seal', area_per_unit: 0.4 }
      }
    ]
  },
  transverse: {
    name: '横向裂缝',
    unit: 'm',
    options: [
      {
        id: 'crack-seal',
        name: '预防性灌缝',
        demand: { sealant: 0.0011, diesel: 0.00035, haul: 0.12, wear: 0.002 },
        extra_cost: 0,
        life_years: 5,
        note: '材料用量低、服务期长，周期累计碳排最低'
      },
      {
        id: 'sealcoat',
        name: '封涂层养护',
        demand: { emulsion: 0.0022, aggregate: 0.0018, water: 0.15, haul: 0.2 },
        extra_cost: 60,
        life_years: 3,
        note: '覆盖面积大，适合密集细裂'
      }
    ]
  },
  longitudinal: {
    name: '纵向裂缝',
    unit: 'm',
    options: [
      {
        id: 'crack-seal',
        name: '预防性灌缝',
        demand: { sealant: 0.0012, diesel: 0.0004, haul: 0.14, wear: 0.002 },
        extra_cost: 0,
        life_years: 5,
        note: '沿轮迹带裂缝封闭，阻止水下渗'
      },
      {
        id: 'micro-surfacing',
        name: '微表处',
        demand: { emulsion: 0.0045, aggregate: 0.004, filler: 0.0006, water: 0.24, haul: 0.3 },
        extra_cost: 180,
        life_years: 4,
        note: '适用于伴随松散的连续纵裂'
      }
    ]
  }
}

/** 示范路段模型（用于报告表头与净现值折算的基线说明） */
export const ROAD_MODEL: RoadModel = {
  name: '江门大道 蓬江段示范路',
  laneKm: 2.4,
  laneWidth: 3.75,
  structure: '沥青混凝土面层 + 水稳基层'
}

/** 因子库版本（写入报告与审计日志，保证可溯源） */
export const FACTOR_VERSION = '2026.12-engine-v1'
