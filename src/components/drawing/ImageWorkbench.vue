<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Download, RotateCcw, ZoomIn, ZoomOut } from 'lucide-vue-next'
import { ElMessage } from 'element-plus'
import type { DetectionItem } from '@/types'
import { DISEASE_COLORS, DISEASE_LABELS } from '@/constants/business'

const props = withDefaults(defineProps<{
  imageUrl: string
  mode: 'original' | 'enhanced' | 'overlay'
  overlayItems?: DetectionItem[]
  enhance?: boolean
}>(), {
  overlayItems: () => [],
  enhance: false
})

const stage = ref<HTMLElement>()
const imgRef = ref<HTMLImageElement>()
const scale = ref(1)
const fitScale = ref(1)
const userAdjusted = ref(false)
const tx = ref(0)
const ty = ref(0)
const dragging = ref(false)
let observer: ResizeObserver | null = null
let startX = 0
let startY = 0
let originX = 0
let originY = 0

// 画布固定尺寸
const CANVAS_W = 800
const CANVAS_H = 600

// 图片实际自然尺寸
const imgNaturalW = ref(CANVAS_W)
const imgNaturalH = ref(CANVAS_H)

const onImgLoad = () => {
  if (imgRef.value && imgRef.value.naturalWidth) {
    imgNaturalW.value = imgRef.value.naturalWidth
    imgNaturalH.value = imgRef.value.naturalHeight
  }
}

// 计算图片在画布内的完整显示尺寸与居中偏移。
// 用 contain 而不是 cover：cover 会把竖拍照片的上下裁掉一大块，
// 被裁掉的区域里如果有轮廓，看起来就像"轮廓画到图外面"。
const coverMetrics = computed(() => {
  const nw = imgNaturalW.value || CANVAS_W
  const nh = imgNaturalH.value || CANVAS_H
  const scaleFactor = Math.min(CANVAS_W / nw, CANVAS_H / nh)
  const rw = nw * scaleFactor
  const rh = nh * scaleFactor
  const ox = (CANVAS_W - rw) / 2
  const oy = (CANVAS_H - rh) / 2
  return { rw, rh, ox, oy }
})

/* 画布以 left/top:50% 定位，必须再回退自身宽高的一半才能真正居中。
   之前缺少 -50% 偏移，导致画布左上角钉在容器中心，图片只露出右下角一块。
   缩放以元素中心为原点，平移与缩放叠加后仍保持居中。 */
const transformStyle = computed(
  () => `translate(calc(-50% + ${tx.value}px), calc(-50% + ${ty.value}px)) scale(${scale.value})`
)
const showOverlay = computed(() => (props.mode === 'overlay' || props.enhance) && props.overlayItems.length > 0)
const visibleOverlay = computed(() => props.overlayItems.filter((item) => item.status !== 'false_positive'))

// 带孔洞的轮廓：外轮廓 + 孔洞拼成一条 path，配合 fill-rule="evenodd" 挖洞。
// 裂缝围成环时，中间完好路面必须被挖掉，否则会糊成一大块实心（面积虚高 ~86%）。
const toSvgPath = (item: DetectionItem) => {
  const { rw, rh, ox, oy } = coverMetrics.value
  const ring = (pts: { x: number; y: number }[]) =>
    pts.map((p) => `${(p.x * rw + ox).toFixed(1)},${(p.y * rh + oy).toFixed(1)}`).join(' L ')
  const comps = item.polygons?.length ? item.polygons : [{ outer: item.polygon, holes: [] }]
  return comps
    .map((c) => {
      const rings = [c.outer, ...(c.holes || [])].filter((r) => r && r.length >= 3)
      return rings.map((r) => `M ${ring(r)} Z`).join(' ')
    })
    .join(' ')
}

const labelPos = (item: DetectionItem) => {
  const { rw, rh, ox, oy } = coverMetrics.value
  return {
    x: item.polygon[0].x * rw + ox,
    y: item.polygon[0].y * rh + oy - 8
  }
}

