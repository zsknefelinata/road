/**
 * 留出集评测：只报数，不参与调参。
 *
 * 和 kb-eval.ts 的区别：kb-eval 跑的是边调边扩标注的 golden 集，
 * 那个分数反映「在见过的题上有多好」；这里跑的是没动过的 holdout，
 * 反映「遇到新问题能不能答对」。两个数一起看才有意义。
 */
import { answerQuestion } from "../src/kb/index.js"
import { HOLDOUT } from "../eval/holdout.js"

function family(intent: string): string {
  if (intent === "out_of_domain") return "拒答"
  if (intent === "chat") return "招呼"
  if (intent === "quantity") return "算量"
  return "领域"
}

interface Row { q: string; tag: string; top1: boolean; top3: boolean; intentOk: boolean; familyOk: boolean; got: string[]; wantIntent: string; gotIntent: string }
const rows: Row[] = []
const t0 = Date.now()
for (const c of HOLDOUT) {
  const r = answerQuestion(c.q)
  const got = r.cards.slice(0, 3).map((s) => s.card.id)
  rows.push({
    q: c.q,
    tag: c.tag,
    top1: c.expect.length ? c.expect.includes(got[0] ?? "") : got.length === 0,
    top3: c.expect.length ? c.expect.some((e) => got.includes(e)) : got.length === 0,
    intentOk: r.intent === c.intent,
    familyOk: family(r.intent) === family(c.intent),
    got,
    wantIntent: c.intent,
    gotIntent: r.intent,
  })
}
const n = rows.length
const pct = (k: number) => `${((k / n) * 100).toFixed(1)}%`

const tags = [...new Set(rows.map((r) => r.tag))]
console.log("=== 留出集评测（未参与调参）===")
console.log(`样本 ${n} 条 · 耗时 ${Date.now() - t0} ms · 均 ${((Date.now() - t0) / n).toFixed(1)} ms/条\n`)
console.log(`首位命中  ${pct(rows.filter((r) => r.top1).length)}  (${rows.filter((r) => r.top1).length}/${n})`)
console.log(`前三命中  ${pct(rows.filter((r) => r.top3).length)}  (${rows.filter((r) => r.top3).length}/${n})`)
console.log(`意图(族)  ${pct(rows.filter((r) => r.familyOk).length)}`)
console.log(`意图(精确) ${pct(rows.filter((r) => r.intentOk).length)}`)

console.log("\n-- 分项 --")
for (const t of tags) {
  const sub = rows.filter((r) => r.tag === t)
  const p = (k: number) => `${((k / sub.length) * 100).toFixed(0)}%`
  console.log(`  ${t.padEnd(5, "　")} n=${String(sub.length).padStart(2)}  首位 ${p(sub.filter((r) => r.top1).length).padStart(4)}  前三 ${p(sub.filter((r) => r.top3).length).padStart(4)}  意图 ${p(sub.filter((r) => r.intentOk).length).padStart(4)}`)
}

const bad = rows.filter((r) => !r.top1 || !r.intentOk)
if (bad.length) {
  console.log(`\n-- 未达标 ${bad.length} 条 --`)
  for (const r of bad) {
    const why: string[] = []
    if (!r.intentOk) why.push(`意图 ${r.gotIntent}≠${r.wantIntent}`)
    if (!r.top1) why.push(`首位 ${r.got[0] ?? "无"}${r.got.length ? "" : ""}`)
    console.log(`  ✖ ${r.q}\n     ${why.join("；")}｜实得：${r.got.join(", ") || "无"}`)
  }
}
