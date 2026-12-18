/**
 * 矩阵化生命周期评价内核（Brightway 25 计算范式的轻量复现）
 *
 *   A[i][j]  生产 1 单位过程 j 需消耗过程 i 的量        （技术圈矩阵）
 *   B[k][j]  生产 1 单位过程 j 直接排放基本流 k 的量    （基本流矩阵）
 *   f        需求向量
 *   x = (I - A)^-1 · f                                  （Leontief 逆，即规模向量）
 *   g = B · x                                           （清单向量）
 *   score = w · g                                       （w 为 GWP100 特征化因子）
 *
 * 与完整 Brightway 的差别只在于不落 sqlite/datapackage、不依赖外部数据库，
 * 全程用定长数组持有稀疏结构，因此可在浏览器里做上千次蒙特卡洛重算。
 * 数值等价性见 roadlca/core/parity_brightway.py：8 个方案逐一对拍，最大相对误差 1.65e-16。
 */

import {
  BIOSPHERE,
  DISTRESSES,
  PROCESSES,
  ROAD_MODEL,
  STAGE_LABEL,
  type DistressDef,
  type OptionDef,
  type ProcessDef,
  type RoadModel,
  type Stage
} from './factors'

export interface LcaResult {
  total: number
  byStage: Partial<Record<Stage, number>>
  byFlow: Record<string, number>
  cost: number
  scale: Float64Array
}

export interface EscalationTrace {
  note: string
  carbon: number
  cost: number
}

export interface OptionResult {
  distress: string
  distressName: string
  optionId: string
  optionName: string
  unit: string
  lifeYears: number
  carbonPerUnit: number
  costPerUnit: number
  carbonIntensity: number
  costIntensity: number
  byStage: Record<string, number>
  byFlow: Record<string, number>
  note: string
  escalation?: EscalationTrace
}

export interface Interval {
  n: number
  mean: number
  sd: number
  p5: number
  p50: number
  p95: number
  cv: number
}

interface EmissionRecord {
  proc: number
  flow: number
  stage: Stage
  amount: number
  gsd: number
}

/** 高斯-约当消元求逆，带部分主元。矩阵规模 17×17，无需分块。 */
function invert(m: number[][]): number[][] {
  const n = m.length
  const a = m.map((row, i) => {
    const r = row.slice()
    for (let j = 0; j < n; j += 1) r.push(i === j ? 1 : 0)
    return r
  })
  for (let col = 0; col < n; col += 1) {
    let pivot = col
    for (let r = col + 1; r < n; r += 1) {
      if (Math.abs(a[r][col]) > Math.abs(a[pivot][col])) pivot = r
    }
    if (Math.abs(a[pivot][col]) < 1e-14) throw new Error('技术圈矩阵奇异：存在无输入的循环依赖')
    if (pivot !== col) {
      const tmp = a[pivot]
      a[pivot] = a[col]
      a[col] = tmp
    }
    const p = a[col][col]
    for (let j = 0; j < 2 * n; j += 1) a[col][j] /= p
    for (let r = 0; r < n; r += 1) {
      if (r === col) continue
      const factor = a[r][col]
      if (factor === 0) continue
      for (let j = 0; j < 2 * n; j += 1) a[r][j] -= factor * a[col][j]
    }
  }
  return a.map((row) => row.slice(n))
}

function matVec(m: number[][], v: Float64Array): Float64Array {
  const n = v.length
  const out = new Float64Array(n)
  for (let i = 0; i < n; i += 1) {
    const row = m[i]
    let s = 0
    for (let j = 0; j < n; j += 1) s += row[j] * v[j]
    out[i] = s
  }
  return out
}

/** mulberry32：确定性伪随机，保证同一 seed 结果可复现 */
function makeRng(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Box-Muller，返回标准正态 */
function normalPair(rng: () => number): [number, number] {
  const u1 = Math.max(rng(), 1e-12)
  const u2 = rng()
  const r = Math.sqrt(-2 * Math.log(u1))
  return [r * Math.cos(2 * Math.PI * u2), r * Math.sin(2 * Math.PI * u2)]
}

function quantile(sorted: Float64Array, q: number): number {
  if (sorted.length === 0) return 0
  const pos = (sorted.length - 1) * q
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  if (lo === hi) return sorted[lo]
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo)
}

export class RoadLCA {
  readonly codes: string[]
  readonly procNames: string[]
  readonly flows: string[]
  readonly gwp: Float64Array
  readonly costVec: Float64Array
  readonly distresses: Record<string, DistressDef>
  readonly road: RoadModel

  private readonly pos: Record<string, number>
  private readonly flowPos: Record<string, number>
  private readonly ninv: number[][]
  private readonly emissions: EmissionRecord[]

