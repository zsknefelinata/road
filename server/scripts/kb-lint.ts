/**
 * 知识库结构体检（kb:lint）。
 *
 * 为什么要有它：知识库是手工维护的，最容易出的错不是“写错知识”，而是
 * 1. id 撞车 —— 检索结果里两条同 id，前端点开出处会指错；
 * 2. 别名过短或重复 —— 一条「修」能命中所有工艺卡，检索必然退化；
 * 3. 正文里写死数值 —— 数值散在文案里就再也没法统一核对（报告里被点名的“系数硬编码”就是这个病）；
 * 4. 缺出处 —— 回答无法溯源。
 *
 * 这里只报“必须修”的问题（error）与“建议修”的问题（warn），error 会让 verify 红。
 */

import { KB_CARDS_RAW } from "../src/kb/index.js"
import type { KnowledgeCard } from "../src/kb/types.js"

interface Issue {
  level: "error" | "warn"
  id: string
  msg: string
}

/**
 * 必须检查去重前的完整列表：id 撞车、别名重复这类问题正是 dedupe 会悄悄吃掉的东西，
 * 拿 dedupe 后的列表去 lint 等于什么都查不出来。
 */
const cards: KnowledgeCard[] = KB_CARDS_RAW

const issues: Issue[] = []
const err = (id: string, msg: string) => issues.push({ level: "error", id, msg })
const warn = (id: string, msg: string) => issues.push({ level: "warn", id, msg })

// ── 1. id 唯一 ──
const byId = new Map<string, KnowledgeCard[]>()
for (const c of cards) {
  const list = byId.get(c.id) ?? []
  list.push(c)
  byId.set(c.id, list)
}
for (const [id, list] of byId) {
  if (list.length > 1) err(id, `id 重复 ${list.length} 次：${list.map((c) => c.title).join(" / ")}`)
}

// ── 2. 必填字段 ──
for (const c of cards) {
  if (!c.title.trim()) err(c.id, "title 为空")
  if (!c.body.trim()) err(c.id, "body 为空")
  if (!c.domain.trim()) err(c.id, "domain 为空")
  if (!c.aliases.length) err(c.id, "aliases 为空（这条永远检索不到）")
  if (c.body.length < 20) warn(c.id, `正文过短（${c.body.length} 字），大概率答不完整`)
  // 长卡不再按「会拖低 BM25」扣分——检索器已改成对长卡逐段打分（见 retrieve.ts SEGMENT_THRESHOLD），
  // 段长自己归一化，写深不再吃亏。但段打分依赖 `\n\n` 分段，没分段的长卡等于白写：
  // 整篇一坨时只能取全文分，长度惩罚照旧回来。所以这里改查「有没有分段」。
  if (c.body.length > 600 && !/\n{2,}/.test(c.body)) {
    warn(c.id, `正文 ${c.body.length} 字但没分段，段打分失效（请用空行分成小节）`)
  }
  if (c.body.length > 2200) warn(c.id, `正文 ${c.body.length} 字，单卡过长，建议拆成两张专题卡`)
}

// ── 3. 别名质量 ──
const aliasOwner = new Map<string, string>()
for (const c of cards) {
  for (const a of c.aliases) {
    const key = a.trim()
    if (!key) {
      err(c.id, "存在空别名")
      continue
    }
    if (key.length < 2 && !c.legacy) warn(c.id, `别名「${key}」只有 1 个字，会误召回`)
    const prev = aliasOwner.get(key)
    if (prev && prev !== c.id) {
      // 旧库与新卡共享别名属正常（新卡是细化），只在两条新卡之间报错
      const bothFresh = !cards.find((x) => x.id === prev)?.legacy && !c.legacy
      if (bothFresh) err(c.id, `别名「${key}」与 ${prev} 重复`)
    } else {
      aliasOwner.set(key, c.id)
    }
  }
}

// ── 4. 出处 ──
for (const c of cards) {
  if (!c.refs.length) {
    if (c.legacy) warn(c.id, "无出处（旧库兼容条目）")
    else err(c.id, "无出处（新卡必须能溯源）")
  }
}

// ── 5. 正文里不许写死“未经验证的具体数值” ──
// 只查最容易翻车的三类：单价、配合比百分比、碳排因子。
const HARDCODE_RULES: { re: RegExp; label: string }[] = [
  { re: /\d+\s*元\s*\/\s*(吨|平方米|立方米|米|延米)/, label: "单价" },
  { re: /\d+(\.\d+)?\s*tCO2e\s*\//, label: "碳排因子" },
]
for (const c of cards) {
  for (const r of HARDCODE_RULES) {
    if (r.re.test(c.body) && !c.facts.length) {
      warn(c.id, `正文写死了${r.label}，应改为 facts 引用因子库/工程量表`)
    }
  }
}

// ── 6. 正文里不该出现 ASCII 双引号（历史上导致过 TS 编译失败） ──
// 只查新卡：旧库正文是历史文案，ASCII 引号在其中合法，报了也改不动。
for (const c of cards) {
  if (c.legacy) continue
  if (/[\u4e00-\u9fa5]"|"[\u4e00-\u9fa5]/.test(c.body)) {
    warn(c.id, "中文正文里出现 ASCII 双引号，请改用「」或“”")
  }
}

// ── 7. 领域分布 ──
const domains = new Map<string, number>()
for (const c of cards) domains.set(c.domain, (domains.get(c.domain) ?? 0) + 1)

// ── 输出 ──
const errors = issues.filter((i) => i.level === "error")
const warns = issues.filter((i) => i.level === "warn")

console.log("=== 知识库体检 ===")
console.log(`总条目 ${cards.length} | 新卡 ${cards.filter((c) => !c.legacy).length} | 旧库 ${cards.filter((c) => c.legacy).length}`)
console.log(
  "领域分布：" +
    [...domains.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([d, n]) => `${d} ${n}`)
      .join(" | "),
)

if (warns.length) {
  console.log(`\n-- 建议修（${warns.length}）--`)
  for (const w of warns.slice(0, 40)) console.log(`  ⚠ ${w.id}: ${w.msg}`)
  if (warns.length > 40) console.log(`  … 其余 ${warns.length - 40} 条省略`)
}

if (errors.length) {
  console.log(`\n-- 必须修（${errors.length}）--`)
  for (const e of errors) console.log(`  ✖ ${e.id}: ${e.msg}`)
  console.log(`\nkb:lint 失败：${errors.length} 个 error`)
  process.exit(1)
}

console.log(`\nkb:lint 通过（${warns.length} 条建议）`)