const zoom = (factor: number) => {
  userAdjusted.value = true
  scale.value = Math.min(3, Math.max(0.4, scale.value * factor))
}

const reset = () => {
  userAdjusted.value = false
  scale.value = fitScale.value
  tx.value = 0
  ty.value = 0
}

/* 打开时按容器尺寸算一个「完整可见」的适配比例：
   画布固定 800×600，工作台高度 600，若直接用 100% 会上下溢出，
   看起来就像图片被推到右下角。适配后画布中心仍严格落在容器中心。 */
const fitCanvas = () => {
  const box = stage.value
  if (!box || !box.clientWidth || !box.clientHeight) return
  const gutter = 16
  const next = Math.min(
    1,
    (box.clientWidth - gutter * 2) / CANVAS_W,
    (box.clientHeight - gutter * 2) / CANVAS_H
  )
  fitScale.value = Math.max(0.2, Number.isFinite(next) ? next : 1)
  if (!userAdjusted.value) {
    scale.value = fitScale.value
    tx.value = 0
    ty.value = 0
  }
}

const onWheel = (event: WheelEvent) => {
  userAdjusted.value = true
  zoom(event.deltaY < 0 ? 1.12 : 0.9)
}

const onPointerDown = (event: PointerEvent) => {
  dragging.value = true
  startX = event.clientX
  startY = event.clientY
  originX = tx.value
  originY = ty.value
  stage.value?.setPointerCapture(event.pointerId)
}

const onPointerMove = (event: PointerEvent) => {
  if (!dragging.value) return
  if (Math.hypot(event.clientX - startX, event.clientY - startY) > 2) userAdjusted.value = true
  tx.value = originX + (event.clientX - startX)
  ty.value = originY + (event.clientY - startY)
}

const onPointerUp = () => {
  dragging.value = false
}

onMounted(() => {
  fitCanvas()
  if (typeof ResizeObserver !== 'undefined' && stage.value) {
    observer = new ResizeObserver(fitCanvas)
    observer.observe(stage.value)
  }
  window.addEventListener('resize', fitCanvas)
})

onBeforeUnmount(() => {
  observer?.disconnect()
  observer = null
  window.removeEventListener('resize', fitCanvas)
})

// 切换图片时同样从正中、完整可见开始，并重新读一次真实尺寸。
// 图片命中浏览器缓存时 @load 可能不再触发，这里兜底读 imgRef.complete，
// 否则 coverMetrics 会按 800×600 算，竖图的轮廓会被纵向压扁错位。
watch(() => props.imageUrl, () => {
  imgNaturalW.value = CANVAS_W
  imgNaturalH.value = CANVAS_H
  reset()
  nextTick(() => {
    if (imgRef.value?.complete) onImgLoad()
  })
})

// ── 导出标注图 ────────────────────────────────────────────────
// 把「原图 + 掩膜轮廓 + 类别标签」按原始分辨率合成一张 PNG 下载。
// 注意：这里刻意不使用页面上的显示尺寸，而是用 naturalWidth/naturalHeight，
// 保证导出的图不裁切、不缩放。
const exporting = ref(false)