  constructor(
    processes: Record<string, ProcessDef> = PROCESSES,
    road: RoadModel = ROAD_MODEL,
    distresses: Record<string, DistressDef> = DISTRESSES
  ) {
    this.codes = Object.keys(processes).sort()
    this.procNames = this.codes.map((c) => processes[c].name)
    this.flows = Object.keys(BIOSPHERE)
    this.pos = {}
    this.flowPos = {}
    this.codes.forEach((c, i) => { this.pos[c] = i })
    this.flows.forEach((f, i) => { this.flowPos[f] = i })

    const n = this.codes.length
    const A: number[][] = Array.from({ length: n }, () => new Array(n).fill(0))
    this.costVec = new Float64Array(n)
    this.emissions = []

    for (const code of this.codes) {
      const j = this.pos[code]
      const p = processes[code]
      for (const [inp, amt] of Object.entries(p.inputs || {})) {
        if (!(inp in this.pos)) throw new Error(`过程 ${code} 引用了不存在的过程 ${inp}`)
        A[this.pos[inp]][j] += amt
      }
      for (const e of p.emissions || []) {
        this.emissions.push({
          proc: j,
          flow: this.flowPos[e.flow],
          stage: e.stage || 'material',
          amount: e.amount,
          gsd: e.uncertainty?.dist === 'lognormal' ? e.uncertainty.gsd : 1
        })
      }
      this.costVec[j] = p.cost || 0
    }

    const M = A.map((row, i) => row.map((v, j) => (i === j ? 1 - v : -v)))
    this.ninv = invert(M)
    this.gwp = Float64Array.from(this.flows.map((f) => BIOSPHERE[f].gwp100))
    this.distresses = distresses
    this.road = road
  }

  demandVector(demand: Record<string, number>): Float64Array {
    const f = new Float64Array(this.codes.length)
    for (const [code, qty] of Object.entries(demand || {})) {
      if (!(code in this.pos)) throw new Error(`需求引用了不存在的过程 ${code}`)
      f[this.pos[code]] += qty
    }
    return f
  }

  evaluate(demand: Record<string, number>, extraCost = 0): LcaResult {
    const f = this.demandVector(demand)
    const x = matVec(this.ninv, f)
    const byFlow = new Float64Array(this.flows.length)
    const byStage: Partial<Record<Stage, number>> = {}
    for (const e of this.emissions) {
      const q = e.amount * x[e.proc]
      byFlow[e.flow] += q
      byStage[e.stage] = (byStage[e.stage] || 0) + q * this.gwp[e.flow]
    }
    let total = 0
    for (let i = 0; i < byFlow.length; i += 1) total += byFlow[i] * this.gwp[i]
    let cost = extraCost
    for (let i = 0; i < x.length; i += 1) cost += this.costVec[i] * x[i]
    const flowMap: Record<string, number> = {}
    this.flows.forEach((fl, i) => { flowMap[fl] = byFlow[i] })
    return { total, byStage, byFlow: flowMap, cost, scale: x }
  }

  findOption(distress: string, optionId: string): OptionDef {
    const d = this.distresses[distress]
    if (!d) throw new Error(`未知病害 ${distress}`)
    const o = d.options.find((x) => x.id === optionId)
    if (!o) throw new Error(`未知工艺 ${optionId}`)
    return o
  }

  optionResult(distress: string, optionId: string, depth = 0): OptionResult {
    const d = this.distresses[distress]
    const opt = this.findOption(distress, optionId)
    const r = this.evaluate(opt.demand, opt.extra_cost)
    let carbon = r.total
    let cost = r.cost
    let escalation: EscalationTrace | undefined

    if (opt.escalation && depth < 2) {
      const esc = opt.escalation
      const sub = this.optionResult(esc.to, esc.option, depth + 1)
      const area = esc.area_per_unit
      const subCarbon = sub.carbonPerUnit * area
      const subCost = sub.costPerUnit * area
      carbon += subCarbon
      cost += subCost
      escalation = {
        note: `含失效后升级：每 ${d.unit} 转为 ${area} ${this.distresses[esc.to].unit} 的 ${sub.optionName}`,
        carbon: subCarbon,
        cost: subCost
      }
    }

    const stageOut: Record<string, number> = {}
    for (const [k, v] of Object.entries(r.byStage)) {
      stageOut[STAGE_LABEL[k as Stage] || k] = v as number
    }

    return {
      distress,
      distressName: d.name,
      optionId: opt.id,
      optionName: opt.name,
      unit: d.unit,
      lifeYears: opt.life_years,
      carbonPerUnit: carbon,
      costPerUnit: cost,
      carbonIntensity: carbon / opt.life_years,
      costIntensity: cost / opt.life_years,
      byStage: stageOut,
      byFlow: r.byFlow,
      note: opt.note,
      escalation
    }
  }

