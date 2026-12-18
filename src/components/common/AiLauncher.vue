<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Sparkles } from 'lucide-vue-next'

const route = useRoute()
const router = useRouter()

// AI 页面不隐藏浮标，改为折叠小圆标，用户仍可拖动与 Esc 复位
const isAiPage = computed(() => route.path === '/ai')

const openAi = () => router.push('/ai')

/* ---------------- 可拖拽悬浮球 ----------------
   位置用 right / bottom 表达：hover 展开时始终向左、向上，
   不会因拖到屏幕右侧而溢出视口。松手吸附到最近左右边缘，
   纵向位置仍自由，避免停在表格中间遮挡内容。 */
const STORAGE_KEY = 'road-ai:ai-launcher-position:v1'
const EDGE = 12
const DRAG_THRESHOLD = 4

const ballSize = () => (window.innerWidth <= 768 ? 48 : 52)
const defaultPos = () => {
  const inset = window.innerWidth <= 768 ? 16 : 24
  return { right: inset, bottom: inset }
}
const clampNum = (value: number, min: number, max: number) => Math.min(Math.max(value, min), Math.max(min, max))
const maxRight = () => Math.max(EDGE, window.innerWidth - ballSize() - EDGE)
const maxBottom = () => Math.max(EDGE, window.innerHeight - ballSize() - EDGE)
const clampPos = (p: { right: number; bottom: number }) => ({
  right: clampNum(p.right, EDGE, maxRight()),
  bottom: clampNum(p.bottom, EDGE, maxBottom())
})

const readPos = () => {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return defaultPos()
    const saved = JSON.parse(raw) as { right?: unknown; bottom?: unknown }
    if (typeof saved.right !== 'number' || typeof saved.bottom !== 'number') return defaultPos()
    if (!Number.isFinite(saved.right) || !Number.isFinite(saved.bottom)) return defaultPos()
    return { right: saved.right, bottom: saved.bottom }
  } catch {
    // 隐私模式 / 存储被禁用：本次会话仍可正常拖动
    return defaultPos()
  }
}

const savePos = () => {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(pos.value))
  } catch {
    // 忽略存储异常
  }
}

const pos = ref(readPos())
const dragging = ref(false)

let activePointer: number | null = null
let startX = 0
let startY = 0
let startRight = 0
let startBottom = 0
let moved = false
let suppressClick = false

const onPointerDown = (event: PointerEvent) => {
  if (event.button !== 0) return
  activePointer = event.pointerId
  startX = event.clientX
  startY = event.clientY
  startRight = pos.value.right
  startBottom = pos.value.bottom
  moved = false
  dragging.value = true
  const target = event.currentTarget as HTMLElement | null
  try {
    target?.setPointerCapture?.(event.pointerId)
  } catch {
    // 合成事件不支持捕获时由 pointermove 兜底
  }
}

