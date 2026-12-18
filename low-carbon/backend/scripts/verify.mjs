/**
 * 一键复现验证：把这篇网页的「标准答案」重算一遍。
 * ------------------------------------------------------------
 * 它做的事：
 *   1. 用随机空闲端口起一个真实的后端进程（数据目录用系统临时目录，不碰项目文件）
 *   2. 打一遍关键接口，核对下面这些黄金数字
 *   3. 关掉进程、清理临时目录
 *   4. 全部通过退出码 0，否则 1
 *
 * 为什么要有这个脚本：别人拿到代码，不需要相信文档里的数，
 * 跑一次 `node scripts/verify.mjs` 就能自己看到同样的结果。
 *
 * 用法：node scripts/verify.mjs
 */

import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const EXE = process.execPath;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const f6 = (n) => Number(n).toFixed(6);
const f3 = (n) => Number(n).toFixed(3);

/* ---------- 黄金数字（来自工作台页面，逐位一致） ---------- */
const GOLD = {
  totals: { A: 0.162790, B: 0.372625, C: 7.442308, D: 0.514544 },
  // seed=42、1000 次、三角分布
  mc: {
    A: { p5: 0.053156, p50: 0.065525, p95: 0.082621 },
    B: { p5: 0.075251, p50: 0.094392, p95: 0.119411 },
    C: { p5: 1.038705, p50: 1.260250, p95: 1.561769 },
    D: { p5: 0.205446, p50: 0.262656, p95: 0.338184 },
  },
  // 1000 次抽样下：只有 A 与 B 的 P5–P95 区间重叠
  overlap: { AB: true, AC: false, AD: false, BC: false, BD: false, CD: false },
};

function getFreePort() {
  return new Promise((ok, fail) => {
    const s = createServer();
    s.once("error", fail);
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => ok(p));
    });
  });
}