  allOptionResults(): OptionResult[] {
    const out: OptionResult[] = []
    for (const [dname, d] of Object.entries(this.distresses)) {
      for (const o of d.options) out.push(this.optionResult(dname, o.id))
    }
    return out
  }

  /**
   * 主贡献归属：把一次处治的碳排按「过程」拆开，用于回答"这个数字该找谁核对"。
   * 只统计各过程的直接排放（配比传递的贡献已体现在上游过程里），
   * 因此求和结果等于总排放，不会重复计入。
   */
  attribution(demand: Record<string, number>): { code: string; name: string; kg: number; share: number }[] {
    const f = this.demandVector(demand)
    const x = matVec(this.ninv, f)
    const perProc = new Float64Array(this.codes.length)
    for (const e of this.emissions) perProc[e.proc] += e.amount * this.gwp[e.flow] * x[e.proc]
    let total = 0
    for (let i = 0; i < perProc.length; i += 1) total += perProc[i]
    const rows = this.codes
      .map((code, i) => ({ code, name: this.procNames[i], kg: perProc[i], share: total ? perProc[i] / total : 0 }))
      .filter((r) => r.kg > 1e-12)
      .sort((a, b) => b.kg - a.kg)
    return rows
  }

  /**
   * 联合抽样：排放因子按对数正态（GSD），工程量按正态（CV）。
   * 配比（A 矩阵）视为确定量——配合比由设计锁定，其变异远小于因子的跨研究离散度。
   */
  monteCarlo(demand: Record<string, number>, n = 4000, seed = 20261210, qtyCv = 0.08): Float64Array {
    const f0 = this.demandVector(demand)
    const nz: number[] = []
    for (let i = 0; i < f0.length; i += 1) if (f0[i] !== 0) nz.push(i)
    const rng = makeRng(seed)
    resetGauss()
    const draws = new Float64Array(n)
    const f = new Float64Array(f0.length)
    const sigma = this.emissions.map((e) => (e.gsd === 1 ? 0 : Math.log(e.gsd)))
    const gw = this.emissions.map((e) => this.gwp[e.flow])
    const ne = this.emissions.length

    for (let s = 0; s < n; s += 1) {
      f.set(f0)
      if (qtyCv > 0) {
        for (const i of nz) f[i] *= 1 + qtyCv * gauss(rng)
      }
      const x = matVec(this.ninv, f)
      let total = 0
      for (let k = 0; k < ne; k += 1) {
        const e = this.emissions[k]
        const q = sigma[k] === 0 ? e.amount : e.amount * Math.exp(sigma[k] * gauss(rng))
        total += q * gw[k] * x[e.proc]
      }
      draws[s] = total
    }
    return draws
  }

  optionSamples(distress: string, optionId: string, n = 4000, seed = 20261210, depth = 0): Float64Array {
    const opt = this.findOption(distress, optionId)
    const draws = this.monteCarlo(opt.demand, n, seed)
    if (opt.escalation && depth < 2) {
      const sub = this.optionSamples(opt.escalation.to, opt.escalation.option, n, seed + 1, depth + 1)
      for (let i = 0; i < draws.length; i += 1) {
        draws[i] += sub[i] * opt.escalation.area_per_unit
      }
    }
    return draws
  }

  optionInterval(distress: string, optionId: string, n = 4000, seed = 20261210): Interval & { unit: string } {
    const opt = this.findOption(distress, optionId)
    const unit = this.distresses[distress].unit
    const draws = this.optionSamples(distress, optionId, n, seed)
    const ci = new Float64Array(draws.length)
    for (let i = 0; i < draws.length; i += 1) ci[i] = draws[i] / opt.life_years
    const sorted = ci.slice().sort()
    let sum = 0
    for (const v of ci) sum += v
    const mean = sum / ci.length
    let acc = 0
    for (const v of ci) acc += (v - mean) * (v - mean)
    const sd = Math.sqrt(acc / Math.max(ci.length - 1, 1))
    return {
      n: ci.length,
      mean,
      sd,
      p5: quantile(sorted, 0.05),
      p50: quantile(sorted, 0.5),
      p95: quantile(sorted, 0.95),
      cv: mean ? sd / mean : 0,
      unit: `kgCO2e/(${unit}·a)`
    }
  }
}

/** 高斯抽样器：Box-Muller 一次产出两个值，缓存第二个以减少取数次数 */
let cacheSecond: number | null = null

function resetGauss(): void {
  cacheSecond = null
}

function gauss(rng: () => number): number {
  if (cacheSecond !== null) {
    const v = cacheSecond
    cacheSecond = null
    return v
  }
  const [a, b] = normalPair(rng)
  cacheSecond = b
  return a
}

export function createRoadLCA(): RoadLCA {
  return new RoadLCA()
}
