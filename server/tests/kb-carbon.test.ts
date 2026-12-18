/**
 * 碳核算通道回归。
 *
 * 这条通道的定位是「用算的代替用猜的」，所以测试重点不在措辞，在三件事：
 *   1. **确定性**：同一问题问两次必须给同一个数（含蒙特卡洛区间）——
 *      否则「输出稳定」这条就破了，而且没法做回归；
 *   2. **不抢答**：carbon 意图的正则只认「碳」字，太宽。通道的触发条件必须
 *      是「有量化/比选诉求 + 能定位对象」双命中，只满足一个就不该接管；
 *   3. **账要平**：三段相加等于总量，强度 = 总量 ÷ 长度 ÷ 寿命，不能有一项对不上。
 */

import { test, describe } from "node:test"
import assert from "node:assert/strict"
import { calcCarbon, detectSchemes, parseLength } from "../src/kb/carbon.js"
import {
  CARBON_SCHEMES,
  SCHEME_MAP,
  CARBON_FACTORS,
  CARBON_REF_CODES,
  MODEL_DECLARATIONS,
  PROXY_FACTORS,
  computeScheme,
  paretoOf,
  monteCarlo,
} from "../src/kb/data/carbon.js"
import { STANDARDS } from "../src/kb/data/standards.js"

describe("确定性", () => {
  test("同一问题两次结果完全一致（含区间）", () => {
    const a = calcCarbon("横向裂缝处治哪个方案更低碳")
    const b = calcCarbon("横向裂缝处治哪个方案更低碳")
    assert.ok(a && b)
    assert.equal(JSON.stringify(a), JSON.stringify(b))
  })

  test("蒙特卡洛固定种子可复现", () => {
    const s = SCHEME_MAP["B"]
    const x = monteCarlo(s, 1, 500)
    const y = monteCarlo(s, 1, 500)
    assert.deepEqual(x, y)
  })

  test("不同方案用不同种子，区间不会完全重合", () => {
    const a = monteCarlo(SCHEME_MAP["A"], 1, 300)
    const b = monteCarlo(SCHEME_MAP["B"], 1, 300)
    assert.notEqual(a.p50, b.p50)
  })

  test("区间满足 P5 < P50 < P95", () => {
    const band = monteCarlo(SCHEME_MAP["C"], 1, 400)
    assert.ok(band.p5 < band.p50, `P5 ${band.p5} 应小于 P50 ${band.p50}`)
    assert.ok(band.p50 < band.p95, `P50 ${band.p50} 应小于 P95 ${band.p95}`)
  })
})

describe("方案识别", () => {
  test("「不开槽灌缝」只给 A，不能被「开槽」二字带成 B", () => {
    const keys = detectSchemes("不开槽灌缝一延米排多少碳").map((s) => s.key)
    assert.deepEqual(keys, ["A"])
  })

  test("「开槽灌缝」给 B", () => {
    const keys = detectSchemes("开槽灌缝100米碳排放").map((s) => s.key)
    assert.deepEqual(keys, ["B"])
  })

  test("泛称「灌缝」不指定缝宽 → A 与 B 一起给（缝宽正是选 A 还是 B 的判据）", () => {
    const keys = detectSchemes("灌缝一延米排多少碳").map((s) => s.key)
    assert.deepEqual(keys, ["A", "B"])
  })

  test("只提裂缝没提工艺 → 给灌缝两类", () => {
    const keys = detectSchemes("横向裂缝一延米多少碳").map((s) => s.key)
    assert.deepEqual(keys, ["A", "B"])
  })

  test("坑槽 → 挖补 + 冷补应急", () => {
    const keys = detectSchemes("坑槽处理一平米多少碳").map((s) => s.key)
    assert.deepEqual(keys, ["C", "D"])
  })

  test("「冷补和挖补比一下」两个都要", () => {
    const keys = detectSchemes("冷补和挖补比一下碳排").map((s) => s.key)
    assert.deepEqual(keys.sort(), ["C", "D"])
  })
})

describe("长度解析", () => {
  test("米", () => assert.equal(parseLength("灌缝 50 米多少碳"), 50))
  test("延米", () => assert.equal(parseLength("灌缝 12 延米多少碳"), 12))
  test("公里换算成米", () => assert.equal(parseLength("灌缝 2 公里多少碳"), 2000))
  test("km 换算成米", () => assert.equal(parseLength("灌缝 1.5 km 多少碳"), 1500))
  test("没给长度返回 undefined", () => assert.equal(parseLength("灌缝多少碳"), undefined))
  test("多个长度取最大（「3 米宽」不是缝宽就是长度，取大值更保守）", () => {
    assert.equal(parseLength("宽 3 米，长 100 米的裂缝多少碳"), 100)
  })
})

