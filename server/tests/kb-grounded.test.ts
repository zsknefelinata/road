/**
 * 支撑度自检（第 7 道闸）回归。
 *
 * 每条断言对应一个真实翻车场景：
 *   - 模型把素材里出现过的每个数字都用了，却拼出一句素材没说过的话（前六道闸全不响）
 *   - 模型换了个说法但意思没错（不能误报，否则这闸会被关掉）
 *   - 一条回答里九句有据、一句编的（平均值会掩盖，必须取最小值）
 */

import { test, describe } from "node:test"
import assert from "node:assert/strict"
import {
  checkGrounded,
  attributeEvidence,
  renderEvidence,
  splitClaims,
  stripCitationFooter,
  normalizeForMatch,
} from "../src/kb/grounded.js"

/** 一段真实卡片正文的形态：有标准号、有数值、有口径 */
const CTX = [
  "龟裂（网状裂缝）通常由基层强度不足或面层老化引起。",
  "处理办法：轻度的做灌缝加封层，重度的铣刨重铺面层。",
  "铣刨深度一般为 4 厘米，加铺 AC-13C 沥青混凝土。",
  "按 JTG 5210-2018 规定，PCI 由破损率换算得出。",
  "灌缝胶加热温度控制在 180℃ 到 200℃ 之间，过热会碳化失效。",
].join("")

describe("切句", () => {
  test("出处块不参与判定", () => {
    const t = "龟裂由基层强度不足引起。\n\n———\n依据：JTG 5210-2018\n知识库：DMG-003"
    assert.equal(stripCitationFooter(t), "龟裂由基层强度不足引起。")
    assert.deepEqual(splitClaims(t), ["龟裂由基层强度不足引起。"])
  })

  test("英文缩写不被拆开", () => {
    // AC-13C、JTG 5142 里的点号不能当句末
    const s = splitClaims("加铺 AC-13C，按 JTG 5142 执行。下一步铣刨。")
    assert.equal(s.length, 2, `实际切出 ${s.length} 句：${JSON.stringify(s)}`)
  })

  test("Markdown 列表与加粗被去掉", () => {
    const s = splitClaims("- **第一步**：铣刨。\n- 第二步：清底。")
    assert.deepEqual(s, ["第一步：铣刨。", "第二步：清底。"])
  })
})

describe("支撑度：不该误报", () => {
  test("整句照抄素材，支撑度接近满格", () => {
    const r = checkGrounded(CTX, CTX)
    assert.ok(r.score > 0.95, `照抄却判低：${r.score}`)
    assert.equal(r.weak.length, 0)
  })

  test("换了说法但意思没变，不该判为编造", () => {
    const ans = "轻的做灌缝封层，重的铣刨重铺。"
    const r = checkGrounded(ans, CTX)
    assert.equal(r.weak.length, 0, `同义改写被误判：${JSON.stringify(r.weak)}`)
    assert.ok(r.score >= 0.2, `支撑度 ${r.score}`)
  })

  test("已知盲区：复述前提、接一个素材没给的处置，抓不到", () => {
    // 表面匹配的固有上限：前半句「基层强度不足」直接抄自素材，后半句「水泥稳定碎石补强 20 厘米」
    // 素材里根本没有，但整体重合度够高（0.222），过得了 0.20 的阈值。
    // 写这条断言不是为了「通过」，是为了把这个上限钉住：哪天算法改了、
    // 盲区移位了，测试会立刻响，避免误以为这闸能判真伪。
    const ans = "基层强度不足时应先做水泥稳定碎石补强，厚度不小于 20 厘米。"
    const r = checkGrounded(ans, CTX)
    assert.ok(r.score >= 0.2, `盲区消失了（${r.score}），说明算法变强了，可以收紧阈值——请同步更新校准集`)
  })

  test("短过渡句（「注意安全」）不参与判定", () => {
    const r = checkGrounded("注意安全。\n" + CTX, CTX)
    assert.equal(r.sentences[0].skipped, true)
    assert.ok(r.score > 0.95)
  })

  test("只回一句话且完全有据", () => {
    const r = checkGrounded("灌缝胶加热温度控制在 180℃ 到 200℃ 之间。", CTX)
    assert.ok(r.score > 0.9, `实际 ${r.score}`)
  })
})

