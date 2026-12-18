import express, { type NextFunction, type Request, type Response } from "express"
import cors from "cors"
import multer from "multer"
import path from "path"
import fs from "fs"
import { runRecognition, getPersistentDetections, clearPersistentDetections } from "./ai.js"
import {
  auditLogs,
  dashboardCharts,
  decisionData,
  detections,
  dimensions,
  emissions,
  kpis,
  measureData,
  models,
  processes,
  reportHistory,
  reportQueue,
  reportTemplates,
  statsData,
  taskDetail,
  taskFlows,
  tasks,
} from "./data.js"
import type {
  DiseaseType,
  EmissionFactor,
  InferenceModel,
  ProcessItem,
  ReportJob,
  TaskCreatePayload,
  TaskItem,
  TaskStatus,
  TaskFlow,
  Grade,
  MeasureMode,
  SchemeItem,
} from "./types.js"

const now = () => new Date().toISOString().slice(0, 16).replace("T", " ")

function ok(res: Response, data: unknown) {
  res.json({ code: 0, data, message: "success" })
}

function fail(res: Response, message: string, code = 400) {
  res.status(code).json({ code, data: null, message })
}

function queryString(req: Request, key: string): string {
  const value = req.query[key]
  return typeof value === "string" ? value : ""
}

function bodyString(body: unknown, key: string): string {
  if (body && typeof body === "object") {
    const v = (body as Record<string, unknown>)[key]
    return typeof v === "string" ? v : ""
  }
  return ""
}

// ── 上传配置 ──────────────────────────────

const UPLOAD_DIR = path.resolve(process.cwd(), "uploads")
if (!fs.existsSync(UPLOAD_DIR)) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true })
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, UPLOAD_DIR)
  },
  filename: (_req, file, cb) => {
    const unique = `${Date.now()}-${Math.round(Math.random() * 1e9)}${path.extname(file.originalname)}`
    cb(null, unique)
  },
})

const upload = multer({
  storage,
  limits: { fileSize: 20 * 1024 * 1024 }, // 20MB
  fileFilter: (_req, file, cb) => {
    const allowed = [".jpg", ".jpeg", ".png", ".bmp", ".webp"]
    const ext = path.extname(file.originalname).toLowerCase()
    if (allowed.includes(ext)) cb(null, true)
    else cb(new Error(`不支持的文件类型: ${ext}`))
  },
})

// ── 全局当前激活模型 ─────────────────────
let currentModelId: InferenceModel = (process.env.DEFAULT_MODEL_ID as InferenceModel) || "MDL-B1"

// ── 路由 ──────────────────────────────────

const router = express.Router()

// 健康检查
router.get("/health", (_req, res) => {
  const aiMode = process.env.AI_RECOGNITION_ENABLED === "true" ? "remote" : "local-python"
  ok(res, {
    status: "alive",
    time: now(),
    aiMode,
    currentModel: models.find((m) => m.id === currentModelId),
  })
})

// ── dashboard ──
router.get("/dashboard/kpi", (_req, res) => {
  ok(res, kpis)
})

router.get("/dashboard/charts", (_req, res) => {
  ok(res, dashboardCharts)
})

router.get("/dashboard/recent-tasks", (_req, res) => {
  ok(res, tasks.slice(0, 6))
})

// ── tasks ──
router.get("/tasks", (req, res) => {
  const status = queryString(req, "status")
  const roadLevel = queryString(req, "roadLevel")
  const county = queryString(req, "county")
  let list = tasks
  if (status) list = list.filter((task) => task.status === status)
  if (roadLevel) list = list.filter((task) => task.roadLevel === roadLevel)
  if (county) list = list.filter((task) => task.county === county)
  ok(res, list)
})

router.post("/tasks", (req, res) => {
  const payload = req.body as TaskCreatePayload
  if (!payload?.name || !payload?.road) {
    fail(res, "任务名称和路段不能为空")
    return
  }
  const task: TaskItem = {
    id: `RD-${Date.now()}-${Math.floor(Math.random() * 900 + 100)}`,
    name: payload.name,
    road: payload.road,
    roadLevel: payload.roadLevel || "",
    county: payload.county || "",
    imageCount: 0,
    diseaseCount: 0,
    status: "pending",
    createdAt: now(),
    updatedAt: now(),
    equipment: payload.equipment || "",
    note: payload.note || "",
  }
  tasks.unshift(task)

  // 为该任务创建专属上传子目录
  const taskUploadDir = path.join(UPLOAD_DIR, task.id)
  if (!fs.existsSync(taskUploadDir)) {
    fs.mkdirSync(taskUploadDir, { recursive: true })
  }

  ok(res, task)
})

