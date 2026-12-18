/**
 * 江门材料价格库（AI 侧只读副本）。
 *
 * 为什么单独建这张表，而不是把价格写进知识卡正文：
 *   1. 价格会变。写死在文案里的数字没人维护，三个月后就变成"看起来很官方"的错数。
 *   2. 造价专业上，同一个数字含税 / 除税、含运 / 不含运，差价能有 15%。口径不写清楚，
 *      数字再准也是错的。所以每个条目必须带 `taxIncluded` 与 `freight`。
 *   3. AI 回答要能溯源到"哪份文件、哪一天"，否则和编造没有区别。
 *
 * 数据来源优先级：江门本地（政府采购/造价站）> 广东省交通造价信息价 > 珠三角邻市可比价。
 * `local: false` 的条目只作参照，回答里必须说明"非江门口径"。
 *
 * 维护方式：每季度核对一次，改 `period` 与数值；新增条目请保留 `source` 与 `url`。
 */

export type PriceKind = "信息价" | "中标价" | "限价" | "市场价" | "定额人工"

export interface MaterialPrice {
  id: string
  name: string
  spec?: string
  unit: string
  /** 区间下限（单一价格时与 high 相等） */
  low: number
  /** 区间上限 */
  high: number
  region: string
  kind: PriceKind
  /** 是否含增值税 */
  taxIncluded: boolean
  /** 运费口径，如「含运至工地」「厂提不含运」 */
  freight?: string
  /** 价格所属期间 */
  period: string
  source: string
  url?: string
  note?: string
  /** 是否为江门本地口径 */
  local: boolean
  /** 检索关键词（口语、简称） */
  keywords?: string[]
}

export const PRICE_VERSION = "2025-Q4"

/**
 * 江门本地价格。
 *
 * 关键一条：改性 AC-13C 混合料 ≤480 元/吨，出自江门市市区公路局养护中心
 * 2025-09-08 的采购公告（S270 线路面改造），含税费与运输费——这是江门本地的
 * 实际采购上限，比任何二手信息价都可靠。注意这是「限价」不是「成交价」，
 * 实际成交通常在下浮 0~15% 区间。
 */
