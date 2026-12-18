/**
 * 运行记录：决策留痕。
 * ------------------------------------------------------------
 * 每次 POST /api/calc/run 都会存一条：输入（含当时使用的方案与因子版本）、
 * 输出、以及一个 digest。用途是回答"上次评审批的是哪一版数字"。
 */

import type { Router } from "../http/router.ts";
import type { Store } from "../store.ts";
import type { AppConfig } from "../config.ts";
import { ok } from "../http/respond.ts";
import { notFound } from "../http/errors.ts";
import { parseIntParam } from "../http/validate.ts";

export function registerRunRoutes(router: Router, store: Store, _config: AppConfig): void {
  router.get("/api/runs", (ctx) => {
    const limit = parseIntParam(ctx.query.get("limit"), "limit", {
      min: 1,
      max: 200,
      fallback: 20,
    });
    const items = store.listRuns(limit);
    return ok({
      total: items.length,
      items: items.map((r) => ({
        id: r.id,
        at: r.at,
        schemeKeys: r.input.schemeKeys,
        factorVersion: r.input.factorVersion,
        digest: r.digest,
        rows: r.output.rows.map((row) => ({
          key: row.key,
          intensity: row.intensity,
          dominated: row.dominated,
        })),
      })),
    });
  });

  router.get("/api/runs/:id", (ctx) => {
    const runRecord = store.getRun(ctx.params.id);
    if (!runRecord) throw notFound(`运行记录不存在：${ctx.params.id}`);
    return ok(runRecord);
  });
}
