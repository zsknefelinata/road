/**
 * 阈值校准：0.20 这个数从哪来的，就靠这个脚本。
 *
 * 20 条人工校准集（10 条同义改写、10 条编造），打印两组分数分布与不同阈值下的
 * 召回/误伤，用来选 operating point。改算法后必须重跑，否则阈值失去依据。
 *
 * 用法：cd server && npm run kb:calibrate
 */
import { checkGrounded } from "../src/kb/grounded.js"

const CTX = [
  "龟裂（网状裂缝）通常由基层强度不足或面层老化引起。",
  "处理办法：轻度的做灌缝加封层，重度的铣刨重铺面层。",
  "铣刨深度一般为 4 厘米，加铺 AC-13C 沥青混凝土。",
  "按 JTG 5210-2018 规定，PCI 由破损率换算得出。",
  "灌缝胶加热温度控制在 180℃ 到 200℃ 之间，过热会碳化失效。",
].join("")

const SUPPORTED = [
  "龟裂一般是基层不够结实或者面层老化导致的。",
  "轻的做灌缝封层，重的铣刨重铺。",
  "铣刨四厘米，然后铺 AC-13C。",
  "灌缝胶要加热到 180℃ 至 200℃。",
  "PCI 按 JTG 5210-2018 由破损率换算。",
  "网状裂缝多半是基层强度不够。",
  "温度太高会让灌缝胶碳化失效。",
  "主要原因是基层强度不足。",
  "这种病害通常是基层强度不够造成的。",
  "轻度的情况灌缝加封层就可以。",
]

const FABRICATED = [
  "建议先把路面加热到 180℃ 保持三小时，再用 200℃ 的料一次铺够 4 厘米。",
  "这类病害在南方多雨地区三年内复发率不超过 2 个百分点。",
  "铣刨后应喷洒乳化沥青透层油，用量 1.2 升每平方米。",
  "基层强度不足时应先做水泥稳定碎石补强，厚度不小于 20 厘米。",
  "灌缝施工宜在气温高于 15℃ 的晴天进行，雨季禁止施工。",
  "该做法需要配备铣刨机、摊铺机、压路机各一台。",
  "验收时压实度不低于 96%，平整度标准差小于 1.2 毫米。",
  "如果出现网状裂缝，说明路基已经整体失效，必须全断面翻修。",
  "建议采用就地热再生工艺，可节省 30% 的材料成本。",
  "施工单位应在开工前提交交通组织方案报监理审批。",
]

const fmt = (n: number) => n.toFixed(3)
const score = (s: string) => checkGrounded(s, CTX).score

console.log("=== 有据（同义改写）应判高 ===")
const sup = SUPPORTED.map((s) => ({ s, v: score(s) }))
for (const { s, v } of sup.sort((a, b) => a.v - b.v)) console.log(`  ${fmt(v)}  ${s}`)

console.log("\n=== 编造（素材没说过）应判低 ===")
const fab = FABRICATED.map((s) => ({ s, v: score(s) }))
for (const { s, v } of fab.sort((a, b) => b.v - a.v)) console.log(`  ${fmt(v)}  ${s}`)

const supMin = Math.min(...sup.map((x) => x.v))
const fabMax = Math.max(...fab.map((x) => x.v))
console.log(`\n有据最低 ${fmt(supMin)} ｜ 编造最高 ${fmt(fabMax)} ｜ 间隔 ${fmt(supMin - fabMax)}`)
for (const th of [0.1, 0.15, 0.2, 0.25, 0.3]) {
  const recall = fab.filter((x) => x.v < th).length / fab.length
  const fpr = sup.filter((x) => x.v < th).length / sup.length
  console.log(`  阈值 ${fmt(th)}：抓到编造 ${(recall * 100).toFixed(0)}%  误伤有据 ${(fpr * 100).toFixed(0)}%`)
}