export const JIANGMEN_PRICES: MaterialPrice[] = [
  // ── 沥青混合料 ───────────────────────────────
  {
    id: "PR-AC13C",
    name: "改性沥青混合料",
    spec: "AC-13C（SBS 改性）",
    unit: "元/吨",
    low: 420,
    high: 480,
    region: "江门市蓬江区",
    kind: "限价",
    taxIncluded: true,
    freight: "含运至指定地点",
    period: "2025-09",
    source: "江门市市区公路局养护中心 S270 线路面改造沥青混合料采购公告",
    url: "https://www.jiangmen.gov.cn/jmglj/gkmlpt/content/3/3359/post_3359973.html",
    note: "公告明确综合单价不超过 480 元/吨（含税含运）；下限为本表按常规下浮估算的成交区间，非官方数",
    local: true,
    keywords: ["沥青混合料", "AC-13", "改性AC-13C", "沥青料", "成品料", "拌合料"],
  },
  {
    id: "PR-AC13",
    name: "沥青混凝土",
    spec: "AC-13（普通，非改性）",
    unit: "元/吨",
    low: 456,
    high: 456,
    region: "东莞市（珠三角可比）",
    kind: "限价",
    taxIncluded: true,
    freight: "含装车，不含运卸",
    period: "2025-02",
    source: "东莞交控集团道路桥梁设施维护项目沥青混凝土采购限价",
    url: "https://gyl.dgjtjt.com.cn/fjggg/23650.jhtml",
    note: "非江门口径，仅作同区域比价参照",
    local: false,
    keywords: ["AC-13", "普通沥青混凝土"],
  },
  {
    id: "PR-AC20",
    name: "沥青混凝土",
    spec: "AC-20（中粒式）",
    unit: "元/吨",
    low: 435,
    high: 435,
    region: "东莞市（珠三角可比）",
    kind: "限价",
    taxIncluded: true,
    freight: "含装车，不含运卸",
    period: "2025-02",
    source: "东莞交控集团道路桥梁设施维护项目沥青混凝土采购限价",
    url: "https://gyl.dgjtjt.com.cn/fjggg/23650.jhtml",
    note: "非江门口径，仅作同区域比价参照",
    local: false,
    keywords: ["AC-20", "中粒式", "下面层"],
  },
  {
    id: "PR-SMA13",
    name: "沥青玛蹄脂碎石混合料",
    spec: "SMA-13（辉绿岩）",
    unit: "元/吨",
    low: 593,
    high: 593,
    region: "东莞市（珠三角可比）",
    kind: "限价",
    taxIncluded: true,
    freight: "含装车，不含运卸",
    period: "2025-02",
    source: "东莞交控集团道路桥梁设施维护项目沥青混凝土采购限价",
    url: "https://gyl.dgjtjt.com.cn/fjggg/23650.jhtml",
    note: "非江门口径；SMA 因沥青用量大、需加纤维，单价比 AC 系列高约 30%",
    local: false,
    keywords: ["SMA", "SMA-13", "玛蹄脂", "辉绿岩"],
  },

  // ── 沥青 ────────────────────────────────────
  {
    id: "PR-BIT70",
    name: "道路石油沥青",
    spec: "重交 70#-A",
    unit: "元/吨",
    low: 2850,
    high: 2900,
    region: "广东市场",
    kind: "市场价",
    taxIncluded: true,
    freight: "厂提",
    period: "2025-12",
    source: "隆众资讯 广东市场沥青价格（12 月 30—31 日）",
    url: "https://nenghua.mysteel.com/a/25123111/99730F5548F973A7.html",
    note: "厂提价，不含运费；江门用沥青需另计约 60~120 元/吨罐车运费",
    local: false,
    keywords: ["重交沥青", "70#", "石油沥青", "基质沥青", "沥青"],
  },
  {
    id: "PR-BIT-SBS",
    name: "SBS 改性沥青",
    spec: "I-D",
    unit: "元/吨",
    low: 4495,
    high: 4495,
    region: "佛山市三水区（中标价）",
    kind: "中标价",
    taxIncluded: true,
    freight: "供货至采购人指定地点",
    period: "2025-11",
    source: "佛山市三水区公路养护中心 2025 年第一批改性沥青采购结果（1500 吨）",
    url: "https://www.ccgp.gov.cn/cggg/dfgg/zbgg/202511/t20251117_25706721.htm",
    note: "批量 1500 吨的成交价；小批量采购通常更高。非江门本地，但同属珠三角、同规格",
    local: false,
    keywords: ["改性沥青", "SBS", "SBS改性沥青", "I-D"],
  },

  // ── 水泥与混凝土 ─────────────────────────────
  {
    id: "PR-CEM425B",
    name: "普通硅酸盐水泥",
    spec: "P.O42.5 袋装",
    unit: "元/吨",
    low: 335,
    high: 335,
    region: "江门市",
    kind: "市场价",
    taxIncluded: true,
    freight: "厂提自提",
    period: "2025-12",
    source: "卓创资讯 江门地区水泥出库价（海螺粉磨站）",
    url: "https://www.sci99.com/sdprice/53124844.html",
    note: "现金含税自提；袋装比散装贵，小批量修补用袋装更方便",
    local: true,
    keywords: ["水泥", "P.O42.5", "袋装水泥", "普通硅酸盐水泥"],
  },
  {
    id: "PR-CEM425S",
    name: "普通硅酸盐水泥",
    spec: "P.O42.5R 散装",
    unit: "元/吨",
    low: 285,
    high: 332,
    region: "江门市",
    kind: "信息价",
    taxIncluded: true,
    freight: "厂提自提",
    period: "2025-12",
    source: "江门市 2025 年 12 月下半月钢材、水泥市场参考价（江门市工程造价站）",
    url: "https://www.jmgczj.com/",
    note: "下限为海螺执行价，上限为造价站含税参考价；散装需散装罐车运输",
    local: true,
    keywords: ["散装水泥", "P.O42.5R", "水泥"],
  },
  {
    id: "PR-CONC30",
    name: "商品混凝土",
    spec: "C30",
    unit: "元/m³",
    low: 394.66,
    high: 394.66,
    region: "江门市",
    kind: "信息价",
    taxIncluded: true,
    freight: "含 30 公里内运输",
    period: "2025-12",
    source: "江门市 2025 年 12 月下半月材料市场参考价（江门市工程造价站）",
    url: "https://www.jmgczj.com/",
    note: "不含泵送费；水泥路面换板、路缘石基础常用",
    local: true,
    keywords: ["商品混凝土", "混凝土", "C30", "砼"],
  },

  // ── 砂石集料 ─────────────────────────────────
  {
    id: "PR-SAND",
    name: "砂",
    spec: "路面用（堆方）",
    unit: "元/m³",
    low: 154,
    high: 154,
    region: "江门市",
    kind: "信息价",
    taxIncluded: true,
    freight: "到场价",
    period: "2025-01",
    source: "广东省 2025 年 1 月交通建设工程主要外购材料全省综合信息价",
    url: "https://www.gdjizhisha.com/news/hydt/144.html",
    note: "交通口径堆方价，与建筑砂口径不可直接换算",
    local: true,
    keywords: ["砂", "沙子", "路面用砂"],
  },
  {
    id: "PR-SAND-C",
    name: "中（粗）砂",
    spec: "混凝土、砂浆用（堆方）",
    unit: "元/m³",
    low: 164,
    high: 199,
    region: "江门市",
    kind: "信息价",
    taxIncluded: true,
    freight: "到场价",
    period: "2025-01/2025-09",
    source: "广东省交通建设工程材料信息价（江门 164）；台山市 2025 年 9 月材料信息价（199，除税）",
    url: "https://www.gdjizhisha.com/news/hydt/144.html",
    note: "下限为江门市级口径，上限为台山到场价；口径与税率不同，区间仅示意",
    local: true,
    keywords: ["中砂", "粗砂", "中粗砂"],
  },
  {
    id: "PR-GRAVEL",
    name: "碎石",
    spec: "5–40mm",
    unit: "元/m³",
    low: 196.67,
    high: 196.67,
    region: "江门台山市",
    kind: "信息价",
    taxIncluded: false,
    freight: "到场价（台城地区）",
    period: "2025-09",
    source: "台山市 2025 年 9 月份部分材料信息价格（台山市住建局）",
    url: "http://www.cnts.gov.cn/jmtsszjj/gkmlpt/content/3/3393/post_3393914.html",
    note: "除税价；碎石是沥青混合料与基层的主材，价格随矿山管控波动较大",
    local: true,
    keywords: ["碎石", "石子", "集料", "粗集料", "5-40"],
  },
  {
    id: "PR-STONE-CHIP",
    name: "石屑（石粉）",
    spec: "—",
    unit: "元/m³",
    low: 138.11,
    high: 138.11,
    region: "江门台山市",
    kind: "信息价",
    taxIncluded: false,
    freight: "到场价（台城地区）",
    period: "2025-09",
    source: "台山市 2025 年 9 月份部分材料信息价格（台山市住建局）",
    url: "http://www.cnts.gov.cn/jmtsszjj/gkmlpt/content/3/3393/post_3393914.html",
    note: "除税价；石屑常用作基层、微表处集料",
    local: true,
    keywords: ["石屑", "石粉", "机制砂粉"],
  },
  {
    id: "PR-MACHSAND",
    name: "机制砂",
    spec: "混凝土、砂浆用（堆方）",
    unit: "元/m³",
    low: 117,
    high: 117,
    region: "江门市",
    kind: "信息价",
    taxIncluded: true,
    freight: "到场价",
    period: "2025-01",
    source: "广东省 2025 年 1 月交通建设工程主要外购材料全省综合信息价",
    url: "https://www.gdjizhisha.com/news/hydt/144.html",
    note: "天然砂受限后机制砂是主要替代，级配与石粉含量需检验",
    local: true,
    keywords: ["机制砂", "人工砂"],
  },
  {
    id: "PR-RUBBLE",
    name: "片石",
    spec: "码方",
    unit: "元/m³",
    low: 78,
    high: 78,
    region: "江门市",
    kind: "信息价",
    taxIncluded: true,
    freight: "到场价",
    period: "2025-01",
    source: "广东省 2025 年 1 月交通建设工程主要外购材料全省综合信息价",
    url: "https://www.gdjizhisha.com/news/hydt/144.html",
    note: "用于路基换填、排水防护",
    local: true,
    keywords: ["片石", "块石", "毛石"],
  },

  // ── 裂缝处治材料 ─────────────────────────────
  {
    id: "PR-SEALANT",
    name: "灌缝胶",
    spec: "热熔型（改性沥青基）",
    unit: "元/吨",
    low: 2700,
    high: 5500,
    region: "广东市场",
    kind: "市场价",
    taxIncluded: true,
    freight: "到货价",
    period: "2025-11",
    source: "广东市场灌缝胶报价（联杰 2700 元/吨；广州朝辉 5500 元/吨）",
    note: "区间跨度大是因为品牌与温区型号不同：通用型约 2700，高温型/品牌货可达 5500。按 12.5kg/箱包装",
    local: false,
    keywords: ["灌缝胶", "密封胶", "灌缝料", "热熔胶", "沥青玛蹄脂"],
  },
  {
    id: "PR-SEAL-TAPE",
    name: "贴缝带",
    spec: "1.2–2.0mm",
    unit: "元/米",
    low: 1,
    high: 1,
    region: "广东市场",
    kind: "市场价",
    taxIncluded: true,
    freight: "到货价",
    period: "2025-11",
    source: "广东市场贴缝带报价（路铭工程材料）",
    note: "按延米计价，适用于细裂缝快速封闭，耐久性低于开槽灌缝",
    local: false,
    keywords: ["贴缝带", "抗裂贴", "压缝带"],
  },

  // ── 人工 ────────────────────────────────────
  {
    id: "PR-LABOR",
    name: "人工工日",
    spec: "广东省三类工资区",
    unit: "元/工日",
    low: 130.43,
    high: 130.43,
    region: "江门市",
    kind: "定额人工",
    taxIncluded: true,
    freight: undefined,
    period: "2025",
    source: "广东省公路工程造价文件编制取费（江门开平某养护项目实际采用，粤交基〔2022〕67 号口径）",
    note: "江门属三类工资区 130.43 元/工日；四类地区为 129.08 元/工日。编制概预算时以现行文件为准",
    local: true,
    keywords: ["人工", "工日", "人工费", "人工单价", "一天多少钱"],
  },
]

