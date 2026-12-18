/**
 * 元数据：把"方法"页的内容变成接口。
 * ------------------------------------------------------------
 * 这些内容是随代码交付的"声明"，不是可编辑数据：
 * 组件许可、计算式、与原模块的差异、已知局限、引用来源。
 * 放到接口里，前端就不用把这些文字硬编码在页面中，
 * 改口径时只改一处。
 */

import type { Store } from "../store.ts";
import { DECLARATIONS } from "./calc.ts";
import { FACTOR_TYPES } from "./catalog.ts";

export const TOOL = {
  name: "路面养护低碳决策工作台 · 后端",
  version: "1.0.0",
  purpose: "单病害（横向裂缝）多工艺碳强度比选，含因子溯源、帕累托筛选、区间估计",
  unitOfDecision: "kgCO₂e/(m·a)",
  disclaimer: "教学与方案比选原型，不用于碳交易、碳认证或工程结算",
};

export const COMPONENTS = [
  {
    name: "pymoo",
    license: "Apache-2.0",
    usage: "帕累托非支配排序的思想与「目标全最小化」接口约定",
    adoption: "借范式",
    note: "方案数为 4 时枚举即可，未直接调用库；方案数增多时可替换为 NSGA-II，只改 pareto() 一处",
  },
  {
    name: "SALib",
    license: "MIT",
    usage: "敏感性分析的思路",
    adoption: "借范式",
    note: "本后端提供单参数扫描（elasticity），未做 Sobol 方差分解",
  },
  {
    name: "Brightway 2.5",
    license: "BSD-3",
    usage: "蒙特卡洛传递不确定性的做法：因子分布 → 结果分布 → 百分位",
    adoption: "借范式",
  },
  {
    name: "openLCA",
    license: "MPL-2.0",
    usage: "因子记录结构（activity / exchange / method 三层 → 单表 + 溯源字段）",
    adoption: "借结构",
  },
  {
    name: "天工 LCA",
    license: "逐数据集许可",
    usage: "本土因子来源（本版仍用 GB/T 51366 附录值，天工为下一步替换源）",
    adoption: "数据源",
    note: "天工并非整库 MIT：每个数据集有各自的 copyright 与 accessRestrictions，引用需带 UUID@版本号",
  },
  {
    name: "ua_pmlca",
    license: "无许可证（保留所有权利）",
    usage: "只读思路：路面管理 LCA 的不确定性如何挂到核算上",
    adoption: "不可引入",
    note: "仓库 1 star、2024-07 后无提交、无 License。无许可证默认保留所有权利，代码抄进产品有法律风险，只可读不可用",
  },
  {
    name: "PaveDecision",
    license: "无许可证（保留所有权利）",
    usage: "只读界面组织：环境指标与经济性同屏对照",
    adoption: "不可引入",
    note: "0 star、2024-08 建库后停更、无 License，同样只可读不可用",
  },
  {
    name: "GB/T 51366-2019",
    license: "国家标准",
    usage: "材料因子（附录 D）、运输因子（附录 E）、台班因子（附录 C）、燃料（附录 A）",
    adoption: "直接引用",
  },
  {
    name: "T/CHTS 10219-2025",
    license: "团体标准",
    usage: "核算方法、边界、不计入项、四类因子清单（3.4.1）",
    adoption: "直接引用",
  },
];

export const FORMULAS = [
  { part: "材料生产", formula: "Σ(材料用量 × 材料因子)", factorSource: "GB/T 51366 附录 D" },
  { part: "材料运输", formula: "Σ(重量 t × 运距 km × 运输因子)", factorSource: "GB/T 51366 附录 E" },
  {
    part: "机械作业",
    formula: "Σ(油耗 L × 柴油因子) + Σ(台班 × 台班因子)",
    factorSource: "附录 A 燃料 / 附录 C 台班",
    note: "两条路径互斥：台班因子已含油耗，不可对同一机械重复计算",
  },
  { part: "合计", formula: "材料 + 运输 + 机械", factorSource: "—" },
  { part: "碳强度", formula: "合计 ÷ 寿命延长年数", factorSource: "本工具定义（强度化）" },
  { part: "年均造价", formula: "单次造价 ÷ 寿命延长年数", factorSource: "—" },
  {
    part: "混合料因子",
    formula: "沥青 5.5% + 矿粉 2.5% + 集料 92% + 拌合台班分摊",
    factorSource: "附录 D + 附录 C（派生）",
    note: "16.28 + 0.18 + 3.56 + 18.05 = 38.07 kgCO₂e/t",
  },
  {
    part: "三角分布抽样",
    formula: "u<c 时 lo+√(u(hi−lo)(mode−lo))，否则 hi−√((1−u)(hi−lo)(hi−mode))",
    factorSource: "—",
    note: "因子下界 −unc、上界 +unc×1.3；用量 ±20%；运距 0.6~1.5 倍；寿命 ±25%",
  },
  {
    part: "百分位",
    formula: "线性插值：idx=(n−1)p",
    factorSource: "—",
    note: "与 numpy.percentile 的线性插值口径一致",
  },
];

