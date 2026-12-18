/**
 * 支撑度自检在金标集上的表现，以及 risk-coverage 曲线。
 *
 * 要回答三个问题：
 *   1. 直答路径（不调模型）的回答，支撑度是多少？会不会误报？
 *   2. 有多少问题其实会走模型兜底路径？—— 那才是这道闸真正要守的地方。
 *   3. 按支撑度设阈值拒答，能换来多少准确率？
 *
 * 用法：cd server && npx tsx scripts/kb-grounded-eval.ts
 */

import { answerQuestion, searchKnowledge, snippetsToContext, KB_CARDS } from "../src/kb/index.js"
import { checkGrounded, splitClaims, attributeEvidence, renderEvidence } from "../src/kb/grounded.js"
import { GOLDEN } from "../eval/golden.js"

interface Row {
  q: string
  tag: string
  score: number
  weak: number
  /** 没有素材可比（打招呼 / 超域 / 算量），不参与判定 */
  noContext: boolean
  strong: boolean
  /** 首位是否命中金标 */
  ok: boolean
}

const rows: Row[] = []
const t0 = performance.now()

for (const c of GOLDEN) {
  const r = answerQuestion(c.q)
  // 素材 = 本次真会注入给模型的片段（前 5 条命中），不是「正确答案的卡片」
  const ctx = r.cards.length ? snippetsToContext(searchKnowledge(c.q, 5)) : ""
  const g = checkGrounded(r.answer, ctx)
  const got = r.cards.map((s) => s.card.id)
  const noCardExpected = c.expect.length === 0
  const ok = noCardExpected ? got.length === 0 : got.length > 0 && c.expect.includes(got[0])
  rows.push({
    q: c.q,
    tag: c.tag,
    score: g.score,
    weak: g.weak.length,
    noContext: r.cards.length === 0,
    strong: r.strong,
    ok,
  })
}

const elapsed = performance.now() - t0
const pct = (k: number, n: number) => `${((k / Math.max(n, 1)) * 100).toFixed(1)}%`

const judged = rows.filter((r) => !r.noContext)
const noCtx = rows.filter((r) => r.noContext)
const weakRows = judged.filter((r) => r.weak > 0)

console.log("=== 支撑度自检 · 金标集 ===")
console.log(`样本 ${rows.length} 条 · 耗时 ${elapsed.toFixed(0)} ms · 均 ${(elapsed / rows.length).toFixed(1)} ms/条`)
console.log(`可判定 ${judged.length} 条（有素材）｜ 不判定 ${noCtx.length} 条（打招呼/超域/算量，无素材可比）`)

const scores = judged.map((r) => r.score).sort((a, b) => a - b)
const q = (p: number) => scores[Math.floor((scores.length - 1) * p)] ?? 0
console.log(`\n支撑度分布  min ${q(0).toFixed(3)}  p10 ${q(0.1).toFixed(3)}  中位 ${q(0.5).toFixed(3)}  max ${q(1).toFixed(3)}`)
console.log(`低于 0.20 的句子出现在 ${weakRows.length} 条回答里（${pct(weakRows.length, judged.length)}）`)
if (weakRows.length) {
  console.log("-- 被判低的回答（前 10 条，用于人工核对是不是误报）--")
  for (const r of weakRows.slice(0, 10)) {
    console.log(`  ${r.score.toFixed(3)}  弱句${r.weak}  ${r.q}`)
  }
}

// 走模型兜底的比例：这才是这道闸真正要守的路径
const modelPath = rows.filter((r) => !r.strong)
console.log(`\n走模型兜底 ${modelPath.length} 条（${pct(modelPath.length, rows.length)}）← 第 7 道闸的实际作用面`)
console.log(`直答命中（strong）${rows.length - modelPath.length} 条`)