const downloadAnnotated = async () => {
  const img = imgRef.value
  if (!img || !img.naturalWidth) {
    ElMessage.warning('图片还在加载，请稍后再试')
    return
  }
  const items = visibleOverlay.value.filter((item) => item.polygon?.length)
  if (!items.length) {
    ElMessage.warning('当前图片没有可导出的病害轮廓')
    return
  }

  exporting.value = true
  try {
    const W = img.naturalWidth
    const H = img.naturalHeight
    const stripH = Math.max(44, Math.round(H * 0.032))

    const canvas = document.createElement('canvas')
    canvas.width = W
    canvas.height = H + stripH
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('无法创建画布')

    ctx.drawImage(img, 0, 0, W, H)

    const lineW = Math.max(2, Math.round(Math.min(W, H) / 320))
    const fontSize = Math.max(14, Math.round(Math.min(W, H) / 34))

    for (const item of items) {
      const color = DISEASE_COLORS[item.type]
      const comps = item.polygons?.length ? item.polygons : [{ outer: item.polygon, holes: [] }]

      for (const comp of comps) {
        ctx.beginPath()
        for (const ring of [comp.outer, ...(comp.holes || [])]) {
          if (!ring || ring.length < 3) continue
          ring.forEach((point, idx) => {
            const x = point.x * W
            const y = point.y * H
            if (idx === 0) ctx.moveTo(x, y)
            else ctx.lineTo(x, y)
          })
          ctx.closePath()
        }

        // evenodd：孔洞被挖空，避免把环内完好路面一起涂掉
        ctx.globalAlpha = 0.26
        ctx.fillStyle = color
        ctx.fill('evenodd')
        ctx.globalAlpha = 1
        ctx.strokeStyle = color
        ctx.lineWidth = lineW
        ctx.stroke()
      }

      // 类别标签（带底色，压在图片上也看得清）
      const label = DISEASE_LABELS[item.type]
      ctx.font = `600 ${fontSize}px system-ui, "Microsoft YaHei", sans-serif`
      const textW = ctx.measureText(label).width
      const anchor = item.polygon[0]
      const lx = Math.min(Math.max(anchor.x * W, 4), W - textW - 12)
      const ly = Math.max(anchor.y * H - fontSize * 0.7, fontSize + 4)
      ctx.globalAlpha = 0.88
      ctx.fillStyle = color
      ctx.fillRect(lx - 5, ly - fontSize, textW + 10, fontSize + 7)
      ctx.globalAlpha = 1
      ctx.fillStyle = '#FFFFFF'
      ctx.fillText(label, lx, ly + 1)
    }

    // 底部信息条：谁看这张图都能知道出自哪套系统、几处病害
    ctx.fillStyle = '#111827'
    ctx.fillRect(0, H, W, stripH)
    const infoSize = Math.max(12, Math.round(stripH * 0.33))
    ctx.font = `500 ${infoSize}px system-ui, "Microsoft YaHei", sans-serif`
    ctx.fillStyle = '#F3F4F6'
    ctx.textBaseline = 'middle'
    const stamp = new Date().toLocaleString('zh-CN', { hour12: false })
    ctx.fillText(`检出 ${items.length} 处病害｜轮廓掩膜标注｜${stamp}`, Math.round(stripH * 0.4), H + stripH / 2)

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((result) => resolve(result), 'image/png')
    )
    if (!blob) throw new Error('图片合成失败')

    const baseName = (props.imageUrl.split('/').pop() || 'road').replace(/\.[^.]+$/, '')
    const objectUrl = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = objectUrl
    link.download = `${baseName}_mask.png`
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    setTimeout(() => URL.revokeObjectURL(objectUrl), 5000)

    ElMessage.success(`已导出标注图（${items.length} 处轮廓）`)
  } catch (error) {
    ElMessage.error('导出失败：' + (error instanceof Error ? error.message : String(error)))
  } finally {
    exporting.value = false
  }
}
</script>

