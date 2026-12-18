/**
 * 意图识别 + 算量通道。
 *
 * 为什么需要单独一个算量通道：旧版把「3 公里 7 米宽 4cm AC-13 多少吨」
 * 交给关键词库，结果被“沥青混合料类型”条目抢答——因为它命中了“AC-13"。
 * 这类问题需要的是**计算**，不是**叙述**，所以必须在进检索之前分流。
 */

import type { Intent, QuantityResult } from "./types.js"
import { MIX_DENSITY, QUANTITY_RULES, type QuantityRule } from "./data/quantities.js"

const QUANTITY_RULE_BY_ID: Record<string, QuantityRule> = Object.fromEntries(
  QUANTITY_RULES.map((r) => [r.id, r]),
)
import { DOMAIN_TERMS, cantoneseToMandarin, fixAsrErrors } from "./lexicon.js"

/** 明显不属于道路领域的话题（只有在没有任何道路术语时才生效） */
const OFF_TOPIC: RegExp[] = [
  /(天气|气温|下雨吗|会下雨|穿什么|限号|尾号)/,
  /(股票|股市|大盘|涨停|跌停|基金|彩票|比特币|汇率|黄金价格)/,
  /(考试|写作业|交作业|作业题|作文|论文怎么写|选择题|答案是什么|翻译成英文)/,
  /(python|javascript|java|代码|编程|算法题|sql)/i,
  /(电影|电视剧|游戏|明星|综艺|小说|诗|歌词|故事|段子|笑话|谜语|唱歌)/,
  /(减肥|健身|菜谱|做饭|旅游攻略|酒店|机票)/,
  /(感冒|发烧|吃什么药|医院挂号|体检)/,
  /(总结|汇报|简历|PPT|ppt|方案模板|写个|帮我写)/,
]

const CHAT: RegExp[] = [
  /^(你好|您好|hi|hello|在吗|在么|嗨|哈喽)[!！。.~～\s]*$/i,
  /(你是谁|你叫什么|你能做什么|你会什么|有什么功能|介绍一下你自己)/,
  /^(谢谢|多谢|感谢|好的|收到|明白了)[!！。.~～\s]*$/,
]

const QUANTITY: RegExp[] = [
  /(多少|几多|几许)\s*(吨|方|立方|米|公斤|千克|kg|元|钱|平方|平方米)/,
  /(吨|方|立方|平方米|公斤|千克)\s*(怎么算|多少|够不够|要多少)/,
  /(几多|几许|多少)\s*(料|胶|油|水泥|沥青|混合料|冷补料|灌缝胶)/,
  /(要|需要)\s*(多少|几多)/,
  /(算一下|计算一下|帮我算|算算).*(吨|方|立方|面积|用量|材料|钱|成本)/,
  /(公里|千米|米|厘米|公分|毫米|cm|mm).*(宽|厚|深).*(吨|方|立方|用量|材料|钱|成本)/,
  /(工程量|清单|定额|造价|费用|结算|用量|吨位|按米|按平方|按面积|框算|计价|预算|组价|计量|价格|价钱|单价|市场价|报价|什么价)/,
]

const REGULATION: RegExp[] = [
  /(法律|法规|条例|公路法|道路交通安全法|规定|违法|合法|处罚|罚款|责任|赔偿|索赔|谁负责)/,
  /(审批|许可|占道|挖掘|挖路|挖开|私自|擅自|涉路|超限|超载|治超|手续)/,
  // 占道经营类：摆摊、晒粮、赶集、堆物，本质都是「能不能占路」，属路政管理
  /(摆摊|设点|占道经营|晒粮|晒谷|赶集|堆放杂物|堆物|占路|马路市场)/,
  /(12345|12328|12122|投诉|举报|找谁|哪个部门|归谁管|权属)/,
  // 管养分口类：「这段路谁管」「国省道和市政谁养护」问的是职责，不是病害
  /(谁管|管养|谁养护|哪个单位|同一个单位|是一个单位|归哪|职责|分工|谁负责修|管什么|干什么的|是干嘛的|职能)/,
  /(哪年|哪一年|建成年份|建设年代|几时建|档案|质保|保修|缺陷责任期)/,
  /(哪里报|边度报|去哪报|报修|上报|打哪个电话|打什么电话)/,
]