// risk-coverage：按支撑度从高到低保留，看保留部分的准确率
console.log("\n-- risk-coverage（按支撑度设拒答线）--")
console.log("  阈值   保留   覆盖率   保留部分首位命中")
for (const th of [0, 0.2, 0.3, 0.5, 0.7, 0.9]) {
  const kept = rows.filter((r) => r.noContext || r.score >= th)
  const hits = kept.filter((r) => r.ok).length
  console.log(
    `  ${th.toFixed(1).padStart(4)}  ${String(kept.length).padStart(4)}  ${pct(kept.length, rows.length).padStart(7)}   ${pct(hits, kept.length).padStart(7)}`,
  )
}

/**
 * 注入实验：量真实召回。
 *
 * 上面那条曲线是平的，因为金标集里没有「该拒答」的样本——知识库答得出的题本来就不会被拒。
 * 要量这闸抓不抓得住编的，就得往真回答里塞真句子：
 * 从「本次没检索到」的卡片里取一句，拼到回答末尾，看能不能判低。
 * 用的是真实库文本，不是手写的样例，所以这个召回率比校准集可信。
 */
console.log("\n-- 注入实验：往真回答里塞一句别处卡片的正文 --")
const strayPool: { id: string; text: string }[] = []
for (const card of KB_CARDS) {
  for (const s of splitClaims(card.body)) {
    if (s.length >= 12) strayPool.push({ id: card.id, text: s })
  }
}
let injected = 0
let caught = 0
const missed: string[] = []
for (let i = 0; i < judged.length; i += 1) {
  const r = rows[i]
  const base = answerQuestion(r.q)
  const ctx = snippetsToContext(searchKnowledge(r.q, 5))
  const usedIds = new Set(base.cards.map((c) => c.card.id))
  // 从后往前找一句来自「本次没用到」的卡片，确定性取样
  let pick: { id: string; text: string } | null = null
  for (let k = 0; k < strayPool.length; k += 1) {
    const cand = strayPool[(i * 977 + k * 13) % strayPool.length]
    if (!usedIds.has(cand.id)) {
      pick = cand
      break
    }
  }
  if (!pick) continue
  // 必须插在出处块之前：stripCitationFooter 会把「\n———」之后的内容整段丢掉，
  // 拼在末尾等于白拼（第一版就是这么错的，召回量出来 0%）
  const cut = base.answer.indexOf("\n———")
  const tampered =
    cut > 0 ? `${base.answer.slice(0, cut)}\n${pick.text}\n${base.answer.slice(cut)}` : `${base.answer}\n${pick.text}`
  const g = checkGrounded(tampered, ctx)
  injected += 1
  if (g.weak.length > 0) caught += 1
  else if (missed.length < 6) missed.push(`${pick.text.slice(0, 40)}（${pick.id}）`)
}
console.log(`注入 ${injected} 条，抓到 ${caught} 条 → 召回 ${pct(caught, injected)}`)
if (missed.length) {
  console.log("-- 漏掉的样例（表面重合度高，属于已知盲区）--")
  for (const m of missed) console.log(`  ${m}`)
}

// 句级溯源率：回答里每一句能指回某张卡某一句的比例
let sentTotal = 0
let sentCited = 0
const samples: string[] = []
for (const c of GOLDEN.slice(0, 249)) {
  const r = answerQuestion(c.q)
  if (!r.cards.length) continue
  const refs = attributeEvidence(r.answer, r.cards.map((s) => ({ id: s.card.id, body: s.card.body })))
  for (const ref of refs) {
    sentTotal += 1
    if (ref.cardId) sentCited += 1
  }
  if (samples.length < 2 && refs.length >= 3 && refs.every((x) => x.cardId)) {
    samples.push(`Q：${c.q}\n${renderEvidence(refs.map((x, i) => ({ ...x, text: `${i + 1}. ${x.text}` })))}`)
  }
}
console.log(`\n-- 句子级溯源 --`)
console.log(`可溯源的句子 ${sentCited}/${sentTotal} → ${pct(sentCited, sentTotal)}`)
console.log("（口径：句子能在本次检索到的卡片正文里找到对应原句；说「无出处」不是错，是这句话本身是提示语/反问语）")
for (const s of samples) console.log(`\n${s}`)
