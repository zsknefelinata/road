/**
 * 计算内核：与《路面养护低碳决策工作台.html》里的 Calc 逐行对应。
 * ------------------------------------------------------------
 * 三条铁律，改代码前先读：
 *   1. 材料因子单位是 kgCO₂e/t，用量是 kg 时必须 ÷1000，否则结果大 1000 倍。
 *   2. 台班因子已含油耗，油耗法与台班法不能对同一台机械重复算。
 *   3. 决策看 intensity（总量÷寿命），不看 total；否则"低碳但短命"会被推荐。
 *
 * 与前端唯一的区别：随机数从参数传入，不用 Math.random。
 * 这样同一 seed 的结果可以被测试和审计复现。
 */

import type {
  DetailRow,
  Factor,
  Interval,
  MonteCarloResult,
  PairwiseVerdict,
  ParetoMark,
  Scheme,
  SchemeResult,
} from "./types.ts";

/** 因子查询函数：给 id 返回因子，查不到应抛错 */
export type FactorLookup = (fid: string) => Factor;

/** 一条分项结果的内部结构 */
export interface PartResult {
  total: number;
  rows: DetailRow[];
}

/* ============================================================
   第一层：三个分项
   ============================================================ */

/**
 * 材料生产排放：Σ(用量 × 因子)
 * 用量单位 kg → ÷1000 折成吨；单位 t → 直接乘。
 */
export function material(s: Scheme, lookup: FactorLookup): PartResult {
  let total = 0;
  const rows: DetailRow[] = [];

  for (const m of s.materials) {
    const f = lookup(m.fid);
    const tons = m.unit === "kg" ? m.qty / 1000 : m.qty;
    const e = tons * f.value;
    total += e;
    rows.push({
      name: f.name,
      mode: "material",
      fid: f.id,
      quantity: m.qty,
      factorValue: f.value,
      emission: e,
      formula:
        m.unit === "kg"
          ? `${m.qty} kg ÷ 1000 × ${f.value} ${f.unit}`
          : `${m.qty} t × ${f.value} ${f.unit}`,
    });
  }
  return { total, rows };
}

/**
 * 材料运输排放：Σ(吨 × 公里 × 运输因子)
 * 注意 ton 是"吨"不是"千克"：0.0004 t 才是 0.4 kg。
 */
export function transport(s: Scheme, lookup: FactorLookup): PartResult {
  let total = 0;
  const rows: DetailRow[] = [];

  for (const t of s.trans) {
    const f = lookup(t.fid);
    const e = t.ton * t.km * f.value;
    total += e;
    rows.push({
      name: t.label ?? f.name,
      mode: "transport",
      fid: f.id,
      quantity: t.ton * t.km,
      factorValue: f.value,
      emission: e,
      formula: `${t.ton} t × ${t.km} km × ${f.value} ${f.unit}`,
    });
  }
  return { total, rows };
}

/**
 * 机械作业排放，两条路径：
 *   油耗法：升/小时 × 小时数 × 柴油因子
 *   台班法：台班数 × 台班因子
 * 两条路径互斥，不可叠加。
 */
export function machine(s: Scheme, lookup: FactorLookup): PartResult {
  let total = 0;
  const rows: DetailRow[] = [];
  const diesel = lookup("ENE-DSL-001");

  for (const m of s.fuel ?? []) {
    const e = m.lph * m.hours * diesel.value;
    total += e;
    rows.push({
      name: m.name,
      mode: "fuel",
      fid: diesel.id,
      quantity: m.lph * m.hours,
      factorValue: diesel.value,
      emission: e,
      formula: `${m.lph} L/h × ${m.hours} h × ${diesel.value} ${diesel.unit}`,
    });
  }

  for (const m of s.shift ?? []) {
    const f = lookup(m.fid);
    const e = m.n * f.value;
    total += e;
    rows.push({
      name: f.name,
      mode: "shift",
      fid: f.id,
      quantity: m.n,
      factorValue: f.value,
      emission: e,
      formula: `${m.n} 台班 × ${f.value} ${f.unit}`,
    });
  }
  return { total, rows };
}

/* ============================================================
   第二层：汇总
   ============================================================ */

/**
 * 算一个方案。
 * 寿命为 0 时强度返回 Infinity 而不是 NaN：NaN 会静默污染后续比较，
 * Infinity 至少能被一眼看出来（接口层会把 0 寿命挡在入口）。
 */