export const DIFFERENCES = [
  {
    dimension: "系数",
    before: "硬编码常数，无出处",
    after: "18 条因子，每条带 source / boundary / version / unc / alloc，可逐条溯源",
  },
  {
    dimension: "核算对象",
    before: "单次处治，一个病害一个工艺",
    after: "一个病害对应 4 个候选工艺，横向可比",
  },
  { dimension: "输出", before: "点值", after: "点值 + P5/P50/P95 区间 + 分布直方图" },
  {
    dimension: "指标",
    before: "总量 kgCO₂e",
    after: "强度 kgCO₂e/(m·a)，寿命进分母",
  },
  {
    dimension: "决策",
    before: "无（只算不比）",
    after: "帕累托非支配筛选 + 支配者举证 + 年均造价双轴",
  },
  {
    dimension: "运输",
    before: "单一货运因子",
    after: "按车型取值（2/8/18/30 t），运距可调，旧料外运单列",
  },
  {
    dimension: "声明",
    before: "无",
    after: "三条声明（边界 / 不计入 / 分配方法）随结果常驻",
  },
];

export const LIMITATIONS = [
  {
    item: "灌缝胶因子",
    detail:
      "用 SBS 改性沥青 295.91 代理，偏保守。真实值可能低 10%~25%（聚合物含量不同），已计入 ±20% 不确定度。",
  },
  {
    item: "寿命延长年数",
    detail:
      "2.5 / 4 / 6 / 2 年为文献与规范经验值，不是实测。它进分母，误差会被放大，故给 ±25% 区间。",
  },
  {
    item: "模型形式",
    detail:
      "未含使用期行车排放、未含旧料再生处理、未含机械折旧。这是模型形式不确定性的主要来源，比参数不确定性更大。",
  },
  {
    item: "单病害尺度",
    detail: "不做路网级排产与预算约束。那是另一个量级的问题，需路网衰变模型。",
  },
  {
    item: "造价",
    detail: "为区间中值估计，未含交通管制、安全设施、税费。仅用于相对比较，不作结算依据。",
  },
  {
    item: "随机性",
    detail:
      "蒙特卡洛用三角分布，依赖专家给的三点估计。换分布（对数正态）会改变尾部，P5/P95 会有偏移。",
  },
];

export const SOURCES = [
  "GB/T 51366-2019《建筑碳排放计算标准》附录 A（化石燃料）、附录 C（台班）、附录 D（建材）、附录 E（运输）",
  "T/CHTS 10219-2025《沥青路面全生命周期碳排放核算指南》3.1.2（因子法）、3.3.2（不计入项）、3.4.1（四类因子清单）",
  "《沥青路面预防养护工程的碳排放分析》，《城市道桥与防洪》表 1 材料因子、表 2 机械台班因子",
  "乔亚宁等，《LCA 分配方法对道路生命周期碳排放核算的影响及不确定性分析》，《交通运输工程学报》2025, 25(5): 82–95",
  "ICE v4.0（英国巴斯大学）建筑材料隐含碳因子，用于交叉校验量级",
];

export const PARAMS = {
  schemeParams: [
    { key: "qty", label: "主材用量", unit: "随因子（kg/m 或 t/m）", effect: "线性影响材料项" },
    { key: "cost", label: "造价", unit: "元/m", effect: "只影响年均造价，不影响碳排放" },
    { key: "life", label: "寿命延长", unit: "年", effect: "进分母，对强度是反比关系" },
    { key: "km", label: "运输距离", unit: "km", effect: "第一条为主材进场，其余按 0.67 取整联动" },
  ],
  mc: {
    n: { min: 100, max: 100000, default: 1000 },
    bins: { min: 5, max: 200, default: 40 },
    stream: ["sequential（默认，与页面一致）", "per-scheme（方案间互不影响）"],
  },
};

export const ENUMS = {
  factorTypes: FACTOR_TYPES,
  factorCategories: ["material", "energy", "transport", "machine"],
  factorTypeLabels: {
    direct: "直接引用",
    derived: "派生计算",
    proxy: "代理替代",
    gap: "缺口自建",
  },
  factorIdPrefix: { MAT: "material", ENE: "energy", TRA: "transport", MAC: "machine" },
  schemeParams: ["qty", "cost", "life", "km"],
};

export function getMeta(store: Store): Record<string, unknown> {
  return {
    tool: TOOL,
    declarations: DECLARATIONS,
    components: COMPONENTS,
    formulas: FORMULAS,
    differences: DIFFERENCES,
    limitations: LIMITATIONS,
    sources: SOURCES,
    params: PARAMS,
    enums: ENUMS,
    data: {
      ...store.stats(),
      factorDigest: store.factorDigest(),
    },
  };
}
