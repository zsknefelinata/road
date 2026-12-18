/**
 * 计算服务：把 HTTP 请求翻译成引擎调用，再把结果组织成页面需要的形状。
 * ------------------------------------------------------------
 * 三个入口对应页面三个页签：
 *   run        → 方案比选（点值 + 帕累托）
 *   montecarlo → 不确定性（区间 + 分布 + 两两比较）
 *   sensitivity→ 拖动参数时的实时重算
 * 另加两个：metricCompare（总量口径 vs 强度口径）、exportCsv。
 */

import { createHash, randomBytes } from "node:crypto";

import type {
  MonteCarloResult,
  RunRecord,
  RunView,
  Scheme,
  SchemeResult,
} from "../core/types.ts";
import {
  compute,
  computeAll,
  histogram,
  monteCarlo,
  pareto,
  pairwise,
  sample,
  summarize,
} from "../core/engine.ts";
import { createRng, normalizeSeed } from "../core/random.ts";
import type { Store } from "../store.ts";
import { badRequest, notFound, validationFailed } from "../http/errors.ts";
import { isPlainObject, requireArray, requireNumber, requireObject, requireString } from "../http/validate.ts";
import { getSchemeOrThrow, makeLookup } from "./catalog.ts";

/** 随结果常驻的三条声明。少一条，报告就说不清口径 */
export const DECLARATIONS = {
  boundary:
    "材料：摇篮到大门 A1–A3；运输：车辆运行（含上游）；机械：台班能耗。施工阶段只计这三项。",
  excluded:
    "不计入：人员工作与生活、施工机械生产与折旧、使用期行车排放、旧料再生处理（依据 T/CHTS 10219-2025 3.3.2）。",
  allocation:
    "分配方法：RAP 采用 Cut-off（上游负担归上一生命周期）；其余因子不涉及多产品分配。换 50/50 会使 RAP 相关结果升高。",
};

/* ============================================================
   方案选择：请求里可以带 schemes（临时试算），也可以只给 keys
   ============================================================ */

function pickSchemes(store: Store, body: unknown): Scheme[] {
  if (!isPlainObject(body)) {
    return store.getSchemes();
  }

  if (body.schemes !== undefined) {
    const list = requireArray(body.schemes, "schemes", 50);
    if (list.length === 0) throw badRequest("schemes 不能为空数组");
    return list.map((s) => normalizeScheme(s as Scheme));
  }

  if (body.schemeKeys !== undefined) {
    const keys = requireArray(body.schemeKeys, "schemeKeys", 50).map((k, i) =>
      requireString(k, `schemeKeys[${i}]`, { min: 1, max: 4 }),
    );
    if (keys.length === 0) throw badRequest("schemeKeys 不能为空数组");
    return keys.map((k) => getSchemeOrThrow(store, k));
  }

  const all = store.getSchemes();
  if (all.length === 0) throw badRequest("方案库为空，请先创建方案或调用 /api/schemes/reset");
  return all;
}

/** 补齐可选字段，避免下游对 undefined 做判断 */
function normalizeScheme(s: Scheme): Scheme {
  return {
    key: s.key,
    name: s.name ?? s.key,
    criteria: s.criteria ?? "",
    life: s.life,
    cost: s.cost ?? 0,
    materials: Array.isArray(s.materials) ? s.materials : [],
    fuel: Array.isArray(s.fuel) ? s.fuel : [],
    shift: Array.isArray(s.shift) ? s.shift : [],
    trans: Array.isArray(s.trans) ? s.trans : [],
  };
}

/**
 * 临时方案（body.schemes）必须校验引用完整性，否则算到一半才报错。
 * 这里只做"结构够不够算"的检查，完整校验在写接口那边。
 */