describe("账要平", () => {
  test("三段相加等于总量", () => {
    for (const s of CARBON_SCHEMES) {
      const r = computeScheme(s, 1)
      const sum = r.mat + r.tra + r.mac
      assert.ok(Math.abs(sum - r.total) < 1e-9, `${s.key} 三段和 ${sum} ≠ 总量 ${r.total}`)
    }
  })

  test("碳强度 = 总量 ÷ 长度 ÷ 寿命", () => {
    for (const s of CARBON_SCHEMES) {
      const r = computeScheme(s, 10)
      const expect = r.total / 10 / s.life
      assert.ok(Math.abs(r.intensity - expect) < 1e-9, `${s.key} 强度不符`)
    }
  })

  test("总量随长度线性缩放，强度与长度无关", () => {
    const one = computeScheme(SCHEME_MAP["B"], 1)
    const hundred = computeScheme(SCHEME_MAP["B"], 100)
    assert.ok(Math.abs(hundred.total - one.total * 100) < 1e-6)
    assert.ok(Math.abs(hundred.intensity - one.intensity) < 1e-9)
  })

  test("kg 用量要除以 1000（漏了会偏大 1000 倍）", () => {
    const r = computeScheme(SCHEME_MAP["B"], 1) // 1 kg 灌缝胶
    const f = CARBON_FACTORS.find((x) => x.id === "MAT-SEAL-001")!
    assert.ok(Math.abs(r.mat - f.value / 1000) < 1e-9, `材料段 ${r.mat} 应为 ${f.value / 1000}`)
  })

  test("与工作台算出的基准值一致（防止日后悄悄改数）", () => {
    // 工作台 v1.0 对方案 A（0.4 kg 灌缝胶 / 2.5 年）的核算结果
    const a = computeScheme(SCHEME_MAP["A"], 1)
    assert.ok(Math.abs(a.total - 0.1628) < 0.001, `A 合计 ${a.total} 偏离基准 0.1628`)
    assert.ok(Math.abs(a.intensity - 0.0651) < 0.001, `A 强度 ${a.intensity} 偏离基准 0.0651`)
  })
})

describe("帕累托", () => {
  test("A 与 B 都在前沿：A 碳低造价低但寿命短，B 反之，互不支配", () => {
    const results = [computeScheme(SCHEME_MAP["A"], 1), computeScheme(SCHEME_MAP["B"], 1)]
    const p = paretoOf(results)
    assert.equal(p.every((x) => !x.dominated), true, `实际：${JSON.stringify(p)}`)
  })

  test("三项全面更差的方案被支配", () => {
    const base = computeScheme(SCHEME_MAP["B"], 1)
    // 构造一个碳更高、年均造价更高、寿命更短的方案
    const worse = { ...base, key: "X", intensity: base.intensity * 2, annualCost: base.annualCost * 2, life: base.life - 1 }
    const p = paretoOf([base, worse])
    assert.equal(p.find((x) => x.key === "X")?.dominated, true)
    assert.equal(p.find((x) => x.key === "B")?.dominated, false)
  })
})

describe("不抢答（这是最容易出事的地方）", () => {
  // carbon 意图正则 `/(碳|减排|...)/` 几乎命中所有带碳字的问句，
  // 通道自己必须能挡住「只是在聊碳、不是要算碳」的问题。
  const NOT_MINE = [
    "碳排放因子是什么",
    "碳核算的边界怎么划",
    "碳排放怎么核算",
    "为什么预防性养护更低碳",
    "RAP 再生为什么能降碳",
    "温拌沥青为什么能减碳",
    "碳数字怎么做到可溯源",
    "这个碳数字能不能用于碳交易",
  ]
  for (const q of NOT_MINE) {
    test(`不接管：${q}`, () => {
      assert.equal(calcCarbon(q), undefined)
    })
  }

  test("「缝比较宽要不要开槽」不能被「比较」二字带成比选", () => {
    // 实测踩到过：中文里「比较宽」是程度副词。这条原本答 PRC-002（缝宽要不要开槽），
    // 被误判成比选诉求后整条回答变成碳计算，金标集首选命中从 100% 掉到 99.6%。
    assert.equal(calcCarbon("缝比较宽要不要开槽"), undefined)
  })

  test("「比较严重」「比较多」这类程度副词同样不接管", () => {
    assert.equal(calcCarbon("这个病害比较严重，碳排放多不多"), undefined)
  })

  test("只有病害没有数字诉求也不接管", () => {
    assert.equal(calcCarbon("横向裂缝"), undefined)
  })
})

