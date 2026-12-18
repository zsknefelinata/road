/**
 * 输出闸门回归。
 *
 * 这是“不乱输出”的最后一道防线，必须可单测、可回归。
 * 每条断言对应一个真实翻车场景（编标准号、编单价、编年份、AI 自称）。
 */

import { test, describe } from "node:test"
import assert from "node:assert/strict"
import { guardAnswer, withCitation } from "../src/kb/guard.js"
import { card } from "../src/kb/types.js"
import { isKnownStandard, normalizeStandardCode } from "../src/kb/data/standards.js"

const CTX = "JTG 5210-2018 规定 PCI 由破损率 DR 换算；灌缝胶加热温度 180-200℃。"

describe("标准号闸", () => {
  test("白名单内的标准号原样保留", () => {
    const r = guardAnswer("按 JTG 5210-2018 的规定评定。", CTX)
    assert.ok(r.text.includes("JTG 5210-2018"))
    assert.equal(r.issues.filter((i) => i.kind === "standard").length, 0)
  })

  test("编造的标准号被替换", () => {
    const r = guardAnswer("依据 JT/T 9999-2023 执行。", CTX)
    assert.ok(!r.text.includes("9999"), `不该保留假标准号，实际：${r.text}`)
    assert.ok(r.text.includes("需核实"))
  })

  test("年份被改写的标准号也算不通过", () => {
    // 真实存在的是 JTG 5210-2018，写成 2019 必须拦下
    const r = guardAnswer("按 JTG 5210-2019 执行。", CTX)
    assert.ok(!r.text.includes("5210-2019"), `实际：${r.text}`)
  })

  test("多种编号写法都能识别", () => {
    for (const s of ["JTG 5210-2018", "JTG5210-2018", "JTG D50-2017", "CJJ 36-2016", "T/CHTS 10219-2025"]) {
      assert.ok(isKnownStandard(s), `${s} 应被识别为已登记`)
    }
  })

  test("编号归一化去空格与全角破折号", () => {
    assert.equal(normalizeStandardCode("JTG　5210—2018"), "JTG5210-2018")
  })
})

describe("数字闸", () => {
  test("素材里出现过的数值放行", () => {
    const r = guardAnswer("灌缝胶加热到 180℃ 左右。", CTX)
    assert.ok(r.text.includes("180"))
    assert.equal(r.issues.filter((i) => i.kind === "number").length, 0)
  })

  test("凭空出现的单价被标注", () => {
    const r = guardAnswer("这个大概 3850 元一吨。", CTX)
    assert.ok(!r.text.includes("3850"), `实际：${r.text}`)
    assert.ok(r.text.includes("定额"))
  })

  test("凭空出现的年份被标注", () => {
    const r = guardAnswer("这条路 1997 年建的。", CTX)
    assert.ok(!r.text.includes("1997"), `实际：${r.text}`)
  })

  test("凭空出现的厚度被标注", () => {
    const r = guardAnswer("铺 17 厘米厚的沥青。", CTX)
    assert.ok(!r.text.includes("17 厘米"), `实际：${r.text}`)
  })

  test("小整数不误伤（列表序号、条数）", () => {
    const r = guardAnswer("分 3 步：1. 切边 2. 清底 3. 摊铺 4. 压实。", CTX)
    assert.ok(r.text.includes("4. 压实"), `实际：${r.text}`)
  })

  test("因子库里的碳排因子放行", () => {
    // 0.735 来自 EF-002（GB/T 51366 附录D 水泥），即便素材里没写也应放行
    const r = guardAnswer("水泥生产的排放因子是 0.735 tCO2e/t。", "")
    assert.ok(r.text.includes("0.735"), `实际：${r.text}`)
  })

  test("旧错值不再被当作合法因子放行", () => {
    // 0.214 是修正前的 EF-001，已从因子库移除；它出现在回答里同样要被拦
    const r = guardAnswer("沥青摊铺的排放因子是 0.214 tCO2e/t。", "")
    assert.ok(!r.text.includes("0.214"), `旧错值仍被放行：${r.text}`)
  })
})

describe("措辞闸", () => {
  test("去掉 AI 自称", () => {
    const r = guardAnswer("作为一个AI，我认为应该灌缝。", CTX)
    assert.ok(!r.text.includes("作为一个AI"), `实际：${r.text}`)
    assert.ok(r.text.includes("灌缝"))
  })

  test("去掉「希望能帮到你」", () => {
    const r = guardAnswer("建议先切边。希望能帮到你！", CTX)
    assert.ok(!r.text.includes("希望能帮到你"))
  })

  test("模糊表述被替换为「需现场核实」", () => {
    const r = guardAnswer("这个大概是坑槽。", CTX)
    assert.ok(!r.text.includes("大概是"))
    assert.ok(r.text.includes("需现场核实"))
  })
})

describe("长度闸", () => {
  test("超长回答被截断并记录", () => {
    const long = "灌缝。".repeat(500)
    const r = guardAnswer(long, CTX)
    assert.ok(r.text.length <= 1200, `实际 ${r.text.length}`)
    assert.ok(r.issues.some((i) => i.kind === "length"))
  })
})