describe("支撑度：必须查出来", () => {
  test("数字都用对了，但结论是素材没说的", () => {
    // 180℃、200℃、4 厘米都在素材里，可这句话素材根本没讲
    const ans = "建议先把路面加热到 180℃ 保持三小时，再用 200℃ 的料一次铺够 4 厘米。"
    const r = checkGrounded(ans, CTX)
    assert.ok(r.score < 0.2, `编造句没被拦：${r.score}`)
    assert.ok(r.weak.length >= 1)
  })

  test("素材外的数值直接压到底", () => {
    const r = checkGrounded("铣刨深度取 7 厘米比较稳妥。", CTX)
    assert.ok(r.strayNumbers.includes("7 厘米") || r.strayNumbers.includes("7厘米"), `实际：${JSON.stringify(r.strayNumbers)}`)
    assert.ok(r.score <= 0.2)
  })

  test("年份也必须能在素材里找到", () => {
    const r = checkGrounded("该做法 2021 年开始执行。", CTX)
    assert.ok(r.strayNumbers.length > 0, "编的年份没被标出")
  })

  test("九句有据、一句编的，整条要判低", () => {
    const ans = CTX + "这类病害在南方多雨地区三年内复发率不超过 2 个百分点。"
    const r = checkGrounded(ans, CTX)
    assert.ok(r.score < 0.5, `平均值掩盖了编造句：${r.score}`)
    assert.equal(r.weak.length, 1, `应只有最后一句被判低，实际 ${r.weak.length} 句`)
  })

  test("素材为空时不能给满格", () => {
    const r = checkGrounded("铣刨重铺即可解决问题。", "")
    assert.ok(r.score < 0.2, `无素材却判 ${r.score}`)
  })
})

describe("辅助函数", () => {
  test("标点与空白不影响比对", () => {
    assert.equal(normalizeForMatch("铣刨，重铺。"), "铣刨重铺")
    assert.equal(normalizeForMatch("JTG 5210-2018"), "JTG52102018")
  })

  test("锚点能指出依据落在素材哪一段", () => {
    const r = checkGrounded("铣刨深度一般为 4 厘米，加铺 AC-13C 沥青混凝土。", CTX)
    const s = r.sentences[0]
    assert.ok(s.anchor.length >= 10, `锚点太短：${s.anchor}`)
    assert.ok(normalizeForMatch(CTX).includes(s.anchor))
  })
})

describe("句子级证据链", () => {
  const CARDS = [
    { id: "DMG-003", body: "龟裂（网状裂缝）通常由基层强度不足或面层老化引起。轻度的做灌缝加封层。" },
    { id: "PRO-007", body: "铣刨深度一般为 4 厘米，加铺 AC-13C 沥青混凝土。" },
  ]

  test("每句都指得出是哪张卡的哪一句", () => {
    const refs = attributeEvidence("轻度的灌缝加封层即可。铣刨四厘米后铺 AC-13C。", CARDS)
    assert.equal(refs.length, 2)
    assert.equal(refs[0].cardId, "DMG-003")
    assert.ok(refs[0].source.includes("灌缝"), `实际：${refs[0].source}`)
    assert.equal(refs[1].cardId, "PRO-007")
    assert.ok(refs[1].source.includes("4 厘米"), `实际：${refs[1].source}`)
  })

  test("素材里没有的句子标成无出处，不硬指一条", () => {
    const refs = attributeEvidence("雨季施工要提前三天看天气预报。", CARDS)
    assert.equal(refs.length, 1)
    assert.equal(refs[0].cardId, "")
    assert.ok(renderEvidence(refs).includes("无出处"))
  })

  test("门槛与 checkGrounded 一致：判有据的一定指得出出处", () => {
    const ans = "铣刨深度一般为 4 厘米。"
    const g = checkGrounded(ans, CARDS.map((c) => c.body).join(""))
    const refs = attributeEvidence(ans, CARDS)
    assert.equal(g.weak.length, 0)
    assert.notEqual(refs[0].cardId, "")
  })
})
