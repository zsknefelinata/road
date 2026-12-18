/**
 * 粤语识别离线打分：读 asr/eval_yue.py 产出的报告，算「听得准不准」的 CER。
 *
 * 为什么单独做离线打分而不是每次都重跑语音：
 *   ASR 一次跑 20 句 × 3 模式要几分钟，而调同音规则是「改一行、看一眼」的活。
 *   音频与识别结果已经在报告里，规则改完立刻能看到 CER 涨跌，几秒钟一轮。
 *   重跑语音只在换了引擎、改了热词、改了音频时才需要。
 *
 * 口径说明（这里踩过一次坑，写下来免得下一个人再踩）：
 *   参考文本是**粤语原文**，所以比对对象只能是「保留了粤语用字的转写结果」，
 *   只能叠 fixAsrErrors。把 cantoneseToMandarin 的输出拿来比粤语参考是错的：
 *   它会把「呢度啲石屎烂晒点样处理」正确翻译成「这里些混凝土全破损了怎么」，
 *   对着粤语参考逐字比，CER 从 8.9% 虚涨到 26.3%，看着像改坏了、其实是对的。
 *   粤语→普通话那一步单独用「术语留存」检验（翻译对了，行内词不能丢）。
 *
 * 用法：
 *   npm run asr:score                      # 默认读 asr/.eval_cache/report_v1.json
 *   npm run asr:score -- <报告路径>
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fixAsrErrors, cantoneseToMandarin, DOMAIN_TERMS } from "../src/kb/lexicon.js";

interface Row {
  id: string;
  ref: string;
  hyp: string;
  cer: number;
  lang?: string;
}

const PUNCT =
  /[\s，。！？、；：“”‘’（）《》【】…—\-·,.!?;:'"()[\]<>/\\|@#$%^&*+=~`]/g;

function norm(s: string): string {
  return (s || "").replace(PUNCT, "").toLowerCase();
}

function cer(ref: string, hyp: string): number {
  const r = norm(ref);
  const h = norm(hyp);
  if (!r) return h ? 1 : 0;
  let prev = Array.from({ length: h.length + 1 }, (_, j) => j);
  for (let i = 1; i <= r.length; i++) {
    const cur = [i];
    for (let j = 1; j <= h.length; j++) {
      cur.push(
        Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (r[i - 1] === h[j - 1] ? 0 : 1))
      );
    }
    prev = cur;
  }
  return prev[h.length] / r.length;
}

/** 逐字对齐，把参考串里被替换/漏掉的字标出来——这才是该补哪条规则的依据 */
function diff(ref: string, hyp: string): { ref: string; hyp: string } {
  const r = norm(ref);
  const h = norm(hyp);
  const n = r.length;
  const m = h.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = 0; i <= n; i++) dp[i][0] = i;
  for (let j = 0; j <= m; j++) dp[0][j] = j;
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + (r[i - 1] === h[j - 1] ? 0 : 1)
      );
    }
  }
  let i = n;
  let j = m;
  const refSide: string[] = [];
  const hypSide: string[] = [];
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && r[i - 1] === h[j - 1]) {
      i--;
      j--;
      continue;
    }
    const sub = i > 0 && j > 0 ? dp[i - 1][j - 1] : Infinity;
    if (dp[i][j] === sub + 1) {
      refSide.unshift(r[i - 1]);
      hypSide.unshift(h[j - 1]);
      i--;
      j--;
    } else if (dp[i][j] === (i > 0 ? dp[i - 1][j] : Infinity) + 1) {
      refSide.unshift(r[i - 1]);
      hypSide.unshift("∅");
      i--;
    } else {
      refSide.unshift("∅");
      hypSide.unshift(h[j - 1]);
      j--;
    }
  }
  return { ref: refSide.join(""), hyp: hypSide.join("") };
}

const path = resolve(
  process.argv[2] || resolve(import.meta.dirname, "../../asr/.eval_cache/report_v1.json")
);
let report: Record<string, Row[]>;
try {
  report = JSON.parse(readFileSync(path, "utf8")) as Record<string, Row[]>;
} catch {
  console.error(`读不到评测报告：${path}\n先跑 asr/eval_yue.py 生成。`);
  process.exit(1);
}

console.log(`报告：${path}\n`);

const pairs = new Map<string, number>();
let allBefore = 0;
let allAfter = 0;
let count = 0;
const broken: string[] = [];

for (const [mode, rows] of Object.entries(report)) {
  if (!rows.length) continue;
  let before = 0;
  let after = 0;
  const lines: string[] = [];
  for (const row of rows) {
    const fixed = fixAsrErrors(row.hyp);
    const c0 = cer(row.ref, row.hyp);
    const c1 = cer(row.ref, fixed);
    before += c0;
    after += c1;

    // 防误伤：标准答案本身是正确粤语，纠错表不该动它
    if (fixAsrErrors(row.ref) !== row.ref) {
      broken.push(`${row.id} 正确句子被改：${row.ref} → ${fixAsrErrors(row.ref)}`);
    }

    if (c1 > 0) {
      const d = diff(row.ref, fixed);
      if (d.hyp.length) {
        const k = `${d.hyp}→${d.ref}`;
        pairs.set(k, (pairs.get(k) || 0) + 1);
      }
      lines.push(
        `  ${row.id}  ${(c0 * 100).toFixed(1)}% → ${(c1 * 100).toFixed(1)}%   ` +
          `残留：${d.hyp} 应为：${d.ref}`
      );
    }
  }
  const n = rows.length;
  allBefore += before;
  allAfter += after;
  count += n;
  console.log(
    `mode=${mode}  CER ${((before / n) * 100).toFixed(1)}% → ${((after / n) * 100).toFixed(1)}%` +
      `  （${n} 条）`
  );
  lines.forEach((l) => console.log(l));
  console.log("");
}

console.log(
  `总体  CER ${((allBefore / count) * 100).toFixed(1)}% → ${((allAfter / count) * 100).toFixed(1)}%` +
    `（${count} 条）`
);

// 术语留存：粤语→普通话之后，行内词必须还在（丢了就是翻译把专业词吃掉了）
let termTotal = 0;
let termKept = 0;
const termLost: string[] = [];
for (const rows of Object.values(report)) {
  for (const row of rows) {
    const md = cantoneseToMandarin(fixAsrErrors(row.hyp));
    for (const term of DOMAIN_TERMS) {
      if (!row.ref.includes(term)) continue;
      termTotal++;
      if (md.includes(term)) termKept++;
      else termLost.push(`${row.id} 「${term}」→ ${md}`);
    }
  }
}
if (termTotal) {
  console.log(
    `\n术语留存  ${((termKept / termTotal) * 100).toFixed(1)}%（${termKept}/${termTotal}）`
  );
  [...new Set(termLost)].slice(0, 10).forEach((l) => console.log(`  丢失 ${l}`));
}

if (pairs.size) {
  console.log("\n残留错字频次（按次数降序，优先补出现多的）：");
  [...pairs.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 30)
    .forEach(([k, v]) => console.log(`  ${v}×  ${k}`));
}

if (broken.length) {
  console.log("\n⚠ 纠错表误伤了正确文本：");
  [...new Set(broken)].forEach((l) => console.log(`  ${l}`));
} else {
  console.log("\n✓ 纠错表未误伤任何标准答案");
}
