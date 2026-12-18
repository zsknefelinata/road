import { get, post, postRaw } from './http'
import type {
  AiAdviceResult,
  AiAnalyzeResult,
  AiChatResult,
  AiReportResult,
  AiStatus,
  AiVisionResult,
  AuditLog,
  ChatMessage,
  DashboardCharts,
  DecisionData,
  DetectionItem,
  DimensionItem,
  EmissionFactor,
  InferenceModel,
  KpiCard,
  MeasureData,
  ModelVersion,
  ModelWithActive,
  ProcessItem,
  RecognitionResult,
  ReportHistory,
  ReportJob,
  ReportTemplate,
  SchemeItem,
  StatsData,
  StatsFilters,
  TaskCreatePayload,
  TaskDetail,
  TaskItem,
  UploadResult
} from '@/types'

export const dashboardApi = {
  getKpi: () => get<KpiCard[]>('/dashboard/kpi'),
  getCharts: (days: number) => get<DashboardCharts>('/dashboard/charts', { days }),
  getRecentTasks: () => get<TaskItem[]>('/dashboard/recent-tasks')
}

export const tasksApi = {
  list: (params?: Record<string, unknown>) => get<TaskItem[]>('/tasks', params),
  create: (payload: TaskCreatePayload) => post<TaskItem>('/tasks', payload),
  detail: (id: string) => get<TaskDetail>('/tasks/detail', { id }),
  batch: (action: string, ids: string[]) => post<{ count: number }>('/tasks/batch', { action, ids }),
  upload: (taskId: string, count: number) => post<{ uploaded: number }>('/tasks/upload', { taskId, count }),
  /** 图片上传（multipart/form-data） */
  uploadImages: (taskId: string, files: File[]) => {
    const form = new FormData()
    form.append('taskId', taskId)
    files.forEach((f) => form.append('files', f))
    return post<UploadResult>('/tasks/upload-image', form)
  }
}

export const recognitionApi = {
  results: (taskId: string) => get<RecognitionResult>('/recognition/results', { taskId }),
  flag: (id: string, flag: 'confirmed' | 'false_positive') =>
    post<DetectionItem>('/recognition/flag', { id, flag }),
  /** 重新识别，支持指定模型 */
  rerun: (taskId: string, imageIndex: number, modelId?: InferenceModel) =>
    post<{ imageIndex: number; status: string; modelId?: InferenceModel }>('/recognition/rerun', { taskId, imageIndex, modelId })
}

export const measureApi = {
  data: (taskId: string) => get<MeasureData>('/measure/data', { taskId }),
  save: (taskId: string, items: DimensionItem[]) =>
    post<{ saved: number; updatedAt: string }>('/measure/save', { taskId, items })
}

export const decisionApi = {
  data: (taskId: string) => get<DecisionData>('/decision/data', { taskId }),
  save: (taskId: string, schemes: SchemeItem[]) =>
    post<{ saved: number; message: string }>('/decision/save', { taskId, schemes })
}

export const statsApi = {
  data: (filters: StatsFilters) => get<StatsData>('/stats/data', { ...filters })
}

export const reportsApi = {
  templates: () => get<ReportTemplate[]>('/reports/templates'),
  queue: () => get<ReportJob[]>('/reports/queue'),
  history: () => get<ReportHistory[]>('/reports/history'),
  generate: (payload: { templateId: string; templateType: string; scope: string; taskId?: string }) =>
    post<ReportJob>('/reports/generate', payload)
}

export const settingsApi = {
  processes: () => get<ProcessItem[]>('/settings/processes'),
  saveProcess: (item: ProcessItem) => post<ProcessItem>('/settings/processes/save', item),
  emissions: () => get<EmissionFactor[]>('/settings/emissions'),
  saveEmission: (item: EmissionFactor) => post<EmissionFactor>('/settings/emissions/save', item),
  models: () => get<ModelWithActive[]>('/settings/models'),
  /** 切换当前激活模型 */
  activateModel: (modelId: InferenceModel) =>
    post<{ activeModel: InferenceModel }>('/settings/models/activate', { modelId }),
  auditLogs: () => get<AuditLog[]>('/settings/audit-logs')
}

/**
 * 语音识别结果。
 *
 * `text` 与 `textZh` 是刻意分开的两轨：
 * - `text`   用户原话（粤语模式下保留粤语用字）。填进输入框，让用户确认「我说的是这个」。
 * - `textZh` 归一化后的普通话版本（已做同音纠错 + 粤语转写）。用来告诉用户「系统理解成了什么」。
 * 真正检索时传的是输入框内容，服务端还会再归一化一遍，所以用户改字后以改后的为准。
 */
export interface AsrResult {
  text: string
  textZh: string
  textRaw: string
  /** 是否发生过同音纠错/粤语转写 */
  corrected: boolean
  lang: string
  seconds: number
  /** 0~1，由引擎的 avg_logprob 折算 */
  confidence: number
  /** 置信度偏低，前端应提示用户确认 */
  lowConf: boolean
  engine: string
  error: string
}

/** 输入语言：决定回答口径，不决定检索语言（检索始终走普通话归一化） */
export type InputLang = 'zh' | 'yue' | 'en'

/** 翻译结果 */
export interface TranslateResult {
  text: string
  provider: string
  model: string
  cached: boolean
}

/** 知识库体检结果：条目数与出处覆盖率，用来在界面上显示真实规模 */
export interface KbStats {
  total: number
  legacy: number
  fresh: number
  withRefs: number
  groups: Record<string, number>
}

