export type DiseaseType = 'transverse' | 'longitudinal' | 'alligator' | 'pothole'
export type TaskStatus = 'pending' | 'recognizing' | 'reviewing' | 'deciding' | 'completed' | 'failed'
export type FlagStatus = 'pending' | 'confirmed' | 'false_positive'
export type MeasureMode = 'camera' | 'ruler' | 'none'
export type Grade = '轻' | '中' | '重'
export type ReportTemplateType = 'inspection' | 'maintenance' | 'summary'
export type ReportStatus = 'waiting' | 'generating' | 'done' | 'failed'
export type UserRole = 'admin' | 'engineer'

export interface KpiCard {
  key: string
  label: string
  value: number
  unit: string
  trend: number
  icon: string
  color: string
}

export interface DiseaseDist {
  type: DiseaseType
  name: string
  count: number
}

export interface RouteDist {
  road: string
  county: string
  count: number
  completed: number
}

export interface TrendPoint {
  date: string
  count: number
  reviewed: number
}

export interface DashboardCharts {
  days: number
  diseaseDist: DiseaseDist[]
  routeDist: RouteDist[]
  trend: TrendPoint[]
}

export interface TaskItem {
  id: string
  name: string
  road: string
  roadLevel: string
  county: string
  imageCount: number
  diseaseCount: number
  status: TaskStatus
  createdAt: string
  updatedAt: string
  equipment: string
  note?: string
}

export interface TaskFlow {
  time: string
  event: string
  operator: string
  description: string
}

export interface TaskDetail extends TaskItem {
  flows: TaskFlow[]
  imageUrls?: string[]
}

export interface TaskCreatePayload {
  name: string
  road: string
  roadLevel: string
  county: string
  equipment: string
  note?: string
}

export interface PolygonPoint {
  x: number
  y: number
}

/** 一块掩膜的多环描述：一个外轮廓 + 若干孔洞（环形裂缝中间完好路面必须挖空） */
export interface MaskPolygon {
  outer: PolygonPoint[]
  holes: PolygonPoint[][]
}

export interface DetectionItem {
  id: string
  imageIndex: number
  type: DiseaseType
  label: string
  confidence: number
  pixelArea: number
  status: FlagStatus
  polygon: PolygonPoint[]
  /** 完整轮廓：外轮廓 + 孔洞（环形掩膜必须靠孔洞才能正确渲染，否则会糊成实心） */
  polygons?: MaskPolygon[]
}

export interface RecognitionResult {
  taskId: string
  totalImages: number
  completedCount: number
  detections: DetectionItem[]
  imageUrls?: string[]
}

export interface DimensionItem {
  id: string
  type: DiseaseType
  label: string
  length: number
  width: number
  area: number
  density: number
  grade: Grade
}

export interface Calibration {
  mode: MeasureMode
  rulerLength?: number
  cameraHeight?: number
  pitch?: number
  scalePxPerMeter: number
  calibrated: boolean
}

export interface MeasureData {
  taskId: string
  calibration: Calibration
  dimensions: DimensionItem[]
  auditCount: number
  imageUrls?: string[]
}

export interface CarbonBreakdown {
  material: number
  transport: number
  machinery: number
  other: number
}

export interface SchemeItem {
  id: string
  name: string
  type: 'repair' | 'maintenance' | 'custom'
  cost: number
  carbon: CarbonBreakdown
  totalCo2e: number
  serviceYears: number
  recommended?: boolean
  note: string
}

export interface DecisionData {
  taskId: string
  params: {
    area: number
    serviceYears: number
    transportDistance: number
    materialUsage: number
    machineryHours: number
    fuelConsumption: number
  }
  schemes: SchemeItem[]
}

export interface ReviewMetric {
  month: string
  passRate: number
  total: number
}

export interface SchemeMetric {
  name: string
  totalCo2e: number
  cost: number
}

export interface StatsFilters {
  start?: string
  end?: string
  county?: string
  roadLevel?: string
  diseaseType?: string
}

export interface StatsRow {
  road: string
  county: string
  diseaseCount: number
  avgGrade: string
  schemeCount: number
  estimatedReduction: number
  reportStatus: string
}

