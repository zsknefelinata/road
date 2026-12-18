/**
 * 知识库 2.0 类型定义。
 *
 * 与旧版 LocalQa 的区别只有三点，但决定了三件事能不能做到：
 * 1. `refs` —— 每条回答都能指回标准/条款，回答才可溯源（报告要求溯源率 100%）。
 * 2. `facts` —— 数值指向因子库/工程量表并带版本号，而不是写在文案里（修掉“系数硬编码”伪优势）。
 * 3. `aliases` —— 粤语说法、ASR 常见错字都进别名，检索才不会被一个字卡死。
 */

import { refOf } from "./data/standards.js"

export type Risk = "low" | "mid" | "high"

/** 出处：标准号 + 条款 + 版本；没有条款原文时 clause 留空，只给标准名 */
export interface KbRef {
  code: string
  name: string
  clause?: string
  version?: string
}

/** 结构化事实：数值不写在正文里，而是引用因子库/工程量表的条目 */
export interface KbFact {
  key: string
  value: string
  unit?: string
  source: string
  version?: string
  /** 口径说明：含税/除税、含运/厂提、堆方/压实方。造价类数字没有口径就是无效数字 */
  note?: string
}

export interface KnowledgeCard {
  id: string
  title: string
  /** 别名/口语/粤语说法/常见错字，全部参与检索 */
  aliases: string[]
  domain: string
  subtopic: string
  body: string
  refs: KbRef[]
  facts: KbFact[]
  tags: string[]
  risk: Risk
  updatedAt: string
  /** 由旧版 LocalQa 自动包装而来（未人工改写正文） */
  legacy?: boolean
}

export interface CardOptions {
  domain?: string
  subtopic?: string
  refs?: string[]
  clauses?: Record<string, string>
  facts?: KbFact[]
  tags?: string[]
  risk?: Risk
}

const KB_VERSION = "2026-12"

/**
 * 建卡助手。用它可以一行一条，省掉大量重复字段，
 * 也保证「refs 只允许填白名单里的标准号」——填错会直接报错，而不是悄悄编一个假标准。
 */
export function card(
  id: string,
  title: string,
  aliases: string[],
  body: string,
  options: CardOptions = {},
): KnowledgeCard {
  const refs: KbRef[] = (options.refs ?? []).map((code) => {
    const base = refOf(code)
    if (!base) {
      throw new Error(`[kb] 卡片 ${id} 引用了未登记的标准号 "${code}"，请先在 data/standards.ts 登记`)
    }
    return options.clauses?.[code] ? { ...base, clause: options.clauses[code] } : base
  })

  return {
    id,
    title,
    aliases: aliases.filter(Boolean),
    domain: options.domain ?? "通用",
    subtopic: options.subtopic ?? "",
    body,
    refs,
    facts: options.facts ?? [],
    tags: options.tags ?? [],
    risk: options.risk ?? "low",
    updatedAt: KB_VERSION,
  }
}

/* ── 检索与回答 ───────────────────────────────────────────── */

export type Tier = 1 | 2 | 3

export interface ScoredCard {
  card: KnowledgeCard
  score: number
  tier: Tier
  /** 命中的别名/词，用于解释“为什么是这条" */
  hits: string[]
}

export type Intent =
  | "emergency"
  | "distress"        // 病害判断/成因
  | "process"         // 怎么修、用什么工艺
  | "assess"          // 检测评定（PCI/弯沉/压实度/雷达/AI 精度）
  | "material"        // 材料
  | "quantity"        // 算量/造价
  | "regulation"      // 法规/责任
  | "platform"        // 平台操作
  | "carbon"          // 低碳/碳排
  | "out_of_domain"   // 天气、考试、闲聊
  | "chat"            // 打招呼/能力介绍

export interface KbAnswer {
  answer: string
  strong: boolean
  domain: string
  cards: ScoredCard[]
  /** 回答引用的卡片 id，前端可点开 */
  citations: string[]
  intent: Intent
  /** 需要用户补充的信息（用于反问，而不是硬答） */
  needMoreInfo: string[]
  /** 意图判定为算量时给出的结构化结果 */
  quantity?: QuantityResult
  /** 走碳核算通道时给出的结构化结果（含三段拆解、碳强度、区间、帕累托） */
  carbon?: CarbonResultView
}

/**
 * 碳核算结果（对外视图）。
 *
 * 这里只声明「调用方用得上的字段」，不直接 import kb/carbon.ts 的类型，
 * 避免 types.ts 反向依赖计算模块——types 是所有人的依赖，不能有环。
 */
export interface CarbonResultView {
  ok: boolean
  summary: string
  schemes: string[]
  lengthM: number
  /** kgCO₂e/(m·a) */
  results: { key: string; name: string; total: number; intensity: number; annualCost: number }[]
  pareto: { key: string; dominated: boolean }[]
  bands: Record<string, { p5: number; p50: number; p95: number; spread: number }>
}

export interface QuantityResult {
  ok: boolean
  summary: string
  steps: string[]
  /** 计算中用到的条目 id，便于溯源 */
  basis: string[]
}
