/**
 * 领域类型：后端所有模块共用这一份"数据长什么样"的定义。
 * ------------------------------------------------------------
 * 设计原则：字段名与前端 HTML 里的对象保持一致，
 * 这样页面改成调接口时，不用做字段映射。
 */

/** 因子类型：直接引用 / 派生计算 / 代理替代 / 缺口自建 */
export type FactorType = "direct" | "derived" | "proxy" | "gap";

/** 因子分类：材料 / 燃料 / 运输 / 机械，由 id 前缀决定 */
export type FactorCategory = "material" | "energy" | "transport" | "machine";

/**
 * 一条排放因子。
 * 十个字段缺一不可——少一个就无法回答"这个数从哪来"。
 */
export interface Factor {
  /** 形如 MAT-ASPH-001，前缀决定分类 */
  id: string;
  name: string;
  /** 数值。单位由 unit 决定，不是固定 kgCO2e/t */
  value: number;
  /** 单位字符串，如 kgCO₂e/t、kgCO₂e/(t·km)、kgCO₂e/台班 */
  unit: string;
  /** 核算边界，如"摇篮到大门 A1–A3" */
  boundary: string;
  /** 地域，如"中国" */
  region: string;
  /** 来源，必须写到条款号或表号 */
  source: string;
  /** 版本，如 v1.0 / 2026-12 */
  version: string;
  /** 相对不确定度，0.15 表示 ±15%，用于蒙特卡洛三角分布 */
  unc: number;
  type: FactorType;
  /** 分配方法，如 Cut-off、50/50；没有就写 "—" */
  alloc: string;
  /** 备注：为什么用这个值、有什么坑 */
  note?: string;
}

/** 方案里的材料投入。unit 为 kg 时，因子需按 kgCO2e/t 除以 1000 折算 */
export interface MaterialInput {
  fid: string;
  qty: number;
  unit: "kg" | "t";
}

/** 油耗法机械：升/小时 × 小时数 × 柴油因子 */
export interface FuelInput {
  name: string;
  lph: number;
  hours: number;
}

/** 台班法机械：台班数 × 台班因子 */
export interface ShiftInput {
  fid: string;
  n: number;
}

/** 运输：吨 × 公里 × 运输因子。ton 的单位是"吨"，不是千克 */
export interface TransportInput {
  fid: string;
  ton: number;
  km: number;
  label?: string;
}

/** 一个候选工艺方案 */
export interface Scheme {
  /** A / B / C / D，前端按这个显示 */
  key: string;
  name: string;
  /** 适用条件，如"缝宽 ≥ 3 mm" */
  criteria: string;
  /** 寿命延长年数，进入碳强度分母 */
  life: number;
  /** 单次造价，元/m */
  cost: number;
  materials: MaterialInput[];
  fuel: FuelInput[];
  shift: ShiftInput[];
  trans: TransportInput[];
}

/** 分项明细的一行，用于溯源展示 */
export interface DetailRow {
  /** 显示名：材料名、机械名或运输标签 */
  name: string;
  /** 计算方式：material / 油耗 / 台班 / transport */
  mode: "material" | "fuel" | "shift" | "transport";
  /** 参与计算的因子 id，没有则为 null（如油耗法的柴油因子统一为 ENE-DSL-001） */
  fid: string | null;
  /** 数量（用量、小时数、台班数、吨公里） */
  quantity: number;
  /** 该行用的因子值 */
  factorValue: number;
  /** 排放量 kgCO₂e */
  emission: number;
  /** 可读算式，方便直接贴到报告 */
  formula: string;
}

/** 单个方案的计算结果 */
export interface SchemeResult {
  key: string;
  name: string;
  criteria: string;
  life: number;
  cost: number;
  /** 材料生产 kgCO₂e */
  mat: number;
  /** 材料运输 kgCO₂e */
  tra: number;
  /** 机械作业 kgCO₂e */
  mac: number;
  /** 三项合计 */
  total: number;
  /** 碳强度 kgCO₂e/(m·a) = total ÷ life */
  intensity: number;
  /** 年均造价 元/(m·a) = cost ÷ life */
  annualCost: number;
  detail: { mat: DetailRow[]; tra: DetailRow[]; mac: DetailRow[] };
}

/** 帕累托判定结果 */
export interface ParetoMark {
  key: string;
  dominated: boolean;
  /** 支配它的方案 key 列表，用于界面写"被谁压制" */
  dominators: string[];
}

/** 百分位区间 */
export interface Interval {
  p5: number;
  p50: number;
  p95: number;
  mean: number;
  sd: number;
  /** 区间相对宽度 (p95-p5)/p50 */
  relWidth: number;
}

/** 两个方案的区间比较结论 */
export interface PairwiseVerdict {
  a: string;
  b: string;
  /** 中位差百分比 (b.p50 - a.p50) / a.p50 */
  medianDiffPct: number;
  overlap: boolean;
  /** 能判定 / 不能判定 */
  verdict: "significant" | "inconclusive";
  /** 一句话结论 */
  text: string;
}

/** 蒙特卡洛结果 */
export interface MonteCarloResult {
  seed: number;
  iterations: number;
  schemes: Array<
    Interval & {
      key: string;
      name: string;
      /** 升序样本，仅当 includeSamples=true 时返回 */
      samples?: number[];
    }
  >;
  histograms: Array<{
    key: string;
    name: string;
    counts: number[];
    /** 每条曲线按自身最大值归一化，前端直接画 */
    normalized: number[];
  }>;
  bins: number;
  range: { min: number; max: number; step: number };
  pairwise: PairwiseVerdict[];
}

/** 一次完整计算的响应体 */
export interface RunView {
  at: string;
  results: SchemeResult[];
  pareto: ParetoMark[];
  summary: {
    front: string[];
    dominated: string[];
    /** 最低碳的方案 key（按强度） */
    lowestCarbon: string | null;
    /** 最便宜的方案 key（按年均造价） */
    cheapest: string | null;
    /** 一句话结论 */
    note: string;
  };
  /** 常驻声明：边界/不计入/分配方法 */
  declarations: { boundary: string; excluded: string; allocation: string };
}

/** 一次运行记录（审计用） */
export interface RunRecord {
  id: string;
  at: string;
  input: {
    schemeKeys: string[];
    schemes: Scheme[];
    factorVersion: string;
    mcIterations: number | null;
    seed: number | null;
  };
  output: {
    rows: Array<{
      key: string;
      mat: number;
      tra: number;
      mac: number;
      total: number;
      intensity: number;
      annualCost: number;
      dominated: boolean;
    }>;
  };
  /** 输入指纹，用于判断"两次结果是否同一口径" */
  digest: string;
}