export function compute(s: Scheme, lookup: FactorLookup): SchemeResult {
  const m = material(s, lookup);
  const t = transport(s, lookup);
  const c = machine(s, lookup);
  const total = m.total + t.total + c.total;

  return {
    key: s.key,
    name: s.name,
    criteria: s.criteria,
    life: s.life,
    cost: s.cost,
    mat: m.total,
    tra: t.total,
    mac: c.total,
    total,
    intensity: s.life > 0 ? total / s.life : Infinity,
    annualCost: s.life > 0 ? s.cost / s.life : Infinity,
    detail: { mat: m.rows, tra: t.rows, mac: c.rows },
  };
}

/** 批量算，保持传入顺序 */
export function computeAll(list: Scheme[], lookup: FactorLookup): SchemeResult[] {
  return list.map((s) => compute(s, lookup));
}

/* ============================================================
   第三层：决策
   ============================================================ */

/**
 * 帕累托非支配筛选。三个目标全部取最小化：
 *   碳强度 ↓、年均造价 ↓、寿命 ↑（取负号变成最小化）
 *
 * 判定：存在另一个方案 b，三项都不比 a 差，且至少一项严格更好 → a 被支配。
 * 注意"在前沿"不等于"推荐"，选哪个取决于管养单位偏好。
 */
export function pareto(results: SchemeResult[]): ParetoMark[] {
  return results.map((a) => {
    const dominators: string[] = [];
    for (const b of results) {
      if (b === a) continue;
      const betterOrEqual =
        b.intensity <= a.intensity && b.annualCost <= a.annualCost && b.life >= a.life;
      const strictlyBetter =
        b.intensity < a.intensity || b.annualCost < a.annualCost || b.life > a.life;
      if (betterOrEqual && strictlyBetter) dominators.push(b.key);
    }
    return { key: a.key, dominated: dominators.length > 0, dominators };
  });
}

/* ============================================================
   第四层：不确定性
   ============================================================ */

/** 柴油抽样的三角分布区间，与前端保持一致（不随因子表改动） */
export const DIESEL_TRI: [number, number, number] = [2.5, 2.6424, 2.75];

/**
 * 三角分布抽样。
 * 用三角分布而不是正态：专家只给得出"最小、最可能、最大"三个数，
 * 给不出标准差；三角分布正好吃这三个数，也不会抽出负值。
 */
export function tri(lo: number, mode: number, hi: number, rng: () => number): number {
  const u = rng();
  const c = (mode - lo) / (hi - lo);
  if (u < c) return lo + Math.sqrt(u * (hi - lo) * (mode - lo));
  return hi - Math.sqrt((1 - u) * (hi - lo) * (hi - mode));
}

/**
 * 抽一次，得到一个可能的碳强度。
 * 抽样范围（与前端一致）：
 *   因子 下界 -unc，上界 +unc×1.3（因子通常低估多于高估）
 *   用量 ±20%
 *   运距 0.6~1.5 倍
 *   柴油 2.5~2.75
 *   寿命 ±25%（全部参数里最不确定的一项）
 *
 * 调用顺序必须与前端 sample() 完全一致，否则同 seed 无法逐位对齐。
 */
export function sample(s: Scheme, lookup: FactorLookup, rng: () => number): number {
  let mSum = 0;
  for (const m of s.materials) {
    const f = lookup(m.fid);
    const ef = tri(f.value * (1 - f.unc), f.value, f.value * (1 + f.unc * 1.3), rng);
    const qty = tri(m.qty * 0.8, m.qty, m.qty * 1.2, rng);
    mSum += (m.unit === "kg" ? qty / 1000 : qty) * ef;
  }

  let tSum = 0;
  for (const t of s.trans) {
    const f = lookup(t.fid);
    const ef = tri(f.value * 0.85, f.value, f.value * 1.2, rng);
    const km = tri(t.km * 0.6, t.km, t.km * 1.5, rng);
    tSum += t.ton * km * ef;
  }

  let cSum = 0;
  for (const m of s.fuel ?? []) {
    const d = tri(DIESEL_TRI[0], DIESEL_TRI[1], DIESEL_TRI[2], rng);
    cSum += m.lph * m.hours * d;
  }
  for (const m of s.shift ?? []) {
    const f = lookup(m.fid);
    cSum += m.n * tri(f.value * 0.8, f.value, f.value * 1.25, rng);
  }

  const life = tri(s.life * 0.75, s.life, s.life * 1.25, rng);
  return (mSum + tSum + cSum) / life;
}

