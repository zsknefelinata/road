<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import * as echarts from 'echarts'
import { CHART_PALETTE } from '@/constants/business'
import { themeMode } from '@/utils/theme'

const props = withDefaults(defineProps<{ option: echarts.EChartsOption; height?: string | number }>(), {
  height: 280
})

const emit = defineEmits<{ (e: 'chart-click', params: unknown): void }>()

const el = ref<HTMLElement>()
let chart: echarts.ECharts | null = null
let chartTheme: 'dark' | 'light' | null = null
let observer: ResizeObserver | null = null
let renderRaf = 0
let resizeRaf = 0

/* ------------------------------------------------------------------
   图表主题：坐标轴 / 网格 / 提示框随明暗主题切换；
   数据色板始终来自 CHART_PALETTE（深空钢蓝，不回退旧配色）。
   视觉参考：电光青高级信息图表 —— 深蓝近黑底、与页面 HUD 同源的
   电光青 / 亮蓝主色、清晰锐利的折线大圆点与数值标签、青色虚线网格、
   纯净柱体与细环；刻意不叠半透明面积与背景槽，避免画面发灰发糊。
   ------------------------------------------------------------------ */
const THEME_DARK = 'road-tech-dark'
const THEME_LIGHT = 'road-tech-light'

interface ChartTokens {
  axis: string
  weak: string
  grid: string
  line: string
  title: string
  panelDeep: string
  tooltipBg: string
  tooltipBorder: string
  tooltipShadow: string
  legendInactive: string
  axisPointer: string
  barTrack: string
}

const TOKENS: Record<'dark' | 'light', ChartTokens> = {
  dark: {
    axis: '#C2E8F5',
    weak: '#7FAEC0',
    grid: 'rgba(34, 211, 238, 0.16)',
    line: 'rgba(34, 211, 238, 0.24)',
    title: '#EAFBFF',
    panelDeep: '#0A1420',
    tooltipBg: 'rgba(6, 18, 28, 0.96)',
    tooltipBorder: 'rgba(34, 211, 238, 0.45)',
    tooltipShadow: 'box-shadow: 0 12px 30px rgba(0,0,0,.6); border-radius: 6px;',
    legendInactive: '#4A7A90',
    axisPointer: 'rgba(34, 211, 238, 0.6)',
    barTrack: 'rgba(34, 211, 238, 0.07)'
  },
  light: {
    axis: '#52657C',
    weak: '#8596A9',
    grid: '#E5E7EB',
    line: '#D8E2EE',
    title: '#16283C',
    panelDeep: '#FFFFFF',
    tooltipBg: 'rgba(255, 255, 255, 0.97)',
    tooltipBorder: 'rgba(74, 131, 181, 0.28)',
    tooltipShadow: 'box-shadow: 0 10px 28px rgba(22,40,60,.18); border-radius: 6px;',
    legendInactive: '#A9B6C6',
    axisPointer: 'rgba(74, 131, 181, 0.45)',
    barTrack: 'rgba(74, 131, 181, 0.055)'
  }
}

const makeTheme = (t: ChartTokens) => ({
  color: CHART_PALETTE,
  backgroundColor: 'transparent',
  textStyle: { fontFamily: 'inherit', color: t.axis },
  title: { textStyle: { color: t.title } },
  legend: { textStyle: { color: t.axis }, inactiveColor: t.legendInactive },
  tooltip: {
    backgroundColor: t.tooltipBg,
    borderColor: t.tooltipBorder,
    borderWidth: 1,
    confine: true,
    textStyle: { color: t.title, fontSize: 12 },
    extraCssText: t.tooltipShadow
  },
  axisPointer: {
    lineStyle: { color: t.axisPointer, width: 1, type: 'dashed' },
    crossStyle: { color: t.axisPointer, width: 1, type: 'dashed' }
  },
  categoryAxis: {
    axisLine: { show: true, lineStyle: { color: t.line } },
    axisTick: { show: false, lineStyle: { color: t.line } },
    axisLabel: { color: t.axis },
    splitLine: { show: false, lineStyle: { color: t.grid } }
  },
  valueAxis: {
    axisLine: { show: false, lineStyle: { color: t.line } },
    axisTick: { show: false },
    axisLabel: { color: t.axis },
    splitLine: { show: true, lineStyle: { color: t.grid, type: 'dashed' } }
  },
  pie: { label: { color: t.axis }, labelLine: { lineStyle: { color: t.line } } },
  gauge: { axisLine: { lineStyle: { color: [[1, t.line]] } }, axisLabel: { color: t.axis } }
})