export interface StatsData {
  diseaseDist: DiseaseDist[]
  routeDist: RouteDist[]
  trend: TrendPoint[]
  review: ReviewMetric[]
  schemeMetrics: SchemeMetric[]
  pendingTop: { label: string; count: number; type: 'task' | 'review' | 'decision' }[]
  rows: StatsRow[]
}

export interface ReportTemplate {
  id: string
  type: ReportTemplateType
  name: string
  description: string
  formats: string[]
  updatedAt: string
}

export interface ReportJob {
  id: string
  taskId: string
  templateType: ReportTemplateType
  templateName: string
  status: ReportStatus
  progress: number
  startedAt: string
  finishedAt?: string
}

export interface ReportHistory {
  id: string
  name: string
  scope: string
  taskId?: string
  templateType: ReportTemplateType
  creator: string
  version: string
  createdAt: string
  size: string
}

export interface ProcessItem {
  id: string
  name: string
  diseaseTypes: DiseaseType[]
  grades: string[]
  materialCost: number
  machineryHours: number
  costPerSqm: number
  serviceYears: number
  updatedAt: string
}

export interface EmissionFactor {
  id: string
  name: string
  value: number
  unit: string
  source: string
  year: number
  region: string
  version: string
  updatedAt: string
}

export interface ModelVersion {
  id: string
  name: string
  version: string
  mAp50: number
  mIoU: number
  sizeMb: number
  latency: number
  createdAt: string
  status: 'active' | 'archived' | 'training'
  /** 按类别的 mAP@50（两类模型时只报部分类别的真实分数，避免被平均分掩盖） */
  perClass?: { code: string; name: string; mAp50: number }[]
}

export interface AuditLog {
  id: string
  time: string
  module: string
  action: string
  target: string
  operator: string
  detail: string
}

export interface UserInfo {
  name: string
  role: UserRole
  org: string
}

// ── 推理相关类型 ──

export type InferenceModel = 'MDL-B0' | 'MDL-B1' | 'MDL-B2' | 'MDL-B2v2' | 'MDL-B3'

export interface PersistentDetection extends DetectionItem {
  modelId: string
  taskId: string
  imagePath: string
  createdAt: string
  bbox?: [number, number, number, number]
}

export interface UploadResult {
  taskId: string
  uploadedFiles: { index: number; path: string; size: number }[]
  totalFiles: number
}

export interface ModelWithActive extends ModelVersion {
  active: boolean
}

// ── AI 多模型路由相关类型（source 沿用 deepseek 标识代表真实 AI 应答）──

export interface AiProviderStatus {
  id: string
  name: string
  model: string
  visionModel: string
  enabled: boolean
  /** 是否允许在页面上自主启停（主模型常开） */
  toggleable?: boolean
  configured: boolean
  /** 每日调用上限，0 = 不限 */
  dailyLimit?: number
  /** 今天已用次数 */
  usedToday?: number
}

export interface AiStatus {
  configured: boolean
  strategy: 'priority' | 'roundrobin'
  providers: AiProviderStatus[]
  model: string
  visionConfigured: boolean
  visionModel: string
  baseUrl: string
  message: string
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface AiChatResult {
  answer: string
  source: 'deepseek' | 'local' | 'fallback' | 'error'
  /** 是否已按事实/推测分条标注 */
  labeled?: boolean
  model?: string
  provider?: string
  attempts?: number
}

export interface AiAdviceResult {
  text: string
  source: 'deepseek' | 'fallback' | 'error'
  model?: string
  error?: string
}

export interface AiReportResult {
  content: string
  source: 'deepseek' | 'fallback' | 'error'
  /** 真正出文的厂家（智谱 / 豆包 / DeepSeek） */
  provider?: string
  model?: string
  error?: string
}

export interface AiVisionResult {
  detections: DetectionItem[]
  summary: string
  source: 'deepseek' | 'fallback' | 'error'
  model?: string
}

/** 看图/看视频：图片、草图、表格、PPT 截图、公式、视频抽帧统一返回 */
export interface AiAnalyzeResult {
  answer: string
  source: 'vision' | 'fallback' | 'error'
  provider?: string
  model?: string
  /** 实际送进模型的画面数量 */
  frames?: number
  /** 是否已按「事实/推测」分条标注；false 时前端要提示整段看 */
  labeled?: boolean
  error?: string
}