/**
 * 公众安全类：问的是「我现在该怎么办」，不是「这是什么病害」。
 *
 * 必须同时命中「安全语境」与「行动诉求」才算——单看「要注意什么」会把
 * 「晚上施工要注意什么」「加铺沥青要注意什么」这类工艺问题全判成法规安全。
 */
const SAFETY_CONTEXT: RegExp[] = [
  /(抛锚|爆胎|爆辘|跣胎|下井|有限空间|烫到|烫伤|中毒|触电|塌方|事故|危险|安全|应急|急救)/,
  /(施工现场|工地|作业面|反光服|高空作业|临边|围挡内)/,
]
const SAFETY_ASK: RegExp[] = [
  /(该做什么|该干什么|怎么做|怎么办|要注意什么|注意什么|怎么防|如何防|有什么危险|危险吗|怎么处理)/,
]

const PLATFORM: RegExp[] = [
  /(这个平台|本平台|这个系统|系统怎么|平台怎么|系统能|都能干什么|有什么功能)/,
  /(上传|识别结果|复核|量测|标定|导出|生成报告|报告怎么导)/,
  // 改识别结果：用户问的是「能不能自己动手改」，属平台操作，不是问病害
  /(手动改|自己改|能不能改|怎么改识别|改识别结果|改病害类型|改病害位置|识别错了怎么)/,
  /(任务管理|报告中心|低碳决策|统计分析|仪表盘|设置页|模块|模型切换|模型版本|换模型|识别模型)/,
  /(数据存在|存在哪|会不会丢|没网|离线|断网)/,
  /(语音输入|语音识别|录音|麦克风|说话输入|拍照识别|照片上传|批量上传|识别不准)/,
]

const CARBON: RegExp[] = [
  // 单独一个「碳」也要认：「运输产生的碳怎么算」「机械用油的碳怎么算」都不含「碳排放」
  /(碳|减排|降碳|减碳|固碳|碳汇|排放因子|温室气体|活动数据|碳数字|碳足迹)/,
]

const ASSESS: RegExp[] = [
  /(PCI|RQI|RDI|SRI|PQI|DR值|破损率|弯沉|钻芯|取芯|探地雷达|雷达检测|雷达能|构造深度|摆值|摩擦系数|渗水系数|压实度|平整度|抗滑|技术状况|评定等级|等级划分)/i,
  /(mAP|IoU|识别精度|识别准确率|召回率|面积误差|测量误差|标定精度|检测频率|检测项目)/i,
  /(检测|评定|多久检|测什么|怎么测)/,
]

const PROCESS: RegExp[] = [
  /(怎么修|如何修|怎么处理|怎么治|修法|工艺|处理方案|处治|施工方法|用什么修|换板|白改黑|修补|补坑|加铺)/,
  /(灌缝|开槽|热补|冷补|微表处|稀浆封层|雾封层|碎石封层|超薄罩面|罩面|铣刨|重铺|再生|挖补|压浆|注浆|封层)/,
  /(施工|试验段|摊铺|压实几遍|压几遍|组织交通|导改|夜间施工|工序|旧料|用什么灌|恢复抗滑)/,
  /(怎么恢复|如何恢复|恢复抗滑|怎么补|怎么灌|怎么铺|怎么压|铺沥青|能不能铺|处理办法|处置方案|要不要换|该不该换)/,
  /(养护|预防性养护|保养|维修|返修|就地加热|加热再生|热再生|重新用|再用|旧料利用|回收利用)/,
]

const MATERIAL: RegExp[] = [
  /(材料|沥青|集料|矿粉|灌缝胶|密封胶|冷补料|级配|油石比|空隙率|改性剂|纤维|碎石|土工布|土工格栅|混合料|石料|成分)/,
  /(SMA|OGFC|SBS|AC-\d+|AC\d+|改性沥青|乳化沥青|温拌剂|再生剂|抗车辙剂)/i,
  /(水泥稳定|水稳|水泥混凝土路面材料|进场检验|材料进场)/,
]

/**
 * 材料类问法：问的是「这是什么东西 / 怎么挑 / 用哪种」，不是「怎么施工」。
 * 「灌缝胶怎么挑」「冷补料是什么成分」都含工艺词（灌缝），不单独判会落到工艺。
 */
const MATERIAL_ASK: RegExp[] = [
  /(是什么|什么成分|成分|怎么挑|怎么选|如何选|怎么区分|哪种好|哪个好|什么区别|指标|规格|技术要求|用哪种|分类|类型|进场|送检)/,
]