/** 跑 n 次，返回升序数组 */
export function monteCarlo(
  s: Scheme,
  n: number,
  lookup: FactorLookup,
  rng: () => number,
): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(sample(s, lookup, rng));
  out.sort((a, b) => a - b);
  return out;
}

/**
 * 取百分位（线性插值）。
 * 传入数组必须已升序排好，本函数不排序（为了能复用同一个数组）。
 */
export function pct(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

/** 均值 */
export function mean(sorted: number[]): number {
  if (sorted.length === 0) return 0;
  let sum = 0;
  for (const v of sorted) sum += v;
  return sum / sorted.length;
}

/** 样本标准差（n-1），用于说明离散程度 */
export function sd(sorted: number[]): number {
  const n = sorted.length;
  if (n < 2) return 0;
  const mu = mean(sorted);
  let acc = 0;
  for (const v of sorted) acc += (v - mu) * (v - mu);
  return Math.sqrt(acc / (n - 1));
}

/** 由升序样本得到 P5/P50/P95 + 均值 + 标准差 + 相对宽度 */
export function summarize(sorted: number[]): Interval {
  const p5 = pct(sorted, 0.05);
  const p50 = pct(sorted, 0.5);
  const p95 = pct(sorted, 0.95);
  return {
    p5,
    p50,
    p95,
    mean: mean(sorted),
    sd: sd(sorted),
    relWidth: p50 > 0 ? (p95 - p5) / p50 : 0,
  };
}

/**
 * 两个区间是否重叠。
 * 这是"能不能宣称甲比乙低碳"的判据：
 *   不重叠 → 可以宣称差异显著
 *   重叠   → 只能说"中位数更低"，不能说"更低碳"
 */
export function overlaps(a: Interval, b: Interval): boolean {
  return !(a.p95 < b.p5 || b.p95 < a.p5);
}

/** 整理成两两比较结论 */
export function pairwise(
  items: Array<{ key: string; interval: Interval }>,
): PairwiseVerdict[] {
  const out: PairwiseVerdict[] = [];
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const a = items[i];
      const b = items[j];
      const overlap = overlaps(a.interval, b.interval);
      const diff =
        a.interval.p50 === 0
          ? 0
          : ((b.interval.p50 - a.interval.p50) / a.interval.p50) * 100;
      out.push({
        a: a.key,
        b: b.key,
        medianDiffPct: diff,
        overlap,
        verdict: overlap ? "inconclusive" : "significant",
        text: overlap
          ? `${a.key} 与 ${b.key} 中位差 ${diff >= 0 ? "+" : ""}${diff.toFixed(1)}%，但区间重叠，尚不能判定谁更低碳`
          : `${a.key} 与 ${b.key} 中位差 ${diff >= 0 ? "+" : ""}${diff.toFixed(1)}%，区间不重叠，差异显著`,
      });
    }
  }
  return out;
}

/**
 * 直方图分箱。前端把每条曲线按自身最大值归一化后画在同一张图上，
 * 这里一并算好，浏览器直接取 normalized 数组。
 */
export function histogram(
  sampleSets: Array<{ key: string; name: string; sorted: number[] }>,
  bins: number,
): Pick<MonteCarloResult, "histograms" | "range" | "bins"> {
  let lo = Infinity;
  let hi = -Infinity;
  for (const set of sampleSets) {
    if (set.sorted.length === 0) continue;
    lo = Math.min(lo, set.sorted[0]);
    hi = Math.max(hi, set.sorted[set.sorted.length - 1]);
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
    lo = 0;
    hi = 1;
  }
  if (hi === lo) hi = lo + 1;
  const step = (hi - lo) / bins;

  const histograms = sampleSets.map((set) => {
    const counts = new Array<number>(bins).fill(0);
    for (const v of set.sorted) {
      const k = Math.min(bins - 1, Math.max(0, Math.floor((v - lo) / step)));
      counts[k] += 1;
    }
    const max = Math.max(...counts) || 1;
    return {
      key: set.key,
      name: set.name,
      counts,
      normalized: counts.map((c) => c / max),
    };
  });

  return { histograms, range: { min: lo, max: hi, step }, bins };
}
