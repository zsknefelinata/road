/**
 * 极简路由。
 * ------------------------------------------------------------
 * 能力刚好够用：方法 + 路径模式（:id 占位）+ 参数提取 + 405 区分。
 * 匹配顺序做了"字面量优先"，这样 /api/factors/export 不会被 /api/factors/:id 抢走。
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { methodNotAllowed } from "./errors.ts";

/** 请求上下文，处理函数只接触这个对象 */
export interface Ctx {
  req: IncomingMessage;
  res: ServerResponse;
  method: string;
  pathname: string;
  query: URLSearchParams;
  params: Record<string, string>;
  requestId: string;
  body: unknown;
  /** 开始时间（毫秒时间戳），用于统计耗时 */
  startedAt: number;
  /** 客户端地址 */
  ip: string;
}

/** 处理函数的返回值：统一用 respond.ts 里的 json() / csv() 构造 */
export interface Reply {
  kind: "json" | "text" | "csv";
  status: number;
  payload: unknown;
  headers?: Record<string, string>;
}

export type Handler = (ctx: Ctx) => Promise<Reply> | Reply;

interface Route {
  method: string;
  segments: string[];
  handler: Handler;
  /** 是否含 :param 段，用于匹配优先级 */
  hasParam: boolean;
}

export interface MatchOk {
  handler: Handler;
  params: Record<string, string>;
}

export interface MatchFail {
  allowed: string[];
}

function split(pathname: string): string[] {
  return pathname.split("/").filter((s) => s.length > 0);
}

export class Router {
  private routes: Route[] = [];

  add(method: string, pattern: string, handler: Handler): this {
    const segments = split(pattern);
    this.routes.push({
      method: method.toUpperCase(),
      segments,
      handler,
      hasParam: segments.some((s) => s.startsWith(":")),
    });
    return this;
  }

  get(pattern: string, handler: Handler): this {
    return this.add("GET", pattern, handler);
  }

  post(pattern: string, handler: Handler): this {
    return this.add("POST", pattern, handler);
  }

  put(pattern: string, handler: Handler): this {
    return this.add("PUT", pattern, handler);
  }

  del(pattern: string, handler: Handler): this {
    return this.add("DELETE", pattern, handler);
  }

  /**
   * 匹配请求。返回：
   *   MatchOk   命中
   *   MatchFail 路径存在但方法不对（带 allowed 列表）
   *   null      完全没有这个路径
   */
  match(method: string, pathname: string): MatchOk | MatchFail | null {
    const parts = split(pathname);
    const m = method.toUpperCase();

    // 字面量路由优先，其次参数路由；同类里段数多的优先
    const ordered = [...this.routes].sort((a, b) => {
      if (a.hasParam !== b.hasParam) return a.hasParam ? 1 : -1;
      return b.segments.length - a.segments.length;
    });

    const allowed = new Set<string>();

    for (const route of ordered) {
      if (route.segments.length !== parts.length) continue;
      const params: Record<string, string> = {};
      let ok = true;
      for (let i = 0; i < parts.length; i++) {
        const seg = route.segments[i];
        if (seg.startsWith(":")) {
          params[seg.slice(1)] = decodeURIComponent(parts[i]);
        } else if (seg !== parts[i]) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      if (route.method !== m) {
        allowed.add(route.method);
        continue;
      }
      return { handler: route.handler, params };
    }

    if (allowed.size > 0) {
      return { allowed: [...allowed].sort() };
    }
    return null;
  }

  /** 列出已注册的路由，便于 /api/health 或调试时自查 */
  list(): Array<{ method: string; path: string }> {
    return this.routes.map((r) => ({
      method: r.method,
      path: "/" + r.segments.join("/"),
    }));
  }
}

/** 405 的快捷抛法 */
export function rejectMethod(allowed: string[]): never {
  throw methodNotAllowed(allowed);
}