const DISTRESS: RegExp[] = [
  /(裂缝|裂纹|龟裂|网裂|网状|裂成网|坑槽|坑洞|坑|车辙|沉陷|松散|剥落|麻面|泛油|拥包|错台|唧泥|泥浆|冒泥|脱空|翻浆|断板|露筋|起砂|啃边|拱起|鼓起)/,
  /(病害|坏了|烂了|裂了|凹陷|下沉|颠簸|跳车|窟窿|窿|氹|积水|变脆|发干|桥面|太滑|变硬)/,
]

function hasRoadTerm(text: string): boolean {
  return DOMAIN_TERMS.some((t) => text.includes(t))
}

/**
 * 意图判定。
 *
 * 两个关键设计：
 * 1. **先归一化再判定**。用户可能说粤语（「水氹」「渠盖」）或经 ASR 转写出错字
 *    （「归裂」「坑嘈」），不归一化就直接跑正则，等于让规则去猜方言——必然判错。
 * 2. **顺序从“专属”到“宽泛”**。碳核算、法规、平台、检测评定这些专属话题先判；
 *    材料与病害的用词最泛（「沥青」「裂缝」几乎无处不在），放最后。
 *    旧版把材料排在病害前、又没有检测评定这一类，导致「压实度怎么检测」被判成病害。
 */
export function classifyIntent(question: string): Intent {
  const raw = question.trim()
  if (!raw) return "chat"
  // 归一化：粤语 → 普通话 → 修 ASR 同音错字
  const q = fixAsrErrors(cantoneseToMandarin(raw))

  if (CHAT.some((re) => re.test(q))) return "chat"
  // 超域判断放在最前：没有道路术语 + 命中生活话题，直接拒答，不参与后续竞争
  if (!hasRoadTerm(q) && OFF_TOPIC.some((re) => re.test(q))) return "out_of_domain"

  if (QUANTITY.some((re) => re.test(q))) return "quantity"
  if (REGULATION.some((re) => re.test(q))) return "regulation"
  // 安全类要求「安全语境 + 行动诉求」同时成立，避免吞掉工艺问题
  if (SAFETY_CONTEXT.some((re) => re.test(q)) && SAFETY_ASK.some((re) => re.test(q))) return "regulation"
  // 平台先于碳：「低碳决策模块怎么用」问的是平台操作，不是碳核算
  if (PLATFORM.some((re) => re.test(q))) return "platform"
  if (CARBON.some((re) => re.test(q))) return "carbon"
  // 材料名词 + 材料类问法，先于工艺：「灌缝胶怎么挑」含「灌缝」这个工艺词，
  // 但它问的是材料选型，不是怎么灌。
  if (MATERIAL.some((re) => re.test(q)) && MATERIAL_ASK.some((re) => re.test(q))) return "material"
  // 工艺先于检测评定：「路面太滑了怎么恢复抗滑」问的是怎么做，不是抗滑指标怎么算
  if (PROCESS.some((re) => re.test(q))) return "process"
  if (ASSESS.some((re) => re.test(q))) return "assess"
  // 病害先于材料：「沥青路面变脆了」「桥面沥青坏了」问的是路况，不是沥青本身
  if (DISTRESS.some((re) => re.test(q))) return "distress"
  if (MATERIAL.some((re) => re.test(q))) return "material"

  // 兜底：带着道路术语进来的（如「这段路怎么办」），按病害咨询处理
  return "distress"
}

/* ── 算量 ─────────────────────────────────────────────── */

interface Measure {
  value: number
  unit: "length" | "area" | "volume" | "weight"
  meters: number
  raw: string
  index: number
}

const LENGTH_UNITS: { re: RegExp; factor: number }[] = [
  { re: /(公里|千米|km)/i, factor: 1000 },
  { re: /(厘米|公分|cm)/i, factor: 0.01 },
  { re: /(毫米|mm)/i, factor: 0.001 },
  { re: /(米|m)(?![²³23a-z])/i, factor: 1 },
]

