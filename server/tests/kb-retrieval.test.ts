/**
 * 检索与意图分流回归。
 *
 * 断言原则：**不断言“必须排第一”**，只断言“正确答案在候选里 + 强匹配成立”。
 * 原因：新旧库里同一主题常有多条合格条目（如 PCI 既在旧库整句问答里，也在新卡 ASM-001 里），
 * 谁排第一取决于措辞细节，把它写死会让测试变成“改文案就红”的噪音源。
 * 真正要守住的是：不能答错、不能答偏、不能漏答。
 *
 * 意图同理：「灌缝胶加热多少度」既可算材料也可算工艺，这类只断言“落在合理集合内”。
 */

import { test, describe } from "node:test"
import assert from "node:assert/strict"
import { answerQuestion, searchKnowledge, KB_STATS } from "../src/kb/index.js"

interface Case {
  q: string
  /** 可接受的意图集合；给字符串表示必须精确命中 */
  intent: string | string[]
  /** 合格答案的卡片 id 集合，命中任一即可（前三条内） */
  anyOf?: string[]
}

const CASES: Case[] = [
  // ── 病害判断 ──
  { q: "路面裂成网状还往下陷", intent: "distress", anyOf: ["DMG-003", "FEA-001", "FEA-005"] },
  { q: "路上有个坑，大概脸盆那么大", intent: "distress", anyOf: ["DMG-005", "FEA-003"] },
  { q: "水泥路面板块错台了", intent: "distress", anyOf: ["DMG-014", "LEG-032", "DMG-040"] },
  { q: "裂缝边上冒泥浆", intent: "distress", anyOf: ["DMG-012", "DMG-015"] },

  // ── 工艺选择 ──
  { q: "龟裂怎么修", intent: "process", anyOf: ["PRC-017"] },
  { q: "热补和冷补有什么区别", intent: "process", anyOf: ["PRC-003", "PRC-004"] },
  { q: "微表处适合修什么", intent: "process", anyOf: ["PRC-006"] },
  { q: "坑槽该怎么修", intent: "process", anyOf: ["PRC-018", "PRC-003", "PRC-005", "LEG-011"] },

  // ── 材料 ──
  { q: "SMA 和 AC 哪个好", intent: "material", anyOf: ["MAT-001", "MAT-002"] },
  { q: "灌缝胶怎么选", intent: ["material", "process"], anyOf: ["MAT-006"] },
  { q: "冷补料是什么做的", intent: ["material", "process"], anyOf: ["MAT-007"] },

  // ── 检测评定 ──
  { q: "PCI 是什么", intent: "assess", anyOf: ["ASM-001", "LEG-353"] },
  { q: "压实度怎么检测", intent: "assess", anyOf: ["ASM-012"] },
  { q: "弯沉代表什么", intent: "assess", anyOf: ["ASM-008", "LEG-450"] },
  { q: "钻芯取样能看出什么", intent: "assess", anyOf: ["ASM-009"] },

  // ── 碳核算 ──
  { q: "养护工程碳排怎么算", intent: "carbon", anyOf: ["CAR-001"] },
  { q: "RAP 再生为什么降碳", intent: "carbon", anyOf: ["CAR-008"] },
  { q: "冷补和热补哪个碳排低", intent: "carbon", anyOf: ["CAR-010"] },

  // ── 法规 ──
  { q: "路上有人擅自挖路怎么办", intent: "regulation", anyOf: ["LAW-005"] },
  { q: "这条路是哪一年建的怎么查", intent: "regulation", anyOf: ["LAW-008"] },
  { q: "井盖坏了找谁", intent: "regulation", anyOf: ["LAW-012", "LAW-011"] },

  // ── 平台 ──
  { q: "这个平台怎么上传照片", intent: "platform", anyOf: ["PLT-002", "LEG-020"] },
  { q: "报告怎么导出", intent: "platform", anyOf: ["PLT-006"] },

  // ── 误区纠正 ──
  { q: "灌缝能治龟裂吗", intent: ["process", "distress"], anyOf: ["MIS-001"] },
  { q: "修补的时候不切边行不行", intent: ["process", "distress"], anyOf: ["MIS-003"] },
  { q: "沥青是不是铺得越厚越好", intent: ["material", "distress"], anyOf: ["MIS-002"] },

  // ── 粤语口语（引擎输出粤语用字时的路径） ──
  { q: "路上有个窿，严重咩？", intent: "distress", anyOf: ["YUE-001", "DMG-005"] },
  { q: "水氹去唔到水", intent: "distress", anyOf: ["DMG-025", "YUE-003", "LEG-117", "FEA-008"] },
  { q: "条路烂晒，石屎都露筋", intent: "distress", anyOf: ["YUE-005", "YUE-002"] },
  { q: "个渠盖弹起咗好危险", intent: "distress", anyOf: ["YUE-006", "DMG-034", "LEG-037"] },
  { q: "几时先整啊，边度报？", intent: "regulation", anyOf: ["YUE-008", "LEG-010", "LEG-019"] },
  { q: "补咗又烂，成条疤痕", intent: ["distress", "process"], anyOf: ["YUE-016", "DMG-011"] },

  // ── ASR 同音错字 ──
  { q: "归裂怎么处理", intent: "process", anyOf: ["PRC-017", "DMG-003"] },
  { q: "坑嘈要几多冷补料", intent: ["quantity", "material"], anyOf: ["MAT-007", "PRC-004", "QNT-006"] },

  // ── 算量 ──
  { q: "3公里7米宽4cm的沥青路面要多少吨料", intent: "quantity" },
  { q: "100米长0.5米宽的缝要多少灌缝胶", intent: "quantity" },

  // ── 分流边界 ──
  { q: "今天天气怎么样", intent: "out_of_domain" },
  { q: "帮我写一首诗", intent: "out_of_domain" },
  { q: "你好", intent: "chat" },
  { q: "你能做什么", intent: "chat" },
]

