/**
 * 应用装配：把路由、存储、静态服务装到一个 http.Server 上。
 * ------------------------------------------------------------
 * 中间件顺序（顺序不能乱）：
 *   1. 请求 id / CORS / 安全头
 *   2. OPTIONS 预检直接返回
 *   3. 只读模式拦截写方法
 *   4. /api/* → 路由（先读 body，再匹配）
 *   5. 其余 → 静态文件
 *   6. 统一错误兜底
 */

import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";

import { loadConfig } from "./config.ts";
import type { AppConfig } from "./config.ts";
import { Store } from "./store.ts";
import { Router } from "./http/router.ts";
import type { Ctx, Reply } from "./http/router.ts";
import { errorReply } from "./http/respond.ts";
import { AppError } from "./http/errors.ts";
import { readBody, parseJsonBody } from "./http/body.ts";
import { pipeStatic, resolveStatic, staticFallbackReply } from "./http/static.ts";
import { registerFactorRoutes } from "./routes/factors.ts";
import { registerSchemeRoutes } from "./routes/schemes.ts";
import { registerCalcRoutes } from "./routes/calc.ts";
import { registerMetaRoutes } from "./routes/meta.ts";
import { registerRunRoutes } from "./routes/runs.ts";

export interface App {
  server: ReturnType<typeof createServer>;
  router: Router;
  store: Store;
  config: AppConfig;
  close(): Promise<void>;
}

export function buildRouter(store: Store, config: AppConfig): Router {
  const router = new Router();
  registerMetaRoutes(router, store, config);
  registerFactorRoutes(router, store, config);
  registerSchemeRoutes(router, store, config);
  registerCalcRoutes(router, store, config);
  registerRunRoutes(router, store, config);
  return router;
}

export function createApp(overrides: Partial<AppConfig> = {}): App {
  const config = loadConfig(overrides);
  const store = new Store(config.dataDir, { maxRuns: config.maxRuns });
  store.init();
  const router = buildRouter(store, config);

  const server = createServer((req, res) => {
    handleRequest(req, res, { config, router, store }).catch((err) => {
      // 兜底：handleRequest 内部已经兜过一次，这里防的是写响应时出错
      try {
        res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, error: { code: "INTERNAL", message: "服务内部错误" } }));
      } catch {
        res.destroy();
      }
      if (config.accessLog) console.error("[app] 未捕获异常", err);
    });
  });

  return {
    server,
    router,
    store,
    config,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

interface Deps {
  config: AppConfig;
  router: Router;
  store: Store;
}

async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  deps: Deps,
): Promise<void> {
  const { config, router } = deps;
  const started = Date.now();
  const requestId = randomBytes(8).toString("hex");
  const method = (req.method ?? "GET").toUpperCase();

  res.setHeader("X-Request-Id", requestId);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Access-Control-Allow-Origin", config.corsOrigin);
  res.setHeader("Vary", "Origin");
  res.setHeader(
    "Access-Control-Allow-Methods",
    "GET,POST,PUT,DELETE,OPTIONS",
  );
  res.setHeader("Access-Control-Allow-Headers", "Content-Type,Authorization,X-Request-Id");
  res.setHeader("Access-Control-Max-Age", "600");
  res.setHeader("Access-Control-Expose-Headers", "X-Request-Id,Content-Disposition");

  if (method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    log(config, method, req.url ?? "/", 204, started);
    return;
  }

  let pathname: string;
  let query: URLSearchParams;
  try {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    pathname = decodeURI(url.pathname);
    query = url.searchParams;
  } catch {
    send(res, errorReply(new AppError(400, "BAD_REQUEST", "URL 格式不合法"), requestId), requestId, started);
    log(config, method, req.url ?? "/", 400, started);
    return;
  }

  const isApi = pathname === "/api" || pathname.startsWith("/api/");

  try {
    if (config.readonly && method !== "GET" && method !== "HEAD") {
      throw new AppError(403, "READONLY", "当前实例运行在只读模式（LC_READONLY=1），不允许写入");
    }

    if (!isApi) {
      if (method !== "GET" && method !== "HEAD") {
        const hit = resolveStatic(config.staticDir, pathname);
        if (!hit) {
          send(res, staticFallbackReply(pathname), requestId, started);
          log(config, method, pathname, 404, started);
          return;
        }
      }
      const hit = resolveStatic(config.staticDir, pathname);
      if (!hit) {
        send(res, staticFallbackReply(pathname), requestId, started);
        log(config, method, pathname, 404, started);
        return;
      }
      pipeStatic(hit, res);
      log(config, method, pathname, 200, started);
      return;
    }

    // 读请求体（有上限）
    let body: unknown;
    if (method === "POST" || method === "PUT" || method === "PATCH" || method === "DELETE") {
      const raw = await readBody(req, config.maxBodyBytes);
      body = parseJsonBody(raw, req.headers["content-type"]);
    }

    const matched = router.match(method, pathname);
    if (!matched) {
      throw new AppError(404, "NOT_FOUND", `接口不存在：${method} ${pathname}`, {
        hint: "GET /api/meta 可查看全部能力说明",
      });
    }
    if ("allowed" in matched) {
      const err = new AppError(405, "METHOD_NOT_ALLOWED", "该路径不支持此请求方法", {
        allowed: matched.allowed,
      });
      throw err;
    }

    const ctx: Ctx = {
      req,
      res,
      method,
      pathname,
      query,
      params: matched.params,
      requestId,
      body,
      startedAt: started,
      ip: clientIp(req),
    };

    const reply = await matched.handler(ctx);
    send(res, reply, requestId, started);
    log(config, method, pathname, reply.status, started);
  } catch (err) {
    if (err instanceof AppError) {
      send(res, errorReply(err, requestId), requestId, started);
      log(config, method, pathname, err.status, started);
      return;
    }
    console.error(`[${requestId}] 未预期异常`, err);
    send(
      res,
      errorReply(new AppError(500, "INTERNAL", "服务内部错误", { requestId }), requestId),
      requestId,
      started,
    );
    log(config, method, pathname, 500, started);
  }
}

