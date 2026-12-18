/**
 * 知识库统一入口。
 *
 * 对外只暴露三件事，调用方（app.ts）不需要知道内部有多少个文件：
 *   - `answerQuestion()`  本地确定性回答（意图分流 + 算量 + 检索）
 *   - `buildSystemPrompt()` 给大模型用的系统提示词（含本次注入的知识片段）
 *   - `guardAnswer()`     输出闸门
 *
 * 兼容性：`LOCAL_QA` / `FEATURE_HINTS` / `LOCAL_FALLBACK` / `PUBLIC_SYSTEM_PROMPT`
 * 原样再导出，老的调用点（如 kbHints）不用改。
 */

import type { KbAnswer, KnowledgeCard, ScoredCard } from "./types.js"
import { KbIndex, isStrongMatch } from "./retrieve.js"
import { classifyIntent, calcQuantity } from "./intent.js"
import { calcCarbon } from "./carbon.js"
import { guardAnswer, withCitation, OUT_OF_DOMAIN_ANSWER } from "./guard.js"
import { legacyCards } from "./legacy.js"
import { normalizeText } from "./lexicon.js"
import { groupOf } from "./domains.js"
import { PUBLIC_SYSTEM_PROMPT, LOCAL_QA, LOCAL_FALLBACK, FEATURE_HINTS } from "../knowledge.js"
import { yueToWritten } from "./yue.js"
import { DAMAGE_CARDS } from "./cards/damage.js"
import { ASSESS_CARDS } from "./cards/assess.js"
import { PROCESS_CARDS } from "./cards/process.js"
import { REGULATION_CARDS } from "./cards/regulation.js"
import { MISCONCEPTION_CARDS } from "./cards/misconception.js"
import { CANTONESE_CARDS } from "./cards/cantonese.js"
import { PLATFORM_CARDS } from "./cards/platform.js"
import { CARBON_CARDS } from "./cards/carbon.js"
import { LOCAL_CARDS } from "./cards/local.js"
import { pricePromptBlock, findPrices, PRICE_VERSION } from "./data/prices.js"

export { PUBLIC_SYSTEM_PROMPT, LOCAL_QA, LOCAL_FALLBACK, FEATURE_HINTS }
export { DOMAIN_GROUPS, groupOf, OTHER_GROUP } from "./domains.js"
export { fixAsrErrors, cantoneseToMandarin, normalizeText } from "./lexicon.js"
export { guardAnswer, withCitation, OUT_OF_DOMAIN_ANSWER, classifyIntent, calcQuantity }
export type { KbAnswer, KnowledgeCard, ScoredCard }

/**
 * 去重：新卡优先。
 *
 * 为什么必须去重：新旧库同时存在同名条目时，检索会出现“两条分数咬得紧”，
 * 被判为歧义 → 强匹配失效 → 白白多调一次大模型。去重后匹配更果断。
 */
function dedupe(cards: KnowledgeCard[]): { kept: KnowledgeCard[]; dropped: string[] } {
  const fresh = cards.filter((c) => !c.legacy)
  const legacy = cards.filter((c) => c.legacy)
  const kept: KnowledgeCard[] = [...fresh]
  const dropped: string[] = []
  const primary = new Map<string, string>()
  for (const c of fresh) {
    const key = normalizeText(c.aliases[0] || c.title)
    if (key) primary.set(key, c.id)
  }
  for (const c of legacy) {
    const key = normalizeText(c.aliases[0] || c.title)
    if (key && primary.has(key)) {
      dropped.push(`${c.id}(${c.title}) 与 ${primary.get(key)} 重复`)
      continue
    }
    kept.push(c)
    if (key) primary.set(key, c.id)
  }
  return { kept, dropped }
}

/**
 * 全部卡片（去重前）。
 *
 * 诊断脚本（kb:lint / kb:list）必须从这里取，不能各自 import 卡片文件——
 * 此前两个脚本都硬编码了文件列表，结果新增 cards/platform.ts 时两边都漏了，
 * lint 查不到新卡的 id 撞车与别名冲突，统计数字还虚低。单一数据源，杜绝再漏。
 */
export const KB_CARDS_RAW: KnowledgeCard[] = [
  ...DAMAGE_CARDS,
  ...ASSESS_CARDS,
  ...PROCESS_CARDS,
  ...REGULATION_CARDS,
  ...MISCONCEPTION_CARDS,
  ...CANTONESE_CARDS,
  ...PLATFORM_CARDS,
  ...CARBON_CARDS,
  ...LOCAL_CARDS,
  ...legacyCards(),
]

