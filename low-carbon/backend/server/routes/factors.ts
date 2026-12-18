/**
 * 因子库接口。
 * ------------------------------------------------------------
 * 读：列表（可按类型/分类/关键词筛）、详情、被谁引用、导出
 * 写：新建、整体更新、删除（有引用时拒绝）、批量导入、重置
 */

import type { Router } from "../http/router.ts";
import type { Store } from "../store.ts";
import type { AppConfig } from "../config.ts";
import { created, csv, ok } from "../http/respond.ts";
import { badRequest } from "../http/errors.ts";
import {
  createFactor,
  deleteFactor,
  factorsToCsv,
  getFactorOrThrow,
  importFactors,
  listFactors,
  resetFactors,
  updateFactor,
  usageOfFactor,
} from "../service/catalog.ts";

export function registerFactorRoutes(router: Router, store: Store, _config: AppConfig): void {
  router.get("/api/factors", (ctx) => {
    const data = listFactors(store, {
      type: ctx.query.get("type") ?? undefined,
      category: ctx.query.get("category") ?? undefined,
      q: ctx.query.get("q") ?? undefined,
      sort: ctx.query.get("sort") ?? undefined,
    });
    return ok({ ...data, factorRevision: store.factorRevision });
  });

  // 字面量路径先注册，避免被 /api/factors/:id 抢走
  router.get("/api/factors/export", (ctx) => {
    const format = (ctx.query.get("format") ?? "csv").toLowerCase();
    const list = store.getFactors();
    if (format === "json") {
      return ok({ total: list.length, items: list, factorDigest: store.factorDigest() });
    }
    return csv("排放因子库.csv", factorsToCsv(list));
  });

  router.post("/api/factors/import", (ctx) => {
    const body = ctx.body;
    const fromQuery = ctx.query.get("mode");
    const fromBody = isObj(body) && typeof body.mode === "string" ? body.mode : undefined;
    const mode = (fromQuery ?? fromBody ?? "merge").toLowerCase() === "replace" ? "replace" : "merge";

    // 允许直接把数组当请求体，少写一层 items
    const payload = Array.isArray(body) ? { items: body } : body;
    if (!isObj(payload)) throw badRequest("导入请求需要 JSON 对象或数组");

    const result = importFactors(store, payload, mode);
    return ok({ ...result, factorRevision: store.factorRevision });
  });

  router.post("/api/factors/reset", () => ok(resetFactors(store)));

  router.get("/api/factors/:id", (ctx) => {
    const factor = getFactorOrThrow(store, ctx.params.id);
    return ok({ ...factor, category: categoryOfId(factor.id) });
  });

  router.get("/api/factors/:id/usage", (ctx) => ok(usageOfFactor(store, ctx.params.id)));

  router.post("/api/factors", (ctx) => {
    const factor = createFactor(store, ctx.body);
    return created({ factor, factorRevision: store.factorRevision });
  });

  router.put("/api/factors/:id", (ctx) => {
    const factor = updateFactor(store, ctx.params.id, ctx.body);
    return ok({ factor, factorRevision: store.factorRevision });
  });

  router.del("/api/factors/:id", (ctx) => {
    const result = deleteFactor(store, ctx.params.id);
    return ok({ ...result, factorRevision: store.factorRevision });
  });
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function categoryOfId(id: string): string {
  const p = id.slice(0, 3);
  if (p === "MAT") return "material";
  if (p === "ENE") return "energy";
  if (p === "TRA") return "transport";
  return "machine";
}