echarts.registerTheme(THEME_DARK, makeTheme(TOKENS.dark))
echarts.registerTheme(THEME_LIGHT, makeTheme(TOKENS.light))

/* 兼容旧版写死的图表颜色：统一归一化，避免逐页改配置。
   除数据色外，页面里硬编码的深色网格/浅色文字也随主题翻转，
   否则浅色模式会出现「深线 + 浅字」看不清的情况。 */
const buildColorMap = (t: ChartTokens): Record<string, string> => ({
  /* 历史页面里的硬编码数据色：统一收敛到新电光色板，
     这样不必逐页改 option，也不会出现新旧色混搭 */
  '#8FB6E8': CHART_PALETTE[0],
  '#7BA7DE': CHART_PALETTE[0],
  '#5F7FB0': CHART_PALETTE[5],
  '#5FBDB4': CHART_PALETTE[1],
  '#A79FDC': CHART_PALETTE[2],
  '#8E8BC4': CHART_PALETTE[2],
  '#DCB37C': CHART_PALETTE[3],
  '#C9A46B': CHART_PALETTE[3],
  '#63B89B': CHART_PALETTE[4],
  /* 更早版本的默认色 */
  '#EEF0EE': t.grid,
  '#EEF0ED': t.grid,
  '#F3F4F6': t.panelDeep,
  '#6B7280': t.axis,
  '#9CA3AF': t.weak,
  '#2563EB': CHART_PALETTE[0],
  '#D97706': CHART_PALETTE[3],
  '#16A34A': CHART_PALETTE[4],
  '#DC2626': '#FB7185',
  '#7C3AED': CHART_PALETTE[2],
  '#0E7490': CHART_PALETTE[1],
  '#F5A524': CHART_PALETTE[3],
  '#34D399': CHART_PALETTE[4],
  '#FB7185': '#FB7185',
  '#A78BFA': CHART_PALETTE[2],
  '#38BDF8': CHART_PALETTE[0],
  '#22D3EE': CHART_PALETTE[0],
  /* 深色网格 / 面板 / 浅色文字：随明暗主题翻转 */
  '#152C46': t.grid,
  '#1C3A57': t.line,
  '#0A1320': t.panelDeep,
  '#CBE4F7': t.title,
  '#D5E7F8': t.title,
  '#9FC0DC': t.axis,
  '#8FA9C4': t.axis,
  '#E8FBFF': t.title,
  'rgba(217, 119, 6, 0.12)': 'rgba(34, 211, 238, 0.14)'
})

const normalizeColors = (value: unknown, t: ChartTokens): unknown => {
  if (typeof value === 'string') {
    let out = value
    for (const [from, to] of Object.entries(buildColorMap(t))) out = out.split(from).join(to)
    return out
  }
  if (Array.isArray(value)) return value.map((item) => normalizeColors(item, t))
  if (value && typeof value === 'object') {
    // ECharts 渐变对象等类实例保持原型，避免被拍平成普通对象后失效
    if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) return value
    const result: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) result[key] = normalizeColors(item, t)
    return result
  }
  return value
}

/* 色阶工具：由基色生成「高亮顶 → 本色 → 暗底」的同色相渐变，
   模拟参考图里柱状图顶部的霓虹高光，避免纯色平铺的廉价感 */
