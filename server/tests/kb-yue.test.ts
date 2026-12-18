/**
 * 粤语→书面语转换回归。
 *
 * 需求原话：「粤语问，回答也是跟普通话一样的汉字就好，因为有的人看不懂（粤语字），
 * 但讲是会讲。」——所以这里守两件事：
 *   1. 作答正文里不能再出现粤语口语字（唔、咩、嘅、咗、喺、啲、嗰、嚟）；
 *   2. 标准号、数字、单位、专有名词一个都不能被改坏（「JTG 5142」不能变成「JTG 一千…」）。
 * 引号里的用户原话保留原样，那是「我听懂了你说的」的证据。
 */

import { test, describe } from "node:test"
import assert from "node:assert/strict"
import { looksCantonese, yueToWritten } from "../src/kb/yue.js"
import { guardAnswer } from "../src/kb/guard.js"
import { KB_CARDS } from "../src/kb/index.js"

const CANTONESE_CHARS = "嘅咗唔喺啲嗰嚟乜嘢咁哋畀睇揾啱嘥冇噃嘞囉咯佢攞冧窿氹"

/** 只看引号外的正文（引号里是用户原话，允许保留粤语） */
const outsideQuotes = (text: string) => text.replace(/「[^」]*」|『[^』]*』|“[^”]*”/g, "")

describe("粤语转书面语", () => {
  test("开头的「你讲嘅…即系…」变成「你说的…就是…」", () => {
    const out = yueToWritten("你讲嘅「窿」，即系**坑槽**——路面烂咗一块。")
    assert.ok(out.includes("你说的"), out)
    assert.ok(out.includes("就是"), out)
    assert.ok(!outsideQuotes(out).includes("嘅"), out)
    assert.ok(!outsideQuotes(out).includes("咗"), out)
  })

  test("否定与疑问的搭配按整词转，不拆成半成品", () => {
    const out = yueToWritten("唔好停喺行车线，点样报修？唔使惊。")
    assert.ok(out.includes("不要停"), out)
    assert.ok(out.includes("在行车线"), out)
    assert.ok(out.includes("怎么样"), out)
    assert.ok(out.includes("不用"), out)
  })

  test("「系统 / 关系 / 趋势」里的「系」不被当成「是」", () => {
    const out = yueToWritten("这个系统同养护关系好大，车辙会趋同。")
    assert.ok(out.includes("系统"), out)
    assert.ok(out.includes("关系"), out)
    assert.ok(out.includes("趋同"), out)
  })

  test("标准号、数字、单位原样保留", () => {
    const src = "依据 JTG 5142 与 CJJ 36，补 4cm 厚，报价 480 元/t，打 12345。"
    assert.equal(yueToWritten(src), src)
  })

  test("型号识别：唔→不，冇→没有", () => {
    assert.equal(yueToWritten("冇问题"), "没有问题")
    assert.equal(yueToWritten("有冇问题"), "有没有问题")
    assert.equal(yueToWritten("唔够压实"), "不够压实")
  })

  test("40 条粤语知识卡的正文全部转成书面语（引号外零粤语字）", () => {
    const yueCards = KB_CARDS.filter((c) => c.domain === "粤语口语")
    assert.ok(yueCards.length >= 40, `粤语卡只有 ${yueCards.length} 条，是不是卡片文件没进 KB_CARDS_RAW`)
    const bad: string[] = []
    for (const c of yueCards) {
      const body = outsideQuotes(c.body)
      const hit = [...body].filter((ch) => CANTONESE_CHARS.includes(ch))
      if (hit.length) bad.push(`${c.id}: ${[...new Set(hit)].join("")}`)
    }
    assert.deepEqual(bad, [], `这些卡片正文里还有粤语字：${bad.join("; ")}`)
  })

  test("已经讲粤语的模型回答会被闸门改写并记一条 dialect", () => {
    const r = guardAnswer("你讲嘅呢条路，个窿唔细，要即刻报 12345。", "")
    assert.ok(!outsideQuotes(r.text).includes("唔"), r.text)
    assert.ok(r.issues.some((i) => i.kind === "dialect"), "应记录一条 dialect 闸门事件")
  })

  test("普通话回答不会被误改（不能为了防粤语把正常中文改坏）", () => {
    const src = "这条路的坑槽需要热补，压实度按 JTG 3450 检测，费用以当地定额为准。"
    const r = guardAnswer(src, "")
    assert.equal(r.text, src)
    assert.equal(r.issues.length, 0)
  })

  test("looksCantonese 不把普通书面语判成粤语", () => {
    assert.equal(looksCantonese("路面出现网状裂缝，建议微表处封水。"), false)
    assert.equal(looksCantonese("呢条路烂晒，去唔到水。"), true)
  })
})