/**
 * 江门常用养护工艺的综合单价参考（元/m²）。
 *
 * ⚠️ 这不是定额，是「把材料 + 人工 + 机械按典型用量组合出来的量级参考」，
 * 用途只有一个：方案比选时判断哪个贵、差多少量级。正式报价必须套当地定额。
 */
export interface ProcessCostHint {
  id: string
  name: string
  unit: string
  low: number
  high: number
  note: string
}

export const PROCESS_COST_HINTS: ProcessCostHint[] = [
  {
    id: "PC-SEAL",
    name: "灌缝（不开槽）",
    unit: "元/延米",
    low: 8,
    high: 18,
    note: "按缝宽与灌缝胶用量估算；开槽灌缝约为其 2 倍",
  },
  {
    id: "PC-POTHOLE",
    name: "坑槽热补",
    unit: "元/m²",
    low: 160,
    high: 320,
    note: "按 4–6cm 深度、含切边与粘层油；深度每增 1cm 约增 20~30 元/m²",
  },
  {
    id: "PC-MICRO",
    name: "微表处",
    unit: "元/m²",
    low: 28,
    high: 55,
    note: "按 8–10mm 厚度；面积小于 2000m² 时单价上浮明显",
  },
  {
    id: "PC-SEALCOAT",
    name: "同步碎石封层",
    unit: "元/m²",
    low: 18,
    high: 35,
    note: "单层；双层或改性沥青结合料取上限",
  },
  {
    id: "PC-MILL",
    name: "铣刨重铺（4cm）",
    unit: "元/m²",
    low: 85,
    high: 160,
    note: "含铣刨、清扫、粘层、AC-13 摊铺碾压；不含基层处理与交通导改",
  },
]