/**
 * 粤语知识卡的正文是用粤语写成的（为了让粤语用户觉得「听懂了」），
 * 但答给用户看必须是普通话汉字——「会讲不会写」的人看不懂「唔、嘅、咗」。
 * 所以：**别名保留粤语用于检索，正文在入库时统一转成规范书面中文**。
 */
const { kept: ALL_CARDS, dropped: DROPPED } = dedupe(
  KB_CARDS_RAW.map((c) => (c.domain === "粤语口语" ? { ...c, body: yueToWritten(c.body) } : c)),
)

/** 去重后真正进索引的卡片 */
export const KB_CARDS: KnowledgeCard[] = ALL_CARDS

const INDEX = new KbIndex(ALL_CARDS)

function domainCounts(cards: KnowledgeCard[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const c of cards) out[c.domain] = (out[c.domain] || 0) + 1
  return out
}

export const KB_STATS = {
  total: ALL_CARDS.length,
  legacy: ALL_CARDS.filter((c) => c.legacy).length,
  fresh: ALL_CARDS.filter((c) => !c.legacy).length,
  withRefs: ALL_CARDS.filter((c) => c.refs.length > 0).length,
  domains: domainCounts(ALL_CARDS),
  /** 按 9 组稳定分类统计，供前端分组与覆盖率核对 */
  groups: (() => {
    const out: Record<string, number> = {}
    for (const c of ALL_CARDS) {
      const g = groupOf(c.domain)
      out[g] = (out[g] || 0) + 1
    }
    return out
  })(),
  droppedDuplicates: DROPPED.length,
  droppedSample: DROPPED.slice(0, 10),
}

export function searchKnowledge(question: string, limit = 5): ScoredCard[] {
  return INDEX.search(question, limit)
}

/** 把两条卡片拼成一个回答（跨领域时附一条补充，避免答案单薄） */
function compose(top: ScoredCard, supplement?: ScoredCard): string {
  if (supplement && supplement.card.domain !== top.card.domain && supplement.score >= 2) {
    return `${top.card.body}\n\n【补充】${supplement.card.body}`
  }
  return top.card.body
}

/** 打招呼/能力介绍：不检索、不调模型。用卡片回答「你好」既跑偏又浪费额度 */
const CHAT_ANSWER = [
  "你好，我是路面养护助手。能帮你做这几类事：",
  "",
  "1. **认病害**——描述或拍照说明路面情况（「裂成网状还往下陷」「井盖边上翘起来了」），我判断类型、成因和紧急程度；",
  "2. **给工艺**——告诉你怎么修、按什么工序、哪些做法是错的；",
  "3. **算量算钱**——给出长宽厚，我算方量和吨位（「3 公里 7 米宽 4cm 要多少料」）；",
  "4. **碳核算**——按标准算养护工程的碳排，对比不同方案的减碳量；",
  "5. **法规责任**——涉路施工、超限、事故责任、该找哪个部门；",
  "6. **平台操作**——上传、识别、标定量测、报告导出。",
  "",
  "粤语、普通话都行，直接说路上看到什么就可以。",
].join("\n")

/**
 * 本地确定性回答：不调用任何模型。
 *
 * 顺序：意图分流（打招呼/算量/超域）→ 检索 → 组装 + 出处。
 */
export function answerQuestion(question: string): KbAnswer {
  const q = question.trim()
  const intent = classifyIntent(q)

  if (intent === "chat") {
    return {
      answer: CHAT_ANSWER,
      strong: true,
      domain: "能力介绍",
      cards: [],
      citations: [],
      intent,
      needMoreInfo: [],
    }
  }

  if (intent === "out_of_domain") {
    return {
      answer: OUT_OF_DOMAIN_ANSWER,
      strong: true,
      domain: "超域",
      cards: [],
      citations: [],
      intent,
      needMoreInfo: [],
    }
  }

  if (intent === "quantity") {
    const result = calcQuantity(q)
    if (result) {
      const body = result.ok
        ? [`${result.summary}`, "", "计算过程：", ...result.steps.map((s, i) => `${i + 1}. ${s}`)].join("\n")
        : [`${result.summary}`, "", ...result.steps.map((s) => `- ${s}`)].join("\n")
      return {
        answer: body,
        strong: result.ok,
        domain: "工程量",
        cards: [],
        citations: [],
        intent,
        needMoreInfo: result.ok ? [] : result.steps.filter((s) => s.startsWith("还需要")),
        quantity: result,
      }
    }
    // 算不出（缺参数）→ 继续走检索，给知识库里的口径说明
  }

  // 碳核算：确定性计算，不让模型估碳数字。
  // 放在检索之前：能算的问题优先算，算不了（只是问「碳怎么算」「因子是什么」）
  // 由 calcCarbon 自己返回 undefined，落到下面的知识卡。
  const carbon = calcCarbon(q)
  if (carbon) {
    return {
      answer: carbon.steps.join("\n"),
      strong: true,
      domain: "碳核算",
      cards: [],
      citations: [],
      intent,
      needMoreInfo: [],
      carbon,
    }
  }

  const hits = INDEX.search(q, 5)
  const top = hits[0]
  const second = hits[1]
  const strong = isStrongMatch(top, second)

  if (!top) {
    return {
      answer: LOCAL_FALLBACK,
      strong: false,
      domain: "未命中",
      cards: [],
      citations: [],
      intent,
      needMoreInfo: [],
    }
  }

  const supplement = hits.find((h) => h.card.id !== top.card.id && h.score >= 2)
  const cards = [top.card, ...(supplement && supplement.card.domain !== top.card.domain ? [supplement.card] : [])]
  const answer = withCitation(compose(top, supplement), cards)

  return {
    answer,
    strong,
    domain: top.card.domain,
    cards: hits.slice(0, 3),
    citations: cards.map((c) => c.id),
    intent,
    needMoreInfo: strong ? [] : ["方便的话补充一下：位置（哪条路/哪一段）、大小或范围、有没有积水或下沉？"],
  }
}

