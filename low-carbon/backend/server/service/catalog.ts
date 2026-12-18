/**
 * 因子库与方案库的业务层。
 * ------------------------------------------------------------
 * 这一层负责"数据对不对"，HTTP 层只管"请求长什么样"。
 * 所有写入都要过四道关：结构 → 枚举 → 单位 → 引用完整性。
 * 少任何一道，都会出现"页面能跑但数字是错的"这种最难查的问题。
 */

import type { Factor, FactorCategory, FactorType, Scheme } from "../core/types.ts";
import type { FactorLookup } from "../core/engine.ts";
import type { Store } from "../store.ts";
import { badRequest, conflict, notFound, validationFailed } from "../http/errors.ts";
import {
  isPlainObject,
  optionalString,
  requireArray,
  requireEnum,
  requireNumber,
  requireObject,
  requireString,
} from "../http/validate.ts";

export const FACTOR_TYPES: readonly FactorType[] = ["direct", "derived", "proxy", "gap"];

export const CATEGORY_BY_PREFIX: Record<string, FactorCategory> = {
  MAT: "material",
  ENE: "energy",
  TRA: "transport",
  MAC: "machine",
};

/** 每类因子允许的单位。单位错了，计算结果会静默错一个数量级 */
const ALLOWED_UNITS: Record<FactorCategory, string[]> = {
  material: ["kgCO₂e/t", "kgCO2e/t", "tCO₂e/t", "tCO2e/t"],
  transport: ["kgCO₂e/(t·km)", "kgCO2e/(t·km)", "kgCO₂e/(tkm)", "kgCO2e/(tkm)"],
  machine: ["kgCO₂e/台班", "kgCO2e/台班", "kgCO₂e/台时", "kgCO2e/台时"],
  energy: [
    "kgCO₂e/L",
    "kgCO2e/L",
    "kgCO₂e/kWh",
    "kgCO2e/kWh",
    "kgCO₂e/kg",
    "kgCO2e/kg",
    "kgCO₂e/m³",
    "kgCO2e/m³",
  ],
};

const ID_PATTERN = /^[A-Z]{3}-[A-Z0-9]{2,12}-\d{3}$/;
const KEY_PATTERN = /^[A-Z0-9]{1,4}$/;

/* ============================================================
   因子：读
   ============================================================ */

export function categoryOf(id: string): FactorCategory {
  const prefix = id.slice(0, 3);
  const cat = CATEGORY_BY_PREFIX[prefix];
  if (!cat) {
    throw validationFailed(`因子 id 前缀必须是 MAT / ENE / TRA / MAC 之一`, { id });
  }
  return cat;
}

export interface FactorQuery {
  type?: string;
  category?: string;
  q?: string;
  sort?: string;
}

export function listFactors(store: Store, query: FactorQuery): {
  total: number;
  items: Factor[];
  counts: Record<string, number>;
} {
  let items = store.getFactors();

  if (query.type) {
    const t = requireEnum(query.type, "type", FACTOR_TYPES);
    items = items.filter((f) => f.type === t);
  }
  if (query.category) {
    const c = requireEnum(query.category, "category", [
      "material",
      "energy",
      "transport",
      "machine",
    ] as const);
    items = items.filter((f) => categoryOf(f.id) === c);
  }
  if (query.q) {
    const needle = query.q.toLowerCase();
    items = items.filter(
      (f) =>
        f.id.toLowerCase().includes(needle) ||
        f.name.toLowerCase().includes(needle) ||
        f.source.toLowerCase().includes(needle) ||
        (f.note ?? "").toLowerCase().includes(needle),
    );
  }

  const sort = query.sort ?? "seed";
  if (sort === "value") items = [...items].sort((a, b) => b.value - a.value);
  else if (sort === "unc") items = [...items].sort((a, b) => b.unc - a.unc);
  else if (sort === "id") items = [...items].sort((a, b) => a.id.localeCompare(b.id));

  const counts: Record<string, number> = {};
  for (const f of items) {
    const c = categoryOf(f.id);
    counts[c] = (counts[c] ?? 0) + 1;
  }

  return { total: items.length, items, counts };
}

export function getFactorOrThrow(store: Store, id: string): Factor {
  const f = store.getFactor(id);
  if (!f) throw notFound(`因子不存在：${id}`);
  return f;
}

