/** 检索诊断：打印 top5 与命中原因，用于调别名/权重。用法：npx tsx scripts/kb-why.ts "问题" */
import { searchKnowledge } from "../src/kb/index.js"

const qs = process.argv.slice(2)
for (const q of qs) {
  console.log(`\n─── ${q}`)
  for (const h of searchKnowledge(q, 5)) {
    console.log(`  ${h.score.toString().padStart(6)} t${h.tier} ${h.card.id} [${h.card.domain}] ${h.card.title}  hits=${h.hits.join(",")}`)
  }
}