const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)))
const shift = (hex: string, k: number): string | null => {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return null
  const n = parseInt(m[1], 16)
  return `rgb(${clamp(((n >> 16) & 255) * k)}, ${clamp(((n >> 8) & 255) * k)}, ${clamp((n & 255) * k)})`
}
const gradient = (hex: string, vertical = false): echarts.graphic.LinearGradient | null => {
  const hi = shift(hex, 1.3)
  const mid = shift(hex, 1.0)
  const low = shift(hex, 0.72)
  if (!hi || !mid || !low) return null
  return new echarts.graphic.LinearGradient(0, 0, vertical ? 0 : 1, 1, [
    { offset: 0, color: hi },
    { offset: 0.12, color: mid },
    { offset: 1, color: low }
  ])
}

const isHex = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v)

const toRgba = (hex: string, alpha: number): string | null => {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return null
  const n = parseInt(m[1], 16)
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`
}

/* 解析系列实际使用的颜色：优先 series.itemStyle / lineStyle.color，
   其次 data[].itemStyle.color，再回退到 option.color 与统一色板。 */
const resolveColor = (s: Record<string, any>, index: number, palette: string[]): string | null => {
  if (s.itemStyle && isHex(s.itemStyle.color)) return s.itemStyle.color
  if (s.lineStyle && isHex(s.lineStyle.color)) return s.lineStyle.color
  if (Array.isArray(s.data)) {
    for (const d of s.data) {
      if (d && typeof d === 'object' && d.itemStyle && isHex(d.itemStyle.color)) return d.itemStyle.color
    }
  }
  if (isHex(palette[index])) return palette[index]
  if (isHex(CHART_PALETTE[index % CHART_PALETTE.length])) return CHART_PALETTE[index % CHART_PALETTE.length]
  return null
}

/* 面积渐变：顶部可见、底部透明，深色更亮、浅色更克制 */
const areaGradient = (hex: string, isDark: boolean): echarts.graphic.LinearGradient =>
  new echarts.graphic.LinearGradient(0, 0, 0, 1, [
    { offset: 0, color: toRgba(hex, isDark ? 0.22 : 0.12) || hex },
    { offset: 0.55, color: toRgba(hex, isDark ? 0.07 : 0.035) || hex },
    { offset: 1, color: toRgba(hex, 0.005) || hex }
  ])

/* 渲染前统一增强：折线发光 + 发光端点 + 渐变面积、柱状霓虹渐变 +
   背景槽 + 顶部发光、饼图发光扇区、散点光晕。只作用于 normalizeColors
   产出的新对象，不会污染页面里的 computed option；数据值完全不变。 */
const enhanceSeries = (option: echarts.EChartsOption, t: ChartTokens, mode: 'dark' | 'light') => {
  const isDark = mode === 'dark'
  const root = option as unknown as Record<string, unknown>
  const raw = root.series
  const list: Record<string, any>[] = (Array.isArray(raw) ? raw : raw ? [raw] : [])
    .filter((s): s is Record<string, any> => !!s && typeof s === 'object')
  const palette: string[] = Array.isArray(root.color) ? (root.color as string[]) : CHART_PALETTE

  // 横向条形图（yAxis 为 category）圆角朝右，纵向柱图圆角朝上
  const yAxes = root.yAxis
  const yList: Record<string, any>[] = (Array.isArray(yAxes) ? yAxes : yAxes ? [yAxes] : [])
    .filter((a): a is Record<string, any> => !!a && typeof a === 'object')
  const horizontal = yList.some((a) => a.type === 'category')
  const barRadius = horizontal ? [0, 4, 4, 0] : [4, 4, 0, 0]

  list.forEach((s, index) => {
    const hex = resolveColor(s, index, palette)
    const glow = (a: number) => (hex ? toRgba(hex, a) || 'transparent' : 'transparent')
    s.animationDuration = 620
    s.animationEasing = 'cubicOut'

    if (s.type === 'line') {
      const pointCount = Array.isArray(s.data) ? s.data.length : 0
      const dense = pointCount > 14
      s.smooth = s.smooth !== false
      s.symbol = 'circle'
      s.showSymbol = true
      // 参考图：点少时是大号发光圆点；点多时自动收小避免糊成一团
      s.symbolSize = dense ? 6 : 13
      if (hex) {
        s.lineStyle = {
          ...(s.lineStyle || {}),
          color: hex,
          width: typeof s.lineStyle?.width === 'number' ? s.lineStyle.width : (isDark ? 2.4 : 2.2),
          cap: 'round',
          shadowColor: glow(isDark ? 0.3 : 0.1),
          shadowBlur: isDark ? 5 : 2,
          shadowOffsetY: 0
        }
        s.itemStyle = {
          ...(s.itemStyle || {}),
          color: hex,
          borderColor: isDark ? '#E8FAFF' : '#FFFFFF',
          borderWidth: dense ? 1 : 2,
          shadowColor: glow(isDark ? 0.55 : 0.18),
          shadowBlur: isDark ? 7 : 3
        }
        // 只有页面显式声明了 areaStyle 才绘制，避免多系列渐变叠加糊成一片
        if (s.areaStyle) s.areaStyle = { ...s.areaStyle, color: areaGradient(hex, isDark), opacity: 1 }
      }
      if (!dense && pointCount > 0) {
        s.label = {
          ...(s.label || {}),
          show: true,
          position: 'top',
          distance: 8,
          color: t.title,
          fontSize: 11,
          fontWeight: 600
        }
      }
      s.emphasis = { ...(s.emphasis || {}), focus: 'series' }
    }

    if (s.type === 'bar') {
      if (hex) {
        const g = gradient(hex, true)
        s.itemStyle = {
          ...(s.itemStyle || {}),
          ...(g ? { color: g } : {}),
          borderRadius: s.itemStyle?.borderRadius || barRadius,
          borderColor: 'transparent',
          borderWidth: 0,
          shadowColor: glow(isDark ? 0.25 : 0.1),
          shadowBlur: isDark ? 4 : 2,
          shadowOffsetY: 0
        }
      }
      // 不画半透明背景槽：深底上会形成一排灰柱，让画面发灰发糊
      s.showBackground = false
      if (!s.stack) {
        const count = Array.isArray(s.data) ? s.data.length : 0
        if (count > 0 && count <= 12) {
          s.label = {
            ...(s.label || {}),
            show: true,
            position: horizontal ? 'right' : 'top',
            distance: 6,
            color: t.axis,
            fontSize: 10
          }
        }
      }
      if (Array.isArray(s.data)) {
        s.data = s.data.map((d: unknown) => {
          const obj: Record<string, any> = d && typeof d === 'object' ? { ...(d as object) } : { value: d }
          // 同组柱子统一使用系列主色，只有显式指定颜色的项才单独特化
          const c = obj.itemStyle && isHex(obj.itemStyle.color)
            ? obj.itemStyle.color
            : hex
          if (c) {
            const g = gradient(c, true)
            obj.itemStyle = {
              ...(obj.itemStyle || {}),
              ...(g ? { color: g } : {}),
              borderRadius: obj.itemStyle?.borderRadius || barRadius,
              shadowColor: toRgba(c, isDark ? 0.25 : 0.1) || 'transparent',
              shadowBlur: isDark ? 4 : 2
            }
          }
          return obj
        })
      }
      s.emphasis = { ...(s.emphasis || {}), focus: 'series' }
    }

    if (s.type === 'pie' && Array.isArray(s.data)) {
      s.data = s.data.map((d: unknown, i: number) => {
        const base: Record<string, any> = d && typeof d === 'object' ? { ...(d as object) } : { value: d }
        const explicit = base.itemStyle?.color
        const c = isHex(explicit) ? explicit : (isHex(palette[i]) ? palette[i] : CHART_PALETTE[i % CHART_PALETTE.length])
        const g = gradient(c)
        base.itemStyle = {
          ...(base.itemStyle || {}),
          ...(g ? { color: g } : {}),
          borderColor: isDark ? 'rgba(255, 255, 255, 0.10)' : 'rgba(255, 255, 255, 0.9)',
          borderWidth: 1,
          borderRadius: 3,
          shadowColor: toRgba(isHex(c) ? c : '#00D0F2', isDark ? 0.32 : 0.12) || 'transparent',
          shadowBlur: isDark ? 6 : 3
        }
        return base
      })
      s.radius = ['58%', '76%']
      s.center = s.center || ['50%', '46%']
      s.avoidLabelOverlap = true
      s.label = {
        ...(s.label || {}),
        show: true,
        position: 'outside',
        formatter: '{d}%',
        color: t.axis,
        fontSize: 11
      }
      s.labelLine = {
        ...(s.labelLine || {}),
        show: true,
        length: 10,
        length2: 12,
        lineStyle: { color: t.line, width: 1 }
      }
      s.emphasis = { ...(s.emphasis || {}), scale: true, scaleSize: 6 }
    }

    if (s.type === 'scatter' && hex) {
      s.itemStyle = {
        ...(s.itemStyle || {}),
        color: hex,
        borderColor: glow(0.9),
        borderWidth: 1,
        shadowColor: glow(isDark ? 0.3 : 0.12),
        shadowBlur: isDark ? 6 : 3
      }
    }
  })
}

const currentMode = () => (themeMode.value === 'light' ? 'light' : 'dark')

const render = () => {
  if (!el.value) return
  const mode = currentMode()
  if (chart && chartTheme !== mode) {
    chart.dispose()
    chart = null
    chartTheme = null
  }
  if (!chart) {
    chart = echarts.init(el.value, mode === 'light' ? THEME_LIGHT : THEME_DARK)
    chartTheme = mode
    chart.on('click', (params) => emit('chart-click', params))
  }
  const t = TOKENS[mode]
  try {
    const normalized = normalizeColors(props.option, t) as echarts.EChartsOption
    enhanceSeries(normalized, t, mode)
    chart.setOption(normalized, { notMerge: true })
  } catch (err) {
    /* 单张图配置异常必须就地吞掉：以前「待处理事项」缺坐标轴时，
       异常从 mounted 钩子冒泡会打断 Vue 的更新调度，导致整页卡死。 */
    console.warn('[BaseChart] 图表配置渲染失败，已跳过该图表：', err)
    try { chart.clear() } catch { /* 实例已失效时忽略 */ }
  }
}

/* watcher 与 ResizeObserver 都合并到下一帧，避免一次数据变更触发多轮全量重绘 */
const scheduleRender = () => {
  if (renderRaf) return
  renderRaf = window.requestAnimationFrame(() => { renderRaf = 0; render() })
}
const resize = () => {
  if (!chart || resizeRaf) return
  resizeRaf = window.requestAnimationFrame(() => { resizeRaf = 0; chart?.resize() })
}

onMounted(() => {
  render()
  if (typeof ResizeObserver !== 'undefined' && el.value) {
    observer = new ResizeObserver(resize)
    observer.observe(el.value)
  }
  window.addEventListener('resize', resize)
})

watch(() => props.option, scheduleRender, { deep: true, flush: 'post' })
watch(themeMode, render)

onBeforeUnmount(() => {
  observer?.disconnect()
  observer = null
  window.removeEventListener('resize', resize)
  if (renderRaf) window.cancelAnimationFrame(renderRaf)
  if (resizeRaf) window.cancelAnimationFrame(resizeRaf)
  chart?.dispose()
  chart = null
  chartTheme = null
})
</script>

<template>
  <div ref="el" class="base-chart" :style="{ height: typeof height === 'number' ? height + 'px' : height }" />
</template>

<style scoped>
.base-chart {
  width: 100%;
  min-height: 180px;
}
</style>
