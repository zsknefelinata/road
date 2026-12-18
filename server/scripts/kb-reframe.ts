/**
 * 低置信度反问的可行性验证：把「猜」换成「问」。
 *
 * 背景：金标集 249 题里有 62 题（24.9%）走模型兜底——因为知识库没有强匹配。
 * OSWorld 2.0 的失败归因里明确写着：智能体「该问用户却猜」。
 * 这里不改生产链路，只量一件事：**如果这时候反问「你是不是想问下面哪个」，给出的候选里有没有对的？**
 *
 * 有，就说明反问能救回这批题，而不是非把问题丢给模型；
 * 没有，就说明知识库确实缺这块，反问也救不了，得补卡。
 *
 * 用法：cd server && npx tsx scripts/kb-reframe.ts
 */

import { answerQuestion, searchKnowledge } from "../src/kb/index.js"
import { GOLDEN } from "../eval/golden.js"

let weak = 0
let hit = 0
let empty = 0
const rows: string[] = []

for (const c of GOLDEN) {
  const r = answerQuestion(c.q)
  if (r.strong) continue
  weak += 1
  // 反问候选 = 检索到的前三张卡的标题。不用模型，也不该用模型。
  const cands = searchKnowledge(c.q, 3).map((h) => h.card)
  if (!cands.length) {
    empty += 1
    rows.push(`  [无候选] ${c.q}`)
    continue
  }
  const ids = cands.map((x) => x.id)
  const ok = ids.some((id) => c.expect.includes(id))
  if (ok) hit += 1
  if (rows.length < 12) {
    rows.push(
      `  ${ok ? "√" : "×"} ${c.q}\n      → ${cands.map((x) => `${x.title}`).join(" ／ ")}`,
    )
  }
}

const pct = (k: number, n: number) => `${((k / Math.max(n, 1)) * 100).toFixed(1)}%`
console.log("=== 低置信度反问：候选能不能救回来 ===")
console.log(`走模型兜底 ${weak} 条`)
console.log(`前三候选含正确条目 ${hit} 条 → ${pct(hit, weak)}`)
console.log(`连候选都没有 ${empty} 条 → 这批只能拒答或补卡，反问救不了`)
console.log(`\n-- 样例 --`)
console.log(rows.join("\n"))