function assertSchemesComputable(store: Store, list: Scheme[]): void {
  const exists = new Set(store.getFactors().map((f) => f.id));
  list.forEach((s, i) => {
    if (!isPlainObject(s)) throw validationFailed(`schemes[${i}] 必须是对象`);
    if (typeof s.key !== "string" || !s.key) {
      throw validationFailed(`schemes[${i}].key 必填`);
    }
    if (!Number.isFinite(s.life) || s.life <= 0) {
      throw validationFailed(`schemes[${i}].life 必须是大于 0 的数值`, { got: s.life });
    }
    if (!Number.isFinite(s.cost) || s.cost < 0) {
      throw validationFailed(`schemes[${i}].cost 必须是非负数值`, { got: s.cost });
    }
    for (const [field, arr] of [
      ["materials", s.materials],
      ["trans", s.trans],
    ] as const) {
      if (!Array.isArray(arr)) {
        throw validationFailed(`schemes[${i}].${field} 必须是数组`);
      }
      arr.forEach((item, k) => {
        const fid = (item as { fid?: unknown })?.fid;
        if (typeof fid !== "string" || !exists.has(fid)) {
          throw validationFailed(`schemes[${i}].${field}[${k}].fid 指向不存在的因子`, { fid });
        }
      });
    }
  });
}

/* ============================================================
   运行：点值 + 帕累托
   ============================================================ */

export interface RunOptions {
  /** 是否写入运行记录，默认 true */
  persist: boolean;
  /** 是否附带每条分项的算式，默认 true */
  withDetail: boolean;
}

export function run(store: Store, body: unknown, options: RunOptions): RunView & { runId?: string } {
  const schemes = pickSchemes(store, body);
  assertSchemesComputable(store, schemes);

  const lookup = makeLookup(store);
  const results = computeAll(schemes, lookup);
  const marks = pareto(results);

  const front = marks.filter((m) => !m.dominated).map((m) => m.key);
  const dominated = marks.filter((m) => m.dominated).map((m) => m.key);

  const lowest = [...results].sort((a, b) => a.intensity - b.intensity)[0];
  const cheapest = [...results].sort((a, b) => a.annualCost - b.annualCost)[0];

  const noteParts: string[] = [];
  noteParts.push(`前沿上有 ${front.length} 个方案：${front.join("、")}。`);
  if (dominated.length > 0) {
    const detail = marks
      .filter((m) => m.dominated)
      .map((m) => `${m.key} 被 ${m.dominators.join("、")} 支配`)
      .join("；");
    noteParts.push(`被支配：${detail}，不应推荐。`);
  }
  if (lowest) {
    noteParts.push(
      `碳强度最低的是 ${lowest.key}（${lowest.intensity.toFixed(4)} kgCO₂e/(m·a)）${lowest.key === cheapest?.key ? "，同时年均造价最低" : `；年均造价最低的是 ${cheapest?.key}`}。`,
    );
  }

  const view: RunView = {
    at: new Date().toISOString(),
    results: options.withDetail ? results : results.map(stripDetail),
    pareto: marks,
    summary: {
      front,
      dominated,
      lowestCarbon: lowest ? lowest.key : null,
      cheapest: cheapest ? cheapest.key : null,
      note: noteParts.join(""),
    },
    declarations: DECLARATIONS,
  };

  let runId: string | undefined;
  if (options.persist) {
    const record = buildRunRecord(schemes, results, marks, store);
    store.addRun(record);
    runId = record.id;
  }

  return runId ? { ...view, runId } : view;
}

function stripDetail(r: SchemeResult): SchemeResult {
  return { ...r, detail: { mat: [], tra: [], mac: [] } };
}

function buildRunRecord(
  schemes: Scheme[],
  results: SchemeResult[],
  marks: Array<{ key: string; dominated: boolean }>,
  store: Store,
): RunRecord {
  const dominatedSet = new Set(marks.filter((m) => m.dominated).map((m) => m.key));
  const digest = createHash("sha256")
    .update(JSON.stringify({ schemes, factor: store.factorDigest() }))
    .digest("hex")
    .slice(0, 16);

  return {
    id: `run_${Date.now().toString(36)}_${randomBytes(3).toString("hex")}`,
    at: new Date().toISOString(),
    input: {
      schemeKeys: schemes.map((s) => s.key),
      schemes: JSON.parse(JSON.stringify(schemes)) as Scheme[],
      factorVersion: `rev${store.factorRevision}@${store.factorDigest()}`,
      mcIterations: null,
      seed: null,
    },
    output: {
      rows: results.map((r) => ({
        key: r.key,
        mat: r.mat,
        tra: r.tra,
        mac: r.mac,
        total: r.total,
        intensity: r.intensity,
        annualCost: r.annualCost,
        dominated: dominatedSet.has(r.key),
      })),
    },
    digest,
  };
}

