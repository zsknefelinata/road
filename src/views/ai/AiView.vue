<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import type { Component } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import {
  ArrowUpRight,
  ChevronRight,
  Copy,
  Database,
  Download,
  FileDown,
  FileText,
  Image as ImageIcon,
  Leaf,
  Languages,
  MessageSquare,
  Mic,
  MicOff,
  Plus,
  RefreshCw,
  ScanSearch,
  Send,
  ShieldCheck,
  Sparkles,
  SlidersHorizontal,
  Square,
  Video,
  Volume2,
  VolumeX,
  X
} from 'lucide-vue-next'
import PageHeader from '@/components/common/PageHeader.vue'
import { nowLocalStr } from '@/utils/format'
import { planSpeech } from '@/utils/speech'
import { aiApi } from '@/api'
import type { KbStats } from '@/api'
import type { AiChatResult, AiProviderStatus, AiStatus, ChatMessage } from '@/types'

interface SourceLink {
  label: string
  path: string
}

interface UiMessage {
  id: number
  role: 'user' | 'assistant'
  text: string
  time: string
  /** 这条答案的来源：本地知识库 / 大模型 / 看图看视频 / 异常 */
  source?: 'local' | 'model' | 'vision' | 'error'
  provider?: string
  model?: string
  /** 报告类回答：按 Markdown 排版并可导出 */
  isReport?: boolean
  /** 用户发出的图片/视频首帧，气泡里回显 */
  images?: string[]
  /** 看图回答是否已按事实/推测分条标注 */
  labeled?: boolean
  sources?: SourceLink[]
  /** 译文：点「英文」才翻，翻完就地展示，不覆盖原文 */
  translation?: { target: 'en' | 'zh'; text: string; provider?: string }
  translating?: boolean
}

/** 待发送的附件：图片直接发；视频先在本地抽帧，只把画面发给模型 */
interface Attachment {
  id: number
  kind: 'image' | 'video'
  name: string
  thumb: string
  frames: string[]
  note?: string
}

interface Capability {
  key: string
  icon: Component
  title: string
  desc: string
  prompt: string
  tone: string
}

const router = useRouter()
const input = ref('')
const thinking = ref(false)
const status = ref<AiStatus | null>(null)
const messages = ref<UiMessage[]>([])
const chatBody = ref<HTMLElement | null>(null)
let seed = 0

const capabilities: Capability[] = [
  {
    key: 'recognition',
    icon: ScanSearch,
    title: '病害怎么看、怎么修',
    desc: '裂缝、坑槽、车辙、沉陷的判定与处治',
    prompt: '路面出现坑槽应该怎么处理，用什么材料修补？',
    tone: '#38BDF8'
  },
  {
    key: 'process',
    icon: Leaf,
    title: '养护方案建议',
    desc: '按病害几何量匹配处治工艺与材料',
    prompt: '针对龟裂比较严重的路段，推荐哪种养护工艺？',
    tone: '#34D399'
  },
  {
    key: 'carbon',
    icon: Database,
    title: '低碳与费用口径',
    desc: '碳排怎么算、单价怎么估、钱从哪来',
    prompt: '低碳决策里的碳排放是怎么算出来的？',
    tone: '#22D3EE'
  },
  {
    key: 'report',
    icon: FileText,
    title: '写一份报告',
    desc: '说清路面情况和位置，直接成文可导出',
    prompt: '帮我写一份路面坑槽处治报告，位置在江门市蓬江区某路段',
    tone: '#A78BFA'
  }
]

/**
 * 知识库真实条目数。
 *
 * 模板里原本把「491 条」写死了，扩库之后界面还在显示 491，与实际不符。
 * 改成 onMounted 时向服务端取一次；取不到就显示「知识库」不带数字，
 * 宁可不说，也不要显示一个错的数。
 */
const kbStats = ref<KbStats | null>(null)
const kbTotalText = computed(() => (kbStats.value ? `${kbStats.value.total} 条` : '知识库'))

const quickPrompts = [
  '江门沥青混合料多少钱一吨？',
  '江门路面坏了找谁报修？',
  '台风过后路面病害怎么处理？',
  '路上有个窿，严重咩？'
]

const providers = computed<AiProviderStatus[]>(() => status.value?.providers || [])
/**
 * 语音识别是否可用。
 * 顶部原来有一条常驻横条写「本机识别 · SenseVoice / 717 条 · 回答口径…」，
 * 占掉一整行高度、挤压聊天区，删掉。但「识别服务没起来」这件事得让人知道，
 * 所以改成只在真的不可用时提示一句；null 是还在探测，别刚进页面就闪红字。
 */
const voiceReady = ref<boolean | null>(null)
// 环境里装了 SenseVoice 却在跑 whisper：粤语会明显变差（实测同一句
// 「用咩材料修补」被听成「用咩材料收宝」）。这不是没启动，是启动时用错了 venv，
// 必须让用户看见，否则只会得出「粤语识别不准」这个错误结论。
const voiceDegraded = ref(false)

/** ---------- 加号：传照片 / 视频 ---------- */
const attachments = ref<Attachment[]>([])
const attachOpen = ref(false)
const attachBusy = ref('')
const imageInput = ref<HTMLInputElement | null>(null)
const videoInput = ref<HTMLInputElement | null>(null)

const readDataUrl = (file: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('读文件失败'))
    reader.readAsDataURL(file)
  })

const loadImageEl = (src: string) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('这张图打不开，换 JPG/PNG 试试'))
    img.src = src
  })

/** 图片先压到长边 1280、JPEG 0.85：清楚够用，传得快，也不容易超限流 */
const shrinkImage = async (file: Blob) => {
  const raw = await readDataUrl(file)
  const img = await loadImageEl(raw)
  const scale = Math.min(1, 1280 / Math.max(img.width, img.height, 1))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(img.width * scale))
  canvas.height = Math.max(1, Math.round(img.height * scale))
  canvas.getContext('2d')?.drawImage(img, 0, 0, canvas.width, canvas.height)
  return { dataUrl: canvas.toDataURL('image/jpeg', 0.85), width: canvas.width, height: canvas.height }
}

/** 视频在本地抽 6 帧（按时间均匀取），只把画面发给模型，原视频不上传 */
const extractFrames = async (file: Blob) => {
  const url = URL.createObjectURL(file)
  const video = document.createElement('video')
  video.src = url
  video.muted = true
  video.preload = 'auto'
  video.setAttribute('playsinline', 'true')
  await new Promise<void>((resolve, reject) => {
    video.onloadeddata = () => resolve()
    video.onerror = () => reject(new Error('这个视频浏览器解不了，转成 MP4 再传'))
  })
  const duration = Number.isFinite(video.duration) ? video.duration : 0
  if (!duration) {
    URL.revokeObjectURL(url)
    throw new Error('读不到视频时长，换个 MP4 试试')
  }
  const count = 6
  const frames: string[] = []
  const canvas = document.createElement('canvas')
  for (let i = 0; i < count; i += 1) {
    const target = Math.min((duration * (i + 0.5)) / count, Math.max(0, duration - 0.05))
    // 加超时兜底：个别编码/极短视频 seek 不会触发 seeked 事件，
    // 原来会一直卡在「正在本地抽画面…」；超时后给出可操作的提示。
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        video.onseeked = null
        reject(new Error('视频抽帧超时，转成 MP4 再传'))
      }, 5000)
      video.onseeked = () => {
        window.clearTimeout(timer)
        resolve()
      }
      video.currentTime = target
    })
    const scale = Math.min(1, 900 / Math.max(video.videoWidth, video.videoHeight, 1))
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale))
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale))
    canvas.getContext('2d')?.drawImage(video, 0, 0, canvas.width, canvas.height)
    frames.push(canvas.toDataURL('image/jpeg', 0.8))
  }
  URL.revokeObjectURL(url)
  return { frames, duration }
}

const addFiles = async (files: File[], kind: 'image' | 'video') => {
  attachOpen.value = false
  if (!files.length) return
  if (attachments.value.length >= 4) {
    ElMessage.info('一次最多带 4 个（图片或视频），先发这批吧')
    return
  }
  attachBusy.value = kind === 'video' ? '正在本地抽画面…' : '正在处理图片…'
  try {
    for (const file of files.slice(0, 4 - attachments.value.length)) {
      if (kind === 'image') {
        if (!file.type.startsWith('image/')) {
          ElMessage.warning('这个文件不是图片')
          continue
        }
        const { dataUrl, width, height } = await shrinkImage(file)
        attachments.value.push({
          id: ++seed,
          kind: 'image',
          name: file.name,
          thumb: dataUrl,
          frames: [dataUrl],
          note: `${width}×${height}`
        })
      } else {
        if (!file.type.startsWith('video/')) {
          ElMessage.warning('这个文件不是视频')
          continue
        }
        const { frames, duration } = await extractFrames(file)
        attachments.value.push({
          id: ++seed,
          kind: 'video',
          name: file.name,
          thumb: frames[0],
          frames,
          note: `${duration.toFixed(1)} 秒 · 抽 ${frames.length} 帧`
        })
      }
    }
  } catch (error) {
    ElMessage.warning(error instanceof Error ? error.message : '文件处理失败，换一个试试')
  } finally {
    attachBusy.value = ''
  }
}

const onFilesPicked = async (event: Event, kind: 'image' | 'video') => {
  const inputEl = event.target as HTMLInputElement
  const files = Array.from(inputEl.files || [])
  inputEl.value = ''
  await addFiles(files, kind)
}

const removeAttachment = (id: number) => {
  attachments.value = attachments.value.filter((a) => a.id !== id)
}

/** 拖拽进聊天区也能传 */
const onDrop = async (event: DragEvent) => {
  const files = Array.from(event.dataTransfer?.files || [])
  if (!files.length) return
  const images = files.filter((f) => f.type.startsWith('image/'))
  const videos = files.filter((f) => f.type.startsWith('video/'))
  if (images.length) await addFiles(images, 'image')
  else if (videos.length) await addFiles(videos, 'video')
}

const scrollToBottom = async () => {
  await nextTick()
  if (chatBody.value) chatBody.value.scrollTop = chatBody.value.scrollHeight
}

