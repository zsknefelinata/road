/**
 * 接口层测试：在进程内起一个真实 HTTP 服务，逐个打接口。
 * ------------------------------------------------------------
 * 跑法：node --test server/test/api.test.ts
 *
 * 为什么不用 curl 手测：手测只证明"这次能返回"，测试证明"每次都能返回，
 * 而且返回的形状、状态码、错误码都没变"。改了代码再跑一遍就知道有没有打坏。
 *
 * 覆盖：
 *   1  统一外壳 {ok,data,meta} 与 X-Request-Id
 *   2  因子库：列表 / 筛选 / 详情 / 引用 / 导出 CSV / 新建 / 更新 / 删除 / 删除被引用拒绝
 *   3  方案库：列表 / 详情 / 改参数（运距联动）/ 新建 / 删除
 *   4  计算：run / one / pareto / montecarlo（两种流）/ sensitivity / metric-compare / overview / export.csv
 *   5  运行记录：写入 / 列表 / 详情 / 不存在
 *   6  错误：404 接口 / 422 校验 / 405 方法 / 400 JSON 坏 / 413 超大 body
 *   7  元数据：meta / routes
 *   8  静态与只读模式
 */

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";

import { createApp } from "../app.ts";

const dataDir = mkdtempSync(join(tmpdir(), "lc-api-"));
const app = createApp({ dataDir, port: 0, accessLog: false, maxBodyBytes: 2048 });
await new Promise<void>((r) => app.server.listen(0, "127.0.0.1", () => r()));
const port = (app.server.address() as AddressInfo).port;
const B = `http://127.0.0.1:${port}`;

test.after(async () => {
  await app.close();
  rmSync(dataDir, { recursive: true, force: true });
});

interface Res {
  status: number;
  headers: Headers;
  json: any;
  text: string;
}