/** 按关键词找价格条目（AI 问答与前端查询共用） */
export function findPrices(query: string): MaterialPrice[] {
  const q = (query || "").trim()
  if (!q) return []
  const hits: MaterialPrice[] = []
  for (const p of [...JIANGMEN_PRICES, ...PROCESS_COST_HINTS.map(hintToPrice)]) {
    const bag = [p.name, p.spec ?? "", ...(p.keywords ?? [])].join(" ")
    if (bag.includes(q) || (p.keywords ?? []).some((k) => q.includes(k))) hits.push(p)
  }
  return hits
}

function hintToPrice(h: ProcessCostHint): MaterialPrice {
  return {
    id: h.id,
    name: h.name,
    unit: h.unit,
    low: h.low,
    high: h.high,
    region: "江门市（量级参考）",
    kind: "市场价",
    taxIncluded: true,
    period: PRICE_VERSION,
    source: "本系统工艺库综合估算",
    note: h.note,
    local: true,
    keywords: [h.name],
  }
}

/** 一行格式化，给提示词与前端展示用 */
export function priceLine(p: MaterialPrice): string {
  const range = p.low === p.high ? `${p.low}` : `${p.low}–${p.high}`
  const tax = p.taxIncluded ? "含税" : "除税"
  const freight = p.freight ? `·${p.freight}` : ""
  return `${p.name}${p.spec ? `（${p.spec}）` : ""}：${range} ${p.unit}（${p.region}·${tax}${freight}·${p.period}）`
}

/** 注入系统提示词的价格摘要：只给江门本地口径，避免模型拿外地价当本地价 */
export function pricePromptBlock(): string {
  const local = JIANGMEN_PRICES.filter((p) => p.local)
  const lines = local.map((p) => `- ${priceLine(p)}｜来源：${p.source}`)
  return [
    "【江门本地材料价格｜可直接引用，但必须同时给出地区、口径与时间】",
    ...lines,
    "",
    "引用规则：",
    "1. 只能引用上面列出的数字，不得自行推算或补充未列出的单价。",
    "2. 必须带上「地区 + 含税/除税 + 期间」，例如「江门 2025 年 12 月，含税」——口径不明的数字在造价上没有意义。",
    "3. 区间价不要取平均数当结论，说清上下限分别对应什么情况。",
    "4. 正式报价必须说明「以实际询价 / 现行定额为准」，不得把参考价说成结算价。",
  ].join("\n")
}
