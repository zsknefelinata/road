/**
 * 语音链路前处理回归：粤语用字 → 普通话、ASR 同音错字修正、归一化。
 *
 * 这三步是“粤语识别准不准”的服务端一半——引擎负责听清，这一层负责听懂。
 * 任何一条映射写错，用户问粤语就会得到普通话问法的答案，看起来像“听不懂”。
 */

import { test, describe } from "node:test"
import assert from "node:assert/strict"
import {
  normalizeText,
  cantoneseToMandarin,
  fixAsrErrors,
  CANTONESE_MAP,
  ASR_FIX,
  DOMAIN_TERMS,
  ZH_HOTWORD_PROMPT,
  YUE_HOTWORD_PROMPT,
} from "../src/kb/lexicon.js"
import { classifyIntent, calcQuantity } from "../src/kb/intent.js"

describe("归一化", () => {
  test("全角转半角、去多余空白", () => {
    assert.equal(normalizeText("ＰＣＩ　是什么"), "pci是什么")
  })

  test("保留中文与数字，去掉标点", () => {
    assert.equal(normalizeText("灌缝，怎么修？"), "灌缝怎么修")
  })

  test("幂等", () => {
    const once = normalizeText("路面　龟裂、坑槽")
    assert.equal(normalizeText(once), once)
  })
})

describe("粤语 → 普通话", () => {
  const cases: [string, string][] = [
    ["路上有个窿", "洞"],
    ["条路烂晒", "破损"],
    ["水氹去唔到水", "积水"],
    ["冧咗", "塌"],
    ["石屎露筋", "混凝土"],
    ["渠盖弹起", "井盖"],
    ["几时整", "什么时候修"],
    ["边度", "哪里"],
    ["睇唔清", "看不清"],
    ["爆辘", "爆胎"],
  ]

  for (const [yue, expected] of cases) {
    test(`${yue} → 含「${expected}」`, () => {
      const out = cantoneseToMandarin(yue)
      assert.ok(out.includes(expected), `实际输出：${out}`)
    })
  }

  test("多字词优先于单字（唔好 不应被 唔 抢先替换）", () => {
    const out = cantoneseToMandarin("唔好意思")
    assert.ok(!out.includes("不 好"), `实际：${out}`)
  })

  test("普通话原样通过（不误改）", () => {
    for (const q of ["路面坑槽怎么修补", "沥青混合料配合比", "PCI 怎么算"]) {
      assert.equal(cantoneseToMandarin(q), q, `${q} 不该被改动`)
    }
  })

  test("映射表无空值、无重复键", () => {
    const seen = new Set<string>()
    for (const [k, v] of CANTONESE_MAP) {
      assert.ok(k.length > 0, "键不能为空")
      assert.ok(v.length > 0, `「${k}」的映射值为空`)
      assert.ok(!seen.has(k), `重复键：${k}`)
      seen.add(k)
    }
    assert.ok(CANTONESE_MAP.length >= 100, `映射条目 ${CANTONESE_MAP.length} 偏少`)
  })
})

describe("ASR 同音错字修正", () => {
  const cases: [string, string][] = [
    ["归裂", "龟裂"],
    ["坑嘈", "坑槽"],
    ["灌风", "灌缝"],
    ["沥青路免", "沥青路面"],
    ["车折", "车辙"],
    ["微表处", "微表处"],
  ]

  for (const [wrong, right] of cases) {
    test(`${wrong} → ${right}`, () => {
      assert.ok(fixAsrErrors(wrong).includes(right), `实际：${fixAsrErrors(wrong)}`)
    })
  }

  test("映射表无空值", () => {
    for (const [k, v] of ASR_FIX) {
      assert.ok(k.length > 0 && v.length > 0, `「${k}」映射不完整`)
    }
    assert.ok(ASR_FIX.length >= 50, `纠错条目 ${ASR_FIX.length} 偏少`)
  })

  test("领域热词表覆盖核心术语", () => {
    for (const t of ["坑槽", "龟裂", "灌缝", "微表处", "车辙", "PCI", "RAP"]) {
      assert.ok(DOMAIN_TERMS.includes(t), `热词表缺「${t}」`)
    }
  })

  test("热词提示词可用于识别引擎", () => {
    assert.ok(ZH_HOTWORD_PROMPT.length > 100)
    assert.ok(YUE_HOTWORD_PROMPT.length > 100)
    assert.ok(YUE_HOTWORD_PROMPT.includes("窿") || YUE_HOTWORD_PROMPT.includes("氹"))
  })
})

describe("意图分类", () => {
  const cases: [string, string][] = [
    ["今天天气怎么样", "out_of_domain"],
    ["帮我写个年终总结", "out_of_domain"],
    ["你好", "chat"],
    ["你能做什么", "chat"],
    ["3公里7米宽4cm要多少吨料", "quantity"],
    ["这段路要多少灌缝胶", "quantity"],
    ["擅自挖路怎么处罚", "regulation"],
    ["这个平台怎么导出报告", "platform"],
    ["碳排怎么算", "carbon"],
    ["SMA 和 AC 区别", "material"],
    ["龟裂用什么工艺修", "process"],
    ["路面裂成网状", "distress"],
  ]

  for (const [q, expected] of cases) {
    test(`${q} → ${expected}`, () => {
      assert.equal(classifyIntent(q), expected)
    })
  }
})

describe("算量", () => {
  test("长度+宽度+厚度+密度 → 吨位", () => {
    const r = calcQuantity("3公里长7米宽4厘米厚的沥青路面要多少吨料")
    assert.ok(r, "应识别为算量")
    assert.equal(r.ok, true)
    assert.ok(r.steps.length >= 3, "应给出计算过程")
    assert.ok(/吨/.test(r.summary), `实际：${r.summary}`)
  })

  test("面积 + 厚度能算出方量（最常见的说法）", () => {
    const r = calcQuantity("100平方米、厚4厘米的路面要多少吨料")
    assert.ok(r)
    assert.equal(r.ok, true)
    assert.ok(/吨/.test(r.summary), `实际：${r.summary}`)
    assert.ok(r.steps.some((s) => s.includes("体积")), "应给出体积计算过程")
  })

  test("缺参数时给出待补充项，不硬编一个数", () => {
    const r = calcQuantity("3米长7米宽的路面要多少吨料")
    assert.ok(r)
    assert.equal(r.ok, false)
    assert.ok(r.steps.some((s) => s.includes("还需要")), `实际：${r.steps.join(" / ")}`)
  })

  test("非算量问题返回 undefined（交回检索）", () => {
    assert.equal(calcQuantity("灌缝能治龟裂吗"), undefined)
  })

  test("结果带条目出处", () => {
    const r = calcQuantity("100米长0.5米宽的路面灌缝要多少灌缝胶")
    assert.ok(r)
    assert.ok(r.basis.length > 0, "算量必须能溯源到条目")
  })
})
