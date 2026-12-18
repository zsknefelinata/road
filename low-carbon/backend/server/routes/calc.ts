/**
 * 计算接口。
 * ------------------------------------------------------------
 *   POST /api/calc/run             一次算齐：点值 + 帕累托 + 结论（并留存运行记录）
 *   POST /api/calc/one             单个方案点值
 *   POST /api/calc/pareto          只做非支配筛选
 *   POST /api/calc/montecarlo      区间估计 + 直方图 + 两两比较
 *   POST /api/calc/sensitivity     单参数扫描（对应拖动输入框）
 *   POST /api/calc/metric-compare  总量口径 vs 强度口径
 *   GET  /api/calc/export.csv      结果导出
 */

import type { Router, Ctx } from "../http/router.ts";
import type { Store } from "../store.ts";
import type { AppConfig } from "../config.ts";
import { csv, ok } from "../http/respond.ts";
import { validationFailed } from "../http/errors.ts";
import { parseIntParam } from "../http/validate.ts";
import {
  BINS_LIMITS,
  MC_LIMITS,
  computeForExport,
  computeOne,
  metricCompare,
  montecarlo,
  run,
  resultsToCsv,
  sensitivity,
} from "../service/calc.ts";
import { pareto } from "../core/engine.ts";
import { createRng, normalizeSeed } from "../core/random.ts";
import { computeAll } from "../core/engine.ts";
import { makeLookup } from "../service/catalog.ts";

export function registerCalcRoutes(router: Router, store: Store, _config: AppConfig): void {
  router.post("/api/calc/run", (ctx) => {
    const body = ctx.body;
    const persist = readBoolFlag(body, "persist", true);
    const withDetail = readBoolFlag(body, "detail", true);
    const view = run(store, body, { persist, withDetail });
    return ok(view);
  });

  router.post("/api/calc/one", (ctx) => ok(computeOne(store, ctx.body)));

  router.post("/api/calc/pareto", (ctx) => {
    const body = ctx.body;
    const persist = readBoolFlag(body, "persist", false);
    const view = run(store, body, { persist, withDetail: false });
    return ok({
      pareto: view.pareto,
      front: view.summary.front,
      dominated: view.summary.dominated,
      note: view.summary.note,
    });
  });

  router.post("/api/calc/montecarlo", (ctx) => {
    const body = ctx.body;
    const result = montecarlo(store, body, {
      n: readIntFlag(ctx, body, "n", MC_LIMITS.default, MC_LIMITS.min, MC_LIMITS.max),
      bins: readIntFlag(ctx, body, "bins", BINS_LIMITS.default, BINS_LIMITS.min, BINS_LIMITS.max),
      seed: readSeed(ctx, body),
      includeSamples: readBoolFlag(body, "samples", false),
      stream: readStream(ctx, body),
    });
    return ok(result);
  });

  router.post("/api/calc/sensitivity", (ctx) => ok(sensitivity(store, ctx.body)));

  router.post("/api/calc/metric-compare", (ctx) => ok(metricCompare(store, ctx.body)));

  router.get("/api/calc/export.csv", (ctx) => {
    const raw = ctx.query.get("schemeKeys") ?? ctx.query.get("keys") ?? "";
    const keys = raw
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    const results = computeForExport(store, keys);
    const marks = pareto(results);
    return csv("养护方案比选结果.csv", resultsToCsv(results, marks));
  });

  /** 首屏用：默认方案 + 默认结果 + 默认区间，一次请求渲染整个页面 */
  router.get("/api/calc/overview", (ctx) => {
    const n = parseIntParam(ctx.query.get("n"), "n", {
      min: MC_LIMITS.min,
      max: MC_LIMITS.max,
      fallback: MC_LIMITS.default,
    });
    const seed = normalizeSeed(ctx.query.get("seed") ?? undefined);
    const view = run(store, undefined, { persist: false, withDetail: true });
    const mc = montecarlo(store, undefined, {
      n,
      bins: BINS_LIMITS.default,
      seed,
      includeSamples: false,
      stream: "sequential",
    });
    return ok({ view, monteCarlo: mc, interpretations: interpretations(store, seed) });
  });
}

/**
 * 与页面 drawPareto 的"推荐轴"一致：给出两条参考线所需的极值。
 * 单独算一次，避免前端为了画图再请求一遍。
 */
function interpretations(store: Store, _seed: number): Record<string, unknown> {
  const results = computeAll(store.getSchemes(), makeLookup(store));
  const marks = pareto(results);
  return {
    lowestIntensity: Math.min(...results.map((r) => r.intensity)),
    lowestAnnualCost: Math.min(...results.map((r) => r.annualCost)),
    frontCount: marks.filter((m) => !m.dominated).length,
  };
}

/* ---------- 参数读取：query 优先，其次 body ---------- */

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function readBoolFlag(body: unknown, key: string, fallback: boolean): boolean {
  if (!isObj(body) || body[key] === undefined) return fallback;
  const v = body[key];
  if (typeof v === "boolean") return v;
  if (typeof v === "string") {
    const s = v.toLowerCase();
    if (s === "1" || s === "true" || s === "yes") return true;
    if (s === "0" || s === "false" || s === "no") return false;
  }
  if (typeof v === "number") return v !== 0;
  return fallback;
}

function readIntFlag(
  ctx: Ctx,
  body: unknown,
  key: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw =
    (isObj(body) && body[key] !== undefined ? String(body[key]) : undefined) ??
    ctx.query.get(key) ??
    undefined;
  return parseIntParam(raw, key, { min, max, fallback });
}

function readSeed(ctx: Ctx, body: unknown): number {
  const raw =
    (isObj(body) && body.seed !== undefined ? body.seed : undefined) ??
    ctx.query.get("seed") ??
    undefined;
  return normalizeSeed(raw);
}

function readStream(ctx: Ctx, body: unknown): "sequential" | "per-scheme" {
  const rawRaw =
    (isObj(body) && typeof body.stream === "string" ? body.stream : undefined) ??
    ctx.query.get("stream") ??
    "sequential";
  const raw = rawRaw.toLowerCase();
  if (raw === "sequential" || raw === "per-scheme") return raw;
  throw validationFailed("stream 必须是 sequential 或 per-scheme", { got: rawRaw });
}
