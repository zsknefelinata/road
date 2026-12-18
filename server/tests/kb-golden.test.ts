/**
 * 金标集回归：把「答得准不准」纳入门禁。
 *
 * 为什么单测不够：单测守的是「不崩、不越界、闸门生效」，都是二值判断。
 * 检索质量是连续的——把「裂缝」这个泛词过滤掉，可能让 20 条变好、8 条变差，
 * 单测看不出来，只有跑金标集才知道净收益是正还是负。
 *
 * 阈值设得比当前实测低一点（留 2~3 个百分点），目的是**抓回归**而不是刷分：
 * 改一版检索器如果让首位命中从 92% 掉到 85%，这里必须红。
 */

import { test, describe } from "node:test"
import assert from "node:assert/strict"
import { answerQuestion } from "../src/kb/index.js"
import { GOLDEN } from "../eval/golden.js"

/** 产品真正路由用的粒度：只分拒答/招呼/算量/领域 */
function family(intent: string): string {
  if (intent === "out_of_domain") return "拒答"
  if (intent === "chat") return "招呼"
  if (intent === "quantity") return "算量"
  return "领域"
}

interface Stat {
  n: number
  top1: number
  top3: number
  fam: number
  reject: number
  rejectN: number
  fails: string[]
}

function run(): Stat {
  const s: Stat = { n: 0, top1: 0, top3: 0, fam: 0, reject: 0, rejectN: 0, fails: [] }
  for (const c of GOLDEN) {
    const r = answerQuestion(c.q)
    const got = r.cards.map((x) => x.card.id)
    s.n += 1
    if (family(r.intent) === family(c.intent)) s.fam += 1
    else s.fails.push(`[意图] ${c.q}：${r.intent}≠${c.intent}`)

    const noCardExpected = c.expect.length === 0
    const top1Ok = noCardExpected ? got.length === 0 : got.length > 0 && c.expect.includes(got[0])
    const top3Ok = noCardExpected ? got.length === 0 : c.expect.some((id) => got.slice(0, 3).includes(id))
    if (top1Ok) s.top1 += 1
    else s.fails.push(`[首位] ${c.q}：${got[0] ?? "无"}，应 ${c.expect.join("/") || "空"}`)
    if (top3Ok) s.top3 += 1
    if (noCardExpected) {
      s.rejectN += 1
      if (top1Ok) s.reject += 1
    }
  }
  return s
}

const STAT = run()
const pct = (a: number, b: number) => `${((a / b) * 100).toFixed(1)}%`

describe("金标集", () => {
  test("样本量足够（少于此数说明标注被误删）", () => {
    assert.ok(STAT.n >= 200, `样本只有 ${STAT.n} 条`)
  })

  test(`首位命中 ≥ 90%（实测 ${pct(STAT.top1, STAT.n)}）`, () => {
    assert.ok(
      STAT.top1 / STAT.n >= 0.9,
      `首位命中 ${pct(STAT.top1, STAT.n)} 低于 90%\n${STAT.fails.filter((f) => f.startsWith("[首位]")).slice(0, 10).join("\n")}`,
    )
  })

  test(`前三命中 ≥ 95%（实测 ${pct(STAT.top3, STAT.n)}）`, () => {
    assert.ok(STAT.top3 / STAT.n >= 0.95, `前三命中 ${pct(STAT.top3, STAT.n)} 低于 95%`)
  })

  test(`意图族准确 ≥ 97%（实测 ${pct(STAT.fam, STAT.n)}）`, () => {
    assert.ok(
      STAT.fam / STAT.n >= 0.97,
      `意图族准确 ${pct(STAT.fam, STAT.n)} 低于 97%\n${STAT.fails.filter((f) => f.startsWith("[意图]")).slice(0, 10).join("\n")}`,
    )
  })

  test("拒答准确率 100%（不该答的一律不答）", () => {
    assert.equal(STAT.reject, STAT.rejectN, `拒答 ${STAT.reject}/${STAT.rejectN}`)
  })
})
