/**
 * 一致性测试：后端引擎 vs 工作台页面里的 Calc。
 * ------------------------------------------------------------
 * 两件事必须证明：
 *   1. 点值（材料/运输/机械/合计/强度/年均造价）逐位相同；
 *   2. 蒙特卡洛在同一个种子下，抽样序列逐位相同。
 *
 * 做法：把 HTML 里的 <script> 抠出来，用 new Function 在测试进程内执行，
 * 再把 Math.random 换成后端同一个 PRNG。
 * 这样"前端算的"和"后端算的"在完全相同的前提下比较，不是各算各的。
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

import type { Factor, Scheme } from "../core/types.ts";
import { computeAll, monteCarlo } from "../core/engine.ts";
import { createRng } from "../core/random.ts";
import { cloneSeedFactors, cloneSeedSchemes } from "../core/seed.ts";

const here = dirname(fileURLToPath(import.meta.url));
const HTML_PATH = resolve(here, "../../路面养护低碳决策工作台.html");

interface FrontCalc {
  compute(s: Scheme): {
    key: string;
    mat: number;
    tra: number;
    mac: number;
    total: number;
    intensity: number;
    annualCost: number;
  };
  monteCarlo(s: Scheme, n: number): number[];
}

interface FrontBundle {
  Calc: FrontCalc;
  DEFAULT_SCHEMES: Scheme[];
  FACTORS: Factor[];
}

/** 把页面脚本搬进测试进程，返回它内部的 Calc 与数据 */
function loadFrontBundle(): FrontBundle {
  const html = readFileSync(HTML_PATH, "utf8");
  const m = html.match(/<script>([\s\S]*?)<\/script>/);
  if (!m) throw new Error("页面里找不到 <script> 段");
  const src = m[1];
  const cut = src.indexOf("/* ---------- 交互 ---------- */");
  if (cut < 0) throw new Error("页面脚本结构与预期不符，找不到交互分段标记");
  const core = src.slice(0, cut);
  // 用函数作用域执行，避免污染测试文件的顶层变量
  const factory = new Function(
    `${core}\nreturn { Calc: Calc, DEFAULT_SCHEMES: DEFAULT_SCHEMES, FACTORS: FACTORS };`,
  ) as () => FrontBundle;
  return factory();
}

const front = loadFrontBundle();
const factors = cloneSeedFactors();
const factorMap = new Map(factors.map((f) => [f.id, f]));
const lookup = (fid: string): Factor => {
  const f = factorMap.get(fid);
  if (!f) throw new Error(`测试用因子表中没有 ${fid}`);
  return f;
};

test("页面与后端的种子数据一致：18 条因子、4 个方案", () => {
  assert.equal(factors.length, 18, "后端种子因子条数应为 18");
  assert.equal(front.FACTORS.length, 18, "页面因子条数应为 18");
  assert.equal(front.DEFAULT_SCHEMES.length, 4, "页面方案数应为 4");
  assert.equal(cloneSeedSchemes().length, 4, "后端种子方案数应为 4");

  for (let i = 0; i < factors.length; i++) {
    const a = factors[i];
    const b = front.FACTORS[i];
    assert.equal(a.id, b.id, `第 ${i + 1} 条因子 id 不一致`);
    assert.equal(a.value, b.value, `${a.id} 数值不一致：后端 ${a.value} / 页面 ${b.value}`);
    assert.equal(a.unit, b.unit, `${a.id} 单位不一致`);
    assert.equal(a.unc, b.unc, `${a.id} 不确定度不一致`);
    assert.equal(a.type, b.type, `${a.id} 类型不一致`);
  }
});

test("四个方案的点值与页面逐位相同", () => {
  const mine = computeAll(cloneSeedSchemes(), lookup);
  const theirs = front.DEFAULT_SCHEMES.map((s) => front.Calc.compute(s));

  assert.equal(mine.length, theirs.length);
  for (let i = 0; i < mine.length; i++) {
    const a = mine[i];
    const b = theirs[i];
    assert.equal(a.key, b.key);
    // 逐位相等：不是近似，是 ===
    assert.equal(a.mat, b.mat, `${a.key} 材料项不一致`);
    assert.equal(a.tra, b.tra, `${a.key} 运输项不一致`);
    assert.equal(a.mac, b.mac, `${a.key} 机械项不一致`);
    assert.equal(a.total, b.total, `${a.key} 合计不一致`);
    assert.equal(a.intensity, b.intensity, `${a.key} 碳强度不一致`);
    assert.equal(a.annualCost, b.annualCost, `${a.key} 年均造价不一致`);
  }
});

test("同一种子下，蒙特卡洛抽样序列逐位相同", () => {
  const seeded = cloneSeedSchemes();
  const seed = 20261214;
  const N = 500;

  // 页面侧：替换 Math.random 为后端同一个 PRNG
  const originalRandom = Math.random;
  const rngFront = createRng(seed);
  Math.random = () => rngFront();
  let frontSamples: number[][];
  try {
    frontSamples = seeded.map((s) => front.Calc.monteCarlo(s, N));
  } finally {
    Math.random = originalRandom;
  }

  // 后端侧：同一 seed，新开一个 PRNG
  const rngBack = createRng(seed);
  const backSamples = seeded.map((s) => monteCarlo(s, N, lookup, rngBack));

  for (let i = 0; i < seeded.length; i++) {
    assert.equal(
      backSamples[i].length,
      frontSamples[i].length,
      `${seeded[i].key} 样本数不一致`,
    );
    for (let k = 0; k < N; k++) {
      assert.equal(
        backSamples[i][k],
        frontSamples[i][k],
        `${seeded[i].key} 第 ${k + 1} 个样本不一致：后端 ${backSamples[i][k]} / 页面 ${frontSamples[i][k]}`,
      );
    }
  }
});
