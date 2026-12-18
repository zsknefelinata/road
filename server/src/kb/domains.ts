/**
 * 领域归组。
 *
 * 为什么需要它：卡片上的 `domain` 是给作者分类用的，粒度很细（「病害识别」「病害判断」
 * 「病害成因」「形状特征」各算一类，一共 28 个）。细粒度对写作友好，但对“按主题浏览”
 * 和“统计覆盖面”是灾难——28 个格子每个都只有十几条，看不出哪块薄。
 *
 * 这里维护一层稳定的 9 组分类：卡片数据不用改，检索不受影响，
 * 前端分组、覆盖率统计、金标集评估都按这一层走。
 */

export const DOMAIN_GROUPS: Record<string, string[]> = {
  病害识别: ["病害识别", "病害判断", "病害成因", "形状特征", "桥梁", "拍照上报", "修复时机"],
  养护工艺: ["养护工艺", "修复工艺", "施工验收", "施工与扰民"],
  材料: ["材料"],
  检测评定: ["检测评定", "工程量", "费用"],
  碳核算: ["碳核算", "低碳环保"],
  法规安全: ["法律法规", "法规标准", "安全", "投诉", "出行", "道路建设"],
  常见误区: ["常见误区"],
  平台操作: ["平台使用", "能力介绍", "拒答"],
  粤语口语: ["粤语口语"],
}

/** 兜底组：出现了没登记的 domain，一律归到这里（lint 会提醒补登记） */
export const OTHER_GROUP = "其他"

const LOOKUP = new Map<string, string>()
for (const [group, members] of Object.entries(DOMAIN_GROUPS)) {
  for (const m of members) LOOKUP.set(m, group)
}

export function groupOf(domain: string): string {
  return LOOKUP.get(domain) ?? OTHER_GROUP
}

/** 判断某个细粒度 domain 是否已在归组表里登记 */
export function isMappedDomain(domain: string): boolean {
  return LOOKUP.has(domain)
}