/** 说得像"要一份文件"，就走报告生成（体裁由后端判断） */
const isReportRequest = (q: string) => {
  const docType = /报告|方案|总结|说明|整改|请示|汇报|公文|函|纪要|处治意见|检测记录|通知/.test(q)
  const verb = /写|出|拟|生成|起草|做|来一份|帮忙|给我/.test(q)
  return docType && verb
}

const pushMessage = (msg: Omit<UiMessage, 'id' | 'time'>) => {
  const item = reactive<UiMessage>({ id: ++seed, time: nowLocalStr('minute'), ...msg })
  messages.value.push(item)
  return item
}

const send = async (preset?: string) => {
  const content = (preset ?? input.value).trim()
  const atts = attachments.value.slice()
  if ((!content && !atts.length) || thinking.value) return
  input.value = ''
  attachments.value = []
  // 一旦发出，语音草稿条就该收起，否则会一直挂在输入框上方
  voiceDraft.value = null
  const isVideo = atts.some((a) => a.kind === 'video')
  const images = atts.flatMap((a) => (a.kind === 'video' ? a.frames : [a.thumb])).slice(0, 6)
  pushMessage({
    role: 'user',
    text: content || (atts.length ? (isVideo ? '看看这段视频里的情况' : '看看这张图里的情况') : ''),
    images: atts.map((a) => a.thumb)
  })
  thinking.value = true
  await scrollToBottom()

  const history: ChatMessage[] = messages.value
    .filter((m) => (m.source !== undefined || m.role === 'user') && m.source !== 'vision')
    .slice(-8)
    .map(({ role, text }) => ({ role, content: text }))

  try {
    if (atts.length) {
      // 有附件就走看图/看视频，不再走文本问答
      const r = await aiApi.analyze({ images, question: content, kind: isVideo ? 'video' : 'image' })
      if (!r.answer) throw new Error(r.error || '这次没看清，换个角度再拍一张')
      pushMessage({
        role: 'assistant',
        text: r.answer,
        source: r.source === 'vision' ? 'vision' : 'error',
        provider: r.provider,
        model: r.model,
        labeled: r.labeled !== false
      })
    } else if (isReportRequest(content)) {
      const facts = messages.value.slice(-7, -1).map((m) => `${m.role === 'user' ? '问' : '答'}：${m.text}`).join('\n').slice(0, 3000)
      const r = await aiApi.reportGen({ request: content, facts })
      if (!r.content) throw new Error(r.error || '没能生成正文，请把情况再说具体一点')
      pushMessage({ role: 'assistant', text: r.content, source: 'model', provider: r.provider, model: r.model, isReport: true })
    } else {
      // 流式：先建一条空消息，边流边填；done 后用闸门处理过的最终文本覆盖。
      // 流式失败时回退到非流式，保证用户仍然能拿到回答。
      const pending = pushMessage({ role: 'assistant', text: '', source: 'model' })
      try {
        const r = await aiApi.chatStream(
          content,
          history.slice(0, -1),
          (delta) => {
            pending.text += delta
          },
          undefined,
          voiceLang.value
        )
        if (!r.answer) throw new Error('这次没拿到回答，换个说法再问一次')
        pending.text = r.answer
        pending.source = r.source === 'local' ? 'local' : 'model'
        pending.provider = r.provider
        pending.model = r.model
        pending.labeled = r.source === 'local' ? true : r.labeled !== false
      } catch (streamError) {
        const idx = messages.value.indexOf(pending)
        if (pending.text.trim()) {
          // 已经收到一部分内容：保留它，不要用报错把用户看到的东西盖掉
          pending.source = 'model'
        } else {
          if (idx >= 0) messages.value.splice(idx, 1)
          // 一个字都没收到：退回非流式再试一次
          const r: AiChatResult = await aiApi.chat(content, history.slice(0, -1), undefined, voiceLang.value)
          if (!r.answer) throw streamError
          pushMessage({
            role: 'assistant',
            text: r.answer,
            source: r.source === 'local' ? 'local' : 'model',
            provider: r.provider,
            model: r.model,
            labeled: r.source === 'local' ? true : r.labeled !== false
          })
        }
      }
    }
  } catch (error) {
    const text = error instanceof Error ? error.message : '服务暂时不可用，稍后再试'
    pushMessage({ role: 'assistant', text, source: 'error' })
    ElMessage.warning(text)
  } finally {
    thinking.value = false
    await scrollToBottom()
    // 朗读放在 finally：流式和非流式都能念到最终文本（流式中间态读出来是断句）
    maybeAutoSpeak()
  }
}

const clearChat = () => {
  if (thinking.value) return
  // 清空时把正在念的那条也停掉，否则对话没了、声音还在读
  stopSpeak()
  messages.value = []
  input.value = ''
  attachments.value = []
}

const regenerate = async () => {
  if (thinking.value || !messages.value.length) return
  let lastUser = -1
  for (let i = messages.value.length - 1; i >= 0; i -= 1) {
    if (messages.value[i].role === 'user') {
      lastUser = i
      break
    }
  }
  if (lastUser < 0) return
  const question = messages.value[lastUser].text
  messages.value.splice(lastUser)
  await send(question)
}

const go = (path: string) => router.push(path)

/** ---------- 来源标注 ---------- */
const sourceLabel = (m: UiMessage) => {
  if (m.source === 'local') return '本地知识库'
  if (m.source === 'vision') return ['看图作答', m.provider, m.model].filter(Boolean).join(' · ')
  if (m.source === 'error') return '服务异常'
  if (m.source === 'model') return [m.provider || '大模型', m.model].filter(Boolean).join(' · ')
  return ''
}

/** 每条回答下面那行「出处」：自动写明这段话是哪来的 */
const evidenceOf = (m: UiMessage) => {
  if (m.source === 'local') return `本地常识库（${kbTotalText.value}，命中即答，未调用大模型）`
  if (m.source === 'vision') return `画面直读 · ${[m.provider, m.model].filter(Boolean).join(' ') || '视觉模型'}；事实与推测按文内标记区分`
  if (m.source === 'model') return `由 ${[m.provider, m.model].filter(Boolean).join(' ') || '在线大模型'} 生成；事实/推测按文内标记，依据见每条之下`
  if (m.source === 'error') return '本次没有取到结果，未作答'
  return ''
}