function send(
  res: ServerResponse,
  reply: Reply,
  requestId: string,
  startedAt: number,
): void {
  if (res.writableEnded) return;

  const headers: Record<string, string> = { ...(reply.headers ?? {}) };
  if (reply.kind === "json") {
    headers["Content-Type"] = headers["Content-Type"] ?? "application/json; charset=utf-8";
    headers["Cache-Control"] = headers["Cache-Control"] ?? "no-store";
  }

  if (reply.status === 204) {
    res.writeHead(204, headers);
    res.end();
    return;
  }

  // 统一外壳在这里落地：路由只返回 data，此处补 ok / meta。
  // errorReply 已经自带 ok:false，检测到就直接透传，避免二次包裹。
  // CSV / text 不走这一层，保证 Excel 打开不乱码。
  let payload = reply.payload;
  if (reply.kind === "json" && !isEnvelope(payload)) {
    payload = {
      ok: true,
      data: payload ?? null,
      meta: { requestId, elapsedMs: Date.now() - startedAt },
    };
  }

  const body = reply.kind === "json" ? JSON.stringify(payload) : String(reply.payload);
  headers["Content-Length"] = String(Buffer.byteLength(body));
  res.writeHead(reply.status, headers);
  res.end(body);
}

function clientIp(req: IncomingMessage): string {
  const fwd = req.headers["x-forwarded-for"];
  if (typeof fwd === "string" && fwd.length > 0) return fwd.split(",")[0].trim();
  return req.socket.remoteAddress ?? "unknown";
}

function log(config: AppConfig, method: string, path: string, status: number, started: number): void {
  if (!config.accessLog) return;
  const ms = Date.now() - started;
  const mark = status >= 500 ? "!!" : status >= 400 ? "! " : "  ";
  console.log(`${mark} ${method.padEnd(6)} ${path} → ${status} (${ms}ms)`);
}

/** 判断 payload 是否已经是统一外壳（错误响应、静态兜底都自带 ok 字段） */
function isEnvelope(v: unknown): boolean {
  return (
    typeof v === "object" &&
    v !== null &&
    !Array.isArray(v) &&
    typeof (v as { ok?: unknown }).ok === "boolean"
  );
}