/** 哪些方案用到了这条因子。删除前必须查 */
export function usageOfFactor(store: Store, id: string): {
  id: string;
  usedBy: Array<{ key: string; name: string; where: string; amount: number }>;
} {
  getFactorOrThrow(store, id);
  const usedBy: Array<{ key: string; name: string; where: string; amount: number }> = [];

  for (const s of store.getSchemes()) {
    s.materials.forEach((m, i) => {
      if (m.fid === id) {
        usedBy.push({ key: s.key, name: s.name, where: `materials[${i}]`, amount: m.qty });
      }
    });
    s.shift.forEach((m, i) => {
      if (m.fid === id) {
        usedBy.push({ key: s.key, name: s.name, where: `shift[${i}]`, amount: m.n });
      }
    });
    s.trans.forEach((m, i) => {
      if (m.fid === id) {
        usedBy.push({
          key: s.key,
          name: s.name,
          where: `trans[${i}]`,
          amount: m.ton * m.km,
        });
      }
    });
    // 油耗法固定使用 ENE-DSL-001，也算引用
    if (id === "ENE-DSL-001" && s.fuel.length > 0) {
      usedBy.push({
        key: s.key,
        name: s.name,
        where: "fuel[*]（油耗法固定引用柴油）",
        amount: s.fuel.reduce((a, m) => a + m.lph * m.hours, 0),
      });
    }
  }

  return { id, usedBy };
}

/* ============================================================
   因子：写
   ============================================================ */

function buildFactor(input: unknown, existing?: Factor): Factor {
  const o = requireObject(input, "因子");
  const idRaw = o.id ?? existing?.id;
  const id = requireString(idRaw, "id", { min: 3, max: 24, pattern: ID_PATTERN });
  const category = categoryOf(id);

  const unit = requireString(o.unit ?? existing?.unit, "unit", { min: 1, max: 32 });
  if (!ALLOWED_UNITS[category].includes(unit)) {
    throw validationFailed(
      `单位与分类不匹配：${category} 类只接受 ${ALLOWED_UNITS[category].join(" / ")}`,
      { id, unit, category },
    );
  }

  const factor: Factor = {
    id,
    name: requireString(o.name ?? existing?.name, "name", { min: 1, max: 80 }),
    value: requireNumber(o.value ?? existing?.value, "value", { min: 0, max: 1e9 }),
    unit,
    boundary: requireString(o.boundary ?? existing?.boundary, "boundary", { min: 1, max: 120 }),
    region: requireString(o.region ?? existing?.region ?? "中国", "region", { min: 1, max: 60 }),
    source: requireString(o.source ?? existing?.source, "source", { min: 1, max: 300 }),
    version: requireString(o.version ?? existing?.version ?? "v1.0", "version", { min: 1, max: 40 }),
    unc: requireNumber(o.unc ?? existing?.unc, "unc", { min: 0, max: 1 }),
    type: requireEnum(o.type ?? existing?.type, "type", FACTOR_TYPES),
    alloc: optionalString(o.alloc ?? existing?.alloc, "alloc", { max: 60 }) ?? "—",
    note: optionalString(o.note ?? existing?.note, "note", { max: 800 }),
  };

  if (factor.value <= 0) {
    throw validationFailed("因子数值必须大于 0；若是查不到值，请标 type=gap 并给出保守估计", {
      id,
    });
  }

  return factor;
}

export function createFactor(store: Store, input: unknown): Factor {
  const o = requireObject(input, "因子");
  const id = requireString(o.id, "id", { min: 3, max: 24, pattern: ID_PATTERN });
  if (store.getFactor(id)) throw conflict(`因子已存在：${id}`, { id });
  const factor = buildFactor(input);
  return store.upsertFactor(factor);
}

export function updateFactor(store: Store, id: string, input: unknown): Factor {
  const existing = getFactorOrThrow(store, id);
  const o = requireObject(input, "因子");
  if (o.id !== undefined && o.id !== id) {
    throw badRequest("不允许修改因子 id；请删除后新建", { from: id, to: o.id });
  }
  const factor = buildFactor({ ...o, id }, existing);
  return store.upsertFactor(factor);
}

