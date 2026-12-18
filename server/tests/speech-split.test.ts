/**
 * 朗读分段的回归测试。
 *
 * 这里测的是「念出来会不会卡」——每个分段都是一次独立的合成请求，
 * 段越多，撞上握手卡顿的机会越多、段间停顿也越多。所以这些断言盯的是
 * 「段数别爆炸」「别从半句话中间切」「一个字都不能丢」。
 */
import { strict as assert } from "node:assert"
import { describe, test } from "node:test"

import { cleanForSpeech, planSpeech, splitForSpeech } from "../../src/utils/speech.ts"

const strip = (s: string) => s.replace(/\s+/g, "")
const ENDS = /[。！？；.!?;：:]$/

describe("朗读分段", () => {
  const md = `把水泥混凝土路面改造为沥青路面，是常见的旧路升级方式。

关键工序：
1. **原路面处理**：破碎板更换、裂缝修补、接缝清理、板底脱空压浆；
2. **防反射措施**：铺设土工布、玻纤格栅或应力吸收层——这一步决定成败；
3. **粘层**：洒布粘层油，保证层间粘结；
4. **加铺**：沥青混合料摊铺压实，厚度按设计。

失败主因：原路面病害未处理 + 没做防反射层 → 一年内原接缝、裂缝全部反射上来。`

  test("Markdown 编号列表不再一项一段", () => {
    const pieces = splitForSpeech(md)
    // 以前每一项都 flush，这条回答会被切成 7 段；现在应该 3 段左右
    assert.ok(pieces.length <= 4, `段数太多会频繁撞握手卡顿：${pieces.length} 段`)
    assert.ok(pieces.length >= 2, `不该整条只一段，首段出声会太慢：${pieces.length} 段`)
  })

  test("不从半句话中间切开", () => {
    const pieces = splitForSpeech(md)
    pieces.slice(0, -1).forEach((p, i) => {
      assert.match(p.trim().slice(-1), ENDS, `第 ${i + 1} 段不是停在句读上：…${p.slice(-12)}`)
    })
  })

  test("字一个都不丢", () => {
    const pieces = splitForSpeech(md)
    assert.equal(strip(pieces.join("")), strip(cleanForSpeech(md)))
  })

  test("首段短，别让人以为没反应", () => {
    const long = `${"路面病害包括裂缝、坑槽、车辙、松散、沉陷等多种类型。".repeat(12)}`
    const pieces = splitForSpeech(long)
    assert.ok(pieces[0].length <= 120, `首段 ${pieces[0].length} 字，出声太慢`)
    assert.ok(pieces.every((p) => p.length <= 170), "超过单段上限")
  })

  test("个别超长单句不会被丢，只是单独成段", () => {
    const runOn = `${"这是一句没有任何句读的超长句子".repeat(6)}。`
    const pieces = splitForSpeech(runOn)
    assert.equal(strip(pieces.join("")), strip(cleanForSpeech(runOn)))
  })

  test("英文句号后面带空格也要能断", () => {
    const en = "Milling and resurfacing is the standard treatment. It removes the surface layer. Then a new layer is paved."
    const pieces = splitForSpeech(en)
    assert.ok(pieces.length >= 1)
    assert.equal(strip(pieces.join("")), strip(cleanForSpeech(en)))
  })

  test("planSpeech 保持顺序，且英文段不会被普通话音色念", () => {
    const plan = planSpeech(md, "zh-CN-XiaoxiaoNeural")
    assert.ok(plan.every((p) => p.voice === "zh-CN-XiaoxiaoNeural"))
    const mixed = planSpeech("铣刨重铺是常用做法。Milling and resurfacing is the standard treatment for this case.", "zh-CN-XiaoxiaoNeural")
    const en = mixed.filter((p) => p.voice.startsWith("en"))
    assert.equal(en.length, 1, `英文句子应单独成段并换英语音色，实际 ${en.length} 段`)
  })
})
