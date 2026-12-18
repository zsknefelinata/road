/**
 * 金标集评测：把「答得准不准」变成几个能看的数字。
 *
 * 输出四个指标：
 *   intent  —— 意图分流准确率（分流错了下游全错）
 *   top1    —— 首位命中率（用户实际看到的答案对不对）
 *   top3    —— 前三命中率（决定「要不要再问一句」的余量）
 *   reject  —— 该拒答的有没有拒答（不乱答）
 *
 * 用法：
 *   cd server && npx tsx scripts/kb-eval.ts          # 汇总
 *   cd server && npx tsx scripts/kb-eval.ts --fail   # 只看失败项
 *   cd server && npx tsx scripts/kb-eval.ts --tag 粤语
 */

import { answerQuestion } from "../src/kb/index.js"
import { GOLDEN } from "../eval/golden.js"

const args = process.argv.slice(2)
const onlyFail = args.includes("--fail")
const tagIdx = args.indexOf("--tag")
const onlyTag = tagIdx >= 0 ? args[tagIdx + 1] : ""

interface Row {
  q: string
  tag: string
  intentOk: boolean
  familyOk: boolean
  gotIntent: string
  wantIntent: string
  top1Ok: boolean
  top3Ok: boolean
  got: string[]
  expect: string[]
  strong: boolean
}

/**
 * 意图「族」：产品真正用它做路由决策，只分四类。
 * 具体是 process 还是 material，只影响前端显示的分区标签，不影响行为，
 * 所以分族统计才是有意义的准确率；精确意图作为参考值一起报。
 */
function family(intent: string): string {
  if (intent === "out_of_domain") return "拒答"
  if (intent === "chat") return "招呼"
  if (intent === "quantity") return "算量"
  return "领域"
}

const rows: Row[] = []
const t0 = performance.now()

for (const c of GOLDEN) {
  if (onlyTag && c.tag !== onlyTag) continue
  const r = answerQuestion(c.q)
  const got = r.cards.map((s) => s.card.id)
  const intentOk = r.intent === c.intent
  const familyOk = family(r.intent) === family(c.intent)
  // expect 为空表示「不该有合格卡片」：拒答/打招呼时只要不召回卡片即算对
  const noCardExpected = c.expect.length === 0
  const top1Ok = noCardExpected ? got.length === 0 : got.length > 0 && c.expect.includes(got[0])
  const top3Ok = noCardExpected ? got.length === 0 : c.expect.some((id) => got.slice(0, 3).includes(id))
  rows.push({
    q: c.q,
    tag: c.tag,
    intentOk,
    familyOk,
    gotIntent: r.intent,
    wantIntent: c.intent,
    top1Ok,
    top3Ok,
    got,
    expect: c.expect,
    strong: r.strong,
  })
}

const elapsed = performance.now() - t0
const n = rows.length
const pct = (k: number) => `${((k / n) * 100).toFixed(1)}%`

const intentHits = rows.filter((r) => r.intentOk).length
const familyHits = rows.filter((r) => r.familyOk).length
const top1Hits = rows.filter((r) => r.top1Ok).length
const top3Hits = rows.filter((r) => r.top3Ok).length
// 拒答类：expect 为空且确实没召回卡片
const rejectCases = rows.filter((r) => r.expect.length === 0)
const rejectHits = rejectCases.filter((r) => r.top1Ok).length

// 按标签汇总，定位弱项
const byTag = new Map<string, { n: number; top1: number; top3: number; intent: number }>()
for (const r of rows) {
  const t = byTag.get(r.tag) ?? { n: 0, top1: 0, top3: 0, intent: 0 }
  t.n += 1
  if (r.top1Ok) t.top1 += 1
  if (r.top3Ok) t.top3 += 1
  if (r.intentOk) t.intent += 1
  byTag.set(r.tag, t)
}

console.log("=== 金标集评测 ===")
console.log(`样本 ${n} 条 · 耗时 ${elapsed.toFixed(0)} ms · 均 ${(elapsed / n).toFixed(1)} ms/条`)
console.log(`意图(族)  ${pct(familyHits)}  (${familyHits}/${n})   ← 产品路由用的粒度`)
console.log(`意图(精确) ${pct(intentHits)}  (${intentHits}/${n})   ← 仅影响前端分区标签`)
console.log(`首位命中  ${pct(top1Hits)}  (${top1Hits}/${n})`)
console.log(`前三命中  ${pct(top3Hits)}  (${top3Hits}/${n})`)
console.log(`拒答准确  ${((rejectHits / Math.max(rejectCases.length, 1)) * 100).toFixed(1)}%  (${rejectHits}/${rejectCases.length})`)

console.log("\n-- 分项 --")
for (const [tag, t] of [...byTag.entries()].sort((a, b) => b[1].n - a[1].n)) {
  const f = (k: number) => `${Math.round((k / t.n) * 100)}%`.padStart(4)
  console.log(`  ${tag.padEnd(4, "　")} n=${String(t.n).padStart(3)}  首位${f(t.top1)}  前三${f(t.top3)}  意图${f(t.intent)}`)
}

const failures = rows.filter((r) => !r.top1Ok || !r.intentOk)
if (failures.length) {
  console.log(`\n-- 未达标 ${failures.length} 条 --`)
  for (const r of onlyFail ? failures : failures.slice(0, 40)) {
    const why: string[] = []
    if (!r.intentOk) why.push(`意图 ${r.gotIntent}≠${r.wantIntent}`)
    if (!r.top1Ok) why.push(`首位 ${r.got[0] ?? "无"}${r.expect.length ? ` 应为 ${r.expect.join("/")}` : " 应为空"}`)
    console.log(`  ✖ ${r.q}`)
    console.log(`     ${why.join("；")}｜实得：${r.got.slice(0, 3).join(", ") || "无"}`)
  }
  if (!onlyFail && failures.length > 40) console.log(`  … 其余 ${failures.length - 40} 条用 --fail 查看`)
}