export function deleteFactor(store: Store, id: string): { id: string; deleted: true } {
  getFactorOrThrow(store, id);
  const usage = usageOfFactor(store, id);
  if (usage.usedBy.length > 0) {
    throw conflict(`因子被 ${usage.usedBy.length} 处方案引用，不能删除`, {
      id,
      usedBy: usage.usedBy,
      hint: "先修改或删除引用它的方案，或改用 PUT 修改数值",
    });
  }
  store.deleteFactor(id);
  return { id, deleted: true };
}

export function resetFactors(store: Store): { count: number; factorRevision: number } {
  const list = store.resetFactors();
  return { count: list.length, factorRevision: store.factorRevision };
}

export interface ImportResult {
  mode: "merge" | "replace";
  received: number;
  imported: number;
  created: number;
  updated: number;
  errors: Array<{ index: number; id?: string; message: string }>;
}

/**
 * 批量导入。默认 merge（有则更新、无则新增）。
 * 单条失败不整体回滚，但会逐条报告——导入外部因子表时，
 * "20 条里错 2 条"比"全部失败"更有用。
 */
export function importFactors(
  store: Store,
  body: unknown,
  mode: "merge" | "replace" = "merge",
): ImportResult {
  const o = requireObject(body, "导入请求");
  let rows: unknown[];

  if (o.csv !== undefined) {
    rows = parseFactorsCsv(requireString(o.csv, "csv", { min: 1, max: 500000 }));
  } else if (o.items !== undefined) {
    rows = requireArray(o.items, "items", 1000);
  } else {
    throw badRequest("导入请求需要 items 数组或 csv 文本");
  }

  const errors: ImportResult["errors"] = [];
  const accepted: Factor[] = [];
  const before = new Set(store.getFactors().map((f) => f.id));

  rows.forEach((row, index) => {
    try {
      const factor = buildFactor(row);
      // 同批次内重复 id 视为错误，避免"后一条静默覆盖前一条"
      if (accepted.some((f) => f.id === factor.id)) {
        throw conflict(`同批次内 id 重复：${factor.id}`);
      }
      accepted.push(factor);
    } catch (e) {
      errors.push({
        index,
        id: isPlainObject(row) && typeof row.id === "string" ? row.id : undefined,
        message: (e as Error).message,
      });
    }
  });

  if (mode === "replace") {
    store.replaceFactors(accepted);
  } else {
    for (const f of accepted) store.upsertFactor(f);
  }

  const created = accepted.filter((f) => !before.has(f.id)).length;
  return {
    mode,
    received: rows.length,
    imported: accepted.length,
    created,
    updated: accepted.length - created,
    errors,
  };
}

/* ============================================================
   因子：CSV
   ============================================================ */

const CSV_HEADER = [
  "id",
  "name",
  "value",
  "unit",
  "boundary",
  "region",
  "source",
  "version",
  "unc",
  "type",
  "alloc",
  "note",
] as const;

/** 极简 CSV 解析：支持双引号包裹、引号转义（""）、逗号与换行 */
export function parseFactorsCsv(text: string): Array<Record<string, string>> {
  const clean = text.replace(/^\uFEFF/, "");
  const rows = splitCsv(clean);
  if (rows.length < 2) throw badRequest("CSV 至少需要表头 + 1 行数据");

  const header = rows[0].map((h) => h.trim());
  const missing = CSV_HEADER.filter((h) => !header.includes(h));
  if (missing.length > 0) {
    throw validationFailed("CSV 缺少必需列", { missing, expected: CSV_HEADER });
  }

  const out: Array<Record<string, unknown>> = [];
  for (let i = 1; i < rows.length; i++) {
    const cells = rows[i];
    if (cells.length === 1 && cells[0].trim() === "") continue;
    const obj: Record<string, unknown> = {};
    header.forEach((h, idx) => {
      const raw = (cells[idx] ?? "").trim();
      // 数值列转成 number，交给 buildFactor 的 requireNumber 校验；
      // 空值保留空字符串，让校验报"必须是数值"而不是静默变 0
      if (h === "value" || h === "unc") {
        obj[h] = raw === "" ? raw : Number(raw);
      } else {
        obj[h] = raw;
      }
    });
    // 空 note 直接丢掉，避免写入空字符串
    if (obj.note === "") delete obj.note;
    out.push(obj);
  }
  return out as Array<Record<string, string>>;
}

function splitCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else if (ch === "\r") {
      // 忽略，\r\n 由 \n 处理
    } else {
      cell += ch;
    }
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

function csvCell(v: string | number | undefined): string {
  const s = v === undefined ? "" : String(v);
  if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function factorsToCsv(list: Factor[]): string {
  const lines = [CSV_HEADER.join(",")];
  for (const f of list) {
    lines.push(
      [
        f.id,
        f.name,
        f.value,
        f.unit,
        f.boundary,
        f.region,
        f.source,
        f.version,
        f.unc,
        f.type,
        f.alloc,
        f.note ?? "",
      ]
        .map(csvCell)
        .join(","),
    );
  }
  return "\uFEFF" + lines.join("\n");
}

/* ============================================================
   方案：读
   ============================================================ */

export function listSchemes(store: Store): Scheme[] {
  return store.getSchemes();
}

export function getSchemeOrThrow(store: Store, key: string): Scheme {
  const s = store.getScheme(key);
  if (!s) throw notFound(`方案不存在：${key}`);
  return s;
}

/* ============================================================
   方案：写
   ============================================================ */

function assertFactorRef(store: Store, fid: string, expect: FactorCategory, where: string): Factor {
  const f = store.getFactor(fid);
  if (!f) throw validationFailed(`${where}: 因子不存在 ${fid}`, { fid, where });
  const cat = categoryOf(f.id);
  if (cat !== expect) {
    throw validationFailed(`${where}: 需要 ${expect} 类因子，${fid} 是 ${cat} 类`, {
      fid,
      where,
      expected: expect,
      got: cat,
    });
  }
  return f;
}

function buildScheme(store: Store, input: unknown, existing?: Scheme): Scheme {
  const o = requireObject(input, "方案");
  const key = requireString(o.key ?? existing?.key, "key", { min: 1, max: 4, pattern: KEY_PATTERN });
  const base = existing ?? { materials: [], fuel: [], shift: [], trans: [] };

  const materialsRaw = o.materials ?? base.materials;
  const fuelRaw = o.fuel ?? base.fuel;
  const shiftRaw = o.shift ?? base.shift;
  const transRaw = o.trans ?? base.trans;

  const materials = requireArray(materialsRaw, "materials", 20).map((m, i) => {
    const r = requireObject(m, `materials[${i}]`);
    const fid = requireString(r.fid, `materials[${i}].fid`, { min: 3, max: 24 });
    assertFactorRef(store, fid, "material", `materials[${i}]`);
    return {
      fid,
      qty: requireNumber(r.qty, `materials[${i}].qty`, { min: 0, max: 1e6 }),
      unit: requireEnum(r.unit, `materials[${i}].unit`, ["kg", "t"] as const),
    };
  });

  const fuel = requireArray(fuelRaw, "fuel", 20).map((m, i) => {
    const r = requireObject(m, `fuel[${i}]`);
    return {
      name: requireString(r.name, `fuel[${i}].name`, { min: 1, max: 40 }),
      lph: requireNumber(r.lph, `fuel[${i}].lph`, { min: 0, max: 1000 }),
      hours: requireNumber(r.hours, `fuel[${i}].hours`, { min: 0, max: 1000 }),
    };
  });

  const shift = requireArray(shiftRaw, "shift", 20).map((m, i) => {
    const r = requireObject(m, `shift[${i}]`);
    const fid = requireString(r.fid, `shift[${i}].fid`, { min: 3, max: 24 });
    assertFactorRef(store, fid, "machine", `shift[${i}]`);
    return {
      fid,
      n: requireNumber(r.n, `shift[${i}].n`, { min: 0, max: 1000 }),
    };
  });

  const trans = requireArray(transRaw, "trans", 20).map((m, i) => {
    const r = requireObject(m, `trans[${i}]`);
    const fid = requireString(r.fid, `trans[${i}].fid`, { min: 3, max: 24 });
    assertFactorRef(store, fid, "transport", `trans[${i}]`);
    return {
      fid,
      ton: requireNumber(r.ton, `trans[${i}].ton`, { min: 0, max: 1e6 }),
      km: requireNumber(r.km, `trans[${i}].km`, { min: 0.001, max: 5000 }),
      ...(optionalString(r.label, `trans[${i}].label`, { max: 40 })
        ? { label: optionalString(r.label, `trans[${i}].label`, { max: 40 }) as string }
        : {}),
    };
  });

  if (materials.length + fuel.length + shift.length + trans.length === 0) {
    throw validationFailed("方案至少要有一项工程量（材料 / 油耗 / 台班 / 运输）", { key });
  }

  const life = requireNumber(o.life ?? existing?.life, "life", { min: 0.1, max: 50 });

  return {
    key,
    name: requireString(o.name ?? existing?.name, "name", { min: 1, max: 40 }),
    criteria: requireString(o.criteria ?? existing?.criteria ?? "未注明", "criteria", {
      min: 1,
      max: 80,
    }),
    life,
    cost: requireNumber(o.cost ?? existing?.cost, "cost", { min: 0, max: 1e6 }),
    materials,
    fuel,
    shift,
    trans,
  };
}

export function createScheme(store: Store, input: unknown): Scheme {
  const o = requireObject(input, "方案");
  const key = requireString(o.key, "key", { min: 1, max: 4, pattern: KEY_PATTERN });
  if (store.getScheme(key)) throw conflict(`方案已存在：${key}`, { key });
  return store.upsertScheme(buildScheme(store, input));
}

export function updateScheme(store: Store, key: string, input: unknown): Scheme {
  const existing = getSchemeOrThrow(store, key);
  const o = requireObject(input, "方案");
  if (o.key !== undefined && o.key !== key) {
    throw badRequest("不允许修改方案 key；请删除后新建", { from: key, to: o.key });
  }
  return store.upsertScheme(buildScheme(store, { ...o, key }, existing));
}

export function deleteScheme(store: Store, key: string): { key: string; deleted: true } {
  getSchemeOrThrow(store, key);
  store.deleteScheme(key);
  return { key, deleted: true };
}

export function resetSchemes(store: Store): Scheme[] {
  return store.resetSchemes();
}

/**
 * 只改四个常用参数，与页面上的输入框一一对应。
 * 运距的联动必须和页面一致：第一条为主材进场距离，其余按 0.67 比例取整，
 * 否则"页面上看到的结果"和"接口返回的结果"会不一样。
 */
export function updateSchemeParams(
  store: Store,
  key: string,
  input: unknown,
): { scheme: Scheme; changed: string[] } {
  const existing = getSchemeOrThrow(store, key);
  const o = requireObject(input, "参数");
  const next: Scheme = JSON.parse(JSON.stringify(existing)) as Scheme;
  const changed: string[] = [];

  if (o.qty !== undefined) {
    const qty = requireNumber(o.qty, "qty", { min: 0, max: 1e6 });
    if (next.materials.length === 0) {
      throw validationFailed("该方案没有材料项，无法设置 qty", { key });
    }
    next.materials[0].qty = qty;
    changed.push("qty");
  }

  if (o.cost !== undefined) {
    next.cost = requireNumber(o.cost, "cost", { min: 0, max: 1e6 });
    changed.push("cost");
  }

  if (o.life !== undefined) {
    const life = requireNumber(o.life, "life", { min: 0, max: 50 });
    // 与前端一致：0 或负数按 0.1 处理，避免除以 0
    next.life = life > 0 ? life : 0.1;
    changed.push("life");
  }

  if (o.km !== undefined) {
    const km = requireNumber(o.km, "km", { min: 0.001, max: 5000 });
    if (next.trans.length === 0) {
      throw validationFailed("该方案没有运输项，无法设置 km", { key });
    }
    next.trans.forEach((t, idx) => {
      if (idx === 0) t.km = km;
      else t.km = Math.max(1, Math.round(km * 0.67));
    });
    changed.push("km");
  }

  if (changed.length === 0) {
    throw badRequest("没有可改的参数；支持 qty / cost / life / km");
  }

  return { scheme: store.upsertScheme(next), changed };
}

/* ============================================================
   工具
   ============================================================ */

/** 把 store 包成引擎需要的查表函数 */
export function makeLookup(store: Store): FactorLookup {
  return (fid: string): Factor => {
    const f = store.getFactor(fid);
    if (!f) throw notFound(`计算引用了不存在的因子：${fid}`);
    return f;
  };
}