/**
 * 给大模型用的系统提示词。
 *
 * 与旧版最大的区别：把本次检索到的知识片段**显式编号注入**，并要求模型只能依据这些片段回答。
 * 没有注入片段时退回原来的纯知识库提示词（行为不变，不会突然“什么都不会“）。
 */
export function buildSystemPrompt(taskContext: string, hits: ScoredCard[] = []): string {
  const base = PUBLIC_SYSTEM_PROMPT.replace("{context}", taskContext)
  if (!hits.length) return base

  const snippets = hits
    .slice(0, 4)
    .map((h, i) => {
      // 结构化数据必须连「单位 + 出处 + 期间」一起给，否则模型只能拿到一个裸数字：
      // 「480」会被写成「480 元/平方米」，「420–480」会被说成「480 上下」，都算失真。
      const facts = h.card.facts.length
        ? "\n【可引用数据】" +
          h.card.facts
            .map((f) => {
              const meta = [f.source, f.version, f.note].filter(Boolean).join("，")
              return `${f.value}${f.unit ? " " + f.unit : ""}（${meta}）`
            })
            .join("；")
        : ""
      return `[K${i + 1}] ${h.card.title}｜${h.card.domain}\n${h.card.body}${facts}`
    })
    .join("\n\n")

  // 价格块按需注入：只有问到材料/费用时才给，避免模型在任何问题里都往钱上扯。
  // 判断依据是命中的卡片域，而不是问题关键词——问题已由检索器解读过一轮，更稳。
  const priceish = hits.some(
    (h) => h.card.domain === "材料" || h.card.domain === "费用" || /^LOC-01\d$/.test(h.card.id),
  )
  const priceBlock = priceish ? `\n\n${pricePromptBlock()}` : ""

  return `${base}

【本次可用知识片段｜回答只能依据这些内容】
${snippets}${priceBlock}

【硬约束｜违反即视为错误】
1. 上面片段里有的，按片段说；片段里没有的具体数值（单价、配比、厚度、减排比例、标准号），一律说“需现场核实/以现行规范为准”，不得自行补一个数。
   唯一例外：若上面给了【江门本地材料价格】块，可直接引用块内数字，但必须同时说明地区、含税/除税口径与价格期间；块外的单价一律不许编。
2. 引用【可引用数据】里的数字时，必须同时写出它的单位、出处与期间；口径（含税/除税、含运/不含运、堆方/压实方）照抄，不得简化或换算成别的单位。
3. 引用标准时只能写片段里出现的标准号，不得改写编号或年份。
4. 用户问的是“我这条路怎么办”，先给结论（该不该修、该用哪种工艺），再给依据。
5. 片段与用户描述冲突时，以用户描述为准，并说明“按你描述的情况”。
6. 回答控制在 600 字以内，分点写，不要长篇铺陈。`
}

/** 生成“引用片段”的纯文本，供数字闸门做白名单比对 */
export function snippetsToContext(hits: ScoredCard[], taskContext = ""): string {
  return `${taskContext}\n${hits
    .map((h) => {
      const facts = h.card.facts.map((f) => `${f.value} ${f.unit ?? ""} ${f.source} ${f.version ?? ""} ${f.note ?? ""}`).join(" ")
      return `${h.card.title}\n${h.card.body}\n${facts}`
    })
    .join("\n")}`
}
