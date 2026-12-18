/**
 * 方案库接口。
 * ------------------------------------------------------------
 * 除了整套增删改查，还提供 PUT /:key/params：
 * 只改页面上那四个输入框（用量、造价、寿命、运距），
 * 运距联动规则与页面完全一致，改完页面不用重算就能对得上。
 */

import type { Router } from "../http/router.ts";
import type { Store } from "../store.ts";
import type { AppConfig } from "../config.ts";
import { created, ok } from "../http/respond.ts";
import {
  createScheme,
  deleteScheme,
  getSchemeOrThrow,
  listSchemes,
  resetSchemes,
  updateScheme,
  updateSchemeParams,
} from "../service/catalog.ts";

export function registerSchemeRoutes(router: Router, store: Store, _config: AppConfig): void {
  router.get("/api/schemes", () => {
    const items = listSchemes(store);
    return ok({
      total: items.length,
      items,
      defaults: {
        note: "默认方案来自种子数据，POST /api/schemes/reset 可恢复",
      },
    });
  });

  router.post("/api/schemes/reset", () => {
    const items = resetSchemes(store);
    return ok({ total: items.length, items });
  });

  router.get("/api/schemes/:key", (ctx) => {
    return ok(getSchemeOrThrow(store, ctx.params.key));
  });

  router.post("/api/schemes", (ctx) => {
    const scheme = createScheme(store, ctx.body);
    return created(scheme);
  });

  router.put("/api/schemes/:key", (ctx) => {
    return ok(updateScheme(store, ctx.params.key, ctx.body));
  });

  router.put("/api/schemes/:key/params", (ctx) => {
    const result = updateSchemeParams(store, ctx.params.key, ctx.body);
    return ok(result);
  });

  router.del("/api/schemes/:key", (ctx) => {
    return ok(deleteScheme(store, ctx.params.key));
  });
}