router.get("/tasks/detail", (req, res) => {
  const id = queryString(req, "id")
  const task = tasks.find((item) => item.id === id)
  if (!task) {
    fail(res, "任务不存在")
    return
  }
  const flows: TaskFlow[] = []
  flows.push({ time: task.createdAt, event: "创建任务", operator: "当前用户", description: "新建巡检任务 " + task.name })
  if (task.imageCount > 0) {
    flows.push({ time: task.updatedAt, event: "批量上传", operator: "当前用户", description: "上传 " + task.imageCount + " 张影像" })
  }
  if (["recognizing", "reviewing", "deciding", "completed"].includes(task.status)) {
    flows.push({ time: task.updatedAt, event: "启动识别", operator: "系统", description: "进入 AI 识别流水线" })
    flows.push({ time: task.updatedAt, event: "识别完成", operator: "系统", description: "识别 " + task.diseaseCount + " 处病害" })
  }
  if (["reviewing", "deciding", "completed"].includes(task.status)) {
    flows.push({ time: task.updatedAt, event: "进入复核", operator: "当前用户", description: "开始人工复核掩码与类别" })
  }
  const taskDir = path.join(UPLOAD_DIR, id)
  let imageUrls: string[] = []
  if (fs.existsSync(taskDir)) {
    imageUrls = fs.readdirSync(taskDir)
      .filter((f) => [".jpg", ".jpeg", ".png", ".bmp", ".webp"].includes(path.extname(f).toLowerCase()))
      .sort()
      .map((f) => `/uploads/${id}/${f}`)
  }
  ok(res, { ...task, flows, imageUrls })
})

router.post("/tasks/batch", async (req, res, next) => {
  const body = req.body as { action: string; ids: string[] }
  const statusMap: Record<string, TaskStatus> = {
    start: "recognizing",
    fail: "failed",
    archive: "completed",
  }
  const ids = Array.isArray(body?.ids) ? body.ids : []

  tasks.forEach((task) => {
    if (ids.includes(task.id)) {
      task.status = statusMap[body.action] || task.status
      task.updatedAt = now()
    }
  })

  // start: async trigger real inference
  if (body.action === "start") {
    for (const id of ids) {
      const task = tasks.find((t) => t.id === id)
      if (!task) continue
      const taskDir = path.join(UPLOAD_DIR, id)
      const hasImages = fs.existsSync(taskDir) && fs.readdirSync(taskDir).length > 0
      const imageCount = hasImages
        ? fs.readdirSync(taskDir).filter((f) =>
            [".jpg", ".jpeg", ".png", ".bmp", ".webp"].includes(path.extname(f).toLowerCase())
          ).length
        : task.imageCount || 1

      // async inference (non-blocking)
      runRecognition(id, imageCount, currentModelId, hasImages ? taskDir : undefined)
        .then((result) => {
          task.diseaseCount = result.detections.length
          task.status = "reviewing"
          task.updatedAt = now()
          console.log("[Recognition] Task " + id + " done: " + result.detections.length + " detections")
        })
        .catch((err) => {
          const msg = err instanceof Error ? err.message : String(err)
          console.error("[Recognition] Task " + id + " failed: " + msg)
          task.status = "failed"
          task.updatedAt = now()
        })
    }
  }

  ok(res, { count: ids.length })
})

router.post("/tasks/upload", (req, res) => {
  const body = req.body as { taskId: string; count: number }
  const count = Number(body?.count || 0)
  const task = tasks.find((item) => item.id === body?.taskId)
  if (task) {
    task.imageCount += count
    task.updatedAt = now()
  }
  ok(res, { uploaded: count })
})

/**
 * 图片上传接口（multipart/form-data）
 * 前端通过 FormData 上传，字段名 files[]
 */
