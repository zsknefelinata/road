/**
 * 导出「粤语读音纠错」实验要用的两份数据：
 *   terms  —— 领域术语表（与检索共用同一份，避免两边词表漂移）
 *   probes —— 249 条金标问题，全部是**打字的规范普通话**，
 *             用来量「按读音纠错」会不会误伤正常文本（精度检验）。
 *
 * 为什么导成 JSON 而不是在 TS 里算：粤语读音要用 ToJyutping，
 * 那是 Python 库；ASR 服务本身也是 Python，纠错最终要落在那一边。
 * 两边各写一套词表迟早漂移，所以词表只在 TS 这一份里维护，导出给对方。
 *
 * 用法：cd server && npx tsx scripts/asr-export-terms.ts
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { DOMAIN_TERMS } from "../src/kb/lexicon.js";
import { KB_CARDS } from "../src/kb/index.js";
import { GOLDEN } from "../eval/golden.js";

mkdirSync(resolve(import.meta.dirname, "../../asr/.eval_cache"), { recursive: true });

// 术语来源：精选术语表 + 一张补漏小表。
//
// 为什么不把卡片 tags 全并进来：tags 是检索用的宽词表，里面混着「上传」「价格」
// 「优先级」这种泛词。按读音纠错一旦拿它们当目标，正常句子里随便两个字都可能被
// 剥成「价格」。这张表只放**行内专有叫法**——写错了就没人能看懂的那种。
const EXTRA_TERMS = [
  "检查井", "雨水口", "人行道", "路缘石", "搭板", "桥头跳车", "桥驳位", "井盖", "渠盖", "标线",
  "护栏", "排水沟", "掏空", "凹陷", "唧浆", "唧泥", "拥包", "泛油", "车辙",
  "坑槽", "龟裂", "网裂", "修补", "破损", "脱皮", "坑洞", "沉陷",
  // 2026-12-15 地道粤语实录暴露的缺口（原来导出表没有、读音纠错因此看不到它们）
  "铣刨", "路面", "凹凸不平", "微表处", "平整度", "沉陷", "沉降",
];

const terms = new Set<string>();
for (const t of DOMAIN_TERMS) terms.add(t);
for (const t of EXTRA_TERMS) terms.add(t);
for (const c of KB_CARDS) {
  for (const t of c.tags ?? []) if (EXTRA_TERMS.includes(t)) terms.add(t);
}

const cleaned = [...terms]
  .map((t) => t.trim())
  .filter((t) => /^[\u4e00-\u9fff]{2,5}$/.test(t))
  .sort();

const out = {
  generatedAt: new Date().toISOString(),
  terms: cleaned,
  probes: GOLDEN.map((g) => g.q),
};

const path = resolve(import.meta.dirname, "../../asr/.eval_cache/terms.json");
writeFileSync(path, JSON.stringify(out, null, 1), "utf8");
// 同时落一份进 asr/ 目录（入库）。.eval_cache 被 gitignore，缺了它读音纠错会静默失效
// ——2026-12-15 发现：新机器/复现包没跑导出脚本时 phonetic 变成空转，health 却仍报 phonetic:true。
writeFileSync(resolve(import.meta.dirname, "../../asr/terms.json"), JSON.stringify(out, null, 1), "utf8");
console.log(`术语 ${cleaned.length} 个、探针 ${out.probes.length} 条 → ${path}（并写入 asr/terms.json）`);