function parseMeasures(text: string): Measure[] {
  const out: Measure[] = []
  const re = /(\d+(?:\.\d+)?)\s*(平方米|平米|平方|立方米|立方|方|吨|公斤|千克|kg|公里|千米|厘米|公分|毫米|mm|cm|km|米|m)/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const value = Number(m[1])
    if (!Number.isFinite(value) || value <= 0) continue
    const unitRaw = m[2]
    let unit: Measure["unit"] = "length"
    let meters = value
    if (/平方米|平米|平方/.test(unitRaw)) {
      unit = "area"
      meters = value
    } else if (/立方米|立方|方/.test(unitRaw)) {
      unit = "volume"
      meters = value
    } else if (/吨|公斤|千克|kg/i.test(unitRaw)) {
      unit = "weight"
      meters = value
    } else {
      const hit = LENGTH_UNITS.find((u) => u.re.test(unitRaw))
      meters = value * (hit?.factor ?? 1)
    }
    out.push({ value, unit, meters, raw: m[0], index: m.index })
  }
  return out
}

/**
 * 算量：把「长 × 宽 × 厚」或「面积 × 深」算成方量与吨位。
 *
 * 明确不做的：不猜单价、不猜定额、不猜病害类型。只做几何换算，
 * 并把每一步公式写出来——用户能自己复核，这比给一个“精确”数字有用。
 */