describe("意图分流 + 检索", () => {
  for (const c of CASES) {
    test(`${c.q}`, () => {
      const r = answerQuestion(c.q)
      const allowed = Array.isArray(c.intent) ? c.intent : [c.intent]
      assert.ok(allowed.includes(r.intent), `意图应为 ${allowed.join("/")}，实际 ${r.intent}`)
      assert.ok(r.answer.length > 20, "回答不能是空壳")

      if (c.anyOf) {
        const got = r.cards.map((s) => s.card.id)
        const hit = c.anyOf.some((id) => got.includes(id))
        assert.ok(hit, `候选应含 ${c.anyOf.join("/")} 之一，实际前三条：${got.join(", ") || "无"}`)
      }

      // 打招呼/超域不该带出处卡片
      if (r.intent === "chat" || r.intent === "out_of_domain") {
        assert.equal(r.cards.length, 0, "打招呼/超域不应召回卡片")
      }
    })
  }
})

describe("强匹配判定", () => {
  test("明确术语问题应强匹配（不再消耗模型额度）", () => {
    for (const q of ["PCI 是什么", "压实度怎么检测", "RAP 再生为什么降碳", "微表处适合修什么", "养护工程碳排怎么算"]) {
      assert.equal(answerQuestion(q).strong, true, `${q} 应强匹配`)
    }
  })

  test("超域问题强匹配且直接拒答", () => {
    const r = answerQuestion("今天天气怎么样")
    assert.equal(r.strong, true)
    assert.ok(r.answer.includes("超出我的范围"))
  })

  test("打招呼直接给能力介绍，不带卡片", () => {
    const r = answerQuestion("你好")
    assert.equal(r.intent, "chat")
    assert.equal(r.cards.length, 0)
    assert.ok(r.answer.includes("路面养护助手"))
  })

  test("强匹配的回答必须带出处", () => {
    const r = answerQuestion("灌缝能治龟裂吗")
    assert.ok(r.strong)
    assert.ok(/知识库[：:]/.test(r.answer), "强匹配回答必须附出处行")
  })

  test("弱匹配要反问而不是硬答", () => {
    for (const q of ["这段路怎么办", "路面有点问题", "路不太好走"]) {
      const r = answerQuestion(q)
      assert.equal(r.strong, false, `${q} 信息不足，不该强匹配`)
      assert.ok(r.needMoreInfo.length > 0, `${q} 弱匹配应给出需要补充的信息`)
    }
  })
})

describe("检索器不变量", () => {
  test("空查询不崩、不返回结果", () => {
    assert.deepEqual(searchKnowledge("", 5), [])
    assert.deepEqual(searchKnowledge("   ", 5), [])
  })

  test("结果按分数降序", () => {
    const r = searchKnowledge("路面坑槽怎么修补", 5)
    for (let i = 1; i < r.length; i++) {
      assert.ok(r[i - 1].score >= r[i].score, "必须降序")
    }
  })

  test("limit 生效", () => {
    assert.ok(searchKnowledge("裂缝", 2).length <= 2)
  })

  test("纯符号不崩", () => {
    for (const q of ["？？？", "。。。", "!!!", "a", "的", "😀"]) {
      assert.doesNotThrow(() => answerQuestion(q))
    }
  })

  test("超长输入不崩", () => {
    assert.doesNotThrow(() => answerQuestion("路面".repeat(2000)))
  })
})

describe("知识库结构", () => {
  test("规模与出处覆盖率", () => {
    assert.ok(KB_STATS.total >= 600, `条目数 ${KB_STATS.total} 偏少`)
    const ratio = KB_STATS.withRefs / KB_STATS.total
    assert.ok(ratio >= 0.9, `带出处比例 ${(ratio * 100).toFixed(1)}% 低于 90%`)
  })

  test("9 组稳定分类都有条目", () => {
    for (const g of ["病害识别", "养护工艺", "材料", "检测评定", "碳核算", "法规安全", "常见误区", "平台操作", "粤语口语"]) {
      assert.ok((KB_STATS.groups[g] ?? 0) > 0, `分类「${g}」为空`)
    }
    assert.equal(KB_STATS.groups["其他"] ?? 0, 0, "存在未登记归组的 domain，请补 domains.ts")
  })
})