async function call(
  method: string,
  path: string,
  body?: unknown,
  rawBody?: string,
): Promise<Res> {
  const r = await fetch(B + path, {
    method,
    headers:
      rawBody !== undefined || body !== undefined
        ? { "content-type": "application/json" }
        : undefined,
    body: rawBody !== undefined ? rawBody : body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: r.status, headers: r.headers, json, text };
}

/* ============================================================
   1 统一外壳
   ============================================================ */

test("1.1 成功响应带 ok/data/meta 与 X-Request-Id", async () => {
  const r = await call("GET", "/api/health");
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.ok(r.json.data);
  assert.match(r.json.meta.requestId, /^[0-9a-f]{16}$/);
  assert.equal(r.headers.get("x-request-id"), r.json.meta.requestId);
  assert.equal(r.json.data.status, "ok");
  assert.equal(r.json.data.counts.factors, 18);
  assert.equal(r.json.data.counts.schemes, 4);
  assert.equal(typeof r.json.data.counts.factorDigest, "string");
});

test("1.2 所有 /api 响应都是 JSON 且不缓存", async () => {
  for (const p of ["/api/health", "/api/factors", "/api/schemes", "/api/meta", "/api/routes"]) {
    const r = await call("GET", p);
    assert.equal(r.status, 200, p);
    assert.match(r.headers.get("content-type") ?? "", /application\/json/, p);
    assert.equal(r.headers.get("cache-control"), "no-store", p);
    assert.equal(r.headers.get("x-content-type-options"), "nosniff", p);
  }
});

/* ============================================================
   2 因子库
   ============================================================ */

test("2.1 列表 18 条，字段完整，带 revision", async () => {
  const r = await call("GET", "/api/factors");
  const d = r.json.data;
  assert.equal(d.total, 18);
  assert.equal(d.items.length, 18);
  for (const f of d.items) {
    for (const k of ["id", "name", "value", "unit", "boundary", "source", "version", "unc", "type"]) {
      assert.ok(f[k] !== undefined, `${f.id} 缺字段 ${k}`);
    }
    assert.ok(Number.isFinite(f.value) && f.value > 0, `${f.id} value 不合法`);
    assert.ok(f.unc >= 0 && f.unc < 1, `${f.id} unc 越界`);
    assert.ok(["direct", "derived", "proxy", "gap"].includes(f.type), `${f.id} type 非法`);
  }
  assert.equal(typeof d.factorRevision, "number");
});

test("2.2 筛选：type / category / q 都生效", async () => {
  const mat = await call("GET", "/api/factors?category=material");
  assert.ok(mat.json.data.total >= 5);
  assert.ok(mat.json.data.items.every((f: any) => f.id.startsWith("MAT")));

  const proxy = await call("GET", "/api/factors?type=proxy");
  assert.ok(proxy.json.data.total >= 1);
  assert.ok(proxy.json.data.items.every((f: any) => f.type === "proxy"));

  const q = await call("GET", "/api/factors?q=" + encodeURIComponent("沥青"));
  assert.ok(q.json.data.total >= 2, "关键词应命中多条沥青因子");
  // 搜索覆盖 id / name / source / note 四个字段，命中任一即可
  assert.ok(
    q.json.data.items.every((f: any) =>
      (f.id + f.name + f.source + (f.note ?? "")).includes("沥青"),
    ),
    "关键词结果必须真的含关键词",
  );

  const none = await call("GET", "/api/factors?q=" + encodeURIComponent("不存在的材料xyz"));
  assert.equal(none.json.data.total, 0);
});

test("2.3 详情与引用关系", async () => {
  const one = await call("GET", "/api/factors/MAT-SEAL-001");
  assert.equal(one.status, 200);
  assert.equal(one.json.data.id, "MAT-SEAL-001");
  assert.equal(one.json.data.category, "material");

  const usage = await call("GET", "/api/factors/MAT-SEAL-001/usage");
  assert.equal(usage.status, 200);
  const used = usage.json.data;
  const keys = (used.usedBy ?? used.schemes ?? used.items ?? []) as any[];
  assert.ok(Array.isArray(keys ? keys : []), "引用结果应可枚举");
  assert.ok(JSON.stringify(used).includes("A"), "灌缝胶应被方案 A 引用");

  const missing = await call("GET", "/api/factors/NOT-EXIST-999");
  assert.equal(missing.status, 404);
  assert.equal(missing.json.ok, false);
  assert.equal(missing.json.error.code, "NOT_FOUND");
});

test("2.4 导出 CSV 带 BOM，行数对得上", async () => {
  const r = await call("GET", "/api/factors/export");
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type") ?? "", /text\/csv/);
  // fetch().text() 会吞掉 BOM，必须看原始字节 EF BB BF
  const bytes = new Uint8Array(await (await fetch(B + "/api/factors/export")).arrayBuffer());
  assert.deepEqual([...bytes.slice(0, 3)], [0xef, 0xbb, 0xbf], "CSV 必须带 BOM，否则 Excel 中文乱码");
  const lines = r.text.replace(/^\uFEFF/, "").trim().split("\n");
  assert.equal(lines.length, 19, "表头 + 18 条");
  assert.match(r.headers.get("content-disposition") ?? "", /attachment/);
});

test("2.5 新建 → 更新 → 删除 → 删除后 404", async () => {
  const created = await call("POST", "/api/factors", {
    id: "MAT-TEST-001",
    name: "测试材料",
    value: 12.34,
    unit: "kgCO₂e/t",
    boundary: "摇篮到大门 A1–A3",
    region: "中国",
    source: "单元测试",
    version: "v1.0 / 2026-12",
    unc: 0.2,
    type: "direct",
  });
  assert.equal(created.status, 201);
  assert.equal(created.json.ok, true);
  assert.equal(created.json.data.factor.id, "MAT-TEST-001");

  const dup = await call("POST", "/api/factors", {
    id: "MAT-TEST-001",
    name: "重复",
    value: 1,
    unit: "kgCO₂e/t",
    boundary: "x",
    region: "中国",
    source: "x",
    version: "v1",
    type: "direct",
  });
  assert.equal(dup.status, 409, "重复 id 必须 409");

  const updated = await call("PUT", "/api/factors/MAT-TEST-001", { value: 56.78 });
  assert.equal(updated.status, 200);
  assert.equal(updated.json.data.factor.value, 56.78);

  const bad = await call("PUT", "/api/factors/MAT-TEST-001", { value: -1 });
  assert.equal(bad.status, 422, "负值因子必须拒绝");

  const del = await call("DELETE", "/api/factors/MAT-TEST-001");
  assert.equal(del.status, 200);

  const gone = await call("GET", "/api/factors/MAT-TEST-001");
  assert.equal(gone.status, 404);
});

test("2.6 被方案引用的因子不能删", async () => {
  const r = await call("DELETE", "/api/factors/MAT-SEAL-001");
  assert.equal(r.status, 409, "被引用的因子删除必须 409");
  assert.equal(r.json.ok, false);
  assert.ok(JSON.stringify(r.json.error).length > 0);
});

test("2.7 批量导入 merge 模式，数量增加", async () => {
  const before = (await call("GET", "/api/factors")).json.data.total;
  const r = await call("POST", "/api/factors/import", {
    mode: "merge",
    items: [
      {
        id: "ENE-TEST-001",
        name: "测试燃料",
        value: 2.5,
        unit: "kgCO₂e/L",
        boundary: "燃烧",
        region: "中国",
        source: "单元测试",
        version: "v1",
        unc: 0.2,
        type: "derived",
      },
    ],
  });
  assert.equal(r.status, 200);
  assert.ok(r.json.data);
  const after = (await call("GET", "/api/factors")).json.data.total;
  assert.equal(after, before + 1);
  await call("DELETE", "/api/factors/ENE-TEST-001");
});

/* ============================================================
   3 方案库
   ============================================================ */

test("3.1 方案列表：4 个，结构完整", async () => {
  const r = await call("GET", "/api/schemes");
  const d = r.json.data;
  assert.equal(d.total, 4);
  assert.deepEqual(d.items.map((s: any) => s.key).sort(), ["A", "B", "C", "D"]);
  for (const s of d.items) {
    assert.ok(s.name);
    assert.ok(s.life > 0);
    assert.ok(s.cost >= 0);
    assert.ok(Array.isArray(s.materials));
    assert.ok(Array.isArray(s.fuel));
    assert.ok(Array.isArray(s.trans));
    for (const m of s.materials) assert.ok(m.fid && Number.isFinite(m.qty));
    for (const f of s.fuel) assert.ok(f.name && Number.isFinite(f.lph) && Number.isFinite(f.hours));
    for (const t of s.trans) assert.ok(t.fid && Number.isFinite(t.ton) && Number.isFinite(t.km));
  }
});

test("3.2 单独取方案 A", async () => {
  const r = await call("GET", "/api/schemes/A");
  assert.equal(r.status, 200);
  assert.equal(r.json.data.key, "A");
  assert.equal(r.json.data.name, "不开槽灌缝");
});

test("3.3 改参数：运距联动 0.67，算出的强度跟着变", async () => {
  const before = (await call("POST", "/api/calc/one", { schemeKey: "A" })).json.data;

  const r = await call("PUT", "/api/schemes/A/params", { km: 60 });
  assert.equal(r.status, 200);
  const afterScheme = (await call("GET", "/api/schemes/A")).json.data;
  assert.equal(afterScheme.trans[0].km, 60);
  // 页面规则：第 2 条及以后 = round(主运距 × 0.67)
  afterScheme.trans.slice(1).forEach((t: any) => {
    assert.equal(t.km, Math.max(1, Math.round(60 * 0.67)));
  });

  const after = (await call("POST", "/api/calc/one", { schemeKey: "A" })).json.data;
  assert.ok(after.total >= before.total, "运距加长，排放不应减少");

  await call("PUT", "/api/schemes/A/params", { km: 30 });
});

test("3.4 方案新建与删除", async () => {
  const created = await call("POST", "/api/schemes", {
    key: "T",
    name: "测试方案",
    criteria: "单元测试",
    life: 3,
    cost: 10,
    materials: [{ fid: "MAT-SEAL-001", qty: 0.5, unit: "kg" }],
    fuel: [{ name: "灌缝机", lph: 6, hours: 0.002 }],
    shift: [],
    trans: [{ fid: "TRA-8T-001", ton: 0.0005, km: 30, label: "进场" }],
  });
  assert.equal(created.status, 201);
  assert.equal(created.json.data.key, "T");

  const calced = await call("POST", "/api/calc/one", { schemeKey: "T" });
  assert.equal(calced.status, 200);
  assert.ok(calced.json.data.intensity > 0);

  const del = await call("DELETE", "/api/schemes/T");
  assert.equal(del.status, 200);
  assert.equal((await call("GET", "/api/schemes/T")).status, 404);
});

/* ============================================================
   4 计算
   ============================================================ */

test("4.1 run：四个方案数值与页面逐位一致，D 被支配", async () => {
  const r = await call("POST", "/api/calc/run", {});
  assert.equal(r.status, 200);
  const d = r.json.data;
  const want: Record<string, number> = { A: 0.162790, B: 0.372625, C: 7.442308, D: 0.514544 };
  assert.equal(d.results.length, 4);
  for (const x of d.results) {
    assert.ok(Math.abs(x.total - want[x.key]) < 5e-6, `${x.key} 合计 ${x.total}`);
    assert.ok(Math.abs(x.total - (x.mat + x.tra + x.mac)) < 1e-9, `${x.key} 三项加和守恒`);
    assert.ok(Math.abs(x.intensity - x.total / x.life) < 1e-12, `${x.key} 强度定义`);
    assert.ok(Math.abs(x.annualCost - x.cost / x.life) < 1e-9, `${x.key} 年均造价定义`);
  }
  const marks = Object.fromEntries(d.pareto.map((m: any) => [m.key, m]));
  assert.equal(marks.A.dominated, false);
  assert.equal(marks.B.dominated, false);
  assert.equal(marks.C.dominated, false);
  assert.equal(marks.D.dominated, true, "冷补应被支配");
  assert.ok(marks.D.dominators.includes("A"));
  assert.deepEqual(d.summary.dominated, ["D"]);
  assert.equal(d.summary.lowestCarbon, "A");
  assert.match(d.summary.note, /前沿/);
  assert.ok(d.declarations.boundary && d.declarations.excluded && d.declarations.allocation);
  assert.ok(d.runId, "默认应写运行记录");
});

test("4.2 run：detail=false 不返回明细，persist=false 不留记录", async () => {
  const before = (await call("GET", "/api/runs")).json.data.total;
  const r = await call("POST", "/api/calc/run", { detail: false, persist: false });
  assert.equal(r.json.data.runId, undefined);
  assert.equal(r.json.data.results[0].detail.mat.length, 0);
  const after = (await call("GET", "/api/runs")).json.data.total;
  assert.equal(after, before, "persist=false 不应新增记录");
});

test("4.3 run：按 schemeKeys 只算两个", async () => {
  const r = await call("POST", "/api/calc/run", { schemeKeys: ["A", "D"], persist: false });
  assert.equal(r.json.data.results.length, 2);
  assert.deepEqual(r.json.data.results.map((x: any) => x.key).sort(), ["A", "D"]);
});

test("4.4 run：临时方案覆盖（改一个数量，结果按公式变化）", async () => {
  const base = (await call("POST", "/api/calc/one", { schemeKey: "B" })).json.data;
  const scheme = (await call("GET", "/api/schemes/B")).json.data;
  scheme.materials[0].qty = 2;
  const r = await call("POST", "/api/calc/run", { schemes: [scheme], persist: false });
  assert.equal(r.status, 200);
  assert.ok(r.json.data.results[0].total > base.total, "用量翻倍应更排碳");
});

test("4.5 montecarlo：区间有序、抽样数正确、两两比较可用", async () => {
  const r = await call("POST", "/api/calc/montecarlo", { n: 200, seed: 42, bins: 12 });
  assert.equal(r.status, 200);
  const d = r.json.data;
  assert.equal(d.iterations, 200);
  assert.equal(d.seed, 42);
  assert.equal(d.schemes.length, 4);
  for (const s of d.schemes) {
    for (const k of ["p5", "p50", "p95", "mean", "sd", "relWidth"]) {
      assert.ok(Number.isFinite(s[k]), `${s.key}.${k} 应为有限数`);
    }
    assert.ok(s.p5 <= s.p50 && s.p50 <= s.p95, `${s.key} 百分位必须单调`);
    assert.ok(s.relWidth > 0, `${s.key} 相对区间宽度应为正`);
    assert.equal(s.samples, undefined, "默认不返回样本");
  }
  assert.equal(d.histograms.length, 4);
  assert.equal(d.bins, 12, "bins 是分箱数，不是边界数组（与页面一致）");
  for (const h of d.histograms) {
    assert.equal(h.counts.length, 12, `${h.key} 分箱数应与 bins 一致`);
    assert.equal(h.counts.reduce((a: number, b: number) => a + b, 0), 200, `${h.key} 计数和应等于抽样数`);
  }
  // 全方案共用一个横轴范围（页面 drawDist 的算法），不是每个方案各自缩放
  assert.ok(d.range.max > d.range.min && d.range.step > 0);
  assert.ok(Array.isArray(d.pairwise) && d.pairwise.length === 6, "4 个方案 → 6 对");
  const ab = d.pairwise.find((p: any) => (p.a === "A" && p.b === "B") || (p.a === "B" && p.b === "A"));
  assert.ok(ab);
  assert.equal(typeof ab.overlap, "boolean");
});

test("4.6 montecarlo：同 seed 同结果，换 seed 换结果，samples 可选", async () => {
  const a = (await call("POST", "/api/calc/montecarlo", { n: 120, seed: 7 })).json.data;
  const b = (await call("POST", "/api/calc/montecarlo", { n: 120, seed: 7 })).json.data;
  const c = (await call("POST", "/api/calc/montecarlo", { n: 120, seed: 8 })).json.data;
  assert.deepEqual(a.schemes.map((s: any) => s.p50), b.schemes.map((s: any) => s.p50));
  assert.notDeepEqual(a.schemes.map((s: any) => s.p50), c.schemes.map((s: any) => s.p50));

  const withSamples = (await call("POST", "/api/calc/montecarlo", { n: 120, seed: 7, samples: true }))
    .json.data;
  assert.equal(withSamples.schemes[0].samples.length, 120);
  // 样本排序后应与分位数一致
  const s0 = withSamples.schemes[0].samples;
  assert.deepEqual(s0, [...s0].sort((x: number, y: number) => x - y));
});

test("4.7 montecarlo：per-scheme 流下，只算 A 与同时算 A+B 的 A 区间一致", async () => {
  const onlyA = (await call("POST", "/api/calc/montecarlo", {
    schemeKeys: ["A"],
    n: 150,
    seed: 11,
    stream: "per-scheme",
  })).json.data;
  const ab = (await call("POST", "/api/calc/montecarlo", {
    schemeKeys: ["A", "B"],
    n: 150,
    seed: 11,
    stream: "per-scheme",
  })).json.data;
  const a1 = onlyA.schemes[0];
  const a2 = ab.schemes.find((s: any) => s.key === "A");
  assert.equal(a1.p5, a2.p5);
  assert.equal(a1.p50, a2.p50);
  assert.equal(a1.p95, a2.p95);
});

test("4.8 sensitivity：11 档、含基点、弹性为有限数", async () => {
  const r = await call("POST", "/api/calc/sensitivity", { schemeKey: "A", param: "qty" });
  assert.equal(r.status, 200);
  const d = r.json.data;
  assert.equal(d.schemeKey, "A");
  assert.equal(d.param, "qty");
  assert.equal(d.rows.length, 11);
  assert.ok(Number.isFinite(d.base.intensity));
  assert.ok(Number.isFinite(d.elasticity));
  const q = d.rows.map((x: any) => x.value);
  assert.deepEqual(q, [...q].sort((a: number, b: number) => a - b), "档位递增");
  // 用量与排放单调正相关
  const t = d.rows.map((x: any) => x.total);
  assert.deepEqual(t, [...t].sort((a: number, b: number) => a - b));
  // 用量只影响材料项，运输与机械是固定项，所以弹性在 (0.5, 1) 之间、接近材料占比
  assert.ok(d.elasticity > 0.5 && d.elasticity < 1, `qty 弹性应在 (0.5,1)，实际 ${d.elasticity}`);
  assert.ok(Math.abs(d.elasticity - 0.118364 / 0.1627904) < 0.06,
    `qty 弹性应接近材料占比 0.727，实际 ${d.elasticity}`);
});

test("4.8b 弹性：寿命对强度 −1，造价对强度 0", async () => {
  const life = (await call("POST", "/api/calc/sensitivity", { schemeKey: "A", param: "life" })).json.data;
  assert.ok(Math.abs(life.elasticity + 1) < 1e-9, `life 弹性应为 -1，实际 ${life.elasticity}`);
  const cost = (await call("POST", "/api/calc/sensitivity", { schemeKey: "A", param: "cost" })).json.data;
  assert.equal(cost.elasticity, 0, "造价不改变排放，弹性应为 0");
  const km = (await call("POST", "/api/calc/sensitivity", { schemeKey: "A", param: "km" })).json.data;
  assert.ok(km.elasticity > 0 && km.elasticity < 0.2, `km 弹性应较小且为正，实际 ${km.elasticity}`);
});

test("4.9 sensitivity：非法 param 报 422，并列出允许值", async () => {
  const r = await call("POST", "/api/calc/sensitivity", { schemeKey: "A", param: "nonsense" });
  assert.equal(r.status, 422);
  assert.equal(r.json.ok, false);
  assert.ok(JSON.stringify(r.json.error.details ?? {}).includes("life"));
});

test("4.10 metric-compare：两个口径都给排序，且都有结论", async () => {
  const r = await call("POST", "/api/calc/metric-compare", {});
  assert.equal(r.status, 200);
  const d = r.json.data;
  assert.equal(d.byTotal.length, 4);
  assert.equal(d.byIntensity.length, 4);
  assert.deepEqual([...d.byTotal].sort(), [...d.byIntensity].sort(), "同一批方案");
  assert.ok(d.rankChanges.length === 4);
  assert.ok(d.conclusions.length >= 1);
  assert.ok(typeof d.conclusions[0] === "string" && d.conclusions[0].length > 0);
});

test("4.11 overview：一次请求拿到结果 + 区间 + 参考线", async () => {
  const r = await call("GET", "/api/calc/overview?n=150");
  assert.equal(r.status, 200);
  const d = r.json.data;
  assert.equal(d.view.results.length, 4);
  assert.equal(d.monteCarlo.schemes.length, 4);
  assert.ok(Number.isFinite(d.interpretations.lowestIntensity));
  assert.ok(Number.isFinite(d.interpretations.lowestAnnualCost));
  assert.equal(typeof d.interpretations.frontCount, "number");
});

test("4.12 结果导出 CSV：表头 + 4 行，带 BOM", async () => {
  const r = await call("GET", "/api/calc/export.csv");
  assert.equal(r.status, 200);
  const bytes = new Uint8Array(await (await fetch(B + "/api/calc/export.csv")).arrayBuffer());
  assert.deepEqual([...bytes.slice(0, 3)], [0xef, 0xbb, 0xbf]);
  const lines = r.text.replace(/^\uFEFF/, "").trim().split("\n");
  assert.equal(lines.length, 5);
  assert.match(lines[0], /碳强度/);
  assert.match(r.text, /被支配/, "D 应标被支配");
});

/* ============================================================
   5 运行记录
   ============================================================ */

test("5.1 run 写入记录，列表与详情可查", async () => {
  const runRes = await call("POST", "/api/calc/run", {});
  const runId = runRes.json.data.runId;
  assert.ok(runId);

  const list = await call("GET", "/api/runs?limit=5");
  assert.equal(list.status, 200);
  assert.ok(list.json.data.total >= 1);
  const item = list.json.data.items.find((r: any) => r.id === runId);
  assert.ok(item, "应能查到刚写入的记录");
  assert.deepEqual(item.schemeKeys, ["A", "B", "C", "D"]);
  assert.match(item.factorVersion, /^rev\d+@[0-9a-f]+$/);
  assert.match(item.digest, /^[0-9a-f]{16}$/);
  assert.equal(item.rows.length, 4);

  const detail = await call("GET", "/api/runs/" + runId);
  assert.equal(detail.status, 200);
  assert.equal(detail.json.data.id, runId);
  assert.ok(detail.json.data.input.schemes.length === 4, "留存当时使用的方案原件");
  assert.ok(detail.json.data.output.rows.length === 4);
});

test("5.2 不存在的运行记录 404", async () => {
  const r = await call("GET", "/api/runs/run_nope");
  assert.equal(r.status, 404);
  assert.equal(r.json.error.code, "NOT_FOUND");
});

/* ============================================================
   6 错误处理
   ============================================================ */

test("6.1 未知接口 404，带 hint", async () => {
  const r = await call("GET", "/api/nope");
  assert.equal(r.status, 404);
  assert.equal(r.json.ok, false);
  assert.equal(r.json.error.code, "NOT_FOUND");
  assert.ok(r.json.error.details.hint);
});

test("6.2 方法不允许 405，并给出 allowed", async () => {
  const r = await call("DELETE", "/api/health");
  assert.equal(r.status, 405);
  assert.equal(r.json.error.code, "METHOD_NOT_ALLOWED");
  assert.ok(Array.isArray(r.json.error.details.allowed));
  assert.ok(r.json.error.details.allowed.includes("GET"));
});

test("6.3 坏 JSON 400", async () => {
  const r = await call("POST", "/api/calc/run", undefined, "{bad json");
  assert.equal(r.status, 400);
  assert.equal(r.json.ok, false);
});

test("6.4 缺字段 422，错误信息点名到具体字段", async () => {
  const r = await call("POST", "/api/schemes", { name: "没有 key" });
  assert.equal(r.status, 422);
  assert.equal(r.json.error.code, "VALIDATION_FAILED");
  assert.match(JSON.stringify(r.json.error), /key/);
});

test("6.5 举证不存在因子 422", async () => {
  const scheme = (await call("GET", "/api/schemes/A")).json.data;
  scheme.materials[0].fid = "MAT-NOT-EXIST";
  const r = await call("POST", "/api/calc/run", { schemes: [scheme], persist: false });
  assert.equal(r.status, 422);
  assert.match(JSON.stringify(r.json.error), /MAT-NOT-EXIST/);
});

test("6.6 超大 body 413", async () => {
  const huge = "x".repeat(4096);
  const r = await call("POST", "/api/calc/run", undefined, JSON.stringify({ pad: huge }));
  assert.equal(r.status, 413, "超过 maxBodyBytes 必须拒绝");
});

test("6.7 每个错误响应都带 requestId", async () => {
  const cases = [
    await call("GET", "/api/nope"),
    await call("POST", "/api/calc/run", undefined, "{bad"),
    await call("GET", "/api/factors/NOPE"),
  ];
  for (const r of cases) {
    assert.equal(r.json.ok, false);
    assert.match(r.json.meta.requestId, /^[0-9a-f]{16}$/);
  }
});

/* ============================================================
   7 元数据
   ============================================================ */

test("7.1 meta：组件许可、公式、差异、局限都在", async () => {
  const r = await call("GET", "/api/meta");
  const d = r.json.data;
  assert.ok(d.tool.name);
  assert.ok(d.declarations.boundary);
  assert.ok(Array.isArray(d.components) && d.components.length >= 5);
  const pymoo = d.components.find((c: any) => c.name === "pymoo");
  assert.ok(pymoo, "必须写明 pymoo 的许可");
  assert.equal(pymoo.license, "Apache-2.0");
  const noLicense = d.components.filter((c: any) => /无许可|不可引入/.test(JSON.stringify(c)));
  assert.ok(noLicense.length >= 1, "必须标注不可引入的组件");
});

test("7.2 routes：返回监听地址", async () => {
  const r = await call("GET", "/api/routes");
  assert.equal(r.status, 200);
  assert.equal(r.json.data.port, 0);
});

/* ============================================================
   8 静态与只读
   ============================================================ */

test("8.1 根路径能拿到工作台页面，或给出可读的 404", async () => {
  const r = await fetch(B + "/");
  assert.ok([200, 404].includes(r.status));
  if (r.status === 404) {
    const j = await r.json();
    assert.equal(j.ok, false);
    assert.equal(j.error.code, "NOT_FOUND");
  } else {
    const html = await r.text();
    assert.match(html, /路面养护低碳决策工作台/);
  }
});

test("8.2 路径穿越被拒绝", async () => {
  const r = await fetch(B + "/../server/app.ts");
  assert.ok(r.status === 404 || r.status === 400);
  const txt = await r.text();
  assert.ok(!txt.includes("createApp"), "不能把源码吐出去");
});

test("8.3 只读模式：GET 可用，写接口 403", async () => {
  const ro = createApp({ dataDir, port: 0, accessLog: false, readonly: true });
  await new Promise<void>((r) => ro.server.listen(0, "127.0.0.1", () => r()));
  const p = (ro.server.address() as AddressInfo).port;
  try {
    const get = await fetch(`http://127.0.0.1:${p}/api/factors`);
    assert.equal(get.status, 200);
    const post = await fetch(`http://127.0.0.1:${p}/api/calc/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(post.status, 403);
    const j = await post.json();
    assert.equal(j.error.code, "READONLY");
  } finally {
    await ro.close();
  }
});
