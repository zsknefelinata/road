/**
 * 静态文件服务。
 * ------------------------------------------------------------
 * 目的：起一个进程就能打开工作台页面，不用另装 nginx。
 * 安全约束（都必要）：
 *   1. 解析后必须仍在根目录内（防 ../ 穿越）
 *   2. 拒绝访问点文件、node_modules、数据目录
 *   3. 只按扩展名给白名单 MIME，其余按八位流下载
 */

import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, join, normalize, resolve, sep } from "node:path";
import type { Reply } from "./router.ts";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".ts": "text/plain; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".pdf": "application/pdf",
};

// server / code 是后端源码：默认静态根是项目根，若不禁，/server/app.ts 会被当文本吐出去
const DENY_SEGMENTS = new Set(["node_modules", ".git", ".workbuddy", "server", "code"]);

export interface StaticHit {
  absPath: string;
  contentType: string;
  size: number;
}

/** 判定路径是否允许访问；不允许返回 null */
export function resolveStatic(root: string, pathname: string): StaticHit | null {
  const rootAbs = resolve(root);
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }

  const rel = decoded === "/" ? "/路面养护低碳决策工作台.html" : decoded;
  const abs = resolve(join(rootAbs, normalize(rel)));

  // 1. 穿越检查：必须落在根目录内
  if (abs !== rootAbs && !abs.startsWith(rootAbs + sep)) return null;

  // 2. 拒绝清单
  const relParts = abs.slice(rootAbs.length).split(sep).filter(Boolean);
  if (relParts.some((p) => p.startsWith(".") || DENY_SEGMENTS.has(p))) return null;
  if (relParts[0] === "server" && relParts[1] === "data") return null;

  // 3. 必须是已存在的文件
  if (!existsSync(abs)) return null;
  const st = statSync(abs);
  if (!st.isFile()) return null;

  return {
    absPath: abs,
    contentType: MIME[extname(abs).toLowerCase()] ?? "application/octet-stream",
    size: st.size,
  };
}

/**
 * 把文件写进响应流。返回 false 表示没命中，交给路由 404。
 * 注意：这里直接操作 res，不经过 Reply，因为文件是流式发送。
 */
export function pipeStatic(hit: StaticHit, res: import("node:http").ServerResponse): void {
  res.writeHead(200, {
    "Content-Type": hit.contentType,
    "Content-Length": String(hit.size),
    "Cache-Control": "no-cache",
  });
  createReadStream(hit.absPath).pipe(res);
}

/** 用于根路径不存在工作台页面时给出提示 */
export function staticFallbackReply(pathname: string): Reply {
  return {
    kind: "json",
    status: 404,
    payload: {
      ok: false,
      error: {
        code: "NOT_FOUND",
        message: `静态文件不存在：${pathname}`,
        details: { hint: "把工作台 HTML 放到静态根目录，或设置 LC_STATIC_DIR 指向它所在目录" },
      },
    },
  };
}