/* ============================================================
   上限：防止一次请求把进程算死
   ============================================================ */

export const MC_LIMITS = { min: 100, max: 100000, default: 1000 };
export const BINS_LIMITS = { min: 5, max: 200, default: 40 };

/* ============================================================
   蒙特卡洛
   ============================================================ */

export interface MonteCarloOptions {
  n: number;
  seed: number;
  bins: number;
  includeSamples: boolean;
  /**
   * 随机数流方式：
   *   sequential  与页面一致——一条流按方案顺序连续取数，同 seed 能复现页面结果
   *   per-scheme  每个方案独立流——只跑 A 和跑 A+B 时 A 的区间完全一样
   * 默认 sequential，为了"接口算的和页面看到的完全一致"。
   */
  stream: "sequential" | "per-scheme";
}

export function montecarlo(store: Store, body: unknown, options: MonteCarloOptions): MonteCarloResult {
  const schemes = pickSchemes(store, body);
  assertSchemesComputable(store, schemes);
  const lookup = makeLookup(store);

  const n = Math.trunc(
    requireNumber(options.n, "n", { min: MC_LIMITS.min, max: MC_LIMITS.max, integer: true }),
  );
  const bins = Math.trunc(
    requireNumber(options.bins, "bins", { min: BINS_LIMITS.min, max: BINS_LIMITS.max, integer: true }),
  );

  let perScheme: Array<{ s: Scheme; sorted: number[] }>;
  if (options.stream === "per-scheme") {
    perScheme = schemes.map((s, i) => {
      const rng = createRng((options.seed + i * 7919) >>> 0);
      return { s, sorted: monteCarlo(s, n, lookup, rng) };
    });
  } else {
    const rng = createRng(options.seed);
    perScheme = schemes.map((s) => ({ s, sorted: monteCarlo(s, n, lookup, rng) }));
  }

  const items = perScheme.map(({ s, sorted }) => ({
    key: s.key,
    name: s.name,
    interval: summarize(sorted),
    sorted,
  }));

  const hist = histogram(
    items.map((it) => ({ key: it.key, name: it.name, sorted: it.sorted })),
    bins,
  );

  return {
    seed: options.seed,
    iterations: n,
    schemes: items.map((it) => ({
      key: it.key,
      name: it.name,
      ...it.interval,
      ...(options.includeSamples ? { samples: it.sorted } : {}),
    })),
    histograms: hist.histograms,
    bins: hist.bins,
    range: hist.range,
    pairwise: pairwise(items.map((it) => ({ key: it.key, interval: it.interval }))),
  };
}

/* ============================================================
   单参数敏感性：对应页面拖动一个输入框的动作
   ============================================================ */

export type SensitivityParam = "qty" | "cost" | "life" | "km";

export interface SensitivityRow {
  value: number;
  total: number;
  intensity: number;
  annualCost: number;
}

