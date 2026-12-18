/**
 * 元数据与健康检查。
 * ------------------------------------------------------------
 * /api/health 给探活用，不查库、不计算，永远轻量。
 * /api/meta 给"方法"页用，包含组件许可、公式、差异、局限、来源。
 */

import type { Router } from "../http/router.ts";
import type { Store } from "../store.ts";
import type { AppConfig } from "../config.ts";
import { ok } from "../http/respond.ts";
import { getMeta, TOOL } from "../service/meta.ts";

const startedAt = Date.now();

export function registerMetaRoutes(router: Router, store: Store, config: AppConfig): void {
  router.get("/api/health", () => {
    const stats = store.stats();
    return ok({
      status: "ok",
      tool: TOOL.name,
      version: config.version,
      node: process.version,
      pid: process.pid,
      uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
      readonly: config.readonly,
      counts: { ...stats, factorDigest: store.factorDigest() },
      dataDir: config.dataDir,
    });
  });

  router.get("/api/meta", () => ok(getMeta(store)));

  router.get("/api/routes", (ctx) => {
    return ok({
      host: config.host,
      port: config.port,
      note: "完整接口清单见 README 第三节",
      requestId: ctx.requestId,
    });
  });
}
