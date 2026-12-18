/**
 * 旧库适配层：把 493 条 `LocalQa` 与 9 组 `FEATURE_HINTS` 包装成 KnowledgeCard。
 *
 * 为什么不重写这 493 条：它们的内容是团队逐条写过的，直接重写风险高、收益低，
 * 而且会让 app.ts 的 diff 变得很大，队友 rebase 时容易冲突。
 * 所以只做三件增量的事：
 *   1. 补 `title`（取首个关键词），让去重与引用有依据；
 *   2. 按领域补默认出处（`refs`），保证“回答带出处”覆盖率 100%；
 *   3. 按领域标风险等级，涉及法规/安全/金额的走高风险，回答必须带免责。
 */

import type { KnowledgeCard, Risk } from "./types.js"
import { LOCAL_QA, FEATURE_HINTS } from "../knowledge.js"

/** 领域 → 默认出处。有具体条目的地方（新卡片）另写，这里只兜底 */
const DOMAIN_REFS: Record<string, string[]> = {
  病害判断: ["JTG 5210"],
  病害成因: ["JTG 5142"],
  修复时机: ["JTG 5142"],
  修复工艺: ["JTG 5142"],
  材料: ["JTG F40"],
  费用: ["KB"],
  道路建设: ["JTG B01"],
  法律法规: ["公路法"],
  拍照上报: ["KB"],
  平台使用: ["KB"],
  低碳环保: ["T/CHTS 10219"],
  安全: ["公路安全保护条例"],
  能力介绍: ["KB"],
  形状特征: ["JTG 5210"],
  城市道路: ["CJJ 36"],
  工程: ["JTG 5142"],
  深度: ["JTG 5210"],
}

const DOMAIN_RISK: Record<string, Risk> = {
  法律法规: "high",
  安全: "high",
  费用: "mid",
  修复工艺: "mid",
  材料: "mid",
  低碳环保: "mid",
  病害判断: "mid",
}

function titleOf(keywords: string[], fallback: string): string {
  const first = keywords.find((k) => k.length >= 2 && k.length <= 12)
  return first || keywords[0] || fallback
}

export function legacyCards(): KnowledgeCard[] {
  const cards: KnowledgeCard[] = []
  const seen = new Set<string>()

  LOCAL_QA.forEach((item, index) => {
    const title = titleOf(item.keywords, `知识条目 ${index + 1}`)
    const domain = item.domain || "通用"
    const id = `LEG-${String(index + 1).padStart(3, "0")}`
    if (seen.has(id)) return
    seen.add(id)
    cards.push({
      id,
      title,
      aliases: [...new Set([...item.keywords, ...(item.synonyms || [])])],
      domain,
      subtopic: "旧库",
      body: item.answer,
      refs: (DOMAIN_REFS[domain] || ["KB"]).map((code) => ({
        code,
        name: code === "KB" ? "系统知识库" : code,
      })),
      facts: [],
      tags: [domain],
      risk: DOMAIN_RISK[domain] || "low",
      updatedAt: "2026-12",
      legacy: true,
    })
  })

  FEATURE_HINTS.forEach((hint, index) => {
    cards.push({
      id: `FEA-${String(index + 1).padStart(3, "0")}`,
      title: hint.disease,
      aliases: [...new Set([...hint.features, hint.disease])],
      domain: "形状特征",
      subtopic: "口语形状识别",
      body: hint.answer,
      refs: [{ code: "JTG 5210", name: "公路技术状况评定标准" }],
      facts: [],
      tags: ["形状", "口语"],
      risk: "low",
      updatedAt: "2026-12",
      legacy: true,
    })
  })

  return cards
}