export function sensitivity(
  store: Store,
  body: unknown,
): {
  schemeKey: string;
  param: SensitivityParam;
  base: SensitivityRow;
  rows: SensitivityRow[];
  /** 结果对参数的弹性：参数变化 1% 时结果变化百分之几 */
  elasticity: number;
} {
  const o = requireObject(body, "敏感性请求");
  const schemeKey = requireString(o.schemeKey ?? o.key, "schemeKey", { min: 1, max: 4 });
  const paramRaw = requireString(o.param, "param", { min: 1, max: 8 });
  const allowed: SensitivityParam[] = ["qty", "cost", "life", "km"];
  if (!allowed.includes(paramRaw as SensitivityParam)) {
    throw validationFailed("param 必须是 qty / cost / life / km 之一", {
      got: paramRaw,
      allowed,
    });
  }
  const param = paramRaw as SensitivityParam;

  const baseScheme = getSchemeOrThrow(store, schemeKey);
  const lookup = makeLookup(store);

  const baseValue =
    param === "qty"
      ? baseScheme.materials[0]?.qty
      : param === "cost"
        ? baseScheme.cost
        : param === "life"
          ? baseScheme.life
          : baseScheme.trans[0]?.km;

  if (baseValue === undefined) {
    throw validationFailed(`方案 ${schemeKey} 没有与 ${param} 对应的字段`, { schemeKey, param });
  }

  // 未给 values 时按 base 的 50%~150% 取 11 档
  let values: number[];
  if (o.values !== undefined) {
    values = requireArray(o.values, "values", 50).map((v, i) =>
      requireNumber(v, `values[${i}]`, { min: 0, max: 1e6 }),
    );
    if (values.length === 0) throw badRequest("values 不能为空数组");
  } else {
    const from = o.from !== undefined ? requireNumber(o.from, "from", { min: 0, max: 1e6 }) : baseValue * 0.5;
    const to = o.to !== undefined ? requireNumber(o.to, "to", { min: 0, max: 1e6 }) : baseValue * 1.5;
    const steps = o.steps !== undefined
      ? Math.trunc(requireNumber(o.steps, "steps", { min: 2, max: 50, integer: true }))
      : 11;
    if (to < from) throw validationFailed("to 不能小于 from", { from, to });
    values = [];
    for (let i = 0; i < steps; i++) {
      values.push(from + ((to - from) * i) / (steps - 1));
    }
  }

  const rows = values.map((v) => {
    const s = withParam(baseScheme, param, v);
    if (!(s.life > 0)) throw validationFailed("life 必须大于 0", { value: v });
    if (param === "km" && !((s.trans[0]?.km ?? 0) > 0)) {
      throw validationFailed("km 必须大于 0", { value: v });
    }
    const r = compute(s, lookup);
    return { value: v, total: r.total, intensity: r.intensity, annualCost: r.annualCost };
  });

  const basePoint =
    rows.find((r) => Math.abs(r.value - baseValue) < 1e-9) ?? (() => {
      const r = compute(baseScheme, lookup);
      return {
        value: baseValue,
        total: r.total,
        intensity: r.intensity,
        annualCost: r.annualCost,
      };
    })();

  return {
    schemeKey,
    param,
    base: basePoint,
    rows,
    elasticity: elasticityOf(rows, basePoint),
  };
}

/** 与页面一致的参数写入方式（含运输距离 0.67 联动） */
function withParam(scheme: Scheme, param: SensitivityParam, value: number): Scheme {
  const s: Scheme = JSON.parse(JSON.stringify(scheme)) as Scheme;
  if (param === "qty") {
    if (s.materials[0]) s.materials[0].qty = value;
  } else if (param === "cost") {
    s.cost = value;
  } else if (param === "life") {
    s.life = value;
  } else {
    s.trans.forEach((t, i) => {
      if (i === 0) t.km = value;
      else t.km = Math.max(1, Math.round(value * 0.67));
    });
  }
  return s;
}

/**
 * 用首尾两点估弹性。
 * 纯反比关系（强度 ∝ 1/寿命）若用普通差分 (Δy/y)÷(Δx/x)，分子分母都除以基点，
 * 端点跨度一大就必然偏（×1.5 全幅会算出 −1.333 而不是 −1）。
 * 改用对数弹性 ln(y2/y1) ÷ ln(x2/x1)：对幂函数 y = k·x^a 精确等于 a，
 * 寿命→强度得 −1，用量→强度得 +1，造价→强度得 0。
 */
function elasticityOf(rows: SensitivityRow[], base: SensitivityRow): number {
  if (rows.length < 2 || base.intensity === 0 || base.value === 0) return 0;
  const first = rows[0];
  const last = rows[rows.length - 1];
  // 对数弹性要求两端都为正；有 0 值时退回普通差分
  if (first.value > 0 && last.value > 0 && first.intensity > 0 && last.intensity > 0) {
    const dx = Math.log(last.value / first.value);
    if (dx === 0) return 0;
    return Math.log(last.intensity / first.intensity) / dx;
  }
  const dp = (last.value - first.value) / base.value;
  const di = (last.intensity - first.intensity) / base.intensity;
  if (dp === 0) return 0;
  return di / dp;
}

/* ============================================================
   口径对比：总量排序 vs 强度排序
   ============================================================ */

