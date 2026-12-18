/**
 * 知识库冒烟脚本：改完知识库跑一遍，肉眼确认召回与分流没坏。
 * 用法：cd server && npx tsx scripts/kb-smoke.ts
 */
import { answerQuestion, KB_STATS } from "../src/kb/index.js"

const cases: { q: string; expectIntent?: string; expectCard?: string }[] = [
  { q: "路面裂成网状还往下陷", expectIntent: "distress" },
  { q: "龟裂怎么修", expectIntent: "process", expectCard: "PRC-017" },
  { q: "3公里7米宽4cm的沥青路面要多少吨料", expectIntent: "quantity" },
  { q: "灌缝能治龟裂吗", expectCard: "MIS-001" },
  { q: "路上有个窿，严重咩？" },
  { q: "归裂怎么处理" },
  { q: "今天天气怎么样", expectIntent: "out_of_domain" },
  { q: "PCI 是什么", expectCard: "ASM-001" },
  { q: "养护工程碳排怎么算", expectCard: "CAR-001" },
  { q: "井盖响怎么办", expectCard: "DMG-034" },
  { q: "你好", expectIntent: "chat" },
  { q: "水氹去唔到水", expectCard: "YUE-003" },
  { q: "修补的时候不切边行不行", expectCard: "MIS-003" },
  { q: "压实度怎么检测", expectCard: "ASM-012" },
  { q: "RAP 再生为什么降碳", expectCard: "CAR-008" },
]

console.log("=== 知识库统计 ===")
console.log(
  `总条目 ${KB_STATS.total} | 新卡 ${KB_STATS.fresh} | 旧库 ${KB_STATS.legacy} | 有出处 ${KB_STATS.withRefs} | 去重丢弃 ${KB_STATS.droppedDuplicates}`,
)
console.log("领域分布", JSON.stringify(KB_STATS.domains, null, 0))

let pass = 0
for (const c of cases) {
  const r = answerQuestion(c.q)
  const top = r.cards[0]?.card.id ?? "-"
  const intentOk = !c.expectIntent || r.intent === c.expectIntent
  const cardOk = !c.expectCard || top === c.expectCard
  if (intentOk && cardOk) pass++
  console.log(`\n${intentOk && cardOk ? "✅" : "❌"} ${c.q}`)
  console.log(`   intent=${r.intent} strong=${r.strong} domain=${r.domain} top=${top} score=${r.cards[0]?.score ?? "-"}`)
  console.log(`   ${r.answer.replace(/\n/g, " ").slice(0, 130)}`)
}
console.log(`\n=== ${pass}/${cases.length} 通过 ===`)