const onPointerMove = (event: PointerEvent) => {
  if (!dragging.value || event.pointerId !== activePointer) return
  const dx = event.clientX - startX
  const dy = event.clientY - startY
  if (!moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return
  moved = true
  pos.value = {
    right: clampNum(startRight - dx, EDGE, maxRight()),
    bottom: clampNum(startBottom - dy, EDGE, maxBottom())
  }
}

const snapToEdge = () => {
  const limit = maxRight()
  const nearRight = Math.abs(pos.value.right - EDGE) <= Math.abs(pos.value.right - limit)
  pos.value = { ...pos.value, right: nearRight ? EDGE : limit }
}

const endDrag = (event?: PointerEvent) => {
  if (!dragging.value) return
  dragging.value = false
  if (activePointer !== null) {
    try {
      ;(event?.currentTarget as HTMLElement | null)?.releasePointerCapture?.(activePointer)
    } catch {
      // 指针已释放时忽略
    }
  }
  activePointer = null
  if (moved) {
    snapToEdge()
    savePos()
    // 拖拽后吞掉随后的 click，避免误跳转
    suppressClick = true
    window.setTimeout(() => { suppressClick = false }, 0)
    return
  }
  // 未移动 = 纯点击：直接在这里打开，不依赖 click 事件。
  // 原因：setPointerCapture 下部分浏览器会把 click 派发到捕获目标之外，
  // 且移动端 click 有 300ms 延迟/可能被吞，导致「点了打不开」。
  if (!isAiPage.value) openAi()
}

const onClick = (event: MouseEvent) => {
  // 键盘触发的 click（detail === 0，无 pointer 序列）走这里；
  // 指针触发的 click 已在 endDrag 处理，避免重复 push 两次 /ai。
  if (event.detail !== 0) return
  if (suppressClick) {
    suppressClick = false
    return
  }
  if (!isAiPage.value) openAi()
}

const resetPosition = () => {
  pos.value = clampPos(defaultPos())
  savePos()
}

const onResize = () => {
  pos.value = clampPos(pos.value)
}

onMounted(() => {
  pos.value = clampPos(pos.value)
  window.addEventListener('resize', onResize)
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', onResize)
})
</script>

<template>
  <button
    type="button"
    class="ai-launcher"
    :class="{ dragging, compact: isAiPage }"
    :style="{ right: pos.right + 'px', bottom: pos.bottom + 'px' }"
    :aria-label="isAiPage ? '小路已在当前页；按 Esc 复位' : '打开小路'"
    :title="isAiPage ? '小路已打开' : '打开小路'"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="endDrag"
    @pointercancel="endDrag"
    @click="onClick"
    @keydown.esc="resetPosition"
  >
    <span class="ai-launcher__halo" aria-hidden="true" />
    <span class="ai-launcher__core"><Sparkles :size="21" /></span>
    <span class="ai-launcher__label">小路</span>
  </button>
</template>

<style scoped>
.ai-launcher {
  --ball-size: 52px;
  position: fixed;
  right: 24px;
  bottom: 24px;
  z-index: 60;
  display: flex;
  align-items: center;
  width: var(--ball-size);
  height: var(--ball-size);
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: linear-gradient(140deg, #0891B2, #22D3EE 55%, #38BDF8);
  color: #04121F;
  font-family: inherit;
  cursor: grab;
  overflow: hidden;
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
  box-shadow: 0 8px 28px rgba(34, 211, 238, 0.381), 0 0 22px rgba(34, 211, 238, 0.219), inset 0 1px 0 rgba(255, 255, 255, 0.35);
  transition: width 0.28s cubic-bezier(0.4, 0, 0.2, 1),
    padding 0.28s cubic-bezier(0.4, 0, 0.2, 1),
    gap 0.28s cubic-bezier(0.4, 0, 0.2, 1),
    opacity 0.2s ease,
    box-shadow 0.2s ease, transform 0.2s ease;
}

.ai-launcher.compact {
  --ball-size: 44px;
  opacity: 0.88;
}

.ai-launcher:not(.dragging):hover {
  width: 100px;
  padding: 0 16px 0 6px;
  gap: 8px;
  transform: translateY(-2px);
  box-shadow: 0 12px 34px rgba(34, 211, 238, 0.519), 0 0 30px rgba(34, 211, 238, 0.281), inset 0 1px 0 rgba(255, 255, 255, 0.4);
}

.ai-launcher.compact:hover {
  width: 92px;
}

.ai-launcher:not(.dragging):active {
  transform: translateY(0);
}

/* 拖拽中：锁住尺寸、半透明，避免遮挡表格并消除 hover 跳动 */
.ai-launcher.dragging {
  width: var(--ball-size);
  padding: 0;
  gap: 0;
  transform: none;
  cursor: grabbing;
  opacity: 0.62;
  transition: none;
  box-shadow: 0 14px 38px rgba(34, 211, 238, 0.42), 0 0 34px rgba(34, 211, 238, 0.28), inset 0 1px 0 rgba(255, 255, 255, 0.4);
}

.ai-launcher:focus-visible {
  outline: 2px solid #67E8F9;
  outline-offset: 3px;
}

.ai-launcher__core {
  position: relative;
  z-index: 1;
  flex: 0 0 40px;
  width: 40px;
  height: 40px;
  margin-left: 6px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(4, 18, 31, 0.16);
}

.ai-launcher.compact .ai-launcher__core {
  flex-basis: 33px;
  width: 33px;
  height: 33px;
  margin-left: 5px;
}

.ai-launcher.compact .ai-launcher__core :deep(svg) {
  width: 17px;
  height: 17px;
}

.ai-launcher__halo {
  position: absolute;
  left: 6px;
  width: 40px;
  height: 40px;
  border-radius: 50%;
  border: 1px solid rgba(103, 232, 249, 0.85);
  animation: ai-pulse 2.6s ease-out infinite;
}

.ai-launcher.compact .ai-launcher__halo {
  left: 5px;
  width: 33px;
  height: 33px;
}

.ai-launcher__halo::after {
  content: '';
  position: absolute;
  inset: -7px;
  border-radius: 50%;
  border: 1px dashed rgba(103, 232, 249, 0.4);
  border-top-color: rgba(103, 232, 249, 0.9);
  animation: ai-ring 8s linear infinite;
}

@keyframes ai-ring {
  to { transform: rotate(360deg); }
}

.ai-launcher__label {
  position: relative;
  z-index: 1;
  white-space: nowrap;
  font-size: 12px;
  font-weight: 500;
  opacity: 0;
  max-width: 0;
  transition: opacity 0.2s ease 0.06s, max-width 0.28s cubic-bezier(0.4, 0, 0.2, 1);
}

.ai-launcher:not(.dragging):hover .ai-launcher__label {
  opacity: 1;
  max-width: 112px;
}

.ai-launcher:not(.dragging):hover .ai-launcher__halo {
  animation: none;
  opacity: 0;
}

@keyframes ai-pulse {
  0% { transform: scale(1); opacity: 0.7; }
  70% { transform: scale(1.55); opacity: 0; }
  100% { transform: scale(1.55); opacity: 0; }
}

@media (max-width: 768px) {
  .ai-launcher {
    --ball-size: 48px;
    right: 16px;
    bottom: 16px;
  }
  .ai-launcher__core {
    flex-basis: 36px;
    width: 36px;
    height: 36px;
    margin-left: 6px;
  }
  .ai-launcher__halo { left: 6px; width: 36px; height: 36px; }
  .ai-launcher.compact { --ball-size: 42px; }
  .ai-launcher.compact .ai-launcher__core { flex-basis: 32px; width: 32px; height: 32px; }
  .ai-launcher.compact .ai-launcher__halo { left: 5px; width: 32px; height: 32px; }
}

@media (hover: none) {
  .ai-launcher:not(.dragging):hover { width: var(--ball-size); padding: 0; gap: 0; transform: none; }
  .ai-launcher:not(.dragging):hover .ai-launcher__label { opacity: 0; max-width: 0; }
}

@media (prefers-reduced-motion: reduce) {
  .ai-launcher, .ai-launcher__label { transition: none; }
  .ai-launcher__halo { animation: none; opacity: 0; }
  .ai-launcher__halo::after { animation: none; }
}
</style>