router.post(
  "/tasks/upload-image",
  upload.array("files", 50),
  (req, res) => {
    const taskId = req.body.taskId || ""
    const files = (req.files || []) as Express.Multer.File[]

    if (!taskId) {
      // 清理已上传的临时文件
      files.forEach((f) => {
        try { fs.unlinkSync(f.path) } catch { /* noop */ }
      })
      fail(res, "缺少 taskId")
      return
    }

    // 将文件移动到任务专属目录
    const taskDir = path.join(UPLOAD_DIR, taskId)
    if (!fs.existsSync(taskDir)) {
      fs.mkdirSync(taskDir, { recursive: true })
    }

    const uploadedFiles = files.map((file, index) => {
      const dest = path.join(taskDir, file.filename)
      try {
        fs.renameSync(file.path, dest)
      } catch {
        // 跨分区时 rename 失败，改用 copy + unlink
        fs.copyFileSync(file.path, dest)
        fs.unlinkSync(file.path)
      }
      return {
        index,
        path: dest,
        size: file.size,
      }
    })

    // 更新任务图片计数
    const task = tasks.find((t) => t.id === taskId)
    if (task) {
      task.imageCount += uploadedFiles.length
      task.updatedAt = now()
    }

    ok(res, {
      taskId,
      uploadedFiles,
      totalFiles: uploadedFiles.length,
    })
  }
)

// ── recognition ──
router.get("/recognition/results", (req, res) => {
  const taskId = queryString(req, "taskId")
  if (!taskId) {
    fail(res, "缺少 taskId")
    return
  }
  const task = tasks.find((t) => t.id === taskId)
  const persisted = getPersistentDetections(taskId)
  const activeDetections = persisted.length > 0 ? persisted : []
  // build image URLs from uploaded files
  const taskDir = path.join(UPLOAD_DIR, taskId)
  let imageUrls: string[] = []
  if (fs.existsSync(taskDir)) {
    imageUrls = fs.readdirSync(taskDir)
      .filter((f) => [".jpg", ".jpeg", ".png", ".bmp", ".webp"].includes(path.extname(f).toLowerCase()))
      .sort()
      .map((f) => `/uploads/${taskId}/${f}`)
  }
  // 任务对象只存在于内存种子数据里，重启后运行时新建的任务会查不到，
  // 这时按磁盘上真实存在的图片数兜底，否则前端进度条会算出 NaN%。
  const imageCount = imageUrls.length || task?.imageCount || 0
  ok(res, {
    taskId,
    totalImages: imageCount,
    completedCount: imageCount,
    detections: activeDetections,
    imageUrls,
})
})

router.post("/recognition/flag", (req, res) => {
  const body = req.body as { id: string; flag: "confirmed" | "false_positive" }
  const item = detections.find((det) => det.id === body?.id)
  if (!item) {
    fail(res, "检测记录不存在")
    return
  }
  item.status = body.flag
  ok(res, item)
})

router.post("/recognition/rerun", async (req, res, next) => {
  try {
    const body = req.body as {
      taskId: string
      imageIndex: number
      modelId?: InferenceModel
    }
    const modelId = body?.modelId || currentModelId
    const taskId = body?.taskId || taskDetail.id
    const taskDir = path.join(UPLOAD_DIR, taskId)

    // 如果本机有上传图片，走真实推理；否则计数走 mock
    const hasImages = fs.existsSync(taskDir) && fs.readdirSync(taskDir).length > 0
    const imageCount = hasImages
      ? fs.readdirSync(taskDir).filter((f) =>
          [".jpg", ".jpeg", ".png", ".bmp", ".webp"].includes(path.extname(f).toLowerCase())
        ).length
      : Number(body?.imageIndex ?? 1)

    const result = await runRecognition(
      taskId,
      imageCount,
      modelId,
      hasImages ? taskDir : undefined
    )

    // 更新任务状态与计数
    const task = tasks.find((t) => t.id === taskId)
    if (task) {
      task.diseaseCount = result.detections.length
      task.status = "reviewing"
      task.updatedAt = now()
    }

    ok(res, { ...result, modelId })
  } catch (error) {
    next(error)
  }
})

