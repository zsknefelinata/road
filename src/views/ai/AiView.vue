<script setup lang="ts">
import { nextTick, reactive, ref } from 'vue'
import type { Component } from 'vue'
import { useRouter } from 'vue-router'
import {
  ArrowUpRight,
  ChevronRight,
  Database,
  FileText,
  Leaf,
  MessageSquare,
  RefreshCw,
  ScanSearch,
  Send,
  ShieldCheck,
  Sparkles
} from 'lucide-vue-next'
import PageHeader from '@/components/common/PageHeader.vue'
import { nowLocalStr } from '@/utils/format'

interface SourceLink {
  label: string
  path: string
}

interface ChatMessage {
  id: number
  role: 'user' | 'assistant'
  text: string
  time: string
  sources?: SourceLink[]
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
const messages = ref<ChatMessage[]>([])
const chatBody = ref<HTMLElement | null>(null)
let seed = 0

const capabilities: Capability[] = [
  {
    key: 'recognition',
    icon: ScanSearch,
    title: '解读识别结果',
    desc: '汇总病害类型、数量与复核要点',
    prompt: '帮我解读当前任务的识别结果',
    tone: '#38BDF8'
  },
  {
    key: 'process',
    icon: Leaf,
    title: '养护方案建议',
    desc: '按病害几何量匹配处治工艺',
    prompt: '针对当前路段的病害，推荐哪种养护工艺？',
    tone: '#34D399'
  },
  {
    key: 'carbon',
    icon: Database,
    title: '碳排口径答疑',
    desc: '解释分项核算与排放因子来源',
    prompt: '低碳决策里的碳排放是怎么算出来的？',
    tone: '#22D3EE'
  },
  {
    key: 'report',
    icon: FileText,
    title: '报告要点草拟',
    desc: '整理巡检报告的结论与数据口径',
    prompt: '帮我草拟一份巡检报告的结论要点',
    tone: '#A78BFA'
  }
]

const quickPrompts = [
  '裂缝等级是按什么判定的？',
  '量化结果能直接用于结算吗？',
  '哪些结果需要人工复核？',
  '报告里要写哪些数据来源？'
]

const contextRows = [
  { label: '当前任务', value: 'RD-20260902-003' },
  { label: '路段', value: 'S301 K12+000' },
  { label: '数据版本', value: '2026.12 演示集' },
  { label: '模型', value: 'YOLOv8s-seg v1' }
]

interface Reply {
  text: string
  sources: SourceLink[]
}

const replies: { keys: string[]; reply: Reply }[] = [
  {
    keys: ['识别', '病害', '分布', '置信度', '检测'],
    reply: {
      text: '当前任务 RD-20260902-003 的识别结果（演示数据）：共 12 张影像，检出 27 处病害，其中横向裂缝 11 处、纵向裂缝 8 处、龟裂 5 处、坑槽 3 处。\n\n有两点需要注意：置信度表达的是「模型有多确定这里存在病害」，不能直接当作病害轻重等级；细长裂缝容易被切成多段，建议进入量化评估页逐条复核后，再用于工程量计算。',
      sources: [
        { label: '智能识别', path: '/recognition' },
        { label: '量化评估', path: '/measure/RD-20260902-003' }
      ]
    }
  },
  {
    keys: ['工艺', '养护', '处治', '灌缝', '推荐', '方案'],
    reply: {
      text: '处治方式应按病害几何量匹配，而不是按置信度：缝宽小于 3 毫米的纵横缝采用灌缝（不开槽）；缝宽不小于 3 毫米的横向缝采用开槽灌缝；龟裂按面积选择局部封层或挖补；坑槽按面积乘深度挖补。单位用量与定额条目号须按现行定额原文核对后使用。\n\n另需说明：系统无深度传感器，坑槽深度取规范默认值，可由现场实测覆盖，报告脚注会注明「深度取规范默认值，非实测」。',
      sources: [
        { label: '量化评估', path: '/measure/RD-20260902-003' },
        { label: '低碳决策', path: '/decision/RD-20260902-003' },
        { label: '参数库', path: '/settings' }
      ]
    }
  },
  {
    keys: ['碳', '排放', '因子', '核算', '低碳', '减碳'],
    reply: {
      text: '碳排按 E_total = E_material + E_transport + E_machine 分项核算，不自行发明公式。依据为 T/CHTS 10219-2025、T/CHTS 10199-2025 与 DB34/T 4990-2025。\n\n排放因子从因子库读取并携带版本号，界面上每个数字都可点开查看因子名称、数值、单位、来源与年份。活动数据由分割几何量自动换算得到，对应标准中「工程计量清单」这一一手资料，而不是定额估算的降级方案。',
      sources: [
        { label: '低碳决策', path: '/decision/RD-20260902-003' },
        { label: '排放因子库', path: '/settings' }
      ]
    }
  },
  {
    keys: ['报告', '草拟', '结论', '模板', '导出'],
    reply: {
      text: '巡检报告建议包含四块内容：①任务与采集信息（任务号、路段、设备、日期）；②识别与复核结果（病害数、类别分布、人工修正记录）；③量化与工程量（标定方式、重投影残差、几何量、单位用量与定额条目）；④碳排与审计（分项碳排、因子版本、参数来源）。\n\n凡引用默认深度或经验系数的地方都要在脚注标明来源，避免结论无法被第三方复核。',
      sources: [
        { label: '报告中心', path: '/reports' },
        { label: '量化评估', path: '/measure/RD-20260902-003' }
      ]
    }
  },
  {
    keys: ['等级', '判定', '结算', '复核', '数据来源', '口径'],
    reply: {
      text: '病害等级应按公路技术状况评定标准，以缝宽判定裂缝轻重、以面积与深度判定龟裂和坑槽，不能由模型置信度决定。\n\n未完成有效标定时，页面只输出像素量与相对等级，并显示黄色警示条——这类结果不可用于实物量结算。完成标定后应同时核对重投影残差，残差小于 5 厘米才视为可信。所有人工修正都会写入审计日志，可回原页面逐条复核。',
      sources: [
        { label: '量化评估', path: '/measure/RD-20260902-003' },
        { label: '审计日志', path: '/settings' }
      ]
    }
  }
]

const fallback: Reply = {
  text: '这个问题我暂时只能基于系统内已有的检测与核算数据回答。你可以试试：解读识别结果、推荐养护工艺、解释碳排口径、草拟报告要点。\n\n提示：当前为前端演示回答，尚未接入大模型；正式版本会把回答限定在可回溯到原始影像与标准条款的数据范围内，不生成系统外的数字。',
  sources: [{ label: '系统设置与参数库', path: '/settings' }]
}

const pickReply = (question: string): Reply => {
  const hit = replies.find((item) => item.keys.some((key) => question.includes(key)))
  return hit ? hit.reply : fallback
}

const scrollToBottom = async () => {
  await nextTick()
  if (chatBody.value) chatBody.value.scrollTop = chatBody.value.scrollHeight
}

const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms))