export function calcQuantity(question: string): QuantityResult | undefined {
  const measures = parseMeasures(question)
  if (!measures.length) return undefined

  const area = measures.find((x) => x.unit === "area")
  const volume = measures.find((x) => x.unit === "volume")
  const weight = measures.find((x) => x.unit === "weight")
  const lengths = measures.filter((x) => x.unit === "length").map((x) => x.meters).sort((a, b) => b - a)

  const wantsWeight = /(吨|多少料|用料|混合料|沥青料)/.test(question)
  const mentionsThickness = /(厚|深|厚度|深度)/.test(question)

  const steps: string[] = []
  const basis: string[] = []

  // 情形 0：灌缝类——按延米算胶量，不按面积
  // 为什么单独一条：灌缝的几何口径是“缝长”，若走通用分支会被当成面积算，
  // 结果既算不出吨位也溯源不到条目（用户问「100 米缝要多少胶」会得到“缺宽度”）。
  const isSealing = /(灌缝|灌缝胶|密封胶|填缝|封缝)/.test(question)
  if (isSealing) {
    const rule = /(开槽|宽缝|扩缝)/.test(question) ? QUANTITY_RULE_BY_ID["Q-002"] : QUANTITY_RULE_BY_ID["Q-001"]
    const lengthM = measures.filter((x) => x.unit === "length").map((x) => x.meters).sort((a, b) => b - a)[0]
    if (lengthM && rule) {
      const min = lengthM * rule.unitMin
      const max = lengthM * rule.unitMax
      steps.push(`缝长 = ${lengthM} m`)
      steps.push(`单位用量（${rule.process}）= ${rule.unitMin}–${rule.unitMax} ${rule.unit}`)
      steps.push(`用量 = ${lengthM} m × ${rule.unitMin}–${rule.unitMax} kg/m = ${min.toFixed(1)}–${max.toFixed(1)} kg`)
      if (!rule.verified) steps.push(`⚠ ${rule.id} 的单位用量尚未按现行定额核对，实际以当地养护定额为准。`)
      basis.push(rule.id)
      return {
        ok: true,
        summary: `灌缝胶约 ${min.toFixed(1)}–${max.toFixed(1)} kg（缝长 ${lengthM} m，按${rule.process}口径）。`,
        steps,
        basis,
      }
    }
    if (rule) {
      steps.push(`单位用量（${rule.process}）= ${rule.unitMin}–${rule.unitMax} ${rule.unit}`)
      return {
        ok: false,
        summary: "缺缝长，算不出灌缝胶用量。",
        steps: [...steps, "还需要：需要处理的裂缝总长度（米）。"],
        basis: [rule.id],
      }
    }
  }

  // 情形 1：给了面积（可能同时给了深度）
  // 旧版要求「面积 + 没有任何长度」，导致「100 平方米、厚 4 厘米」这种最常见说法算不出方量，
  // 反而被后面「只给了厚度」的分支拦下。面积 × 深度本身就是工程量表 Q-003/Q-004 的口径。
  if (area) {
    const depth = lengths.find((l) => l <= 0.5)
    if (depth !== undefined) {
      const vol = area.meters * depth
      steps.push(`体积 = 面积 ${area.meters} m² × 深度 ${depth} m = ${vol.toFixed(2)} m³`)
      return finishWeight(vol, steps, basis, wantsWeight)
    }
    if (wantsWeight) {
      return {
        ok: false,
        summary: "只给了面积，缺厚度/深度，算不出吨位。",
        steps: [`面积 = ${area.meters} m²`, "还需要：处治厚度（或坑槽深度），单位厘米或米。"],
        basis,
      }
    }
    steps.push(`面积 = ${area.meters} m²`)
    return { ok: true, summary: `面积 ${area.meters} m²。`, steps, basis }
  }

  // 情形 2：给了体积
  if (volume) {
    return finishWeight(volume.meters, steps, basis, true)
  }

  // 情形 3：给了长宽（+厚）
  if (lengths.length >= 2) {
    const L = lengths[0]
    const rest = lengths.slice(1)
    let T: number | undefined
    let W: number
    if (rest.length >= 2) {
      // 三个长度值：最小的且 ≤ 0.3 m 视为厚度
      const smallest = rest[rest.length - 1]
      if (smallest <= 0.3) {
        T = smallest
        W = rest[0]
      } else {
        W = rest[0]
      }
    } else {
      const candidate = rest[0]
      if (candidate <= 0.3 && mentionsThickness) {
        T = candidate
        // 只有一个长和一个厚，缺宽度
        steps.push(`长度 = ${L} m，厚度 = ${T} m`)
        return {
          ok: false,
          summary: "缺宽度，算不出面积和方量。",
          steps: [...steps, "还需要：路面宽度（米）。"],
          basis,
        }
      }
      W = candidate
    }

    const areaM2 = L * W
    steps.push(`面积 = 长 ${L} m × 宽 ${W} m = ${areaM2.toFixed(2)} m²`)
    if (T !== undefined) {
      const vol = areaM2 * T
      steps.push(`体积 = 面积 ${areaM2.toFixed(2)} m² × 厚 ${T} m = ${vol.toFixed(2)} m³`)
      return finishWeight(vol, steps, basis, wantsWeight)
    }
    if (wantsWeight) {
      return {
        ok: false,
        summary: "缺厚度，算不出吨位。",
        steps: [...steps, "还需要：摊铺厚度（厘米或米）。"],
        basis,
      }
    }
    return { ok: true, summary: `面积约 ${areaM2.toFixed(2)} m²。`, steps, basis }
  }

  // 情形 4：只有一个长度
  if (lengths.length === 1) {
    if (mentionsThickness && lengths[0] <= 0.3) {
      return {
        ok: false,
        summary: "只给了厚度，缺面积或长宽。",
        steps: [`厚度 = ${lengths[0]} m`, "还需要：面积，或长度 + 宽度。"],
        basis,
      }
    }
    return {
      ok: false,
      summary: "只给了一个长度，信息不足。",
      steps: [`长度 = ${lengths[0]} m`, "还需要：宽度（算面积）或宽度 + 厚度（算方量）。"],
      basis,
    }
  }

  if (weight) {
    return {
      ok: false,
      summary: "只给了重量，没法反算面积。",
      steps: [`重量 = ${weight.value} ${weight.raw.replace(String(weight.value), "").trim()}`],
      basis,
    }
  }

  return undefined
}

function finishWeight(vol: number, steps: string[], basis: string[], wantsWeight: boolean): QuantityResult {
  const min = vol * MIX_DENSITY.min
  const max = vol * MIX_DENSITY.max
  basis.push("MIX_DENSITY")
  steps.push(
    `吨位 = 体积 ${vol.toFixed(2)} m³ × 密度 ${MIX_DENSITY.min}–${MIX_DENSITY.max} t/m³ = ${min.toFixed(1)}–${max.toFixed(1)} t`,
  )
  steps.push("密度取自系统工程量表（毛体积密度区间），实际以配合比报告的实测密度为准。")
  if (!wantsWeight) {
    return {
      ok: true,
      summary: `方量约 ${vol.toFixed(2)} m³，折合 ${min.toFixed(1)}–${max.toFixed(1)} 吨。`,
      steps,
      basis,
    }
  }
  return {
    ok: true,
    summary: `需要混合料约 ${min.toFixed(1)}–${max.toFixed(1)} 吨（方量 ${vol.toFixed(2)} m³）。`,
    steps,
    basis,
  }
}