async function main() {
  const port = await getFreePort();
  const dataDir = mkdtempSync(join(tmpdir(), "lc-verify-"));
  const base = `http://127.0.0.1:${port}`;

  console.log("");
  console.log("  路面养护低碳决策工作台 · 复现验证");
  console.log("  ─────────────────────────────────────────────────────────────");
  console.log(`  端口    ${port}`);
  console.log(`  数据    ${dataDir}`);
  console.log(`  代码    ${ROOT}`);
  console.log("");

  const child = spawn(EXE, ["server/main.ts"], {
    cwd: ROOT,
    env: {
      ...process.env,
      LC_PORT: String(port),
      LC_DATA_DIR: dataDir,
      LC_ACCESS_LOG: "0",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let childOut = "";
  let childErr = "";
  child.stdout.on("data", (d) => (childOut += d.toString()));
  child.stderr.on("data", (d) => (childErr += d.toString()));

  const cleanup = async () => {
    if (!child.killed) {
      child.kill();
      await Promise.race([new Promise((r) => child.once("exit", r)), wait(1500)]);
    }
    try {
      rmSync(dataDir, { recursive: true, force: true });
    } catch {
      /* 清理失败不影响验证结论 */
    }
  };

  /* 等健康检查就绪 */
  let ready = false;
  for (let i = 0; i < 60; i++) {
    if (child.exitCode !== null) break;
    try {
      const r = await fetch(`${base}/api/health`);
      if (r.ok) {
        ready = true;
        break;
      }
    } catch {
      /* 还没起来，继续等 */
    }
    await wait(250);
  }

  if (!ready) {
    console.log("  [失败] 后端没有启动起来。");
    if (childErr) console.log("\n  --- 子进程 stderr ---\n" + childErr.slice(0, 1200));
    if (childOut) console.log("\n  --- 子进程 stdout ---\n" + childOut.slice(0, 1200));
    await cleanup();
    process.exit(1);
  }

  let pass = 0;
  let fail = 0;
  const check = (name, cond, detail = "") => {
    if (cond) pass++;
    else fail++;
    console.log(`  ${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`);
  };

  const call = async (method, path, body) => {
    const r = await fetch(base + path, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* CSV / HTML */
    }
    return { status: r.status, headers: r.headers, text, json };
  };

  try {
    /* 1 外壳与健康检查 */
    const health = await call("GET", "/api/health");
    check(
      "1  /api/health 返回统一外壳，种子数据 18 因子 / 4 方案",
      health.status === 200 &&
        health.json?.ok === true &&
        health.json?.data?.counts?.factors === 18 &&
        health.json?.data?.counts?.schemes === 4,
      `因子 ${health.json?.data?.counts?.factors} · 方案 ${health.json?.data?.counts?.schemes}`,
    );

    /* 2 根路径能打开页面 */
    const home = await call("GET", "/");
    check(
      "2  GET / 返回工作台页面",
      home.status === 200 && home.text.includes("路面养护低碳决策工作台"),
      `${home.text.length} 字节`,
    );

    /* 3 源码目录不可下载 */
    const leak = await call("GET", "/server/app.ts");
    check("3  GET /server/app.ts 被拒绝（源码不对外）", leak.status === 404, `status ${leak.status}`);

    /* 4 四方案点值 */
    const run = await call("POST", "/api/calc/run", {});
    const rows = run.json?.data?.results ?? [];
    const totalOk =
      rows.length === 4 &&
      rows.every((r) => f6(r.total) === GOLD.totals[r.key].toFixed(6)) &&
      rows.every((r) => Math.abs(r.total - (r.mat + r.tra + r.mac)) < 1e-9);
    check(
      "4  POST /api/calc/run 四方案合计与页面逐位一致",
      totalOk,
      rows.map((r) => `${r.key}=${f6(r.total)}`).join(" "),
    );

    /* 5 帕累托：A/B/C 前沿，D 被支配 */
    const marks = Object.fromEntries((run.json?.data?.pareto ?? []).map((p) => [p.key, p]));
    check(
      "5  帕累托：A/B/C 在前沿，D 被 A、B 支配",
      marks.A && marks.B && marks.C &&
        !marks.A.dominated && !marks.B.dominated && !marks.C.dominated &&
        marks.D?.dominated === true && marks.D.dominators.includes("A"),
      marks.D ? `D 被 ${marks.D.dominators.join("、")} 支配` : "缺少 D",
    );

    /* 6 碳强度定义 */
    const intOk = rows.every((r) => Math.abs(r.intensity - r.total / r.life) < 1e-12);
    check(
      "6  碳强度 = 合计 ÷ 寿命，年均造价 = 造价 ÷ 寿命",
      intOk && rows.every((r) => Math.abs(r.annualCost - r.cost / r.life) < 1e-9),
      rows.map((r) => `${r.key}=${r.intensity.toFixed(4)}`).join(" "),
    );

    /* 7 蒙特卡洛区间（seed=42, n=1000） */
    const mc = await call("POST", "/api/calc/montecarlo", { n: 1000, seed: 42 });
    const ms = Object.fromEntries((mc.json?.data?.schemes ?? []).map((s) => [s.key, s]));
    const mcOk =
      ["A", "B", "C", "D"].every(
        (k) =>
          ms[k] &&
          f6(ms[k].p5) === GOLD.mc[k].p5.toFixed(6) &&
          f6(ms[k].p50) === GOLD.mc[k].p50.toFixed(6) &&
          f6(ms[k].p95) === GOLD.mc[k].p95.toFixed(6),
      );
    check(
      "7  POST /api/calc/montecarlo（seed=42, 1000 次）P5/P50/P95 与页面逐位一致",
      mcOk,
      ["A", "B", "C", "D"].map((k) => `${k} ${f3(ms[k]?.p50)}`).join(" "),
    );

    /* 8 两两区间重叠判定 */
    const pw = mc.json?.data?.pairwise ?? [];
    const ovOk =
      pw.length === 6 &&
      ["AB", "AC", "AD", "BC", "BD", "CD"].every((k) => {
        const hit = pw.find((p) => p.a + p.b === k);
        return hit && hit.overlap === GOLD.overlap[k];
      });
    check(
      "8  两两比较：共 6 对，仅 A–B 区间重叠（不能宣称 A 比 B 低碳）",
      ovOk,
      pw.map((p) => `${p.a}${p.b}${p.overlap ? "重叠" : "分离"}`).join(" "),
    );

    /* 9 敏感性：寿命弹性应为 -1（强度与寿命成反比） */
    const sens = await call("POST", "/api/calc/sensitivity", { schemeKey: "A", param: "life" });
    const e = sens.json?.data?.elasticity;
    check(
      "9  POST /api/calc/sensitivity：11 档，寿命对强度的弹性为 -1",
      sens.status === 200 && sens.json?.data?.rows?.length === 11 && Math.abs(e + 1) < 1e-6,
      `elasticity=${e}`,
    );

    /* 10 导出 CSV 带 BOM 与 4 行数据 */
    const csvRes = await fetch(base + "/api/calc/export.csv");
    const bytes = new Uint8Array(await csvRes.arrayBuffer());
    const csvText = new TextDecoder("utf-8").decode(bytes);
    const lines = csvText.replace(/^\uFEFF/, "").trim().split("\n");
    check(
      "10 GET /api/calc/export.csv：UTF-8 BOM + 表头 + 4 行，D 标被支配",
      bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf && lines.length === 5 && csvText.includes("被支配"),
      `${bytes.length} 字节`,
    );

    /* 11 校验与错误码 */
    const bad = await call("POST", "/api/schemes", { name: "缺 key" });
    const miss = await call("GET", "/api/nope");
    const del = await call("DELETE", "/api/factors/MAT-SEAL-001");
    check(
      "11 错误处理：缺字段 422 / 未知接口 404 / 删被引用因子 409",
      bad.status === 422 &&
        bad.json?.error?.code === "VALIDATION_FAILED" &&
        miss.status === 404 &&
        miss.json?.error?.code === "NOT_FOUND" &&
        del.status === 409 &&
        del.json?.error?.code === "CONFLICT",
      `${bad.status} / ${miss.status} / ${del.status}`,
    );

    /* 12 元数据：组件许可与不可引入项 */
    const meta = await call("GET", "/api/meta");
    const comps = meta.json?.data?.components ?? [];
    const pymoo = comps.find((c) => c.name === "pymoo");
    const noLic = comps.filter((c) => /无许可证/.test(c.license ?? ""));
    check(
      "12 GET /api/meta：组件许可可核（pymoo=Apache-2.0；2 个无许可证仓库标『不可引入』）",
      pymoo?.license === "Apache-2.0" && noLic.length >= 2 && noLic.every((c) => c.adoption === "不可引入"),
      `${comps.length} 个组件`,
    );

    /* 13 运行留痕 */
    const runs = await call("GET", "/api/runs?limit=1");
    const latest = runs.json?.data?.items?.[0];
    check(
      "13 GET /api/runs：运行记录已留痕，带 digest 与因子版本",
      runs.status === 200 && latest && /^[0-9a-f]{16}$/.test(latest.digest) && /^rev\d+@[0-9a-f]+$/.test(latest.factorVersion),
      latest ? `${latest.factorVersion} · ${latest.digest}` : "",
    );

    /* 14 同种子可复现 */
    const mc2 = await call("POST", "/api/calc/montecarlo", { n: 1000, seed: 42 });
    const same = JSON.stringify(mc.json?.data?.schemes?.map((s) => s.p50)) ===
      JSON.stringify(mc2.json?.data?.schemes?.map((s) => s.p50));
    check("14 同一种子重复请求，结果可复现", same);
  } catch (err) {
    console.log("  [异常] 验证过程中出错：" + (err?.message ?? err));
    fail++;
  } finally {
    await cleanup();
  }

  console.log("");
  console.log("  ─────────────────────────────────────────────────────────────");
  console.log(`  验证结果：通过 ${pass} 项，失败 ${fail} 项`);
  if (fail === 0) {
    console.log("  全部通过：后端算出的数字与工作台页面一致，可在本机复现。");
    console.log("");
    console.log("  进一步跑完整测试：node --test server/test/*.test.ts  （43 项）");
  } else {
    console.log("  有未通过项，请先看上面标 FAIL 的行。");
  }
  console.log("");
  process.exit(fail === 0 ? 0 : 1);
}

main();