<template>
  <div class='image-workbench'>
    <div
      ref='stage'
      class='stage'
      @wheel.prevent='onWheel'
      @pointerdown='onPointerDown'
      @pointermove='onPointerMove'
      @pointerup='onPointerUp'
      @pointerleave='onPointerUp'
    >
      <div class='stage-canvas' :style='{ transform: transformStyle }'>
        <img ref='imgRef' :src='imageUrl' draggable='false' alt='路面病害样本' @load='onImgLoad' />
        <svg v-if='showOverlay' class='overlay-layer' :viewBox='`0 0 ${CANVAS_W} ${CANVAS_H}`'>
          <path
            v-for='item in visibleOverlay'
            :key='item.id'
            :d='toSvgPath(item)'
            :fill='DISEASE_COLORS[item.type]'
            fill-opacity='0.24'
            fill-rule='evenodd'
            :stroke='DISEASE_COLORS[item.type]'
            stroke-width='2'
          />
          <text
            v-for='item in visibleOverlay'
            :key='item.id + "-label"'
            :x='labelPos(item).x'
            :y='labelPos(item).y'
            :fill='DISEASE_COLORS[item.type]'
            font-size='14'
            font-weight='600'
          >
            {{ DISEASE_LABELS[item.type] }}
          </text>
        </svg>
      </div>
      <div class='mode-badge' :class='mode'>{{ mode === 'overlay' ? '掩码叠加' : mode === 'enhanced' ? '增强图' : '原图' }}</div>
      <div class='canvas-hint'>拖拽平移 · 滚轮缩放</div>
    </div>
    <div class='toolbar'>
      <el-tooltip content='放大' placement='top'>
        <el-button circle @click='zoom(1.12)'><ZoomIn :size='16' /></el-button>
      </el-tooltip>
      <el-tooltip content='缩小' placement='top'>
        <el-button circle @click='zoom(0.9)'><ZoomOut :size='16' /></el-button>
      </el-tooltip>
      <el-tooltip content='复位' placement='top'>
        <el-button circle @click='reset'><RotateCcw :size='16' /></el-button>
      </el-tooltip>
      <el-tooltip content='导出标注图' placement='top'>
        <el-button circle :loading='exporting' @click='downloadAnnotated'><Download :size='16' /></el-button>
      </el-tooltip>
      <span class='zoom-level'>{{ Math.round(scale * 100) }}%</span>
    </div>
  </div>
</template>

<style scoped>
.image-workbench {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: #17191D;
  overflow: hidden;
}
.stage {
  position: relative;
  /* 与画布同高，避免上下各裁掉 60px 导致轮廓跑到可视区外 */
  height: 600px;
  overflow: hidden;
  cursor: grab;
  touch-action: none;
}
.stage:active {
  cursor: grabbing;
}
.stage-canvas {
  position: absolute;
  left: 50%;
  top: 50%;
  /* 关键：left/top 50% 把左上角放到了容器中心，transform 里必须再回退 50%，
     否则整个画布（图片 + SVG 轮廓层）会整体偏到右下，图片只露出右下角，
     轮廓看起来就像"画到了图外面"。 */
  width: 800px;
  height: 600px;
  transform-origin: center center;
  will-change: transform;
  user-select: none;
}
.stage-canvas img {
  width: 800px;
  height: 600px;
  /* contain：整张图完整可见，绝不裁切，轮廓不会落到可见区域之外 */
  object-fit: contain;
  display: block;
  user-select: none;
}
.overlay-layer {
  position: absolute;
  inset: 0;
  width: 800px;
  height: 600px;
  overflow: visible;
}
.mode-badge {
  position: absolute;
  left: 12px;
  top: 12px;
  padding: 4px 10px;
  border-radius: 12px;
  font-size: 12px;
  font-weight: 600;
  color: #FFFFFF;
  background: rgba(31, 41, 55, 0.72);
}
.mode-badge.enhanced {
  background: rgba(52, 211, 153, 0.82);
}
.mode-badge.overlay {
  background: rgba(34, 211, 238, 0.911);
}
.canvas-hint {
  position: absolute;
  right: 12px;
  bottom: 12px;
  color: rgba(255, 255, 255, 0.65);
  font-size: 12px;
}
.toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  background: var(--panel);
  border-top: 1px solid var(--border);
}
.zoom-level {
  margin-left: auto;
  font-size: 13px;
  color: var(--text-sub);
  min-width: 44px;
  text-align: right;
}
</style>
