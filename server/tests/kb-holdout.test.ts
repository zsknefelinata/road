/**
 * 留出集回归门禁。
 *
 * 阈值定在实测值下方一点，作用是「别把已有能力搞坏」，不是刷分：
 * 一旦有人改动检索权重或删别名，导致留出集掉下来，这里就会红。
 *
 * 注意：这个门禁**不追求 100%**。留出集本来就有 20%~30% 的题答不准，
 * 那是真实泛化能力的样子；把它刷到 100% 只有一个办法——拿它调参，
 * 而那样它就不再是留出集了。
 */

import { describe, test } from "node:test"
import assert from "node:assert/strict"

import { answerQuestion } from "../src/kb/index.js"
import { HOLDOUT } from "../eval/holdout.js"

function family(intent: string): string {
  if (intent === "out_of_domain") return "拒答"
  if (intent === "chat") return "招呼"
  if (intent === "quantity") return "算量"
  return "领域"
}

interface Result {
  q: string
  top1: boolean
  top3: boolean
  familyOk: boolean
}

const results: Result[] = HOLDOUT.map((c) => {
  const r = answerQuestion(c.q)
  const got = r.cards.slice(0, 3).map((s) => s.card.id)
  const hit = c.expect.length ? c.expect.some((e) => got.includes(e)) : got.length === 0
  return {
    q: c.q,
    top1: c.expect.length ? c.expect.includes(got[0] ?? "") : got.length === 0,
    top3: hit,
    familyOk: family(r.intent) === family(c.intent),
  }
})

const rate = (k: number) => k / results.length

describe("留出集（未参与调参）", () => {
  test("首位命中不低于 68%", () => {
    const n = results.filter((r) => r.top1).length
    assert.ok(rate(n) >= 0.68, `首位命中 ${(rate(n) * 100).toFixed(1)}%，低于 68%`)
  })

  test("前三命中不低于 83%", () => {
    const n = results.filter((r) => r.top3).length
    assert.ok(rate(n) >= 0.83, `前三命中 ${(rate(n) * 100).toFixed(1)}%，低于 83%`)
  })

  test("意图（族）不低于 95%", () => {
    const n = results.filter((r) => r.familyOk).length
    assert.ok(rate(n) >= 0.95, `意图族准确 ${(rate(n) * 100).toFixed(1)}%，低于 95%`)
  })

  test("超域问题必须全部拒答，不能硬编一个答案", () => {
    const rejected = results.filter((r) => r.q.includes("机票") || r.q.includes("股市") || r.q.includes("笑话"))
    assert.ok(rejected.length >= 3, "留出集里的拒答样本丢了")
    for (const r of rejected) {
      assert.ok(r.top1, `「${r.q}」不该给出知识库答案`)
    }
  })
})
