/**
 * 请求体读取与 JSON 解析。
 * ------------------------------------------------------------
 * 必须设上限：不设上限的 JSON 解析等于给内存留了个后门。
 */

import type { IncomingMessage } from "node:http";
import { badRequest, payloadTooLarge } from "./errors.ts";

export function readBody(req: IncomingMessage, limit: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];

    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        // 不能在这里 req.destroy()：连接一断，413 就写不出去，客户端只会看到 reset。
        // 改成暂停读取并 reject，由上层写 413 并结束响应。
        reject(payloadTooLarge(limit));
        req.pause();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", (e) => reject(badRequest(`读取请求体失败：${e.message}`)));
  });
}

/**
 * 解析 JSON 请求体。空体返回 undefined（GET/DELETE 常见）。
 * 内容类型不是 JSON 时也尝试解析一次——工具类接口用 curl 调时
 * 经常忘记 -H，容忍这一点比报 415 更实用。
 */
export function parseJsonBody(raw: string, contentType: string | undefined): unknown {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;

  // 允许直接贴 CSV 文本到某些导入接口
  const isJsonType = !contentType || /json/i.test(contentType);
  if (!isJsonType && !/^[[{]/.test(trimmed)) {
    return { rawText: trimmed };
  }
  try {
    return JSON.parse(trimmed);
  } catch (e) {
    throw badRequest(`请求体不是合法 JSON：${(e as Error).message}`);
  }
}
