/**
 * 基线快照：把当前评测结果存成 JSON，改动前后可直接 diff。
 *
 * 为什么需要：改检索器最怕「金标集涨了、留出集跌了」而没人发现。
 * 有了快照，每次改动跑一次 `npm run kb:snap` 再 diff，两套集子哪个掉了立刻看得见。
 *
 * 用法：
 *   cd server && npx tsx scripts/kb-snap.ts            # 写入 eval/snapshot.json
 *   cd server && npx tsx scripts/kb-snap.ts --compare  # 与上次快照对比
 */

import { readFileSync, writeFileSync, existsSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import { answerQuestion } from "../src/kb/index.js"
import { GOLDEN } from "../eval/golden.js"
import { HOLDOUT } from "../eval/holdout.js"

const HERE = dirname(fileURLToPath(import.meta.url))
const SNAP = join(HERE, "..", "eval", "snapshot.json")

interface Case {
  q: string
  intent: string
  expect: string[]
  tag: string
}

function family(intent: string): string {
  if (intent === "out_of_domain") return "拒答"
  if (intent === "chat") return "招呼"
  if (intent === "quantity") return "算量"
  return "领域"
}

function run(name: string, cases: Case[]) {
  let top1 = 0
  let top3 = 0
  let intent = 0
  let familyOk = 0
  const byTag = new Map<string, { n: number; top1: number }>()
  const fails: { q: string; got: string[]; expect: string[]; why: string }[] = []

  for (const c of cases) {
    const r = answerQuestion(c.q)
    const got = r.cards.map((s) => s.card.id)
    const noCard = c.expect.length === 0
    const t1 = noCard ? got.length === 0 : got.length > 0 && c.expect.includes(got[0])
    const t3 = noCard ? got.length === 0 : c.expect.some((id) => got.slice(0, 3).includes(id))
    const iOk = r.intent === c.intent
    const fOk = family(r.intent) === family(c.intent)
    if (t1) top1 += 1
    if (t3) top3 += 1
    if (iOk) intent += 1
    if (fOk) familyOk += 1

    const t = byTag.get(c.tag) ?? { n: 0, top1: 0 }
    t.n += 1
    if (t1) t.top1 += 1
    byTag.set(c.tag, t)

    if (!t1) {
      fails.push({
        q: c.q,
        got: got.slice(0, 3),
        expect: c.expect,
        why: !iOk ? `意图 ${r.intent}≠${c.intent}` : `首位 ${got[0] ?? "无"}`,
      })
    }
  }

  const n = cases.length
  const p = (k: number) => Number(((k / n) * 100).toFixed(1))
  return {
    name,
    n,
    top1: p(top1),
    top3: p(top3),
    intent: p(intent),
    family: p(familyOk),
    byTag: Object.fromEntries([...byTag.entries()].map(([k, v]) => [k, { n: v.n, top1: Number(((v.top1 / v.n) * 100).toFixed(1)) }])),
    fails,
  }
}

const snap = {
  at: new Date().toISOString(),
  golden: run("golden", GOLDEN),
  holdout: run("holdout", HOLDOUT),
}

const compare = process.argv.includes("--compare")

if (compare && existsSync(SNAP)) {
  const prev = JSON.parse(readFileSync(SNAP, "utf8"))
  for (const key of ["golden", "holdout"] as const) {
    const a = prev[key]
    const b = snap[key]
    console.log(`\n=== ${key}（${a.n} → ${b.n} 条）===`)
    for (const m of ["top1", "top3", "intent", "family"] as const) {
      const d = Number((b[m] - a[m]).toFixed(1))
      const mark = d > 0 ? "▲" : d < 0 ? "▼" : "＝"
      console.log(`  ${m.padEnd(7)} ${String(a[m]).padStart(5)}% → ${String(b[m]).padStart(5)}%  ${mark} ${d > 0 ? "+" : ""}${d}`)
    }
    const tags = new Set([...Object.keys(a.byTag), ...Object.keys(b.byTag)])
    const regressed = [...tags].filter((t) => (b.byTag[t]?.top1 ?? 0) < (a.byTag[t]?.top1 ?? 0))
    if (regressed.length) {
      console.log("  回退分项：")
      for (const t of regressed) console.log(`    ${t}  ${a.byTag[t]?.top1 ?? "—"}% → ${b.byTag[t]?.top1 ?? "—"}%`)
    }
    // 修好 = 上次失败、这次不失败；新坏 = 这次失败、上次没失败
    const fixed = a.fails.filter((f) => !b.fails.some((x) => x.q === f.q))
    const broken = b.fails.filter((f) => !a.fails.some((x) => x.q === f.q))
    if (fixed.length) {
      console.log(`  修好 ${fixed.length} 条：`)
      for (const f of fixed) console.log(`    ✓ ${f.q}`)
    }
    if (broken.length) {
      console.log(`  新坏 ${broken.length} 条：`)
      for (const f of broken) console.log(`    ✖ ${f.q}  ← ${f.why}`)
    }
  }
} else {
  for (const key of ["golden", "holdout"] as const) {
    const r = snap[key]
    console.log(`=== ${r.name} ${r.n} 条 ===`)
    console.log(`  首位 ${r.top1}%  前三 ${r.top3}%  意图(精确) ${r.intent}%  意图(族) ${r.family}%`)
    console.log(`  未达标 ${r.fails.length} 条`)
  }
}

writeFileSync(SNAP, JSON.stringify(snap, null, 2))
console.log(`\n快照已写入 ${SNAP}`)