/** 把模型输出的【事实】【推测】【依据：…】变成看得懂的标签（兼容有/无方括号；表格转成真表格） */
const renderAnswer = (raw: string) => {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  /** 把 LaTeX 公式转成人能直接读的写法：\frac{F}{A} → F/A，\sigma → σ */
  const plainMath = (s: string) => {
    const greek: Record<string, string> = {
      alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', theta: 'θ', lambda: 'λ',
      mu: 'μ', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ', phi: 'φ', omega: 'ω',
      Delta: 'Δ', Sigma: 'Σ', Omega: 'Ω'
    }
    const sup: Record<string, string> = { '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹', n: 'ⁿ', '-': '⁻' }
    const sub: Record<string, string> = { '0': '₀', '1': '₁', '2': '₂', '3': '₃', '4': '₄', '5': '₅', '6': '₆', '7': '₇', '8': '₈', '9': '₉' }
    let t = s
      .replace(/\\[()[\]]/g, '')
      .replace(/\$\$?/g, '')
      .replace(/\\left|\\right/g, '')
    for (let k = 0; k < 3; k += 1) {
      t = t.replace(/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, (_, a, b) => `${a.trim()}/${b.trim()}`)
    }
    t = t
      .replace(/\\sqrt\s*\{([^{}]*)\}/g, (_, a) => `√(${a.trim()})`)
      .replace(/\\text\s*\{([^{}]*)\}/g, '$1')
      .replace(/\\times/g, '×')
      .replace(/\\cdot/g, '·')
      .replace(/\\div/g, '÷')
      .replace(/\\pm/g, '±')
      .replace(/\\ge(q)?/g, '≥')
      .replace(/\\le(q)?/g, '≤')
      .replace(/\\neq/g, '≠')
      .replace(/\\approx/g, '≈')
      .replace(/\\(alpha|beta|gamma|delta|epsilon|theta|lambda|mu|pi|rho|sigma|tau|phi|omega|Delta|Sigma|Omega)\b/g, (_, n) => greek[n] || n)
      .replace(/\^\s*\{?([0-9n-])\}?/g, (_, n) => sup[n] || `^${n}`)
      .replace(/_\s*\{?([0-9])\}?/g, (_, n) => sub[n] || `_${n}`)
      .replace(/\\[a-zA-Z]+\s*/g, '')
    return t
  }
  const inline = (s: string) =>
    esc(plainMath(s))
      .replace(/[【\[]\s*事实\s*[】\]]/g, '<span class="mark fact">事实</span>')
      .replace(/[【\[]\s*推测\s*[】\]]/g, '<span class="mark guess">推测</span>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  const lines = raw.replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').split('\n')
  const out: string[] = []
  const trimCell = (c: string) => c.trim()
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    // Markdown 表格：| a | b |\n| --- | --- |
    if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1] || '')) {
      const head = line.trim().slice(1, -1).split('|').map(trimCell)
      const rows: string[][] = []
      let j = i + 2
      while (j < lines.length && /^\s*\|.*\|\s*$/.test(lines[j])) {
        rows.push(lines[j].trim().slice(1, -1).split('|').map(trimCell))
        j += 1
      }
      out.push(
        `<table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${rows
          .map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`)
          .join('')}</tbody></table>`
      )
      i = j - 1
      continue
    }
    const evidence = line.match(/^[ \t]*[【\[]?[ \t]*(依据|依据来源)[：:]\s*([^\n】\]]*)[ \t]*[】\]]?\s*$/)
    if (evidence) {
      out.push(`<span class="evi"><b>依据</b>：${inline(evidence[2])}</span>`)
      continue
    }
    const verify = line.match(/^[ \t]*[【\[]?[ \t]*(怎么核实|如何核实|核实方式)[：:]\s*([^\n】\]]*)[ \t]*[】\]]?\s*$/)
    if (verify) {
      out.push(`<span class="evi check"><b>怎么核实</b>：${inline(verify[2])}</span>`)
      continue
    }
    out.push(inline(line))
  }
  return out.join('\n')
}

/** ---------- 模型开关 ---------- */
const toggling = ref('')
const toggleProvider = async (p: AiProviderStatus) => {
  if (!p.toggleable) {
    ElMessage.info(`${p.name}是主模型，始终开启；关掉它就没有兜底了`)
    return
  }
  toggling.value = p.id
  try {
    const r = await aiApi.providerToggle(p.id, !p.enabled)
    status.value = r.status
    ElMessage.success(`${p.name} 已${!p.enabled ? '开启' : '关闭'}`)
  } catch (error) {
    ElMessage.warning(error instanceof Error ? error.message : '切换失败')
  } finally {
    toggling.value = ''
  }
}

/** ---------- 导出（报告与普通答案都能存） ---------- */
const pad = (n: number) => String(n).padStart(2, '0')
const fmtTime = () => {
  const d = new Date()
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

const download = (filename: string, content: string, mime: string) => {
  const blob = new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** 轻量 Markdown → HTML：标题、粗体、列表、表格、引用、分隔线（够报告用，不引第三方库） */
const renderMarkdown = (src: string): string => {
  const inline = (t: string) =>
    t.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/`([^`]+)`/g, '<code>$1</code>')
  const lines = escapeHtml(src).split(/\r?\n/)
  const out: string[] = []
  let listType: 'ul' | 'ol' | null = null
  let inTable = false
  const closeList = () => {
    if (listType) {
      out.push(`</${listType}>`)
      listType = null
    }
  }
  const closeTable = () => {
    if (inTable) {
      out.push('</tbody></table>')
      inTable = false
    }
  }
  for (const raw of lines) {
    const line = raw.trim()
    if (!line) {
      closeList()
      closeTable()
      continue
    }
    if (/^\|.*\|$/.test(line)) {
      closeList()
      const cells = line.slice(1, -1).split('|').map((c) => c.trim())
      if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue
      if (!inTable) {
        out.push(`<table><thead><tr>${cells.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>`)
        inTable = true
      } else {
        out.push(`<tr>${cells.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`)
      }
      continue
    }
    closeTable()
    const heading = line.match(/^(#{1,4})\s+(.*)$/)
    if (heading) {
      closeList()
      const level = heading[1].length
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`)
      continue
    }
    if (/^(-{3,}|\*{3,})$/.test(line)) {
      closeList()
      out.push('<hr />')
      continue
    }
    if (/^&gt;\s?/.test(line)) {
      closeList()
      out.push(`<blockquote>${inline(line.replace(/^&gt;\s?/, ''))}</blockquote>`)
      continue
    }
    const ol = line.match(/^\d+[.、)]\s+(.*)$/)
    if (ol) {
      if (listType !== 'ol') {
        closeList()
        out.push('<ol>')
        listType = 'ol'
      }
      out.push(`<li>${inline(ol[1])}</li>`)
      continue
    }
    const ul = line.match(/^[-*+]\s+(.*)$/)
    if (ul) {
      if (listType !== 'ul') {
        closeList()
        out.push('<ul>')
        listType = 'ul'
      }
      out.push(`<li>${inline(ul[1])}</li>`)
      continue
    }
    closeList()
    out.push(`<p>${inline(line)}</p>`)
  }
  closeList()
  closeTable()
  return out.join('\n')
}

const reportTitleOf = (msg: UiMessage) => {
  const first = msg.text.split('\n').find((l) => l.trim().startsWith('#'))
  const raw = first ? first.replace(/^#+\s*/, '').trim() : '工作报告'
  const stamp = fmtTime().replace(/[-: ]/g, '').slice(0, 8)
  return `${raw.replace(/[\\/:*?"<>|]/g, '_').slice(0, 40)}_${stamp}`
}

const exportMd = (msg: UiMessage) => {
  const head = `<!-- 生成时间：${fmtTime()} -->\n${msg.provider ? `<!-- 生成模型：${[msg.provider, msg.model].filter(Boolean).join(' · ')} -->\n` : ''}\n`
  download(`${reportTitleOf(msg)}.md`, head + msg.text, 'text/markdown;charset=utf-8')
  ElMessage.success('已导出 Markdown')
}

const exportDoc = (msg: UiMessage) => {
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8">
<style>
body { font-family: "宋体", SimSun, serif; font-size: 12pt; line-height: 1.8; margin: 2.2cm 2cm; }
h1 { font-size: 18pt; text-align: center; font-family: "黑体", SimHei; margin: 0 0 18pt; }
h2 { font-size: 14pt; font-family: "黑体", SimHei; margin: 16pt 0 8pt; }
h3 { font-size: 12.5pt; font-family: "黑体", SimHei; margin: 12pt 0 6pt; }
p { margin: 0 0 8pt; text-indent: 2em; }
li { margin: 0 0 4pt; }
table { border-collapse: collapse; width: 100%; margin: 8pt 0; }
th, td { border: 1px solid #666; padding: 4pt 6pt; font-size: 11pt; text-align: left; }
th { background: #F2F2F2; }
blockquote { margin: 8pt 0; padding: 6pt 10pt; border-left: 3pt solid #999; color: #444; }
</style></head><body>${renderMarkdown(msg.text)}</body></html>`
  download(`${reportTitleOf(msg)}.doc`, html, 'application/msword;charset=utf-8')
  ElMessage.success('已导出 Word（.doc）')
}

const copyText = async (msg: UiMessage) => {
  try {
    await navigator.clipboard.writeText(msg.text)
    ElMessage.success('已复制全文')
  } catch {
    ElMessage.warning('浏览器不允许写剪贴板，手动选中复制即可')
  }
}

/** ---------- 语音输入：本机识别（普通话 / 粤语 / 英语） ---------- */
type VoiceLang = 'zh' | 'yue' | 'en'
const voiceLang = ref<VoiceLang>('zh')
/** 三种语种轮着切：普 → 粤 → EN，比下拉框快，戴手套也能点 */
const LANGS: VoiceLang[] = ['zh', 'yue', 'en']
const langLabel = (l: VoiceLang) => (l === 'zh' ? '普' : l === 'yue' ? '粤' : 'EN')
const langName = (l: VoiceLang) => (l === 'zh' ? '普通话' : l === 'yue' ? '粤语' : '英语')
const recording = ref(false)
const transcribing = ref(false)
const voiceTip = ref('')

/**
 * 识别草稿：识别完不直接发送，先让用户看一眼。
 *
 * 为什么改掉「识别完自动发」：现场环境噪音大，ASR 错一个字就可能问成另一件事
 * （「坑槽」听成「坑草」、「灌缝」听成「灌风」），自动发出去等于用错问题消耗一次模型额度，
 * 用户还得自己发现答非所问。填进输入框 + 显示「系统理解成了什么」，改一个字再发，成本最低。
 */
interface VoiceDraft {
  text: string
  textZh: string
  lowConf: boolean
  confidence: number
  lang: string
  seconds: number
  corrected: boolean
}
const voiceDraft = ref<VoiceDraft | null>(null)
let recorder: MediaRecorder | null = null
let micStream: MediaStream | null = null
let chunks: BlobPart[] = []

const releaseMic = () => {
  micStream?.getTracks().forEach((t) => t.stop())
  micStream = null
}

const stopVoice = () => {
  if (recorder && recorder.state !== 'inactive') recorder.stop()
  recording.value = false
}

const startVoice = async () => {
  if (transcribing.value) return
  if (recording.value) {
    stopVoice()
    return
  }
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    ElMessage.warning('这个浏览器不能录音，用 Edge 或 Chrome 打开')
    return
  }
  try {
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true }
    })
  } catch {
    voiceTip.value = '麦克风被拒绝：点地址栏左侧的麦克风图标，改成「允许」再按一次'
    return
  }
  chunks = []
  const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : ''
  recorder = new MediaRecorder(micStream, mime ? { mimeType: mime } : undefined)
  recorder.ondataavailable = (event) => {
    if (event.data.size) chunks.push(event.data)
  }
  recorder.onstop = async () => {
    recording.value = false
    releaseMic()
    const blob = new Blob(chunks, { type: 'audio/webm' })
    if (blob.size < 1500) {
      voiceTip.value = '太短了，按住说一句完整的话再说'
      return
    }
    voiceTip.value = ''
    transcribing.value = true
    try {
      const r = await aiApi.asr(blob, voiceLang.value)
      const text = (r.text || '').trim()
      if (!text) {
        voiceTip.value = r.error || '没听清，靠近麦克风再说一次'
        return
      }
      // 填进输入框，等用户确认；不自动发送
      input.value = text
      voiceDraft.value = {
        text,
        textZh: (r.textZh || text).trim(),
        lowConf: !!r.lowConf,
        confidence: r.confidence || 0,
        lang: r.lang || '',
        seconds: r.seconds || 0,
        corrected: !!r.corrected
      }
      if (r.lowConf) {
        voiceTip.value = '识别置信度偏低，请先核对一下文字再发送'
      } else {
        voiceTip.value = ''
      }
    } catch (error) {
      voiceTip.value = error instanceof Error ? error.message : '识别失败，先用键盘输入'
    } finally {
      transcribing.value = false
      recorder = null
    }
  }
  voiceTip.value = ''
  recorder.start()
  recording.value = true
}

const toggleVoiceLang = () => {
  const i = LANGS.indexOf(voiceLang.value)
  voiceLang.value = LANGS[(i + 1) % LANGS.length]
  if (recording.value) stopVoice()
}

/** 草稿条：直接发送 */
const confirmVoice = async () => {
  voiceDraft.value = null
  await send()
}

/** 草稿条：丢掉识别结果，重新录 */
const retakeVoice = () => {
  voiceDraft.value = null
  input.value = ''
  voiceTip.value = ''
  startVoice()
}

/** 草稿条里的「系统理解成了什么」是否需要展示（粤语或纠错后与原文不同才展示） */
const draftDiffers = computed(() => {
  const d = voiceDraft.value
  if (!d) return false
  return d.textZh && d.textZh !== d.text
})

/** ---------- 朗读：把回答念出来 ---------- */
/**
 * 音色。默认走本机 edge-tts 的 Neural 音色（普通话女声最自然）；
 * 拿不到音频时自动退回浏览器 speechSynthesis —— 现场断网也能出声，只是音色差一点。
 * 为什么不只用浏览器朗读：系统自带中文语音常常只有「晓晓/慧慧」一档，长句断得碎、
 * 数字读得怪（「4cm」念成「四厘米」还算好，「JTG 5142」会念成「JTG 五千一百四十二」）。
 *
 * 下拉里只留中文（普通话/粤语）音色：现场都是中文提问，手动选个英语音色念中文
 * 只会念成怪腔，没有使用场景。回答里真出现英文句子时，voiceForText 会自动
 * 换成英语音色（DEFAULT_EN_VOICE），不需要人在这里选。
 */
/**
 * 语速档位。
 *
 * edge-tts 的 ±N% 是相对默认语速；实测默认只到 4.3~4.4 字/秒，
 * 央视新闻播报约 5 字/秒，现场听感就是「念得太慢、听一半走神」。
 * +15% 恰好落在 5 字/秒附近（实测 4.93~5.05），是中文最舒服的一档。
 * 老的 JTG 规范条文念得太快反而听不清，所以慢档 +0% 留着。
 */
const TTS_RATES = [
  { value: '+0%', label: '慢速' },
  { value: '+15%', label: '标准' },
  { value: '+30%', label: '快速' }
]
const DEFAULT_RATE = '+15%'

const TTS_VOICES = [
  { value: 'zh-CN-XiaoxiaoNeural', label: '普通话 · 女声' },
  { value: 'zh-CN-YunxiNeural', label: '普通话 · 男声' },
  { value: 'zh-HK-HiuGaaiNeural', label: '粤语 · 女声' },
  { value: 'zh-HK-WanLungNeural', label: '粤语 · 男声' }
]

const readLS = (key: string) => {
  try {
    return localStorage.getItem(key) || ''
  } catch {
    return ''
  }
}
const writeLS = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* 隐私模式下写不进去，不影响本次会话 */
  }
}

// 以前存过英语音色的设备，这里会读到下拉里已经没有的值，
// 不纠回来下拉框会显示空白、朗读也会带着一个用不了的音色去请求
const savedVoice = readLS('ai.tts.voice')
const ttsVoice = ref(TTS_VOICES.some((v) => v.value === savedVoice) ? savedVoice : TTS_VOICES[0].value)
const savedRate = readLS('ai.tts.rate')
const ttsRate = ref(TTS_RATES.some((r) => r.value === savedRate) ? savedRate : DEFAULT_RATE)
const ttsAuto = ref(readLS('ai.tts.auto') === '1')
const speakingId = ref<number | null>(null)
const ttsTip = ref('')

let audioEl: HTMLAudioElement | null = null
let speechToken = 0
let cancelCurrent: (() => void) | null = null

const stopSpeak = () => {
  speechToken += 1
  cancelCurrent?.()
  cancelCurrent = null
  if (audioEl) {
    audioEl.pause()
    audioEl.src = ''
    audioEl = null
  }
  if (typeof window !== 'undefined' && window.speechSynthesis) window.speechSynthesis.cancel()
  speakingId.value = null
}

const playClip = (a: HTMLAudioElement) =>
  new Promise<void>((resolve) => {
    audioEl = a
    a.currentTime = 0
    let done = false
    const finish = () => {
      if (done) return
      done = true
      cancelCurrent = null
      resolve()
    }
    cancelCurrent = () => {
      a.pause()
      finish()
    }
    a.onended = finish
    a.onerror = finish
    void a.play().catch(finish)
  })

/** 浏览器朗读兜底：语种跟着音色走，英文段落才不会被中文语音念成拼音腔 */
const speakBrowser = (text: string, voice: string) =>
  new Promise<void>((resolve) => {
    const synth = window.speechSynthesis
    if (!synth || typeof SpeechSynthesisUtterance === 'undefined') {
      resolve()
      return
    }
    const u = new SpeechSynthesisUtterance(text)
    u.lang = voice.startsWith('en') ? 'en-US' : voice.startsWith('zh-HK') ? 'zh-HK' : 'zh-CN'
    const want = u.lang.toLowerCase()
    const local = synth.getVoices().find((v) => v.lang.replace('_', '-').toLowerCase().startsWith(want))
    if (local) u.voice = local
    // 兜底朗读也要跟着语速档走，否则断网和联网听起来像两个产品
    u.rate = 1 + Number.parseInt(ttsRate.value, 10) / 100
    let done = false
    const finish = () => {
      if (done) return
      done = true
      cancelCurrent = null
      resolve()
    }
    cancelCurrent = () => {
      synth.cancel()
      finish()
    }
    u.onend = finish
    u.onerror = finish
    synth.cancel()
    synth.speak(u)
  })

/**
 * 音频缓存：key 里带语速，换档必须重新合成，否则听到的还是旧速度。
 *
 * 缓存的是「已经 new 好、且 load() 过的 Audio 元素」，不是字符串地址。
 * 播放时不能再 new Audio(url)——新建元素要先取 blob、再解码，首帧要等几十到几百毫秒，
 * 每段都等一次，听感就是「每句之间都空一下」。提前建好等于把解码放在播放之前。
 */
const clipCache = new Map<string, HTMLAudioElement>()
const ttsClip = async (text: string, voice: string) => {
  const key = `${voice}|${ttsRate.value}|${text}`
  const hit = clipCache.get(key)
  if (hit) return hit
  const blob = await aiApi.tts(text, voice, ttsRate.value)
  if (!blob) return null
  const el = new Audio(URL.createObjectURL(blob))
  el.preload = 'auto'
  el.load()
  clipCache.set(key, el)
  if (clipCache.size > 40) {
    const oldest = clipCache.keys().next().value as string | undefined
    const old = oldest ? clipCache.get(oldest) : undefined
    if (old) {
      old.pause()
      URL.revokeObjectURL(old.src)
    }
    if (oldest) clipCache.delete(oldest)
  }
  return el
}

/**
 * 拿一段音频，失败重试一次。
 *
 * 为什么要重试：edge-tts 走微软的在线服务，偶尔握手会卡住（实测正常 2~3 秒，
 * 卡住时一次要 14 秒）。后端已经把单次等待压到 4.5 秒、失败立刻重握，
 * 这里再兜一层就够了——重试次数太多反而让用户等更久。
 */
const fetchClip = async (text: string, voice: string) => {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (attempt) await new Promise((r) => setTimeout(r, 300))
    const el = await ttsClip(text, voice)
    if (el) return el
  }
  return null
}

const speak = async (msg: UiMessage) => {
  if (speakingId.value === msg.id) {
    stopSpeak()
    return
  }
  stopSpeak()
  const token = speechToken
  speakingId.value = msg.id
  ttsTip.value = ''
  const plan = planSpeech(msg.text, ttsVoice.value)
  if (!plan.length) {
    speakingId.value = null
    return
  }

  // 一开始就把所有段排进合成队列，而不是「念到第 i 段才去要第 i+1 段」。
  //
  // 实测：一段合成要 3~10 秒（首块音频中位 3.5 秒、抖动时 12 秒），
  // 一段音频却有 10~25 秒。也就是说合成时间足够被播放时间盖住，
  // 前提是**它得在播那段之前就开始**。只在轮到它时才发起，等于每段都要
  // 从零等一次合成；一开始全排上，轮到播放时多半已经好了。
  // 并发上限 3：与合成服务的并发上限一致，再高只会在那边排队；
  // 浏览器对同一域名只放 6 个连接，全占满会把问答请求排在后面。
  const MAX_INFLIGHT = 3
  let active = 0
  const waiting: (() => void)[] = []
  const withSlot = async (fn: () => Promise<HTMLAudioElement | null>) => {
    if (active >= MAX_INFLIGHT) {
      await new Promise<void>((r) => waiting.push(r)) // 唤醒时槽位已经转移过来，不用再加
    } else {
      active += 1
    }
    try {
      if (token !== speechToken) return null
      return await fn()
    } finally {
      const nxt = waiting.shift()
      if (nxt) nxt()
      else active -= 1
    }
  }
  const pending = new Map<number, Promise<HTMLAudioElement | null>>()
  const ensure = (i: number) => {
    if (i >= plan.length) return Promise.resolve(null)
    let p = pending.get(i)
    if (!p) {
      const text = plan[i].text
      const voice = plan[i].voice
      p = withSlot(() => fetchClip(text, voice))
      pending.set(i, p)
    }
    return p
  }
  for (let k = 0; k < plan.length; k += 1) void ensure(k)

  // 首段合成要几秒，期间界面一点动静都没有，容易被当成没点上、再点一次
  const firstClipTimer = setTimeout(() => {
    if (token === speechToken && !audioEl) ttsTip.value = '正在合成语音，稍等一下…'
  }, 500)

  let fellBack = 0
  let firstFail = 0
  for (let i = 0; i < plan.length; i += 1) {
    if (token !== speechToken) return
    const clip = await ensure(i)
    if (token !== speechToken) return
    pending.delete(i)
    if (clip) {
      clearTimeout(firstClipTimer)
      ttsTip.value = ''
      await playClip(clip)
      continue
    }
    if (!('speechSynthesis' in window)) {
      ttsTip.value = '这台设备既没有本机语音合成，也没有浏览器朗读'
      break
    }
    fellBack += 1
    if (!firstFail) firstFail = i + 1
    ttsTip.value = `第 ${i + 1} 段本机合成没成功，这一段先用浏览器朗读`
    await speakBrowser(plan[i].text, plan[i].voice)
  }
  clearTimeout(firstClipTimer)
  if (token !== speechToken) return
  speakingId.value = null
  if (fellBack === 1) ttsTip.value = `第 ${firstFail} 段本机合成没成功，已用浏览器朗读补上`
  else if (fellBack > 1) ttsTip.value = `有 ${fellBack} 段本机合成没成功，已用浏览器朗读补上`
}

const toggleTtsAuto = () => {
  ttsAuto.value = !ttsAuto.value
  writeLS('ai.tts.auto', ttsAuto.value ? '1' : '0')
  if (!ttsAuto.value) stopSpeak()
  else ElMessage.success('之后每条回答会自动念出来')
}

const clearClips = () => {
  for (const el of clipCache.values()) {
    el.pause()
    URL.revokeObjectURL(el.src)
  }
  clipCache.clear()
}

const onVoicePick = () => {
  writeLS('ai.tts.voice', ttsVoice.value)
  clearClips()
  if (speakingId.value !== null) stopSpeak()
}

const onRatePick = () => {
  writeLS('ai.tts.rate', ttsRate.value)
  clearClips()
  if (speakingId.value !== null) stopSpeak()
}

/** 新回答落地后自动朗读（只念最后一条助手消息） */
const maybeAutoSpeak = () => {
  if (!ttsAuto.value) return
  const last = [...messages.value]
    .reverse()
    .find((m) => m.role === 'assistant' && m.source !== 'error' && m.text.trim())
  if (last) void speak(last)
}

/** ---------- 翻译：英文按钮 ---------- */
/**
 * 翻成什么语言要看原文：中文回答翻英文（给外籍工程师看），
 * 英文回答（英语提问时）翻中文（给本地同事看）。再点一次收起，不覆盖原文。
 */
const translateTarget = (msg: UiMessage): 'en' | 'zh' => (/[\u4e00-\u9fff]/.test(msg.text) ? 'en' : 'zh')

const translate = async (msg: UiMessage) => {
  if (msg.translating) return
  if (msg.translation) {
    msg.translation = undefined
    return
  }
  const target = translateTarget(msg)
  msg.translating = true
  try {
    const r = await aiApi.translate(msg.text, target)
    if (!r.text) throw new Error('没拿到译文')
    msg.translation = { target, text: r.text, provider: r.provider }
  } catch (error) {
    ElMessage.warning(error instanceof Error ? error.message : '翻译失败，稍后再试')
  } finally {
    msg.translating = false
  }
}

const copyTranslation = async (text: string) => {
  try {
    await navigator.clipboard.writeText(text)
    ElMessage.success('已复制译文')
  } catch {
    ElMessage.warning('浏览器不允许写剪贴板，手动选中复制即可')
  }
}

onMounted(async () => {
  try {
    status.value = await aiApi.status()
  } catch {
    status.value = null
  }
  try {
    kbStats.value = await aiApi.kbStats()
  } catch {
    kbStats.value = null
  }
  try {
    const s = await aiApi.asrStatus()
    voiceReady.value = !!s.up
    voiceDegraded.value = !!s.degraded
  } catch {
    voiceReady.value = false
    voiceDegraded.value = false
  }
})

onBeforeUnmount(() => {
  stopVoice()
  releaseMic()
  stopSpeak()
  clearClips()
})
</script>

<template>
  <div class="page ai-page">
    <PageHeader title="小路" subtitle="知识库优先作答，答不上才交给大模型，说得出处、不编数字">
      <template #actions>
        <span class="demo-badge"><Sparkles :size="13" /> 知识库优先</span>
        <button
          type="button"
          class="tts-chip"
          :class="{ on: ttsAuto }"
          :title="ttsAuto ? '之后每条回答自动念出来（点一下关掉）' : '打开后每条回答自动念出来'"
          @click="toggleTtsAuto"
        >
          <Volume2 v-if="ttsAuto" :size="13" />
          <VolumeX v-else :size="13" />
          {{ ttsAuto ? '自动朗读' : '朗读关闭' }}
        </button>
        <el-select v-model="ttsVoice" size="small" class="voice-select" title="朗读音色" @change="onVoicePick">
          <el-option v-for="v in TTS_VOICES" :key="v.value" :label="v.label" :value="v.value" />
        </el-select>
        <el-select v-model="ttsRate" size="small" class="rate-select" title="朗读语速" @change="onRatePick">
          <el-option v-for="r in TTS_RATES" :key="r.value" :label="r.label" :value="r.value" />
        </el-select>
        <el-button size="small" :disabled="!messages.length || thinking" @click="clearChat">
          <RefreshCw :size="14" /> 清空对话
        </el-button>
      </template>
    </PageHeader>

    <div class="ai-layout">
      <section class="panel chat-panel">
        <div class="panel-header">
          <span class="chat-title"><MessageSquare :size="15" /> 对话</span>
          <span class="panel-extra">当前会话 · {{ messages.length }} 条消息</span>
        </div>

        <div ref="chatBody" class="chat-body" @dragover.prevent @drop.prevent="onDrop">
          <div v-if="!messages.length" class="welcome">
            <div class="welcome-icon"><Sparkles :size="26" /></div>
            <h2>路上看到什么，直接说</h2>
            <p>不会专业词也没关系：描述样子就行（像龟壳一样裂成块、有两条长沟、黑亮反光）。也可以点左边 <b>+</b> 传照片、视频、手绘草图、表格、PPT 截图或公式，我照着实拍说。说粤语也可以，麦克风能直接说。</p>
            <div class="cap-grid">
              <button
                v-for="cap in capabilities"
                :key="cap.key"
                type="button"
                class="cap-card"
                @click="send(cap.prompt)"
              >
                <span class="cap-icon" :style="{ color: cap.tone, backgroundColor: cap.tone + '14' }">
                  <component :is="cap.icon" :size="18" />
                </span>
                <span class="cap-title">{{ cap.title }}</span>
                <span class="cap-desc">{{ cap.desc }}</span>
                <ArrowUpRight :size="14" class="cap-arrow" />
              </button>
            </div>
          </div>

          <template v-else>
            <div v-for="msg in messages" :key="msg.id" class="msg-row" :class="msg.role">
              <div class="msg-avatar">
                <Sparkles v-if="msg.role === 'assistant'" :size="15" />
                <span v-else>我</span>
              </div>
              <div class="msg-content">
                <div class="msg-meta">
                  <span>{{ msg.role === 'assistant' ? '小路' : '你' }}</span>
                  <span>{{ msg.time }}</span>
                  <span v-if="msg.role === 'assistant' && sourceLabel(msg)" class="source-tag" :class="msg.source">
                    {{ sourceLabel(msg) }}
                  </span>
                </div>
                <div
                  v-if="msg.isReport"
                  class="msg-bubble md-body"
                  v-html="renderMarkdown(msg.text)"
                />
                <div v-else-if="msg.source === 'vision' || msg.source === 'model' || msg.source === 'local'" class="msg-bubble answer-body" v-html="renderAnswer(msg.text)" />
                <div v-else class="msg-bubble">{{ msg.text }}</div>

                <div v-if="msg.role === 'assistant' && msg.source !== 'error' && msg.text.trim()" class="msg-tools">
                  <button
                    type="button"
                    class="tool-btn"
                    :class="{ on: speakingId === msg.id }"
                    :title="speakingId === msg.id ? '停止朗读' : '把这条回答念出来'"
                    @click="speak(msg)"
                  >
                    <Square v-if="speakingId === msg.id" :size="12" />
                    <Volume2 v-else :size="12" />
                    {{ speakingId === msg.id ? '停止' : '朗读' }}
                  </button>
                  <button
                    type="button"
                    class="tool-btn"
                    :class="{ on: !!msg.translation }"
                    :disabled="msg.translating"
                    :title="msg.translation ? '收起译文' : '翻译这条回答（中文↔英文，术语与数字不改写）'"
                    @click="translate(msg)"
                  >
                    <Languages :size="12" />
                    {{ msg.translating ? '翻译中…' : msg.translation ? '收起译文' : translateTarget(msg) === 'en' ? '英文' : '中文' }}
                  </button>
                  <button v-if="!msg.isReport" type="button" class="tool-btn" title="复制全文" @click="copyText(msg)">
                    <Copy :size="12" /> 复制
                  </button>
                </div>

                <div v-if="msg.translation" class="msg-translation" :class="msg.translation.target">
                  <div class="tr-head">
                    <span class="tr-badge">{{ msg.translation.target === 'en' ? 'EN' : '中文' }}</span>
                    <span class="tr-note">译文 · 数字、单位、标准号与原文一致</span>
                    <button type="button" class="tr-btn" @click="copyTranslation(msg.translation.text)">复制</button>
                    <button type="button" class="tr-btn" @click="msg.translation = undefined">收起</button>
                  </div>
                  <div class="tr-body">{{ msg.translation.text }}</div>
                </div>

                <div v-if="msg.images && msg.images.length" class="msg-shots">
                  <img v-for="(pic, i) in msg.images" :key="i" :src="pic" alt="上传的画面" />
                </div>

                <div v-if="msg.labeled === false" class="unlabeled-note">
                  这条模型没按「事实/推测」分条标注，整段是模型原话，判断类内容请以现场核实为准
                </div>

                <div v-if="msg.role === 'assistant' && evidenceOf(msg)" class="msg-evidence">
                  <ShieldCheck :size="12" /> 出处：{{ evidenceOf(msg) }}
                </div>

                <div v-if="msg.isReport" class="report-actions">
                  <button type="button" class="ghost-btn" @click="exportDoc(msg)"><FileDown :size="13" /> Word</button>
                  <button type="button" class="ghost-btn" @click="exportMd(msg)"><Download :size="13" /> Markdown</button>
                  <button type="button" class="ghost-btn" @click="copyText(msg)"><Copy :size="13" /> 复制</button>
                </div>

                <div v-if="msg.sources && msg.sources.length" class="msg-sources">
                  <span class="sources-label">依据</span>
                  <button
                    v-for="source in msg.sources"
                    :key="source.path"
                    type="button"
                    class="source-link"
                    @click="go(source.path)"
                  >
                    {{ source.label }} <ArrowUpRight :size="12" />
                  </button>
                </div>
              </div>
            </div>

            <div v-if="thinking" class="msg-row assistant">
              <div class="msg-avatar"><Sparkles :size="15" /></div>
              <div class="msg-content">
                <div class="msg-meta"><span>小路</span></div>
                <div class="msg-bubble thinking-bubble"><i /><i /><i /></div>
              </div>
            </div>
          </template>
        </div>

        <div class="chat-footer">
          <div class="quick-prompts">
            <button v-for="q in quickPrompts" :key="q" type="button" class="quick-chip" @click="send(q)">
              {{ q }}
            </button>
            <button
              v-if="messages.length"
              type="button"
              class="quick-chip quiet"
              :disabled="thinking"
              @click="regenerate"
            >
              <RefreshCw :size="12" /> 重新生成
            </button>
          </div>

          <div v-if="voiceTip || recording || transcribing" class="voice-tip" :class="{ live: recording || transcribing }">
            <span v-if="recording || transcribing" class="voice-dot" />
            <template v-if="transcribing">正在识别（本机运行，不联网）…</template>
            <template v-else-if="recording">
              正在录{{ langName(voiceLang) }}…说完再按一下麦克风
            </template>
            <template v-else>{{ voiceTip }}</template>
          </div>

          <div v-if="voiceDraft" class="voice-draft" :class="{ warn: voiceDraft.lowConf }">
            <div class="vd-head">
              <span class="vd-badge">{{ voiceDraft.lang === 'en' ? '英语' : voiceDraft.lang === 'yue' ? '粤语' : '普通话' }}</span>
              <span class="vd-title">识别结果，确认后再发</span>
              <span class="vd-meta">
                {{ voiceDraft.seconds ? voiceDraft.seconds.toFixed(1) + 's' : '' }}
                <template v-if="voiceDraft.confidence">· 置信度 {{ Math.round(voiceDraft.confidence * 100) }}%</template>
              </span>
            </div>
            <div class="vd-body">
              <div class="vd-row">
                <i>原话</i>
                <b>{{ voiceDraft.text }}</b>
              </div>
              <div v-if="draftDiffers" class="vd-row muted">
                <i>理解为</i>
                <span>{{ voiceDraft.textZh }}</span>
              </div>
              <div v-if="voiceDraft.lowConf" class="vd-hint">
                这段识别不太稳，建议直接改输入框里的字，或重录一次
              </div>
            </div>
            <div class="vd-actions">
              <button type="button" class="vd-btn ghost" @click="retakeVoice">重录</button>
              <button type="button" class="vd-btn ghost" @click="voiceDraft = null">收起</button>
              <button type="button" class="vd-btn primary" @click="confirmVoice">发送</button>
            </div>
          </div>

          <div v-if="attachments.length || attachBusy" class="attach-strip">
            <div v-for="att in attachments" :key="att.id" class="attach-chip">
              <img :src="att.thumb" :alt="att.name" />
              <div class="attach-meta">
                <span class="attach-name">{{ att.name }}</span>
                <span class="attach-note">
                  <Video v-if="att.kind === 'video'" :size="11" />
                  <ImageIcon v-else :size="11" />
                  {{ att.note }}
                </span>
              </div>
              <button type="button" class="attach-remove" title="移除" @click="removeAttachment(att.id)">
                <X :size="12" />
              </button>
            </div>
            <div v-if="attachBusy" class="attach-busy"><i /><span>{{ attachBusy }}</span></div>
          </div>

          <div class="composer">
            <div class="composer-plus">
              <button
                type="button"
                class="plus-btn"
                :class="{ on: attachOpen }"
                :disabled="thinking || transcribing || !!attachBusy"
                title="传照片或视频（也能拖进来）"
                @click="attachOpen = !attachOpen"
              >
                <Plus :size="16" />
              </button>
              <div v-if="attachOpen" class="plus-menu">
                <button type="button" @click="imageInput?.click()">
                  <ImageIcon :size="15" />
                  <span>
                    <b>照片 / 截图</b>
                    <i>病害照片、手绘草图、表格、PPT 截图、公式</i>
                  </span>
                </button>
                <button type="button" @click="videoInput?.click()">
                  <Video :size="15" />
                  <span>
                    <b>视频</b>
                    <i>本地抽 6 帧再分析，原视频不上传</i>
                  </span>
                </button>
              </div>
            </div>
            <input ref="imageInput" type="file" accept="image/*" multiple hidden @change="onFilesPicked($event, 'image')" />
            <input ref="videoInput" type="file" accept="video/*" hidden @change="onFilesPicked($event, 'video')" />

            <el-input
              v-model="input"
              :disabled="thinking || transcribing"
              :placeholder="attachments.length ? '想问什么就打一句，不打也能直接发' : '打字问，或按右边麦克风说话（普 / 粤 / EN，本机识别）'"
              clearable
              @keyup.enter="send()"
            />
            <button
              type="button"
              class="mic-btn"
              :class="{ on: recording }"
              :disabled="thinking || transcribing"
              :title="recording ? '再按一下结束并识别' : '按一下开始说话'"
              @click="startVoice"
            >
              <MicOff v-if="recording" :size="16" />
              <Mic v-else :size="16" />
            </button>
            <button
              type="button"
              class="lang-chip"
              :class="voiceLang"
              :title="`当前${langName(voiceLang)}录音，点击切到${langName(LANGS[(LANGS.indexOf(voiceLang) + 1) % LANGS.length])}`"
              @click="toggleVoiceLang"
            >
              {{ langLabel(voiceLang) }}
            </button>
            <el-button type="primary" :disabled="(!input.trim() && !attachments.length) || thinking" @click="send()">
              <Send :size="15" /> 发送
            </el-button>
          </div>
          <div v-if="voiceReady === false" class="voice-warn">
            本机语音识别没起来，麦克风暂时用不了；文字提问和朗读不受影响
          </div>
          <div v-else-if="voiceDegraded" class="voice-warn">
            语音正在用降级引擎（whisper small），粤语容易听错；用 asr\start.cmd 重启可切回 SenseVoice
          </div>
          <div v-if="ttsTip" class="tts-tip">{{ ttsTip }}</div>
          <div class="composer-note">Enter 发送 · 知识库优先 · 点左边 + 传照片/视频 · 回答可朗读、可翻英文 · 粤语提问也用普通话汉字作答</div>
        </div>
      </section>

      <aside class="ai-aside">
        <section class="panel">
          <div class="panel-header"><SlidersHorizontal :size="14" /> 模型开关</div>
          <div class="panel-body aside-body">
            <div class="model-row locked">
              <div class="model-name">
                <strong>本地知识库</strong>
                <span>{{ kbStats ? `${kbStats.total} 条 · 不花钱` : '不花钱' }}</span>
              </div>
              <span class="model-state on">始终启用</span>
            </div>
            <div v-for="p in providers" :key="p.id" class="model-row">
              <div class="model-name">
                <strong>{{ p.name }}</strong>
                <span class="model-id">{{ p.model }}</span>
              </div>
              <el-switch
                v-if="p.toggleable"
                :model-value="p.enabled"
                :loading="toggling === p.id"
                size="small"
                @change="toggleProvider(p)"
              />
              <span v-else class="model-state">常开</span>
            </div>
            <p class="model-note">关掉＝不调用、不花钱；主模型常开，保证总有兜底。开关记在本机，重启不丢。</p>
          </div>
        </section>

        <section class="panel">
          <div class="panel-header">小路能做什么</div>
          <div class="panel-body aside-body">
            <div v-for="cap in capabilities" :key="cap.key" class="scope-item">
              <span class="scope-dot" :style="{ backgroundColor: cap.tone }" />
              <span>{{ cap.title }}</span>
            </div>
          </div>
        </section>

        <section class="panel trust-panel">
          <div class="panel-header"><ShieldCheck :size="15" /> 可信说明</div>
          <div class="panel-body aside-body">
            <p>回答范围与口径：</p>
            <ul>
              <li>先查本地常识库，查不到才请大模型，答案标注来源</li>
              <li>不编造年份、报价、处罚金额，只告诉你去哪里查</li>
              <li>涉及赔钱、定责的问题，宁可不硬答</li>
            </ul>
            <button type="button" class="aside-link" @click="go('/settings')">
              查看参数库与审计 <ChevronRight :size="14" />
            </button>
          </div>
        </section>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.ai-page {
  gap: 14px;
  height: calc(100vh - 120px);
  min-height: 480px;
  overflow: hidden;
}

.demo-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 10px;
  border-radius: 13px;
  background: rgba(34, 211, 238, 0.1);
  border: 1px solid rgba(56, 189, 248, 0.3);
  color: #67E8F9;
  font-size: 12px;
  font-weight: 500;
}

/* 右侧栏从 296px 收到 236px：它只是「模型开关 / 能做什么 / 说明」三块只读信息，
   一直占着近 300px，把聊天区挤成窄条，长一点的回答要滚很久。 */
.ai-layout {
  flex: 1 1 auto;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr) 236px;
  gap: 12px;
  align-items: stretch;
}

.chat-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  overflow: hidden;
}

.chat-title { display: inline-flex; align-items: center; gap: 7px; }

.chat-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 20px;
  background: rgba(6, 16, 30, 0.55);
}

.welcome { max-width: 660px; margin: 32px auto 0; text-align: center; }
.welcome-icon {
  width: 56px;
  height: 56px;
  margin: 0 auto 16px;
  border-radius: 16px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #67E8F9;
  background: rgba(34, 211, 238, 0.131);
}
.welcome h2 { margin: 0 0 8px; font-size: 18px; font-weight: 600; color: var(--text-main); }
.welcome p { margin: 0 auto 24px; max-width: 480px; font-size: 13px; line-height: 1.7; color: var(--text-sub); }

.cap-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; text-align: left; }
.cap-card {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  padding: 16px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  font-family: inherit;
  cursor: pointer;
  transition: border-color 0.18s ease, box-shadow 0.18s ease, transform 0.18s ease;
}
.cap-card:hover { border-color: rgba(34, 211, 238, 0.45); box-shadow: 0 0 20px rgba(34, 211, 238, 0.131); transform: translateY(-2px); }
.cap-icon { width: 34px; height: 34px; border-radius: 8px; display: flex; align-items: center; justify-content: center; }
.cap-title { font-size: 14px; font-weight: 600; color: var(--text-main); }
.cap-desc { font-size: 12px; line-height: 1.5; color: var(--text-sub); }
.cap-arrow { position: absolute; right: 14px; top: 16px; color: var(--text-weak); }

.msg-row { display: flex; gap: 10px; margin-bottom: 18px; }
.msg-row.user { flex-direction: row-reverse; }
.msg-avatar {
  flex: 0 0 28px;
  width: 28px;
  height: 28px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(34, 211, 238, 0.131);
  color: #67E8F9;
  font-size: 12px;
  font-weight: 600;
}
.msg-row.user .msg-avatar { background: rgba(245, 165, 36, 0.14); color: #FCD34D; }
/* 消息最大宽度从 760px 放到 1040px：右侧栏收窄后聊天区宽出来不少，
   不跟着放宽的话回答仍然挤在中间一条、两边空白，等于白收。 */
.msg-content { max-width: min(1040px, 92%); min-width: 0; }
.msg-row.user .msg-content { display: flex; flex-direction: column; align-items: flex-end; }
.msg-meta { display: flex; align-items: center; gap: 10px; margin-bottom: 6px; font-size: 11px; color: var(--text-weak); }
.msg-bubble {
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: 2px 10px 10px 10px;
  background: var(--panel);
  font-size: 13px;
  line-height: 1.75;
  white-space: pre-wrap;
  word-break: break-word;
  color: var(--text-main);
}
.msg-row.user .msg-bubble {
  border-color: rgba(245, 165, 36, 0.3);
  background: rgba(245, 165, 36, 0.08);
  border-radius: 10px 2px 10px 10px;
}
.typing-dots { color: var(--text-sub); font-size: 12px; }
.thinking-bubble { display: flex; align-items: center; gap: 5px; height: 40px; }
.thinking-bubble i { width: 6px; height: 6px; border-radius: 50%; background: #5C7794; animation: bounce 1s infinite ease-in-out; }
.thinking-bubble i:nth-child(2) { animation-delay: 0.15s; }
.thinking-bubble i:nth-child(3) { animation-delay: 0.3s; }
@keyframes bounce { 0%, 70%, 100% { transform: translateY(0); opacity: 0.45; } 35% { transform: translateY(-4px); opacity: 1; } }

.source-tag {
  padding: 1px 7px;
  border-radius: 9px;
  border: 1px solid rgba(56, 189, 248, 0.28);
  background: rgba(34, 211, 238, 0.08);
  color: #67E8F9;
  font-size: 10px;
  line-height: 16px;
}
.source-tag.error { border-color: rgba(248, 113, 113, 0.35); background: rgba(248, 113, 113, 0.1); color: #FCA5A5; }

.msg-sources { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; margin-top: 9px; }
.sources-label { font-size: 11px; color: var(--text-sub); margin-right: 2px; }
.source-link {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 24px;
  padding: 0 9px;
  border: 1px solid rgba(56, 189, 248, 0.3);
  border-radius: 12px;
  background: rgba(34, 211, 238, 0.081);
  color: #67E8F9;
  font-family: inherit;
  font-size: 11px;
  cursor: pointer;
  transition: background 0.16s ease;
}
.source-link:hover { background: rgba(34, 211, 238, 0.181); }

/* 报告类回答：Markdown 排版 */
.md-body { white-space: normal; }
.md-body :deep(h1) { margin: 4px 0 10px; font-size: 17px; text-align: center; color: var(--text-main); }
.md-body :deep(h2) { margin: 14px 0 8px; font-size: 14px; color: #67E8F9; }
.md-body :deep(h3) { margin: 12px 0 6px; font-size: 13px; color: var(--text-main); }
.md-body :deep(p) { margin: 0 0 8px; }
.md-body :deep(ul), .md-body :deep(ol) { margin: 0 0 10px; padding-left: 20px; }
.md-body :deep(li) { margin-bottom: 4px; }
.md-body :deep(table) { width: 100%; border-collapse: collapse; margin: 8px 0; font-size: 12px; }
.md-body :deep(th), .md-body :deep(td) { border: 1px solid var(--border); padding: 5px 8px; text-align: left; }
.md-body :deep(th) { background: rgba(34, 211, 238, 0.08); color: var(--text-main); }
.md-body :deep(blockquote) { margin: 8px 0; padding: 6px 10px; border-left: 3px solid rgba(34, 211, 238, 0.5); color: var(--text-sub); }
.md-body :deep(code) { padding: 1px 5px; border-radius: 4px; background: rgba(148, 163, 184, 0.16); font-size: 12px; }
.md-body :deep(hr) { border: 0; border-top: 1px dashed var(--border); margin: 12px 0; }

.report-actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 9px; }
.ghost-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: 13px;
  background: transparent;
  color: var(--text-sub);
  font-family: inherit;
  font-size: 11px;
  cursor: pointer;
  transition: border-color 0.16s ease, color 0.16s ease;
}
.ghost-btn:hover { border-color: rgba(34, 211, 238, 0.45); color: #67E8F9; }

.voice-tip { display: flex; align-items: center; gap: 6px; margin-bottom: 8px; font-size: 12px; color: #67E8F9; }
.voice-draft {
  margin-bottom: 8px; padding: 10px 12px; border-radius: 10px;
  background: rgba(34, 211, 238, 0.07); border: 1px solid rgba(34, 211, 238, 0.22);
}
.voice-draft.warn { background: rgba(251, 191, 36, 0.07); border-color: rgba(251, 191, 36, 0.28); }
.vd-head { display: flex; align-items: center; gap: 8px; font-size: 12px; margin-bottom: 6px; }
.vd-badge {
  padding: 1px 6px; border-radius: 5px; font-size: 11px;
  background: rgba(34, 211, 238, 0.16); color: #67E8F9;
}
.voice-draft.warn .vd-badge { background: rgba(251, 191, 36, 0.18); color: #FCD34D; }
.vd-title { color: #CBD5E1; }
.vd-meta { margin-left: auto; color: #64748B; font-size: 11px; }
.vd-body { display: flex; flex-direction: column; gap: 4px; }
.vd-row { display: flex; gap: 8px; font-size: 13px; line-height: 1.6; }
.vd-row i { flex: none; width: 44px; color: #64748B; font-style: normal; font-size: 11px; padding-top: 2px; }
.vd-row b { color: #E2E8F0; font-weight: 600; }
.vd-row.muted span { color: #94A3B8; }
.vd-hint { font-size: 11px; color: #FCD34D; }
.vd-actions { display: flex; justify-content: flex-end; gap: 6px; margin-top: 8px; }
.vd-btn {
  padding: 3px 10px; border-radius: 7px; font-size: 12px; cursor: pointer;
  border: 1px solid rgba(148, 163, 184, 0.3); background: transparent; color: #CBD5E1;
}
.vd-btn:hover { border-color: rgba(34, 211, 238, 0.45); color: #67E8F9; }
.vd-btn.primary { background: rgba(34, 211, 238, 0.16); border-color: rgba(34, 211, 238, 0.5); color: #67E8F9; }
.voice-tip.live { color: #FCA5A5; }
.voice-dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; animation: voicePulse 1.2s infinite; }
@keyframes voicePulse { 0%, 100% { opacity: 0.35; transform: scale(0.85); } 50% { opacity: 1; transform: scale(1.15); } }

.chat-footer { padding: 12px 16px 14px; border-top: 1px solid var(--border); background: var(--panel); }
.quick-prompts { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 10px; }
.quick-chip {
  height: 26px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: 13px;
  background: rgba(16, 36, 59, 0.6);
  color: var(--text-sub);
  font-family: inherit;
  font-size: 11px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  transition: border-color 0.16s ease, color 0.16s ease;
}
.quick-chip:hover { border-color: rgba(34, 211, 238, 0.45); color: #67E8F9; }
.quick-chip.quiet { border-style: dashed; }
.quick-chip:disabled { opacity: 0.5; cursor: not-allowed; }
.composer { display: flex; align-items: center; gap: 8px; position: relative; }

/* 加号：传照片 / 视频 */
.composer-plus { position: relative; flex: 0 0 auto; }
.plus-btn {
  width: 32px;
  height: 32px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--border);
  border-radius: var(--radius-btn);
  background: var(--panel);
  color: var(--text-sub);
  cursor: pointer;
  transition: border-color 0.16s ease, color 0.16s ease, transform 0.16s ease;
}
.plus-btn:hover { border-color: rgba(34, 211, 238, 0.5); color: #67E8F9; }
.plus-btn.on { border-color: rgba(34, 211, 238, 0.6); color: #67E8F9; transform: rotate(45deg); }
.plus-btn:disabled { opacity: 0.5; cursor: not-allowed; }
.plus-menu {
  position: absolute;
  left: 0;
  bottom: 42px;
  z-index: 20;
  width: 288px;
  padding: 6px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 12px;
  box-shadow: 0 14px 36px rgba(2, 10, 22, 0.45);
}
.plus-menu button {
  width: 100%;
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 9px 10px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--text-main);
  font-family: inherit;
  text-align: left;
  cursor: pointer;
}
.plus-menu button:hover { background: rgba(34, 211, 238, 0.09); }
.plus-menu button > svg { margin-top: 2px; color: #67E8F9; flex: 0 0 auto; }
.plus-menu span { display: flex; flex-direction: column; gap: 2px; }
.plus-menu b { font-size: 13px; font-weight: 600; }
.plus-menu i { font-size: 11px; font-style: normal; line-height: 1.5; color: var(--text-sub); }

.attach-strip { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 9px; }
.attach-chip {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 6px 5px 5px;
  border: 1px solid var(--border);
  border-radius: 9px;
  background: rgba(34, 211, 238, 0.06);
  max-width: 260px;
}
.attach-chip img { width: 40px; height: 40px; border-radius: 6px; object-fit: cover; flex: 0 0 auto; }
.attach-meta { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.attach-name { font-size: 11px; color: var(--text-main); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 150px; }
.attach-note { display: inline-flex; align-items: center; gap: 3px; font-size: 10px; color: var(--text-weak); }
.attach-remove {
  width: 19px;
  height: 19px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--border);
  border-radius: 50%;
  background: transparent;
  color: var(--text-sub);
  cursor: pointer;
  flex: 0 0 auto;
}
.attach-remove:hover { border-color: rgba(248, 113, 113, 0.6); color: #FCA5A5; }
.attach-busy { display: inline-flex; align-items: center; gap: 6px; padding: 0 8px; font-size: 11px; color: #67E8F9; }
.attach-busy i { width: 6px; height: 6px; border-radius: 50%; background: currentColor; animation: voicePulse 1.2s infinite; }

/* 答案里的「事实 / 推测 / 依据」 */
.answer-body { white-space: pre-wrap; }
.answer-body :deep(.mark) {
  display: inline-block;
  margin-right: 5px;
  padding: 0 6px;
  border-radius: 4px;
  font-size: 10px;
  line-height: 17px;
  font-weight: 600;
  vertical-align: 1px;
}
.answer-body :deep(.mark.fact) { background: rgba(52, 211, 153, 0.16); color: #6EE7B7; border: 1px solid rgba(52, 211, 153, 0.35); }
.answer-body :deep(.mark.guess) { background: rgba(251, 191, 36, 0.14); color: #FCD34D; border: 1px solid rgba(251, 191, 36, 0.35); }
.answer-body :deep(.evi) {
  display: block;
  margin: 2px 0 0 2px;
  padding-left: 8px;
  border-left: 2px solid rgba(34, 211, 238, 0.45);
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-sub);
}
.answer-body :deep(.evi b) { color: #67E8F9; font-weight: 600; }
.answer-body :deep(.evi.check) { border-left-color: rgba(251, 191, 36, 0.45); }
.answer-body :deep(.evi.check b) { color: #FCD34D; }
.answer-body :deep(table) {
  width: 100%;
  border-collapse: collapse;
  margin: 6px 0 10px;
  font-size: 12px;
  white-space: normal;
}
.answer-body :deep(th),
.answer-body :deep(td) { border: 1px solid var(--border); padding: 5px 8px; text-align: left; }
.answer-body :deep(th) { background: rgba(34, 211, 238, 0.08); color: var(--text-main); font-weight: 600; }

.msg-shots { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.msg-shots img {
  width: 92px;
  height: 92px;
  object-fit: cover;
  border-radius: 8px;
  border: 1px solid var(--border);
}
.msg-row.user .msg-shots { justify-content: flex-end; }
.msg-evidence {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-top: 7px;
  font-size: 11px;
  line-height: 1.6;
  color: var(--text-weak);
}
.unlabeled-note {
  margin-top: 7px;
  padding: 6px 9px;
  border-radius: 6px;
  border: 1px dashed rgba(251, 191, 36, 0.4);
  background: rgba(251, 191, 36, 0.08);
  font-size: 11px;
  line-height: 1.6;
  color: #FCD34D;
}
.composer :deep(.el-input__wrapper) { border-radius: var(--radius-btn); }
.composer :deep(.el-button) { height: 32px; padding: 0 18px; display: inline-flex; align-items: center; gap: 6px; flex: 0 0 auto; min-width: 84px; justify-content: center; }
.composer :deep(.el-button svg) { width: 14px; height: 14px; flex: 0 0 auto; }
.composer :deep(.el-button > span) { display: inline-flex; align-items: center; gap: 6px; }
.composer-note { margin-top: 8px; font-size: 11px; color: var(--text-weak); }

.mic-btn {
  flex: 0 0 32px;
  width: 32px;
  height: 32px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--border);
  border-radius: var(--radius-btn);
  background: var(--panel);
  color: var(--text-sub);
  cursor: pointer;
  transition: border-color 0.16s ease, color 0.16s ease, background 0.16s ease;
}
.mic-btn:hover { border-color: rgba(34, 211, 238, 0.45); color: #67E8F9; }
.mic-btn.on { background: rgba(239, 68, 68, 0.16); border-color: rgba(248, 113, 113, 0.6); color: #FCA5A5; }
.mic-btn:disabled { opacity: 0.5; cursor: not-allowed; }
.lang-chip {
  flex: 0 0 auto;
  min-width: 26px;
  height: 26px;
  padding: 0 7px;
  border-radius: 13px;
  border: 1px solid var(--border);
  background: var(--panel);
  color: var(--text-sub);
  font-family: inherit;
  font-size: 11px;
  letter-spacing: 0.02em;
  cursor: pointer;
  transition: border-color 0.16s ease, color 0.16s ease;
}
.lang-chip.zh { border-color: rgba(148, 163, 184, 0.45); }
.lang-chip.yue { border-color: rgba(34, 211, 238, 0.5); color: #67E8F9; }
.lang-chip.en { border-color: rgba(167, 139, 250, 0.55); color: #C4B5FD; }

/* ── 朗读开关 / 音色 ── */
.tts-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: 13px;
  background: transparent;
  color: var(--text-sub);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
  transition: border-color 0.16s ease, color 0.16s ease, background 0.16s ease;
}
.tts-chip:hover { border-color: rgba(34, 211, 238, 0.45); color: #67E8F9; }
.tts-chip.on {
  border-color: rgba(34, 211, 238, 0.45);
  background: rgba(34, 211, 238, 0.1);
  color: #67E8F9;
}
.voice-select { width: 138px; }
.voice-select :deep(.el-select__wrapper) { min-height: 26px; padding: 0 8px; }
.rate-select { width: 88px; }
.rate-select :deep(.el-select__wrapper) { min-height: 26px; padding: 0 8px; }

/* ── 每条回答下面的小工具条（朗读 / 英文 / 复制） ── */
.msg-tools { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 7px; opacity: 0.72; transition: opacity 0.16s ease; }
.msg-row:hover .msg-tools, .msg-tools:focus-within { opacity: 1; }
.tool-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 9px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: transparent;
  color: var(--text-sub);
  font-family: inherit;
  font-size: 11px;
  cursor: pointer;
  transition: border-color 0.16s ease, color 0.16s ease, background 0.16s ease;
}
.tool-btn:hover { border-color: rgba(34, 211, 238, 0.45); color: #67E8F9; }
.tool-btn.on { border-color: rgba(34, 211, 238, 0.5); background: rgba(34, 211, 238, 0.1); color: #67E8F9; }
.tool-btn:disabled { opacity: 0.55; cursor: wait; }

/* ── 译文块：和原文并列，不覆盖 ── */
.msg-translation {
  margin-top: 8px;
  padding: 10px 12px;
  border: 1px solid rgba(167, 139, 250, 0.28);
  border-left: 3px solid rgba(167, 139, 250, 0.6);
  border-radius: 6px;
  background: rgba(167, 139, 250, 0.06);
}
.msg-translation.zh { border-color: rgba(34, 211, 238, 0.26); border-left-color: rgba(34, 211, 238, 0.6); background: rgba(34, 211, 238, 0.05); }
.tr-head { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; font-size: 11px; }
.tr-badge {
  padding: 1px 6px;
  border-radius: 5px;
  background: rgba(167, 139, 250, 0.18);
  color: #C4B5FD;
  font-size: 10px;
  letter-spacing: 0.04em;
}
.msg-translation.zh .tr-badge { background: rgba(34, 211, 238, 0.16); color: #67E8F9; }
.tr-note { color: var(--text-weak); }
.tr-btn {
  margin-left: auto;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--text-sub);
  font-family: inherit;
  font-size: 11px;
  cursor: pointer;
}
.tr-btn + .tr-btn { margin-left: 10px; }
.tr-btn:hover { color: #67E8F9; }
.tr-body {
  font-size: 13px;
  line-height: 1.72;
  color: var(--text-main);
  white-space: pre-wrap;
  word-break: break-word;
}

.tts-tip { margin-bottom: 6px; font-size: 11px; color: #FCD34D; }
.voice-warn { margin-bottom: 6px; font-size: 11px; color: #FCA5A5; }

.ai-aside {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-height: 0;
  overflow-y: auto;
  padding-right: 2px;
}
.ai-aside > * { flex: 0 0 auto; }
/* 右侧三块是只读信息，不需要主面板那套 15px 标题、18px 内边距，
   按「附属卡片」的规格缩一档，省下来的宽度全给聊天区 */
.ai-aside .panel-header { padding: 9px 12px; font-size: 12px; gap: 6px; }
.aside-body { padding: 9px 12px; }
.kv-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 6px 0; font-size: 11.5px; border-bottom: 1px dashed var(--border); }
.kv-row:last-child { border-bottom: 0; }
.kv-row span { color: var(--text-sub); }
.kv-row strong { font-weight: 600; font-variant-numeric: tabular-nums; }
.scope-item { display: flex; align-items: center; gap: 7px; padding: 4px 0; font-size: 11.5px; }
.scope-dot { width: 6px; height: 6px; border-radius: 50%; flex: 0 0 auto; }
.trust-panel .aside-body p { margin: 0 0 7px; font-size: 11.5px; line-height: 1.6; color: var(--text-sub); }
.trust-panel .aside-body ul { margin: 0 0 9px; padding-left: 14px; font-size: 11.5px; line-height: 1.65; color: var(--text-sub); }
.aside-link {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 0;
  border: 0;
  background: transparent;
  color: #67E8F9;
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
}
.aside-link:hover { text-decoration: underline; }

.model-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 0;
  border-bottom: 1px dashed var(--border);
}
.model-row:last-of-type { border-bottom: 0; }
.model-name { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.model-name strong { font-size: 11.5px; font-weight: 600; color: var(--text-main); }
.model-name span { font-size: 10px; color: var(--text-weak); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.model-state { font-size: 10.5px; color: #34D399; }
.model-state.on { color: #34D399; }
.model-note { margin: 8px 0 0; font-size: 10.5px; line-height: 1.6; color: var(--text-weak); }

@media (max-width: 1100px) {
  .ai-page { height: auto; min-height: 0; overflow: visible; }
  .ai-layout { grid-template-columns: 1fr; align-items: start; }
  .ai-aside { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); overflow: visible; }
  .trust-panel { grid-column: 1 / -1; }
  .chat-panel { height: 560px; min-height: 0; }
}

@media (max-width: 768px) {
  .cap-grid { grid-template-columns: 1fr; }
  .ai-aside { grid-template-columns: 1fr; }
  .chat-panel { height: calc(100vh - 290px); min-height: 440px; }
  .chat-body { padding: 14px; }
  .msg-content { max-width: 88%; }
  .quick-prompts { overflow-x: auto; flex-wrap: nowrap; padding-bottom: 2px; }
  .quick-chip { flex: 0 0 auto; }
}

@media (max-height: 840px) and (min-width: 1101px) {
  .welcome { margin-top: 6px; }
  .welcome-icon { width: 44px; height: 44px; margin-bottom: 10px; border-radius: 12px; }
  .welcome h2 { font-size: 16px; }
  .welcome p { margin-bottom: 14px; line-height: 1.6; }
  .cap-card { padding: 12px 14px; gap: 4px; }
  .cap-icon { width: 28px; height: 28px; }
  .cap-title { font-size: 13px; }
  .chat-body { padding: 14px 18px; }
  .chat-footer { padding: 10px 16px 12px; }
  .composer-note { display: none; }
}

@media (prefers-reduced-motion: reduce) {
  .cap-card { transition: none; }
  .thinking-bubble i { animation: none; }
}
</style>