export function metricCompare(store: Store, body: unknown): {
  results: SchemeResult[];
  byTotal: string[];
  byIntensity: string[];
  rankChanges: Array<{ key: string; totalRank: number; intensityRank: number; moved: number }>;
  conclusions: string[];
} {
  const schemes = pickSchemes(store, body);
  assertSchemesComputable(store, schemes);
  const results = computeAll(schemes, makeLookup(store));

  const byTotal = [...results].sort((a, b) => a.total - b.total).map((r) => r.key);
  const byIntensity = [...results].sort((a, b) => a.intensity - b.intensity).map((r) => r.key);

  const rankChanges = results
    .map((r) => {
      const totalRank = byTotal.indexOf(r.key) + 1;
      const intensityRank = byIntensity.indexOf(r.key) + 1;
      return { key: r.key, totalRank, intensityRank, moved: totalRank - intensityRank };
    })
    .sort((a, b) => a.totalRank - b.totalRank);

  const conclusions: string[] = [];
  const changed = rankChanges.filter((r) => r.moved !== 0);
  if (changed.length === 0) {
    conclusions.push("两种口径排序完全相同：换指标不改变名次；但极差倍数会变，因为寿命进了分母（见下条）。");
  } else {
    for (const c of changed) {
      conclusions.push(
        `${c.key}：按总量排第 ${c.totalRank}，按强度排第 ${c.intensityRank}（${c.moved > 0 ? "上升" : "下降"} ${Math.abs(c.moved)} 位）。`,
      );
    }
  }

  // 差距倍数：换口径后差距是扩大还是收窄，这比排名更能说明问题
  if (byTotal.length >= 2) {
    const t = results.find((r) => r.key === byTotal[0]) as SchemeResult;
    const tl = results.find((r) => r.key === byTotal[byTotal.length - 1]) as SchemeResult;
    const i = results.find((r) => r.key === byIntensity[0]) as SchemeResult;
    const il = results.find((r) => r.key === byIntensity[byIntensity.length - 1]) as SchemeResult;
    if (t.total > 0 && i.intensity > 0) {
      conclusions.push(
        `极差倍数：总量口径 ${(tl.total / t.total).toFixed(2)} 倍，强度口径 ${(il.intensity / i.intensity).toFixed(2)} 倍。差值来自寿命进入分母。`,
      );
    }
  }

  return { results, byTotal, byIntensity, rankChanges, conclusions };
}

/* ============================================================
   CSV 导出（与页面 btnCsv 的表头一致）
   ============================================================ */

export function resultsToCsv(results: SchemeResult[], marks: Array<{ key: string; dominated: boolean }>): string {
  const dominated = new Set(marks.filter((m) => m.dominated).map((m) => m.key));
  const head =
    "方案,材料kg,运输kg,机械kg,合计kg,造价元,寿命年,碳强度kgCO2e/(m·a),年均造价元/(m·a),帕累托";
  const body = results
    .map((r) =>
      [
        `${r.key} ${r.name}`,
        r.mat.toFixed(3),
        r.tra.toFixed(3),
        r.mac.toFixed(3),
        r.total.toFixed(3),
        String(r.cost),
        String(r.life),
        r.intensity.toFixed(4),
        r.annualCost.toFixed(2),
        dominated.has(r.key) ? "被支配" : "前沿",
      ]
        .map(csvCell)
        .join(","),
    )
    .join("\n");
  return "\uFEFF" + head + "\n" + body;
}

function csvCell(v: string): string {
  if (/[",\n]/.test(v)) return `"${v.replace(/"/g, '""')}"`;
  return v;
}

/** 供导出接口用：按 keys 或全部方案算一遍 */
export function computeForExport(store: Store, keys: string[]): SchemeResult[] {
  const schemes = keys.length > 0 ? keys.map((k) => getSchemeOrThrow(store, k)) : store.getSchemes();
  return computeAll(schemes, makeLookup(store));
}

/** 单一方案点值，用于页面单个卡片刷新 */
export function computeOne(store: Store, body: unknown): SchemeResult {
  const o = requireObject(body, "请求");
  const key = requireString(o.schemeKey ?? o.key, "schemeKey", { min: 1, max: 4 });
  return compute(getSchemeOrThrow(store, key), makeLookup(store));
}

/** 仅供测试：抽一个样本，验证抽样范围 */
export function sampleOne(store: Store, scheme: Scheme, seed: number): number {
  return sample(scheme, makeLookup(store), createRng(normalizeSeed(seed)));
}
