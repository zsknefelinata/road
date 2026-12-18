/**
 * 结构化回答的解析与引用校验回归。
 *
 * 每一条断言都对应一个真实会发生的翻车场景：
 * 模型没开 jsonMode 就包了代码块、JSON 前后夹解释、引用了不存在的片段编号……
 * 最后一条最重要——格式不对但内容对时，**不能把回答丢掉**。
 */

import { test, describe } from "node:test"
import assert from "node:assert/strict"
import { parseStructured, validateCitations, AnswerStreamExtractor } from "../src/kb/structured.js"

const VALID_IDS = ["K1", "K2", "K3", "K4"]

describe("解析：容忍模型的各种不听话", () => {
  test("标准 JSON", () => {
    const r = parseStructured('{"answer":"坑槽用冷补料。","citations":["K1"]}')
    assert.ok(r.ok)
    assert.equal(r.data?.answer, "坑槽用冷补料。")
    assert.deepEqual(r.data?.citations, ["K1"])
  })

  test("包在 ```json 代码块里", () => {
    const r = parseStructured('```json\n{"answer":"龟裂要先判断成因。","citations":["K2"]}\n```')
    assert.ok(r.ok, r.error)
    assert.equal(r.data?.citations[0], "K2")
  })

  test("JSON 前后夹着解释文字", () => {
    const r = parseStructured('好的，我的回答如下：\n{"answer":"灌缝胶加热 180-200℃。","citations":["K1"]}\n希望对你有帮助。')
    assert.ok(r.ok, r.error)
    assert.ok(r.data?.answer.includes("180-200"))
  })

  test("citations 写成逗号分隔字符串也能吃", () => {
    const r = parseStructured('{"answer":"……","citations":"K1, K3"}')
    assert.ok(r.ok, r.error)
    assert.deepEqual(r.data?.citations, ["K1", "K3"])
  })

  test("citations 缺失视为空数组", () => {
    const r = parseStructured('{"answer":"你好，我是路面养护助手。"}')
    assert.ok(r.ok, r.error)
    assert.deepEqual(r.data?.citations, [])
  })

  test("answer 里的换行是转义的 \\n", () => {
    const r = parseStructured('{"answer":"【事实】坑槽深 5cm\\n【推测】基层可能进水","citations":["K1"]}')
    assert.ok(r.ok, r.error)
    assert.ok(r.data?.answer.includes("\n"))
  })
})

describe("解析：必须拒绝的情况", () => {
  test("纯文本不是 JSON", () => {
    const r = parseStructured("坑槽用冷补料修补即可。")
    assert.equal(r.ok, false)
    assert.ok(r.error)
  })

  test("顶层是数组", () => {
    const r = parseStructured('[{"answer":"x"}]')
    assert.equal(r.ok, false)
  })

  test("answer 为空字符串", () => {
    const r = parseStructured('{"answer":"   ","citations":["K1"]}')
    assert.equal(r.ok, false)
  })

  test("answer 不是字符串", () => {
    const r = parseStructured('{"answer":{"text":"x"},"citations":[]}')
    assert.equal(r.ok, false)
  })

  test("空输出", () => {
    assert.equal(parseStructured("").ok, false)
    assert.equal(parseStructured("   ").ok, false)
  })

  test("JSON 语法错误", () => {
    const r = parseStructured('{"answer": "缺个引号}')
    assert.equal(r.ok, false)
  })
})

describe("引用校验：抓越界引用", () => {
  test("合法引用全部通过", () => {
    const r = validateCitations(["K1", "K3"], VALID_IDS)
    assert.deepEqual(r.valid, ["K1", "K3"])
    assert.equal(r.invalid.length, 0)
  })

  test("引用了不存在的编号被抓出", () => {
    const r = validateCitations(["K1", "K5"], VALID_IDS)
    assert.deepEqual(r.valid, ["K1"])
    assert.deepEqual(r.invalid, ["K5"])
  })

  test("大小写与空格归一，但不模糊匹配", () => {
    const r = validateCitations([" k1 ", "K2"], VALID_IDS)
    assert.deepEqual(r.valid, ["K1", "K2"])
    assert.equal(r.invalid.length, 0)

    // K5 不会因为 K4 存在就被放行
    const over = validateCitations(["K5"], VALID_IDS)
    assert.deepEqual(over.invalid, ["K5"])
  })

  test("重复引用只算一次", () => {
    const r = validateCitations(["K1", "K1", "k1"], VALID_IDS)
    assert.deepEqual(r.valid, ["K1"])
  })

  test("空引用合法（没用片段的寒暄）", () => {
    const r = validateCitations([], VALID_IDS)
    assert.equal(r.valid.length, 0)
    assert.equal(r.invalid.length, 0)
  })

  test("本次没注入片段时，任何引用都是越界", () => {
    const r = validateCitations(["K1"], [])
    assert.equal(r.valid.length, 0)
    assert.deepEqual(r.invalid, ["K1"])
  })

  test("模型编的编号花样再多也拦得住", () => {
    const r = validateCitations(["K1", "K9", "片段2", "规范", "K0"], VALID_IDS)
    assert.deepEqual(r.valid, ["K1"])
    assert.equal(r.invalid.length, 4)
  })
})

describe("流式提取 answer 增量", () => {
  test("完整 JSON 一次喂入", () => {
    const ex = new AnswerStreamExtractor()
    const out = ex.push('{"answer":"坑槽用冷补料。","citations":["K1"]}')
    assert.equal(out, "坑槽用冷补料。")
    assert.ok(ex.finished)
  })

  test("逐字符喂入也能拼全", () => {
    const ex = new AnswerStreamExtractor()
    const json = '{"answer":"龟裂要先判断成因。","citations":["K2"]}'
    let out = ""
    for (const ch of json) out += ex.push(ch)
    assert.equal(out, "龟裂要先判断成因。")
    assert.ok(ex.finished)
  })

  test("answer 之前有 citations 也能找到", () => {
    const ex = new AnswerStreamExtractor()
    const out = ex.push('{"citations":["K1"],"answer":"灌缝胶加热 180-200℃。"}')
    assert.equal(out, "灌缝胶加热 180-200℃。")
  })

  test("转义换行正确还原", () => {
    const ex = new AnswerStreamExtractor()
    const out = ex.push('{"answer":"第一行\\n第二行","citations":[]}')
    assert.equal(out, "第一行\n第二行")
  })

  test("转义引号不结束", () => {
    const ex = new AnswerStreamExtractor()
    const out = ex.push('{"answer":"所谓\\"龟裂\\"就是网状裂缝","citations":[]}')
    assert.equal(out, '所谓"龟裂"就是网状裂缝')
    assert.ok(ex.finished)
  })

  test("转义序列跨块不丢字符", () => {
    const ex = new AnswerStreamExtractor()
    let out = ex.push('{"answer":"第一行\\')
    out += ex.push('n第二行","citations":[]}')
    assert.equal(out, "第一行\n第二行")
  })

  test("还没出现 answer 时不吐内容", () => {
    const ex = new AnswerStreamExtractor()
    assert.equal(ex.push('{"cit'), "")
    assert.equal(ex.finished, false)
  })

  test("结束后再喂不重复吐", () => {
    const ex = new AnswerStreamExtractor()
    ex.push('{"answer":"已结束","citations":[]}')
    assert.equal(ex.push("多余内容"), "")
  })
})
