/**
 * 持久化层：JSON 文件 + 原子写。
 * ------------------------------------------------------------
 * 为什么不用数据库：这个后端存的是 18 条因子、4 个方案、若干次运行记录，
 * 一个文件就够；上 SQLite 反而让部署多一道门槛。
 *
 * 为什么用同步写：数据量小到可以忽略阻塞，换来的是"不会出现两次写交叉"。
 * 原子性靠 writeFile(tmp) + rename：rename 在同分区是原子操作，
 * 进程被杀也不会留下半截 JSON。
 */

import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
  copyFileSync,
} from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";

import type { Factor, RunRecord, Scheme } from "./core/types.ts";
import { cloneSeedFactors, cloneSeedSchemes } from "./core/seed.ts";

const SCHEMA_VERSION = 1;

interface StateFile {
  schemaVersion: number;
  createdAt: string;
  updatedAt: string;
  /** 因子表版本号，每次改动自增，用于标记运行记录的口径 */
  factorRevision: number;
}

export class Store {
  readonly dataDir: string;
  private factors: Factor[] = [];
  private schemes: Scheme[] = [];
  private runs: RunRecord[] = [];
  private state: StateFile;
  private maxRuns = 200;

  constructor(dataDir: string, options: { maxRuns?: number } = {}) {
    this.dataDir = dataDir;
    this.maxRuns = options.maxRuns ?? 200;
    this.state = {
      schemaVersion: SCHEMA_VERSION,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      factorRevision: 0,
    };
  }

  /* ---------- 初始化 ---------- */

  init(): void {
    if (!existsSync(this.dataDir)) mkdirSync(this.dataDir, { recursive: true });

    const state = this.loadJson<StateFile | null>("state.json", null);
    if (state && state.schemaVersion === SCHEMA_VERSION) this.state = state;

    const factors = this.loadJson<Factor[] | null>("factors.json", null);
    this.factors = Array.isArray(factors) && factors.length > 0 ? factors : cloneSeedFactors();

    const schemes = this.loadJson<Scheme[] | null>("schemes.json", null);
    this.schemes = Array.isArray(schemes) && schemes.length > 0 ? schemes : cloneSeedSchemes();

    const runs = this.loadJson<RunRecord[] | null>("runs.json", null);
    this.runs = Array.isArray(runs) ? runs.slice(-this.maxRuns) : [];

    // 首次启动落盘，保证下一次重启读的是文件而不是内存
    this.persistState();
    this.persistFactors();
    this.persistSchemes();
    this.persistRuns();
  }

  /* ---------- 因子 ---------- */

  getFactors(): Factor[] {
    return clone(this.factors);
  }

  getFactor(id: string): Factor | undefined {
    const f = this.factors.find((x) => x.id === id);
    return f ? clone(f) : undefined;
  }

  upsertFactor(factor: Factor): Factor {
    const idx = this.factors.findIndex((x) => x.id === factor.id);
    if (idx >= 0) this.factors[idx] = clone(factor);
    else this.factors.push(clone(factor));
    this.touchFactorRevision();
    this.persistFactors();
    return clone(factor);
  }

  deleteFactor(id: string): boolean {
    const idx = this.factors.findIndex((x) => x.id === id);
    if (idx < 0) return false;
    this.factors.splice(idx, 1);
    this.touchFactorRevision();
    this.persistFactors();
    return true;
  }

  replaceFactors(list: Factor[]): void {
    this.factors = clone(list);
    this.touchFactorRevision();
    this.persistFactors();
  }

  resetFactors(): Factor[] {
    this.factors = cloneSeedFactors();
    this.touchFactorRevision();
    this.persistFactors();
    return this.getFactors();
  }

  get factorRevision(): number {
    return this.state.factorRevision;
  }

  /** 因子表指纹：18 条 id+value 的 sha256 前 12 位，写进运行记录 */
  factorDigest(): string {
    const text = this.factors
      .map((f) => `${f.id}:${f.value}:${f.version}`)
      .sort()
      .join("|");
    return createHash("sha256").update(text).digest("hex").slice(0, 12);
  }

  /* ---------- 方案 ---------- */

  getSchemes(): Scheme[] {
    return clone(this.schemes);
  }

  getScheme(key: string): Scheme | undefined {
    const s = this.schemes.find((x) => x.key === key);
    return s ? clone(s) : undefined;
  }

  upsertScheme(scheme: Scheme): Scheme {
    const idx = this.schemes.findIndex((x) => x.key === scheme.key);
    if (idx >= 0) this.schemes[idx] = clone(scheme);
    else this.schemes.push(clone(scheme));
    this.persistSchemes();
    return clone(scheme);
  }

  deleteScheme(key: string): boolean {
    const idx = this.schemes.findIndex((x) => x.key === key);
    if (idx < 0) return false;
    this.schemes.splice(idx, 1);
    this.persistSchemes();
    return true;
  }

  replaceSchemes(list: Scheme[]): void {
    this.schemes = clone(list);
    this.persistSchemes();
  }

  resetSchemes(): Scheme[] {
    this.schemes = cloneSeedSchemes();
    this.persistSchemes();
    return this.getSchemes();
  }

  /* ---------- 运行记录 ---------- */

  addRun(record: RunRecord): RunRecord {
    this.runs.push(clone(record));
    if (this.runs.length > this.maxRuns) {
      this.runs = this.runs.slice(-this.maxRuns);
    }
    this.persistRuns();
    return clone(record);
  }

  listRuns(limit: number): RunRecord[] {
    const n = Math.max(1, Math.min(limit, this.runs.length || 1));
    return clone(this.runs.slice(-n).reverse());
  }

  getRun(id: string): RunRecord | undefined {
    const r = this.runs.find((x) => x.id === id);
    return r ? clone(r) : undefined;
  }

  /* ---------- 落盘细节 ---------- */

  private touchFactorRevision(): void {
    this.state.factorRevision += 1;
    this.state.updatedAt = new Date().toISOString();
    this.persistState();
  }

  private loadJson<T>(file: string, fallback: T): T {
    const abs = join(this.dataDir, file);
    if (!existsSync(abs)) return fallback;
    try {
      return JSON.parse(readFileSync(abs, "utf8")) as T;
    } catch {
      // 文件损坏：备份后回退到默认值，避免整个服务起不来
      try {
        copyFileSync(abs, `${abs}.corrupt-${Date.now()}`);
      } catch {
        /* 备份失败也不影响启动 */
      }
      return fallback;
    }
  }

  private writeJsonAtomic(file: string, data: unknown): void {
    const abs = join(this.dataDir, file);
    const tmp = `${abs}.tmp-${process.pid}`;
    writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
    renameSync(tmp, abs);
  }

  private persistState(): void {
    this.writeJsonAtomic("state.json", this.state);
  }

  private persistFactors(): void {
    this.writeJsonAtomic("factors.json", this.factors);
  }

  private persistSchemes(): void {
    this.writeJsonAtomic("schemes.json", this.schemes);
  }

  private persistRuns(): void {
    this.writeJsonAtomic("runs.json", this.runs);
  }

  stats(): { factors: number; schemes: number; runs: number; factorRevision: number } {
    return {
      factors: this.factors.length,
      schemes: this.schemes.length,
      runs: this.runs.length,
      factorRevision: this.state.factorRevision,
    };
  }
}

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}
