/**
 * 多轮指代补全回归。
 *
 * 核心风险是「补过头」：把无关的上文拼进来，会污染检索——
 * 用户问「怎么修」时上文是「灌缝」，补全是应该的；
 * 但用户问一个完整的、长的问题时，多拼一句上文只会稀释 BM25 得分。
 */

import { test, describe } from "node:test"
import assert from "node:assert/strict"
import { contextualizeQuery, type HistoryTurn } from "../src/kb/context.js"

const ask = (text: string): HistoryTurn => ({ role: "user", content: text })
const reply = (text: string): HistoryTurn => ({ role: "assistant", content: text })

describe("该补的：含指代词", () => {
  test("「那这个要多少钱」补上上一轮问的东西", () => {
    const q = contextualizeQuery("那这个要多少钱", [ask("坑槽修补用咩材料"), reply("……")])
    assert.ok(q.includes("坑槽修补"), q)
    assert.ok(q.includes("多少钱"), q)
  })

  test("「它有多危险」补上上一轮", () => {
    const q = contextualizeQuery("它有多危险", [ask("路面鼓起来一个包"), reply("……")])
    assert.ok(q.startsWith("路面鼓起来一个包"), q)
  })

  test("「刚才说的那种工艺」补上上一轮", () => {
    const q = contextualizeQuery("刚才说的那种工艺工期多久", [ask("微表处适合什么路面"), reply("……")])
    assert.ok(q.includes("微表处"), q)
  })
})

describe("该补的：省略式短追问", () => {
  test("「多少钱」补上上一轮", () => {
    const q = contextualizeQuery("多少钱", [ask("灌缝一米多少钱"), reply("……")])
    assert.ok(q.includes("灌缝"), q)
  })

  test("「怎么修」补上上一轮", () => {
    const q = contextualizeQuery("怎么修", [ask("龟裂怎么处理"), reply("……")])
    assert.ok(q.includes("龟裂"), q)
  })
})

describe("不该补：避免污染检索", () => {
  test("完整的长问题不补", () => {
    const original = "路面出现龟裂应该怎么处理，用什么材料修补最好"
    const q = contextualizeQuery(original, [ask("今天天气不错"), reply("……")])
    assert.equal(q, original)
  })

  test("没有历史时不补", () => {
    assert.equal(contextualizeQuery("那这个要多少钱", []), "那这个要多少钱")
  })

  test("历史里没有用户发言时不补", () => {
    assert.equal(contextualizeQuery("这个怎么修", [reply("你好")]), "这个怎么修")
  })

  test("上一轮用户内容为空时不补", () => {
    assert.equal(contextualizeQuery("这个怎么修", [{ role: "user", content: "   " }]), "这个怎么修")
  })
})

describe("取最近一轮用户发言", () => {
  test("跳过中间的助手回复", () => {
    const q = contextualizeQuery("这个呢", [ask("第一个问题"), reply("答1"), ask("第二个问题"), reply("答2")])
    assert.ok(q.includes("第二个问题"), q)
    assert.ok(!q.includes("第一个问题"), q)
  })

  test("多轮内容结构（图片消息）也能取到文字", () => {
    const q = contextualizeQuery("这个怎么修", [
      { role: "user", content: [{ type: "text", text: "这张图里的病害" }] },
      reply("……"),
    ])
    assert.ok(q.includes("这张图里的病害"), q)
  })
})

describe("长度控制", () => {
  test("上文截断到 40 字，防止 BM25 被长句稀释", () => {
    const long = "路面出现龟裂应该怎么处理用什么材料修补最好而且还要考虑当地的气候条件和交通量情况以及施工队伍的技术水平"
    const q = contextualizeQuery("这个呢", [ask(long), reply("……")])
    const prev = q.slice(0, q.length - "这个呢".length).trim()
    assert.ok(prev.length <= 40, `上文应截断到 40 字，实际 ${prev.length}`)
  })

  test("空问题原样返回", () => {
    assert.equal(contextualizeQuery("", [ask("上一轮")]), "")
  })
})
