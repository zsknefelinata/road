/**
 * 入参校验的小工具。
 * ------------------------------------------------------------
 * 不引第三方校验库（zod / joi），因为整个后端零依赖。
 * 但"零依赖"不等于"不校验"——每个写入接口都必须过这一层，
 * 否则一个字符串写进数值字段，后面所有计算都会变成 NaN。
 */

import { validationFailed } from "./errors.ts";

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function requireObject(v: unknown, label: string): Record<string, unknown> {
  if (!isPlainObject(v)) {
    throw validationFailed(`${label} 必须是对象`, { got: typeof v });
  }
  return v;
}

export function requireString(
  v: unknown,
  label: string,
  opts: { min?: number; max?: number; pattern?: RegExp } = {},
): string {
  if (typeof v !== "string") {
    throw validationFailed(`${label} 必须是字符串`, { got: typeof v });
  }
  const s = v.trim();
  const min = opts.min ?? 1;
  const max = opts.max ?? 500;
  if (s.length < min) throw validationFailed(`${label} 不能为空`);
  if (s.length > max) throw validationFailed(`${label} 超过 ${max} 字`);
  if (opts.pattern && !opts.pattern.test(s)) {
    throw validationFailed(`${label} 格式不合法`, { value: s, pattern: String(opts.pattern) });
  }
  return s;
}

export function optionalString(
  v: unknown,
  label: string,
  opts: { max?: number } = {},
): string | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  return requireString(v, label, { min: 0, max: opts.max ?? 500 });
}

export function requireNumber(
  v: unknown,
  label: string,
  opts: { min?: number; max?: number; integer?: boolean } = {},
): number {
  if (typeof v !== "number" || !Number.isFinite(v)) {
    throw validationFailed(`${label} 必须是有限数值`, { got: v });
  }
  if (opts.integer && !Number.isInteger(v)) {
    throw validationFailed(`${label} 必须是整数`, { got: v });
  }
  if (opts.min !== undefined && v < opts.min) {
    throw validationFailed(`${label} 不能小于 ${opts.min}`, { got: v });
  }
  if (opts.max !== undefined && v > opts.max) {
    throw validationFailed(`${label} 不能大于 ${opts.max}`, { got: v });
  }
  return v;
}

export function requireEnum<T extends string>(
  v: unknown,
  label: string,
  allowed: readonly T[],
): T {
  if (typeof v !== "string" || !allowed.includes(v as T)) {
    throw validationFailed(`${label} 必须是 ${allowed.join(" / ")} 之一`, {
      got: v,
      allowed,
    });
  }
  return v as T;
}

export function requireArray(v: unknown, label: string, max = 200): unknown[] {
  if (!Array.isArray(v)) {
    throw validationFailed(`${label} 必须是数组`, { got: typeof v });
  }
  if (v.length > max) {
    throw validationFailed(`${label} 最多 ${max} 项`, { got: v.length });
  }
  return v;
}

/** 把 "true"/"1"/"0"/undefined 解析成布尔，用于 query 参数 */
export function parseBool(v: string | null | undefined, fallback: boolean): boolean {
  if (v === null || v === undefined || v === "") return fallback;
  const s = String(v).toLowerCase();
  if (s === "1" || s === "true" || s === "yes") return true;
  if (s === "0" || s === "false" || s === "no") return false;
  return fallback;
}

/** 解析正整数 query 参数 */
export function parseIntParam(
  v: string | null | undefined,
  label: string,
  opts: { min: number; max: number; fallback: number },
): number {
  if (v === null || v === undefined || v === "") return opts.fallback;
  const n = Number(v);
  if (!Number.isInteger(n) || n < opts.min || n > opts.max) {
    throw validationFailed(`${label} 必须是 ${opts.min}~${opts.max} 的整数`, { got: v });
  }
  return n;
}