const typeMessage = (msg: ChatMessage, full: string, sources: SourceLink[]) =>
  new Promise<void>((resolve) => {
    const chars = Array.from(full)
    let index = 0
    const timer = window.setInterval(() => {
      index = Math.min(index + 3, chars.length)
      msg.text = chars.slice(0, index).join('')
      if (index % 12 === 0) void scrollToBottom()
      if (index >= chars.length) {
        window.clearInterval(timer)
        msg.sources = sources
        resolve()
      }
    }, 16)
  })

const send = async (preset?: string, reuseUser = false) => {
  const content = (preset ?? input.value).trim()
  if (!content || thinking.value) return
  input.value = ''
  if (!reuseUser) {
    messages.value.push({ id: ++seed, role: 'user', text: content, time: nowLocalStr('minute') })
  }
  thinking.value = true
  await scrollToBottom()
  await sleep(460)

  const picked = pickReply(content)
  const reply = reactive<ChatMessage>({
    id: ++seed,
    role: 'assistant',
    text: '',
    time: nowLocalStr('minute')
  })
  messages.value.push(reply)
  thinking.value = false
  await scrollToBottom()
  await typeMessage(reply, picked.text, picked.sources)
  await scrollToBottom()
}

const clearChat = () => {
  if (thinking.value) return
  messages.value = []
  input.value = ''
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
  messages.value.splice(lastUser + 1)
  await send(question, true)
}

const go = (path: string) => router.push(path)
</script>