// ── measure ──
router.get("/measure/data", (req, res) => {
  const taskId = queryString(req, "taskId")
  const persisted = getPersistentDetections(taskId)
  const taskDir = path.join(UPLOAD_DIR, taskId)
  let imageUrls: string[] = []
  if (fs.existsSync(taskDir)) {
    imageUrls = fs.readdirSync(taskDir)
      .filter((f) => [".jpg", ".jpeg", ".png", ".bmp", ".webp"].includes(path.extname(f).toLowerCase()))
      .sort()
      .map((f) => `/uploads/${taskId}/${f}`)
  }
  const dims = persisted.map((det, idx) => {
    const areaM2 = Math.max(0.01, Math.round((det.pixelArea / 10000) * 100) / 100)
    const length = Math.round(Math.sqrt(areaM2) * 100) / 100
    const width = Math.round((areaM2 / (length || 1)) * 100) / 100
    return {
      id: "DIM-" + String(idx + 1).padStart(3, "0"),
      type: det.type,
      label: det.label,
      length,
      width,
      area: areaM2,
      density: Math.round(det.confidence * 1000) / 10,
      grade: (det.confidence > 0.7 ? "轻" : det.confidence > 0.4 ? "中" : "重") as Grade,
    }
  })
  ok(res, {
    taskId: taskId || "",
    calibration: { mode: "ruler" as MeasureMode, rulerLength: 1, scalePxPerMeter: 18.6, calibrated: true },
    dimensions: dims,
    auditCount: 0,
    imageUrls,
  })
})

router.post("/measure/save", (req, res) => {
  const body = req.body as { taskId: string; items: typeof dimensions }
  const items = Array.isArray(body?.items) ? body.items : []
  items.forEach((next) => {
    const idx = dimensions.findIndex((item) => item.id === next.id)
    if (idx >= 0) dimensions[idx] = next
  })
  ok(res, { saved: items.length, updatedAt: now() })
})

// ── decision ──
router.get("/decision/data", (req, res) => {
  const taskId = queryString(req, "taskId")
  const persisted = getPersistentDetections(taskId)
  const totalArea = persisted.reduce((sum, det) => sum + det.pixelArea, 0)
  const areaM2 = Math.max(0.1, Math.round((totalArea / 10000) * 100) / 100)
  const potholeCount = persisted.filter((d) => d.type === "pothole").length
  const alligatorCount = persisted.filter((d) => d.type === "alligator").length
  const crackCount = persisted.filter((d) => d.type === "transverse" || d.type === "longitudinal").length
  const schemes: SchemeItem[] = []

  // 传统热补永远作为「基准方案」出现：前端要靠它算「较传统热补低 X%」，
  // 少一条 repair 基准，低碳决策页的推荐理由就会是空的。
  if (potholeCount > 0 || alligatorCount > 0) {
    schemes.push({
      id: "S1", name: "传统热补", type: "repair" as const, cost: Math.round(areaM2 * 86),
      serviceYears: 3, recommended: false,
      carbon: { material: Math.round(areaM2 * 3.2), transport: Math.round(areaM2 * 0.7), machinery: Math.round(areaM2 * 2.1), other: Math.round(areaM2 * 0.3) },
      totalCo2e: Math.round(areaM2 * 6.3),
      note: "工艺成熟，但开凿作业能耗高，复修周期短。",
    })
  } else {
    // 只有裂缝的任务也要有对比基准，否则「比传统热补低多少」无从计算
    schemes.push({
      id: "S1", name: "传统热补（基准）", type: "repair" as const, cost: Math.round(areaM2 * 86),
      serviceYears: 3, recommended: false,
      carbon: { material: Math.round(areaM2 * 3.2), transport: Math.round(areaM2 * 0.7), machinery: Math.round(areaM2 * 2.1), other: Math.round(areaM2 * 0.3) },
      totalCo2e: Math.round(areaM2 * 6.3),
      note: "开槽清缝后热料回填，作为碳排基线用于对比。",
    })
  }

  if (crackCount > 0) {
    schemes.push({
      id: "S2", name: "预防性灌缝", type: "maintenance" as const, cost: Math.round(areaM2 * 32),
      serviceYears: 5, recommended: true,
      carbon: { material: Math.round(areaM2 * 1.2), transport: Math.round(areaM2 * 0.3), machinery: Math.round(areaM2 * 0.8), other: Math.round(areaM2 * 0.1) },
      totalCo2e: Math.round(areaM2 * 2.4),
      note: "材料用量低，服务期长，周期累计碳排最低。",
    })
  }

  // 第三条候选：按当前参数自由组合的封涂层养护，给决策者一个中间档
  schemes.push({
    id: "S3", name: "封涂层养护", type: "custom" as const, cost: Math.round(areaM2 * 48),
    serviceYears: 4, recommended: false,
    carbon: { material: Math.round(areaM2 * 1.8), transport: Math.round(areaM2 * 0.4), machinery: Math.round(areaM2 * 1.1), other: Math.round(areaM2 * 0.2) },
    totalCo2e: Math.round(areaM2 * 3.5),
    note: "按当前参数组合的中间方案，兼顾成本与服务期。",
  })
  ok(res, {
    taskId: taskId || "",
    params: { area: areaM2, serviceYears: 5, transportDistance: 18, materialUsage: Math.round(areaM2 * 0.1 * 10) / 10, machineryHours: Math.round(areaM2 * 0.05 * 10) / 10, fuelConsumption: Math.round(areaM2 * 0.8) },
    schemes,
  })
})

