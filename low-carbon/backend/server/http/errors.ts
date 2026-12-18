/**
 * 统一错误类型。
 * ------------------------------------------------------------
 * 所有业务错误都抛 AppError，由最外层的错误处理转成固定格式的 JSON：
 *   { ok: false, error: { code, message, details } }
 * 未预料的异常一律 500，且不把堆栈返回给调用方。
 */

export type ErrorCode =
  | "BAD_REQUEST"
  | "VALIDATION_FAILED"
  | "NOT_FOUND"
  | "CONFLICT"
  | "METHOD_NOT_ALLOWED"
  | "PAYLOAD_TOO_LARGE"
  | "UNSUPPORTED_MEDIA_TYPE"
  | "READONLY"
  | "INTERNAL";

export class AppError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  readonly details?: unknown;

  constructor(status: number, code: ErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = "AppError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const badRequest = (message: string, details?: unknown): AppError =>
  new AppError(400, "BAD_REQUEST", message, details);

export const validationFailed = (message: string, details?: unknown): AppError =>
  new AppError(422, "VALIDATION_FAILED", message, details);

export const notFound = (message: string, details?: unknown): AppError =>
  new AppError(404, "NOT_FOUND", message, details);

export const conflict = (message: string, details?: unknown): AppError =>
  new AppError(409, "CONFLICT", message, details);

export const methodNotAllowed = (allowed: string[]): AppError =>
  new AppError(405, "METHOD_NOT_ALLOWED", "该路径不支持此请求方法", { allowed });

export const payloadTooLarge = (limit: number): AppError =>
  new AppError(413, "PAYLOAD_TOO_LARGE", `请求体超过 ${limit} 字节上限`, { limit });

export const readonly = (): AppError =>
  new AppError(403, "READONLY", "当前实例运行在只读模式（LC_READONLY=1），不允许写入");
