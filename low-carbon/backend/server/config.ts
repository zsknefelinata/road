/**
 * 运行配置：全部从环境变量读，带安全默认值。
 * ------------------------------------------------------------
 * 不读 .env 文件（会多一个解析器），启动参数用环境变量传：
 *   LC_PORT=8787 LC_DATA_DIR=./server/data node server/main.ts
 */

import { resolve } from "node:path";

export interface AppConfig {
  /** 服务版本，写进 /api/health */
  version: string;
  host: string;
  port: number;
  /** 数据落盘目录 */
  dataDir: string;
  /** 静态文件根目录（默认项目根） */
  staticDir: string;
  /** CORS 允许来源，* 表示不限 */
  corsOrigin: string;
  /** 请求体上限，字节 */
  maxBodyBytes: number;
  /** 只读模式：屏蔽所有写接口 */
  readonly: boolean;
  /** 是否输出访问日志 */
  accessLog: boolean;
  /** 每次运行记录最多保留条数 */
  maxRuns: number;
}

function envInt(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) return fallback;
  return n;
}

function envBool(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  return raw === "1" || raw.toLowerCase() === "true";
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const cwd = process.cwd();
  const base: AppConfig = {
    version: "1.0.0",
    host: process.env.LC_HOST ?? "127.0.0.1",
    port: envInt("LC_PORT", envInt("PORT", 8787, 1, 65535), 1, 65535),
    dataDir: resolve(cwd, process.env.LC_DATA_DIR ?? "server/data"),
    staticDir: resolve(cwd, process.env.LC_STATIC_DIR ?? "."),
    corsOrigin: process.env.LC_CORS ?? "*",
    maxBodyBytes: envInt("LC_MAX_BODY", 1024 * 1024, 1024, 32 * 1024 * 1024),
    readonly: envBool("LC_READONLY", false),
    accessLog: envBool("LC_ACCESS_LOG", true),
    maxRuns: envInt("LC_MAX_RUNS", 200, 10, 10000),
  };
  return { ...base, ...overrides };
}