export const aiApi = {
  /** 查询 AI 大模型配置状态（默认智谱 GLM 免费模型） */
  status: () => get<AiStatus>('/ai/status'),
  /**
   * 知识库实际条目数。
   *
   * 前端原本把「491 条」写死在模板里，知识库扩到 700+ 之后界面上还是 491，
   * 与实际不符。这里改成向服务端要真实数字，以后扩库不必再改前端。
   */
  kbStats: () => get<KbStats>('/ai/kb/stats'),
  /** 自主启停兜底模型（豆包 / DeepSeek）；主模型与知识库不受影响 */
  providerToggle: (id: string, enabled: boolean) =>
    post<{ message: string; status: AiStatus }>('/ai/provider-toggle', { id, enabled }, 20000),
  /** 本地离线语音识别：普通话 zh / 粤语 yue / 英语 en / 自动 auto */
  asr: (audio: Blob, lang: 'zh' | 'yue' | 'en' | 'auto' = 'zh') =>
    postRaw<AsrResult>(`/ai/asr?lang=${lang}`, audio, 120000),
  /** 本地识别服务是否活着 */
  asrStatus: () =>
    get<{
      up: boolean
      engine: string
      model: string
      loaded: boolean
      sensevoice: boolean
      /** 装了 SenseVoice 却在跑 whisper：启动时用错虚拟环境，粤语会明显变差 */
      degraded?: boolean
    }>('/ai/asr/status', undefined, 5000),
  /** 输入语言：只影响回答口径（粤语问→书面中文答；英语问→英文+中文对照） */
  /** 通用问答助手 */
  chat: (question: string, history: ChatMessage[] = [], taskId?: string, lang?: InputLang) =>
    post<AiChatResult>('/ai/chat', { question, history, taskId, lang }, 60000),
  /**
   * 流式问答：正文增量逐块回调，done 事件带闸门处理后的最终结果。
   *
   * 不用 axios 是因为它不支持 SSE 的增量读取。服务端对流式请求统一返回 SSE，
   * 哪怕没调模型（知识库直答）也用 done 一次发完，所以这里只需要处理一种响应形态。
   */
  chatStream: async (
    question: string,
    history: ChatMessage[],
    onDelta: (text: string) => void,
    taskId?: string,
    lang?: InputLang
  ): Promise<AiChatResult> => {
    const res = await fetch('/api/ai/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question, history, taskId, lang, stream: true })
    })
    if (!res.ok || !res.body) throw new Error(`请求失败：HTTP ${res.status}`)

    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let result: AiChatResult | null = null

    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      // SSE 事件之间以空行分隔，最后一段可能不完整，留到下一块
      const events = buffer.split('\n\n')
      buffer = events.pop() ?? ''
      for (const evt of events) {
        let event = 'message'
        let data = ''
        for (const line of evt.split('\n')) {
          if (line.startsWith('event:')) event = line.slice(6).trim()
          else if (line.startsWith('data:')) data += line.slice(5).trim()
        }
        if (!data) continue
        let parsed: any
        try {
          parsed = JSON.parse(data)
        } catch {
          continue
        }
        if (event === 'delta') onDelta(parsed.text ?? '')
        else if (event === 'done') result = parsed as AiChatResult
        else if (event === 'error') throw new Error(parsed.message || '生成失败')
      }
    }

    if (!result) throw new Error('流式响应中断，没拿到完整回答')
    return result
  },
  /** 低碳决策推荐理由 */
  decisionAdvice: (taskId: string, params: unknown, schemes: unknown) =>
    post<AiAdviceResult>('/ai/decision-advice', { taskId, params, schemes }, 60000),
  /** 报告正文生成 */
  report: (payload: { templateType: string; templateName: string; taskId?: string }) =>
    post<AiReportResult>('/ai/report', payload, 60000),
  /** 通用报告生成：按一句话需求判断体裁并成文（处治报告 / 检查报告 / 整改说明 / 年度总结等） */
  reportGen: (payload: { request: string; subject?: string; place?: string; time?: string; facts?: string }) =>
    post<AiReportResult>('/ai/report-gen', payload, 180000),
  /** 视觉复核（base64 data URL） */
  vision: (image: string, question?: string, taskId?: string) =>
    post<AiVisionResult>('/ai/vision', { image, question, taskId }, 120000),
  /**
   * 把一条回答翻译成英文（或把英文翻回中文）。
   * 服务端做，是为了术语与标准号一致：JTG 5142、12345、江门这些不能被改写。
   */
  translate: (text: string, target: 'en' | 'zh') =>
    post<TranslateResult>('/ai/translate', { text, target }, 60000),
  /**
   * 语音合成：返回 mp3 的 Blob。
   * 拿不到（本机合成服务没起来 / 断网）时返回 null，由调用方退回浏览器朗读。
   * rate 是 edge-tts 的相对语速（"+15%" 这种），不传就是默认语速。
   */
  tts: async (text: string, voice: string, rate?: string): Promise<Blob | null> => {
    try {
      const res = await fetch('/api/ai/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, voice, ...(rate ? { rate } : {}) }),
        // 合成服务内部会重试，最坏情况要几十秒；这里给足，别自己先把请求掐了
        signal: AbortSignal.timeout(100000)
      })
      if (!res.ok) return null
      const blob = await res.blob()
      return blob.size ? blob : null
    } catch {
      return null
    }
  },
  /** 看图/看视频：图片、手绘草图、表格、PPT 截图、公式、视频抽帧 */
  analyze: (payload: { images: string[]; question?: string; kind?: 'image' | 'video' }) =>
    post<AiAnalyzeResult>('/ai/analyze', payload, 180000)
}