describe("闸门开关（报告 / 看图）", () => {
  test("报告类不截断（maxLength: 0）", () => {
    const long = "一、巡检概况。".repeat(200)
    const r = guardAnswer(long, CTX, { maxLength: 0 })
    assert.ok(r.text.length > 1200, `实际 ${r.text.length} 字，不该被截断`)
    assert.ok(!r.issues.some((i) => i.kind === "length"))
  })

  test("报告类仍然要核标准号", () => {
    const r = guardAnswer("依据 JT/T 8888-2024 编制。", CTX, { maxLength: 0 })
    assert.ok(!r.text.includes("8888"), `实际：${r.text}`)
  })

  test("看图回答关掉数值核对，不把数出来的裂缝条数当幻觉", () => {
    const r = guardAnswer("画面里可见 3 条横向裂缝、1 处坑槽，面积约 12 平方米。", "", {
      maxLength: 1200,
      checkNumbers: false,
    })
    assert.ok(r.text.includes("12 平方米"), `实际：${r.text}`)
    assert.equal(r.issues.filter((i) => i.kind === "number").length, 0)
  })

  test("看图回答仍然拦措辞与标准号", () => {
    const r = guardAnswer("作为一个AI，我看出这是坑槽，按 JTG 9999-2020 处理。", "", {
      maxLength: 1200,
      checkNumbers: false,
    })
    assert.ok(!r.text.includes("作为一个AI"))
    assert.ok(!r.text.includes("9999"))
  })

  test("默认行为不变：1200 字截断 + 核数值", () => {
    const r = guardAnswer("铺 17 厘米厚。" + "补。".repeat(700), CTX)
    assert.ok(r.text.length <= 1200)
    assert.ok(!r.text.includes("17 厘米"))
  })
})

describe("出处闸", () => {
  const c1 = card("T-001", "测试卡", ["测试"], "正文", {
    domain: "病害判断",
    refs: ["JTG 5210-2018"],
    risk: "high",
  })

  test("附标准名与条目号", () => {
    const out = withCitation("正文", [c1])
    assert.ok(out.includes("JTG 5210-2018"))
    assert.ok(out.includes("T-001"))
  })

  test("高风险条目追加免责提示", () => {
    const out = withCitation("正文", [c1])
    assert.ok(out.includes("现场核实"))
  })

  test("无卡片时原样返回", () => {
    assert.equal(withCitation("正文", []), "正文")
  })

  test("内部标记 KB 不出现在依据行", () => {
    const c2 = card("T-002", "测试卡2", ["测试2"], "正文", { refs: ["KB"] })
    const out = withCitation("正文", [c2])
    assert.ok(!/依据：.*KB/.test(out), `实际：${out}`)
  })
})

describe("card() 工厂", () => {
  test("未登记的标准号直接抛错（在构建期就拦住）", () => {
    assert.throws(() =>
      card("T-003", "标题", ["别名"], "正文", {
        refs: ["JTG 9999-2099"],
      }),
    )
  })

  test("缺省字段有合理默认值", () => {
    const c = card("T-004", "标题", ["别名"], "正文")
    assert.deepEqual(c.tags, [])
    assert.deepEqual(c.facts, [])
    assert.equal(c.risk, "low")
    assert.ok(!c.legacy)
  })
})

describe("出处渲染", () => {
  // 实测 585 条非 KB 出处里有 316 条 code 与 name 相同或互相包含，
  // 旧实现一律拼成 `code《name》`，输出「公路安全保护条例《公路安全保护条例》」。
  const mk = (id: string, refs: Array<{ code: string; name: string }>) => ({
    ...card(id, "标题", ["别名"], "正文", { refs: refs.map((r) => r.code) }),
    refs,
  })

  test("code 与 name 相同时只输出一次", () => {
    const out = withCitation("正文", [mk("T-101", [{ code: "公路安全保护条例", name: "公路安全保护条例" }])] as never)
    assert.ok(out.includes("依据：公路安全保护条例"))
    assert.ok(!out.includes("公路安全保护条例《公路安全保护条例》"), `实际：${out}`)
  })

  test("name 已含 code 时只留 name", () => {
    const out = withCitation("正文", [mk("T-102", [{ code: "公路法", name: "中华人民共和国公路法" }])] as never)
    assert.ok(out.includes("依据：中华人民共和国公路法"))
    assert.ok(!out.includes("《"), `不该再套书名号，实际：${out}`)
  })

  test("code 与 name 互补时保留书名号", () => {
    const out = withCitation("正文", [
      mk("T-103", [{ code: "JTG 5142-2015", name: "公路沥青路面养护技术规范" }]) as never,
    ])
    assert.ok(out.includes("JTG 5142-2015《公路沥青路面养护技术规范》"), `实际：${out}`)
  })

  test("同一份出处出现在多张卡里只写一次", () => {
    const ref = { code: "JTG 5210", name: "JTG 5210" }
    const out = withCitation("正文", [mk("T-104", [ref]), mk("T-105", [ref])] as never)
    assert.equal(out.match(/JTG 5210/g)?.length, 1, `实际：${out}`)
  })
})
