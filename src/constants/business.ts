import type { DiseaseType, TaskStatus } from '@/types'
import road1 from '@/assets/samples/road-1.svg'
import road2 from '@/assets/samples/road-2.svg'
import road3 from '@/assets/samples/road-3.svg'
import road4 from '@/assets/samples/road-4.svg'

export const ROAD_SAMPLE_IMAGES = [road1, road2, road3, road4]

export const DISEASE_LABELS: Record<DiseaseType, string> = {
  transverse: '横向裂缝',
  longitudinal: '纵向裂缝',
  alligator: '龟裂',
  pothole: '坑槽'
}

/* ------------------------------------------------------------------
   电光青 · 亮蓝（Neon Cyan / Blue）数据色板
   主色与页面 HUD、边框、按钮的青色同源，保证图表与页面色调统一；
   高亮度电光青提亮深底画面，去掉灰蒙蒙的低饱和感；
   亮蓝 / 青绿作第二、三系列，全部收敛在青—蓝连续色域。
   图表与影像标注共用同一套色。
   ------------------------------------------------------------------ */
export const DISEASE_COLORS: Record<DiseaseType, string> = {
  transverse: '#00D0F2',   // 电光青：主色，与页面 HUD 同源
  longitudinal: '#3B8CFF',  // 亮蓝：第二系列
  alligator: '#2AD9C0',     // 青绿：第三系列
  pothole: '#6FB4FF'        // 浅蓝：第四系列
}

export const TASK_STATUS_META: Record<TaskStatus, { label: string; color: string }> = {
  pending: { label: '待识别', color: '#C9A46B' },
  recognizing: { label: '识别中', color: '#7BA7DE' },
  reviewing: { label: '待复核', color: '#8E8BC4' },
  deciding: { label: '待决策', color: '#4FA8A0' },
  completed: { label: '已完成', color: '#63B89B' },
  failed: { label: '异常', color: '#C87E8C' }
}

/* 图表调色板：前四色与病害分类严格一致，后两色为同色域的浅青 / 亮蓝 */
export const CHART_PALETTE: string[] = [
  DISEASE_COLORS.transverse,
  DISEASE_COLORS.longitudinal,
  DISEASE_COLORS.alligator,
  DISEASE_COLORS.pothole,
  '#7AE0F5',
  '#4C8CFF'
]
