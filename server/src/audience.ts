/**
 * 人群适配层：识别「谁在问」，并把同一个答案改成适合他的说法。
 *
 * 为什么需要这一层：
 * 关键词库只能决定「答什么」，决定不了「怎么答」。同一个坑槽问题，
 * 老人需要的是「一句话结论 + 打哪个电话」，孩子需要的是「注意安全不要靠近」，
 * 着急的人需要的是「先共情再给出进度」，懂行的人需要的是「别科普、直接说工艺」。
 *
 * 设计原则：
 * 1. 识别从「问法本身」来，不索取任何个人隐私（不问年龄、不问性别）。
 * 2. 只做加法（加安全提醒、加渠道、加共情），不改写事实内容，避免把答案改错。
 * 3. 紧急情况优先于一切——先救人、先报警，再谈路。
 */

export type Audience = 'elder' | 'child' | 'anxious' | 'expert' | 'plain'

/** 专业术语表：命中两个以上，判定为懂行的人，跳过科普 */
const TERMS = [
  '车辙', '龟裂', '网裂', '唧泥', '脱空', '微表处', '稀浆封层', '铣刨', 'RAP',
  'PCI', 'RQI', '弯沉', '压实度', '油石比', '级配', '反射裂缝', '拥包', '泛油',
  '错台', '沉陷', '灌缝', '罩面', '封层', '水损害', '冻融', '翻浆', '路面结构',
  '基层', '面层', '半刚性', '改性沥青', '乳化沥青', '马歇尔', '芯样',
]

/** 识别问话人的类型。返回空数组表示按默认（普通市民）处理。 */
export function detectAudience(question: string): Audience[] {
  const q = question.toLowerCase()
  const hits: Audience[] = []

  // 孩子：明确自称学生、提到作业或老师，或替孩子问
  if (/(小学生|初中生|高中生|我是学生|老师让|老师要求|写作业|做作业|手抄报|几岁|小朋友问)/.test(q)) {
    hits.push('child')
  }

  // 老人：自称年纪、提到看不清/不会用手机，或替长辈问
  if (/(老人|老年|爷爷|奶奶|外公|外婆|我爸|我妈|年纪大|七十|八十|看不清|字太小|不会用手机|不会上网|记不住|眼花)/.test(q)) {
    hits.push('elder')
  }

  // 着急/情绪：涉及受伤、险些出事、多次反映无果、要投诉要曝光
  if (/(受伤|摔了|摔伤|差点|险些|撞了|爆胎|翻车|出事了|太危险|吓死|气死|没人管|反映了.{0,6}次|反映多次|投诉|曝光|找媒体|什么时候能修|多久能修|催|急)/.test(q)) {
    hits.push('anxious')
  }

  // 懂行：术语命中两个以上
  const termHits = TERMS.filter((t) => q.includes(t.toLowerCase())).length
  if (termHits >= 2) hits.push('expert')

  // 需要大白话：明确要求说简单点，或表达听不懂
  if (/(看不懂|听不懂|什么意思|说人话|大白话|简单说|通俗|别用术语|讲简单点)/.test(q)) {
    hits.push('plain')
  }

  return hits
}

/** 紧急情况：先救人、先报警，优先于任何知识库匹配 */
const EMERGENCY_RULES: { re: RegExp; tip: string }[] = [
  { re: /(有人|人|车).{0,4}(受伤|掉下去|掉进|被困|压在|埋)/, tip: '有人受伤或被困，救人第一' },
  { re: /(起火|着火|冒烟|烧起来|自燃)/, tip: '有起火迹象' },
  { re: /(电线|电缆|高压线).{0,6}(掉|断|垂|搭)/, tip: '有带电线路掉落' },
  { re: /(燃气|煤气|天然气).{0,6}(泄漏|漏气|刺鼻|味道)/, tip: '疑似燃气泄漏' },
  { re: /(塌陷|塌了|坍塌|掉下去).{0,6}(人|车|孩子)/, tip: '路面塌陷且有人员车辆坠落' },
  { re: /(洪水|山洪|泥石流).{0,6}(冲|淹|困)/, tip: '洪水或泥石流险情' },
  { re: /(危险品|化学品|汽油|柴油).{0,6}(泄漏|洒|流)/, tip: '危险品泄漏' },
]

/**
 * 命中的话直接返回应急话术；没命中返回 null，交回正常问答。
 * 这是全库优先级最高的一层——任何情况下都不该让市民先看到「这是什么病害」。
 */
export function emergencyAnswer(question: string): string | null {
  const q = question.toLowerCase()
  const hit = EMERGENCY_RULES.find((r) => r.re.test(q))
  if (!hit) return null

  return [
    `这个情况先别管路面，**先保证人的安全**（${hit.tip}）。按这个顺序做：`,
    '',
    '1. 有人受伤：立刻打 **120**；有火情、有人被困、有电线掉落：打 **119**。',
    '2. 同时打 **110** 报警，说清三件事：哪条路（路名或桩号）、什么情况、有没有人受伤。',
    '3. 车能开就开到安全地带；开不了就开双闪、人员撤到护栏外或路侧高处，**不要站在车后和行车道里**。',
    '4. 不要靠近塌陷口、掉落电线、泄漏液体，也不要自己去搬石头、掀井盖、扶人（除非有再次伤害风险）。',
    '5. 报完警再联系道路管理单位（公路 12328 / 城市道路 12345），他们会同步处置。',
    '',
    '安全处置完，如果你还想弄清楚这段路是什么病害、以后怎么避免，随时回来问我。',
  ].join('\n')
}

/** 把长答案压到「一眼能看完」：保留结论句 + 最多两个要点 */
function condense(answer: string, maxPoints = 2): string {
  const lines = answer.split('\n')
  const kept: string[] = []
  let points = 0
  for (const line of lines) {
    const isPoint = /^\s*(\d+[.、)]|[-—•])/.test(line)
    if (isPoint) {
      if (points >= maxPoints) continue
      points++
    }
    kept.push(line)
  }
  const text = kept.join('\n').trim()
  return text.length > 420 ? `${text.slice(0, 400)}…` : text
}

/**
 * 按问话人类型改写答案。
 * 顺序有讲究：紧急 > 老人/孩子（安全优先）> 情绪（共情）> 认知（简化）。
 */
export function adaptAnswer(answer: string, question: string): string {
  const who = detectAudience(question)
  let text = answer

  // 认知成本高的问话人，先压缩篇幅，避免看不完就放弃
  if (who.includes('plain') || who.includes('elder')) {
    text = condense(text, 2)
  }

  const pre: string[] = []
  const post: string[] = []

  if (who.includes('child')) {
    pre.push('小朋友你好，我用最简单的话跟你说：')
    post.push('记住了：**路上的东西都不要自己去碰**，看到坑、看到裂缝、看到井盖松了，站到安全的地方，告诉大人或者打 110。')
  }

  if (who.includes('elder')) {
    post.push('看不清字的话，可以让家里的年轻人念给您听。要打电话反映，用 **12345**（城市道路）或 **12328**（公路），说清哪条路、哪一段就行。')
  }

  if (who.includes('anxious')) {
    pre.push('别急，我先把最要紧的说清楚：')
    post.push('如果你已经反映过多次还没处理，可以直接打 **12345** 或 **12328**，报上之前反映的时间和工单号，要求给处理时限——这比重复描述问题更有效。')
  }

  if (who.includes('expert')) {
    // 懂行的人不需要科普，也不需要安抚，保持原样
    return text
  }

  return [...pre, text, ...post].filter(Boolean).join('\n\n')
}