router.post("/decision/save", (req, res) => {
  const body = req.body as { taskId: string; schemes: unknown[] }
  ok(res, { saved: Array.isArray(body?.schemes) ? body.schemes.length : 0, message: "方案已保存" })
})

// ── stats ──
router.get("/stats/data", (_req, res) => {
  ok(res, statsData)
})

// ── reports ──
router.get("/reports/templates", (_req, res) => {
  ok(res, reportTemplates)
})

router.get("/reports/queue", (_req, res) => {
  ok(res, reportQueue)
})

router.get("/reports/history", (_req, res) => {
  ok(res, reportHistory)
})

router.post("/reports/generate", (req, res) => {
  const body = req.body as { templateId: string; templateType: string; taskId?: string }
  const template =
    reportTemplates.find((item) => item.id === body?.templateId) || reportTemplates[0]
  const job: ReportJob = {
    id: `JOB-${Date.now()}`,
    taskId: body?.taskId || "RD-20260902-003",
    templateType: (body?.templateType || template.type) as ReportJob["templateType"],
    templateName: template.name,
    status: "generating",
    progress: 0,
    startedAt: now(),
  }
  reportQueue.unshift(job)
  ok(res, job)
})

// ── settings ──
router.get("/settings/processes", (_req, res) => {
  ok(res, processes)
})

router.post("/settings/processes/save", (req, res) => {
  const item = req.body as ProcessItem
  if (!item?.id || !item?.name) {
    fail(res, "工艺名称不能为空")
    return
  }
  const idx = processes.findIndex((row) => row.id === item.id)
  item.updatedAt = now()
  if (idx >= 0) processes[idx] = item
  else processes.unshift(item)
  ok(res, item)
})

router.get("/settings/emissions", (_req, res) => {
  ok(res, emissions)
})

router.post("/settings/emissions/save", (req, res) => {
  const item = req.body as EmissionFactor
  if (!item?.id || !item?.name) {
    fail(res, "排放因子名称不能为空")
    return
  }
  const idx = emissions.findIndex((row) => row.id === item.id)
  item.updatedAt = now()
  if (idx >= 0) emissions[idx] = item
  else emissions.unshift(item)
  ok(res, item)
})

// 获取模型版本列表（含当前激活标记）
router.get("/settings/models", (_req, res) => {
  ok(res,
    models.map((m) => ({
      ...m,
      active: m.id === currentModelId,
    }))
  )
})

// 切换当前激活模型
router.post("/settings/models/activate", (req, res) => {
  const body = req.body as { modelId: InferenceModel }
  const modelId = body?.modelId
  const validIds: InferenceModel[] = ["MDL-B0", "MDL-B1", "MDL-B2", "MDL-B2v2", "MDL-B3"]
  if (!modelId || !validIds.includes(modelId)) {
    fail(res, "无效的模型ID")
    return
  }
  currentModelId = modelId
  ok(res, { activeModel: currentModelId })
})

router.get("/settings/audit-logs", (_req, res) => {
  ok(res, auditLogs)
})

// ── 错误处理中间件 ──

export function createApp() {
  const app = express()
  app.use(cors())
  app.use(express.json())
  app.use("/api", router)
  app.use("/uploads", express.static(UPLOAD_DIR))

  // multer 错误处理
  app.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (error instanceof multer.MulterError) {
      if (error.code === "LIMIT_FILE_SIZE") {
        fail(res, "单个文件大小不能超过20MB", 413)
        return
      }
      fail(res, `上传错误: ${error.message}`, 400)
      return
    }
    if (error instanceof Error && error.message.includes("不支持的文件类型")) {
      fail(res, error.message, 415)
      return
    }
    next(error)
  })

  app.use((_req, res) => {
    fail(res, "Not Found", 404)
  })

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const message = error instanceof Error ? error.message : "Internal Server Error"
    fail(res, message, 500)
  })
  return app
}
