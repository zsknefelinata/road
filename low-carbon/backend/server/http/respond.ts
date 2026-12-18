/**
 * 响应构造：所有接口统一返回同一层外壳。
 *   成功 { ok: true,  data, meta: { requestId, elapsedMs } }
 *   失败 { ok: false, error: { code, message, details }, meta: { requestId } }
 * 统一外壳的意义：前端只写一次拦截器，不用每个接口判断格式。
 */

import type { Reply } from "./router.ts";
import type { AppError } from "./errors.ts";

export function json(status: number, payload: unknown, headers?: Record<string, string>): Reply {
  return { kind: "json", status, payload, headers };
}

export function ok(payload: unknown, headers?: Record<string, string>): Reply {
  return json(200, payload, headers);
}

export function created(payload: unknown): Reply {
  return json(201, payload);
}

export function noContent(): Reply {
  return json(204, null);
}

/** CSV 下载：带 UTF-8 BOM，Excel 直接打开不乱码 */
export function csv(filename: string, content: string): Reply {
  return {
    kind: "csv",
    status: 200,
    payload: content,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
      "Cache-Control": "no-store",
    },
  };
}

export function text(content: string, contentType = "text/plain; charset=utf-8"): Reply {
  return {
    kind: "text",
    status: 200,
    payload: content,
    headers: { "Content-Type": contentType },
  };
}

/** 错误对象 → Reply。未预料的异常一律 500，不返回堆栈 */
export function errorReply(err: AppError, requestId: string): Reply {
  return json(err.status, {
    ok: false,
    error: {
      code: err.code,
      message: err.message,
      ...(err.details === undefined ? {} : { details: err.details }),
    },
    meta: { requestId },
  });
}
