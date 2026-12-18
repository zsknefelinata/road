/**
 * 排放因子审计（防「编数据」复发）。
 *
 * 背景：2026-12-14 校核发现 EF-001 的来源写着「IPCC 2024 默认值」——
 * IPCC 并没有 2024 版沥青混合料默认因子，那是凭空安的权威外衣；
 * 数值 214 kgCO2e/t 又比自己按材料拆解算出的 38.07 高 5.6 倍。
 * 这类错误靠人眼看不出来，只能靠规则卡：
 *
 *   1. 每条因子必须有可回查的出处（标准号 + 附录/表，或具名文献）；
 *   2. 写明取值等级：standard（书上写着）还是 derived（公式算的）；
 *   3. 同一物质在两张表里不能出现差 1.5 倍以上的两个值；
 *   4. 关键值锁定，改动必须同步改测试（防止悄悄回退到旧错值）；
 *   5. 跨表能对齐的必须对齐（柴油密度换算、混合料派生值）。
 */

import { test, describe } from "node:test"
import assert from "node:assert/strict"
import { FACTORS } from "../src/kb/data/factors.js"
import { CARBON_FACTORS, CARBON_FACTOR_MAP } from "../src/kb/data/carbon.js"

/** 可回查的出处：标准号、具名文献、或明确标注派生 */
const TRACEABLE =
  /GB\/T\s*\d|GB\s*\d|JTG|JT\/T|T\/CHTS|《|派生|proxy|代理|待核/

describe("因子出处可回查", () => {
  test("报告路径 5 条因子都有可回查出处", () => {
    for (const f of FACTORS) {
      assert.match(f.source, TRACEABLE, `${f.id} ${f.name} 出处无法回查：${f.source}`)
    }
  })

  test("禁止不可核的「默认值」类出处", () => {
    for (const f of FACTORS) {
      assert.ok(
        !/IPCC\s*20\d\d\s*默认值/.test(f.source),
        `${f.id} 写法不可核（IPCC 无按年发布的默认因子表）：${f.source}`,
      )
    }
  })

  test("碳核算 18 条因子都有出处", () => {
    for (const f of CARBON_FACTORS) {
      assert.match(f.source, TRACEABLE, `${f.id} 出处无法回查：${f.source}`)
      assert.ok(f.unit.length > 0, `${f.id} 缺单位`)
      assert.ok(f.value > 0, `${f.id} 数值非正`)
      assert.ok(f.boundary.length > 0, `${f.id} 缺核算边界`)
    }
  })

  test("标准级因子必须带标准号或官方公告", () => {
    for (const f of FACTORS) {
      if (f.evidence === "standard") {
        assert.match(
          f.source,
          /GB\/T\s*\d|GB\s*\d|生态环境部|国家统计局|公告/,
          `${f.id} 标为 standard 却无标准号/公告号`,
        )
      }
    }
  })
})

describe("关键值锁定（改值必须同步改这里）", () => {
  const expect: Record<string, { value: number; evidence: string }> = {
    // 沥青混合料：派生。旧值 0.214 无可回查来源，且比自己拆解算的高 5.6 倍
    "EF-001": { value: 0.03807, evidence: "derived" },
    // 普通硅酸盐水泥：GB/T 51366-2019 附录D 表D.0.1，735 kgCO2e/t。旧值 0.831 偏高 13%
    "EF-002": { value: 0.735, evidence: "standard" },
    // 柴油：GB/T 51366-2019 附录A，43.33 GJ/t × 20.2 tC/TJ × 98% × 44/12。旧值 3.186 无出处
    "EF-003": { value: 3.1451, evidence: "derived" },
    // 公路货运：GB/T 51366-2019 附录E 表E.0.1，中型柴油货车 8t。旧值 0.102 是另一套口径
    "EF-004": { value: 0.179, evidence: "standard" },
    // 电网电力：生态环境部 2023 年全国电力平均 0.5306 kgCO2/kWh。旧值 0.5568 实为 2021 年值
    "EF-005": { value: 0.5306, evidence: "standard" },
  }

  for (const [id, want] of Object.entries(expect)) {
    test(`${id} = ${want.value}`, () => {
      const f = FACTORS.find((x) => x.id === id)
      assert.ok(f, `${id} 不存在`)
      assert.equal(f.value, want.value)
      assert.equal(f.evidence, want.evidence)
    })
  }

  test("因子库版本已升级", () => {
    // 值改了版本不升，报告里的「依据 2024.2」就会指向一份已经不存在的数据
    const versions = new Set(FACTORS.map((f) => f.version))
    assert.ok(!versions.has("2024.2"), `仍有因子停留在 2024.2：${[...versions]}`)
  })
})

describe("跨表一致性（同一物质不能两个数）", () => {
  test("沥青混合料：EF-001 与 MAT-MIX-001 必须同口径", () => {
    const ef = FACTORS.find((f) => f.id === "EF-001")!
    const mix = CARBON_FACTOR_MAP["MAT-MIX-001"]
    // EF 单位是 t CO2e/t，carbon 是 kgCO2e/t
    const efKg = ef.value * 1000
    const ratio = efKg / mix.value
    assert.ok(
      ratio > 0.9 && ratio < 1.1,
      `两表沥青混合料相差 ${ratio.toFixed(2)} 倍（EF ${efKg} vs ${mix.value}），这正是 2026-12 前的老问题`,
    )
  })

  test("柴油：EF-003 与 ENE-DSL-001×密度 必须对上", () => {
    const ef = FACTORS.find((f) => f.id === "EF-003")!
    const litre = CARBON_FACTOR_MAP["ENE-DSL-001"]
    const perKg = litre.value / 0.84 // kgCO2e/L ÷ kg/L = kgCO2e/kg
    const diff = Math.abs(perKg - ef.value) / ef.value
    assert.ok(
      diff < 0.02,
      `柴油每公斤 ${perKg.toFixed(3)} 与 EF-003 ${ef.value} 差 ${(diff * 100).toFixed(1)}%，密度或数值没对齐`,
    )
  })

  test("水泥：carbon 表若出现水泥，必须与 EF-002 一致", () => {
    const cement = Object.values(CARBON_FACTOR_MAP).filter((f) => f.name.includes("水泥"))
    for (const c of cement) {
      const kg = c.unit.includes("/t") ? c.value : c.value * 1000
      assert.ok(
        Math.abs(kg - 735) / 735 < 0.05,
        `${c.id} 水泥 ${kg} kgCO2e/t 与 GB/T 51366 附录D 的 735 不一致`,
      )
    }
  })
})

describe("运输因子与 GB/T 51366 附录E 表E.0.1 对齐", () => {
  const table: Record<string, number> = {
    "TRA-2T-001": 0.286,
    "TRA-8T-001": 0.179,
    "TRA-18T-001": 0.129,
    "TRA-30T-001": 0.078,
  }
  for (const [id, value] of Object.entries(table)) {
    test(`${id} = ${value}`, () => {
      const f = CARBON_FACTOR_MAP[id]
      assert.ok(f, `${id} 不存在`)
      assert.equal(f.value, value)
      assert.equal(f.verified, true, `${id} 已与标准表核对过，应标 verified: true`)
    })
  }

  test("运输因子单位统一为 kgCO₂e/(t·km)", () => {
    for (const id of Object.keys(table)) {
      assert.equal(CARBON_FACTOR_MAP[id].unit, "kgCO₂e/(t·km)")
    }
  })
})
