/**
 * 标准白名单。
 *
 * 为什么需要一份白名单：项目此前出现过「JT/T 1492-2023《公路养护工程碳排放核算标准》」
 * 这种不存在的标准号（该编号实际是《散货连续装船机安全要求》）。AI 只要编一个标准号，
 * 整份材料的可信度就没了。所以：
 *   - 知识卡只能引用这里登记过的标准（填错直接抛错）；
 *   - 模型回答里出现的标准号必须能在这里匹配到，否则被输出闸门删掉。
 *
 * 登记原则：只登记能确认存在的。不确定年份的只写标准号，不猜年份。
 */

export interface Standard {
  /** 标准号（不含年份），如 "JTG 5210" */
  code: string
  /** 完整编号（含年份），如 "JTG 5210-2018"；法律类留空 */
  full?: string
  name: string
  /** 实施日期或发布年份 */
  effective?: string
  note?: string
}

export const STANDARDS: Standard[] = [
  // ── 公路技术状况与养护 ──
  {
    code: "JTG 5210",
    full: "JTG 5210-2018",
    name: "公路技术状况评定标准",
    effective: "2019-05-01",
    note: "病害分类、损坏权重、PCI/RQI 等指标的评定依据",
  },
  {
    code: "JTG 5142",
    full: "JTG 5142-2015",
    name: "公路沥青路面养护技术规范",
    effective: "2015-09-01",
    note: "养护工艺选择、适用范围、施工要求的依据",
  },
  {
    code: "JTG H10",
    full: "JTG H10-2009",
    name: "公路养护技术规范",
    effective: "2009-12-01",
    note: "养护分类（小修保养/中修/大修）与一般规定",
  },
  {
    code: "JTG 5220",
    full: "JTG 5220-2020",
    name: "公路养护工程质量检验评定标准",
    effective: "2020-09-01",
    note: "养护工程验收与质量评定依据",
  },

  // ── 设计与施工 ──
  {
    code: "JTG F40",
    full: "JTG F40-2004",
    name: "公路沥青路面施工技术规范",
    effective: "2004-11-01",
    note: "混合料类型、级配、拌合摊铺碾压温度、压实度要求",
  },
  {
    code: "JTG D50",
    full: "JTG D50-2017",
    name: "公路沥青路面设计规范",
    effective: "2017-12-01",
    note: "结构层组合、设计指标、交通荷载分级",
  },
  {
    code: "JTG 3450",
    full: "JTG 3450-2019",
    name: "公路路基路面现场测试规程",
    effective: "2019-12-01",
    note: "弯沉、平整度、构造深度、压实度等现场检测方法",
  },
  {
    code: "JTG B01",
    full: "JTG B01-2014",
    name: "公路工程技术标准",
    effective: "2015-01-01",
    note: "公路等级划分、设计速度、车道宽度",
  },

  // ── 城镇道路 ──
  {
    code: "CJJ 36",
    full: "CJJ 36-2016",
    name: "城镇道路养护技术规范",
    effective: "2016-12-01",
    note: "城市道路养护等级、病害处治、巡查频率",
  },
  {
    code: "CJJ 1",
    full: "CJJ 1-2008",
    name: "城镇道路工程施工与质量验收规范",
    effective: "2008-09-01",
    note: "城市道路施工与验收",
  },
  {
    code: "GB 5768.3",
    full: "GB 5768.3-2009",
    name: "道路交通标志和标线 第3部分：道路交通标线",
    effective: "2009-07-01",
    note: "标线设置与反光要求",
  },

  // ── 碳排放核算（均为报告附录列明的现行标准）──
  {
    code: "GB/T 51366",
    full: "GB/T 51366-2019",
    name: "建筑碳排放计算标准",
    effective: "2019-12-01",
    note: "附录 A 燃料、附录 C 施工机械台班、附录 D 建材因子、附录 E 运输。⚠ 本标准对象是建筑，用在公路养护上属跨领域借用材料/运输/台班因子，引用时必须说明这一点，不能写成『公路工程专用因子』",
  },
  {
    code: "T/CHTS 10219",
    full: "T/CHTS 10219-2025",
    name: "沥青路面全生命周期碳排放核算指南",
    effective: "2025-06-06",
    note: "含养护工程碳排放核算专章",
  },
  {
    code: "T/CHTS 10199",
    full: "T/CHTS 10199-2025",
    name: "公路工程施工阶段碳排放核算指南",
    effective: "2025-04-07",
    note: "定额基准加实测校准",
  },
  {
    code: "DB34/T 4990",
    full: "DB34/T 4990-2025",
    name: "公路生命周期碳排放核算标准",
    effective: "2025-02-24",
    note: "明确活动数据优先采用加油台账、电表读数、工程计量清单等一手资料",
  },

  // ── 内部来源标记（不是标准，用于“没有标准可引”的条目，保证出处字段不空）──
  { code: "KB", name: "系统知识库", note: "内部标记：该条目无对应标准条款，依据为行业通用做法" },

  // ── 法律法规（无标准号，按名称登记）──
  { code: "公路法", name: "中华人民共和国公路法" },
  { code: "公路安全保护条例", name: "公路安全保护条例" },
  { code: "道路交通安全法", name: "中华人民共和国道路交通安全法" },
  { code: "建设工程质量管理条例", name: "建设工程质量管理条例" },
]

const BY_CODE = new Map<string, Standard>()
for (const s of STANDARDS) {
  BY_CODE.set(s.code, s)
  if (s.full) BY_CODE.set(s.full, s)
}

/** 按标准号（含或不含年份）取登记信息；未登记返回 null */
export function refOf(code: string): { code: string; name: string; version?: string } | null {
  const s = BY_CODE.get(code)
  if (!s) return null
  return { code: s.full || s.code, name: s.name, version: s.effective }
}

/** 供输出闸门使用：把标准号规范成可比对的形式（去空格、全角转半角、破折号统一） */
export function normalizeStandardCode(raw: string): string {
  return raw
    .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/\s+/g, "")
    .toUpperCase()
}

const WHITELIST = STANDARDS.map((s) => ({
  prefix: normalizeStandardCode(s.code),
  full: s.full ? normalizeStandardCode(s.full) : "",
}))

const YEAR_SUFFIX = /-\d{2,4}$/

/**
 * 判断一个标准号是否在白名单内。
 *
 * 两条规则，缺一不可：
 * 1. **不带年份**：与登记标准号一致即通过（「JTG 5210」可以，正文里常这么简写）。
 * 2. **带年份**：必须与登记全称逐字一致（「JTG 5210-2018」通过，「JTG 5210-2019」不通过）。
 *
 * 旧版只做了“去掉年份再比对”，结果是把年份写错也放行——而年份写错比编号写错更难被发现，
 * 是模型最典型的一种幻觉（标准换版时把年份“顺手”往后推一年）。
 */
export function isKnownStandard(raw: string): boolean {
  const token = normalizeStandardCode(raw)
  if (!token) return false
  if (YEAR_SUFFIX.test(token)) {
    return WHITELIST.some((w) => w.full === token)
  }
  return WHITELIST.some((w) => w.prefix === token)
}