describe("回答内容", () => {
  const r = calcCarbon("开槽灌缝一延米排多少碳")!

  test("能接管", () => assert.ok(r))
  test("三句模型声明必须都在", () => {
    const text = r.steps.join("\n")
    for (const d of MODEL_DECLARATIONS) {
      assert.ok(text.includes(d), `缺少声明：${d}`)
    }
  })

  test("必须声明因子未核对原文", () => {
    const text = r.steps.join("\n")
    assert.ok(/未逐条核对标准原文/.test(text), `实际：${text.slice(-300)}`)
  })

  test("代理因子必须被点名说明", () => {
    const text = r.steps.join("\n")
    for (const f of PROXY_FACTORS) {
      assert.ok(text.includes(f.name), `代理因子 ${f.name} 未在回答里声明`)
    }
  })

  test("必须给出适用判据，不能只给数", () => {
    assert.ok(/适用判据/.test(r.steps.join("\n")))
  })

  test("多方案比选要写明帕累托结论", () => {
    const m = calcCarbon("横向裂缝处治哪个方案更低碳")!
    const text = m.steps.join("\n")
    assert.ok(/帕累托前沿/.test(text), `实际：${text}`)
  })

  test("没给长度时明确说明按 1 延米计", () => {
    assert.equal(r.lengthGiven, false)
    assert.ok(/1 延米/.test(r.steps[0]))
  })
})

describe("因子库纪律", () => {
  test("引用到的标准全部在白名单登记（防编造标准号）", () => {
    const codes = new Set(STANDARDS.map((s) => s.code))
    for (const c of CARBON_REF_CODES) {
      assert.ok(codes.has(c), `标准 ${c} 未在 data/standards.ts 登记`)
    }
  })

  test("每个因子都有来源、边界、版本、不确定度四项（缺一项就没法复核）", () => {
    for (const f of CARBON_FACTORS) {
      assert.ok(f.source && f.source.length > 3, `${f.id} 缺来源`)
      assert.ok(f.boundary && f.boundary.length > 1, `${f.id} 缺边界`)
      assert.ok(f.version, `${f.id} 缺版本`)
      assert.ok(f.unc > 0 && f.unc < 1, `${f.id} 不确定度异常：${f.unc}`)
      assert.ok(f.alloc, `${f.id} 缺分配方法字段`)
    }
  })

  test("verified: true 只允许出现在有标准表逐条核对的因子上", () => {
    // 2026-12-14 起，运输四档已与 GB/T 51366-2019 附录E 表E.0.1 逐条对上
    // （0.286 / 0.179 / 0.129 / 0.078，两个独立来源复现同一张表），故允许标 true。
    // 其余因子若被标 true，必须同时在这里登记依据——否则就是「自称核过了」。
    const ALLOWED_VERIFIED = ["TRA-2T-001", "TRA-8T-001", "TRA-18T-001", "TRA-30T-001"]
    const wrong = CARBON_FACTORS.filter((f) => f.verified && !ALLOWED_VERIFIED.includes(f.id))
    assert.equal(wrong.length, 0, `以下因子被标成已核实，但没有原文核对记录：${wrong.map((f) => f.id).join(",")}`)
    for (const id of ALLOWED_VERIFIED) {
      const f = CARBON_FACTORS.find((x) => x.id === id)
      assert.ok(f?.verified, `${id} 已核对过附录E，应标 verified: true`)
    }
  })

  test("方案引用的因子都必须存在", () => {
    const ids = new Set(CARBON_FACTORS.map((f) => f.id))
    for (const s of CARBON_SCHEMES) {
      for (const m of s.materials) assert.ok(ids.has(m.fid), `${s.key} 引用了不存在的因子 ${m.fid}`)
      for (const t of s.trans) assert.ok(ids.has(t.fid), `${s.key} 引用了不存在的因子 ${t.fid}`)
      for (const x of s.shift) assert.ok(ids.has(x.fid), `${s.key} 引用了不存在的因子 ${x.fid}`)
    }
  })

  test("再生料因子必须声明 Cut-off 分配", () => {
    const rap = CARBON_FACTORS.find((f) => f.id === "MAT-RAP-001")!
    assert.equal(rap.alloc, "Cut-off")
  })
})