<template>
  <div class="page ai-page">
    <PageHeader title="小路" subtitle="围绕本系统的检测、量测与核算数据提供问答，回答附可回查的业务页面入口">
      <template #actions>
        <span class="demo-badge"><Sparkles :size="13" /> 演示模式</span>
        <el-button size="small" :disabled="!messages.length || thinking" @click="clearChat">
          <RefreshCw :size="14" /> 清空对话
        </el-button>
      </template>
    </PageHeader>

    <div class="context-strip">
      <div v-for="row in contextRows" :key="row.label" class="context-item">
        <span>{{ row.label }}</span>
        <strong>{{ row.value }}</strong>
      </div>
      <span class="context-note"><ShieldCheck :size="14" /> 回答范围限定于系统内可回查的数据</span>
    </div>

    <div class="ai-layout">
      <section class="panel chat-panel">
        <div class="panel-header">
          <span class="chat-title"><MessageSquare :size="15" /> 对话</span>
          <span class="panel-extra">当前会话 · {{ messages.length }} 条消息</span>
        </div>

        <div ref="chatBody" class="chat-body">
          <div v-if="!messages.length" class="welcome">
            <div class="welcome-icon"><Sparkles :size="26" /></div>
            <h2>有什么需要帮你复核的？</h2>
            <p>选择一个能力开始，或直接输入问题。每条回答都会给出对应的业务页面，方便回查原始数据。</p>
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
                </div>
                <div class="msg-bubble">{{ msg.text }}<span v-if="!msg.text" class="typing-dots">正在组织回答</span></div>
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
          <div class="composer">
            <el-input
              v-model="input"
              placeholder="输入问题，例如：当前任务的病害分布如何？"
              clearable
              @keyup.enter="send()"
            />
            <el-button type="primary" :disabled="!input.trim() || thinking" @click="send()">
              <Send :size="15" /> 发送
            </el-button>
          </div>
          <div class="composer-note">Enter 发送 · 当前为演示回答，未接入大模型，结论请以业务页面数据为准</div>
        </div>
      </section>

      <aside class="ai-aside">
        <section class="panel">
          <div class="panel-header">当前上下文</div>
          <div class="panel-body aside-body">
            <div v-for="row in contextRows" :key="row.label" class="kv-row">
              <span>{{ row.label }}</span>
              <strong>{{ row.value }}</strong>
            </div>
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
            <p>当前为前端演示回答，尚未接入大模型。正式版本应遵循以下约束：</p>
            <ul>
              <li>只回答系统内可回查的数据，不生成系统外的数字</li>
              <li>每条结论附带业务页面入口与参数版本</li>
              <li>涉及默认深度、经验系数时明确标注来源</li>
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
.ai-page { gap: 14px; }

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

.context-strip {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 24px;
  padding: 12px 16px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--radius);
}

.context-item { display: flex; align-items: baseline; gap: 8px; font-size: 12px; }
.context-item span { color: var(--text-sub); }
.context-item strong { font-size: 13px; font-weight: 600; color: var(--text-main); font-variant-numeric: tabular-nums; }
.context-note {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-left: auto;
  font-size: 12px;
  color: #22D3EE;
}

.ai-layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 296px;
  gap: 14px;
  align-items: start;
}

.chat-panel {
  display: flex;
  flex-direction: column;
  height: calc(100vh - 232px);
  min-height: 540px;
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
.msg-content { max-width: min(760px, 84%); min-width: 0; }
.msg-row.user .msg-content { display: flex; flex-direction: column; align-items: flex-end; }
.msg-meta { display: flex; gap: 10px; margin-bottom: 6px; font-size: 11px; color: var(--text-weak); }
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
.composer { display: flex; gap: 8px; }
.composer :deep(.el-input__wrapper) { border-radius: var(--radius-btn); }
.composer :deep(.el-button) { height: 32px; display: inline-flex; align-items: center; gap: 5px; }
.composer-note { margin-top: 8px; font-size: 11px; color: var(--text-weak); }

.ai-aside { display: flex; flex-direction: column; gap: 14px; }
.aside-body { padding: 14px 16px; }
.kv-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 7px 0; font-size: 12px; border-bottom: 1px dashed #152C46; }
.kv-row:last-child { border-bottom: 0; }
.kv-row span { color: var(--text-sub); }
.kv-row strong { font-weight: 600; font-variant-numeric: tabular-nums; }
.scope-item { display: flex; align-items: center; gap: 9px; padding: 7px 0; font-size: 12px; }
.scope-dot { width: 7px; height: 7px; border-radius: 50%; flex: 0 0 auto; }
.trust-panel .aside-body p { margin: 0 0 10px; font-size: 12px; line-height: 1.7; color: var(--text-sub); }
.trust-panel .aside-body ul { margin: 0 0 12px; padding-left: 16px; font-size: 12px; line-height: 1.9; color: var(--text-sub); }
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

@media (max-width: 1100px) {
  .ai-layout { grid-template-columns: 1fr; }
  .ai-aside { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .trust-panel { grid-column: 1 / -1; }
  .chat-panel { height: 560px; min-height: 0; }
}

@media (max-width: 768px) {
  .context-strip { gap: 8px 16px; padding: 12px; }
  .context-note { margin-left: 0; }
  .cap-grid { grid-template-columns: 1fr; }
  .ai-aside { grid-template-columns: 1fr; }
  .chat-panel { height: calc(100vh - 290px); min-height: 440px; }
  .chat-body { padding: 14px; }
  .msg-content { max-width: 88%; }
  .quick-prompts { overflow-x: auto; flex-wrap: nowrap; padding-bottom: 2px; }
  .quick-chip { flex: 0 0 auto; }
}

@media (prefers-reduced-motion: reduce) {
  .cap-card { transition: none; }
  .thinking-bubble i { animation: none; }
}
</style>
