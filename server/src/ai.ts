import { spawn } from "child_process"
import path from "path"
import fs from "fs"
import { fileURLToPath } from "url"
import type {
  DetectionItem,
  InferenceModel,
  PersistentDetection,
  PolygonPoint,
  RecognitionResult,
} from "./types.js"

/** 服务端源码目录（server/src）与项目根目录，避免依赖 process.cwd() */
const SERVER_SRC_DIR = path.dirname(fileURLToPath(import.meta.url))
const SERVER_ROOT = path.resolve(SERVER_SRC_DIR, "..")
const PROJECT_ROOT = path.resolve(SERVER_ROOT, "..")

const labels: Record<string, string> = {
  transverse: "横向裂缝",
  longitudinal: "纵向裂缝",
  alligator: "龟裂",
  pothole: "坑槽",
}

const TYPE_MAP: Record<string, string> = {
  D00: "longitudinal",
  D10: "transverse",
  D20: "alligator",
  D40: "pothole",
}

/** 模型权重路径映射（需根据实际模型文件位置配置） */
function getModelWeightsDir(): string {
  // 默认指向 wy 目录下的权重目录；可通过 MODEL_WEIGHTS_DIR 环境变量覆盖
  const envDir = process.env.MODEL_WEIGHTS_DIR
  if (envDir && fs.existsSync(envDir)) return envDir

  // 尝试桌面 RDS_models 目录（新模型）
  const rdsDir = path.join(
    process.env.USERPROFILE || process.env.HOME || ".",
    "Desktop", "比赛", "交通大赛", "RDS_models", "RDS_models"
  )
  if (fs.existsSync(rdsDir)) return rdsDir

  // 尝试桌面 wy 目录
  const desktopDir = path.join(
    process.env.USERPROFILE || process.env.HOME || ".",
    "Desktop",
    "wy",
    "wy"
  )
  if (fs.existsSync(desktopDir)) return desktopDir

  // 尝试桌面 比赛/交通大赛/wy 目录
  const desktopDir2 = path.join(
    process.env.USERPROFILE || process.env.HOME || ".",
    "Desktop", "比赛", "交通大赛", "wy", "wy"
  )
  if (fs.existsSync(desktopDir2)) return desktopDir2

  return "./models"
}

const MODEL_WEIGHT_PATHS: Record<InferenceModel, string> = {
  "MDL-B0": path.join(SERVER_ROOT, "models", "best.pt"),
  "MDL-B1": path.join(SERVER_ROOT, "models", "best.pt"),
  "MDL-B2": path.join(SERVER_ROOT, "models", "best.pt"),
  "MDL-B2v2": path.join(SERVER_ROOT, "models", "best.pt"),
  "MDL-B3": path.join(SERVER_ROOT, "models", "best.pt"),
}

/**
 * 选择运行推理脚本的 Python 解释器。
 * 系统 PATH 里的 python 通常没有装 ultralytics，必须优先使用项目内 .venv。
 */
function resolvePythonBin(): string {
  const candidates = [
    process.env.PYTHON_BIN,
    path.join(PROJECT_ROOT, ".venv", "Scripts", "python.exe"),
    path.join(PROJECT_ROOT, ".venv", "bin", "python"),
  ].filter(Boolean) as string[]

  for (const c of candidates) {
    if (fs.existsSync(c)) return c
  }
  return process.platform === "win32" ? "python" : "python3"
}

/** 持久化的检测记录（按 taskId 分组）。落盘到 server/detections.json，
 *  否则每次重启后端识别结果全丢，页面一打开就是"暂无结果"。 */
const DETECTIONS_FILE = path.join(SERVER_ROOT, "detections.json")
const persistentDetections: Map<string, PersistentDetection[]> = new Map()

function persistDetections(): void {
  try {
    const plain: Record<string, PersistentDetection[]> = {}
    for (const [taskId, list] of persistentDetections.entries()) plain[taskId] = list
    fs.writeFileSync(DETECTIONS_FILE, JSON.stringify(plain), "utf-8")
  } catch (error) {
    console.error("[persist] 写检测结果失败:", error)
  }
}

function restoreFromDisk(): void {
  try {
    if (!fs.existsSync(DETECTIONS_FILE)) return
    const parsed = JSON.parse(fs.readFileSync(DETECTIONS_FILE, "utf-8")) as Record<string, PersistentDetection[]>
    for (const [taskId, list] of Object.entries(parsed)) {
      if (Array.isArray(list) && list.length) persistentDetections.set(taskId, list)
    }
    console.log(`[persist] 已恢复 ${persistentDetections.size} 个任务的识别结果`)
  } catch (error) {
    console.error("[persist] 读取检测结果失败:", error)
  }
}

restoreFromDisk()

/** 生成模拟检测数据（fallback） */
function randomPolygon(): PolygonPoint[] {
  const cx = 0.2 + Math.random() * 0.6
  const cy = 0.2 + Math.random() * 0.6
  return [
    { x: cx, y: cy },
    { x: cx + 0.18, y: cy - 0.08 },
    { x: cx + 0.22, y: cy + 0.14 },
    { x: cx + 0.05, y: cy + 0.16 },
  ]
}

function makeDetection(index: number): DetectionItem {
  const keys = ["transverse", "longitudinal", "alligator", "pothole"]
  const type = keys[index % keys.length] as DetectionItem["type"]
  return {
    id: `DET-${Date.now()}-${index}`,
    imageIndex: index,
    type,
    label: labels[type],
    confidence: Number((0.78 + Math.random() * 0.2).toFixed(2)),
    pixelArea: 6000 + Math.floor(Math.random() * 26000),
    status: "pending",
    polygon: randomPolygon(),
  }
}

/** 运行 Python 推理进程 */
async function runPythonInference(
  modelPath: string,
  sourcePath: string,
  options: { conf?: number; iou?: number; device?: string; imgsz?: number } = {}
): Promise<{
  success: boolean
  data?: any
  error?: string
}> {
  return new Promise((resolve) => {
    const scriptPath = path.join(SERVER_ROOT, "inference.py")
    const args = [
      scriptPath,
      "--model",
      modelPath,
      "--source",
      sourcePath,
      "--conf",
      String(options.conf ?? 0.25),
      "--iou",
      String(options.iou ?? 0.7),
      "--device",
      options.device ?? "cpu",
      "--imgsz",
      String(options.imgsz ?? 640),
    ]

    const pythonCmd = resolvePythonBin()
    const proc = spawn(pythonCmd, args, {
      cwd: PROJECT_ROOT,
    })

    let stdout = ""
    let stderr = ""

    proc.stdout.on("data", (data) => {
      stdout += data.toString()
    })

    proc.stderr.on("data", (data) => {
      stderr += data.toString()
    })

    proc.on("close", (code) => {
      if (code !== 0) {
        resolve({
          success: false,
          error: stderr.trim() || `Python process exited with code ${code}`,
        })
        return
      }
      try {
        // 第三方库（ultralytics 等）可能向 stdout 打印日志，
        // 因此不能直接 JSON.parse 整个 stdout，只截取第一个 { 到最后一个 }。
        const start = stdout.indexOf("{")
        const end = stdout.lastIndexOf("}")
        if (start === -1 || end <= start) {
          resolve({ success: false, error: `No JSON payload in stdout: ${stdout.slice(0, 200)}` })
          return
        }
        const parsed = JSON.parse(stdout.slice(start, end + 1))
        resolve({ success: true, data: parsed })
      } catch (e) {
        resolve({ success: false, error: `JSON parse error: ${stdout.slice(0, 200)}` })
      }
    })

    proc.on("error", (err) => {
      resolve({ success: false, error: err.message })
    })
  })
}

/** 将 Python 推理结果转换为后端 DetectionItem 列表 */
function parseYoloResults(
  taskId: string,
  yoloResult: any,
  modelId: string
): { detections: DetectionItem[]; totalImages: number } {
  const detections: DetectionItem[] = []
  const persistentList: PersistentDetection[] = []
  let imageIndex = 0

  for (const imgResult of yoloResult.results || []) {
    for (const det of imgResult.detections || []) {
      // inference.py 同时给出 classCode（D00/D10/D20/D40）与 className（英文类型名）
      const mappedType = (
        TYPE_MAP[det.classCode] ||
        TYPE_MAP[det.className] ||
        det.className
      ) as DetectionItem["type"]
      const id = `DET-${Date.now()}-${detections.length}`

      // 归一化多边形坐标
      const w = imgResult.width || 1
      const h = imgResult.height || 1
      const polygon: PolygonPoint[] = (det.polygon || []).map((pt: number[]) => ({
        x: Number((pt[0] / w).toFixed(4)),
        y: Number((pt[1] / h).toFixed(4)),
      }))

      // 完整轮廓（含孔洞）：坐标同样归一化到 0-1
      const norm = (pts: number[][]): PolygonPoint[] =>
        (pts || []).map((pt: number[]) => ({
          x: Number((pt[0] / w).toFixed(4)),
          y: Number((pt[1] / h).toFixed(4)),
        }))
      const polygons = Array.isArray(det.polygons) && det.polygons.length
        ? det.polygons.map((c: any) => ({
            outer: norm(c.outer),
            holes: (c.holes || []).map((hh: number[][]) => norm(hh)),
          }))
        : undefined

      const item: DetectionItem = {
        id,
        imageIndex,
        type: mappedType,
        label: labels[mappedType] || det.label || "未知",
        confidence: det.confidence,
        pixelArea: det.pixelArea,
        status: "pending",
        polygon,
        polygons,
      }
      detections.push(item)

      persistentList.push({
        ...item,
        bbox: det.bbox,
        modelId,
        taskId,
        imagePath: imgResult.imagePath,
        createdAt: new Date().toISOString(),
      })
    }
    imageIndex++
  }

  // 保存到内存缓存。
  // 一次推理会覆盖该任务目录下的全部图片，所以这里整体替换而不是追加：
  // 否则每点一次「开始识别」/「重跑」，同一张图的检测结果就会被再堆一份，
  // 界面上出现 4 份重叠轮廓、列表里出现重复行。
  persistentDetections.set(taskId, persistentList)
  persistDetections()

  return {
    detections,
    totalImages: yoloResult.totalImages || imageIndex,
  }
}

/**
 * 执行病害识别推理。
 *
 * 逻辑优先级：
 * 1. 若 AI_RECOGNITION_ENDPOINT 指向外部服务，直接转发。
 * 2. 若本机有真实模型权重（MODEL_WEIGHTS_DIR 有效且 .pt 存在），
 *    使用 Python 进程调用 inference.py 执行推理。
 * 3. 否则回退到模拟数据（开发/演示模式）。
 */
export async function runRecognition(
  taskId: string,
  imageCount: number,
  modelId: InferenceModel = "MDL-B1",
  imageDir?: string
): Promise<RecognitionResult> {
  const enabled = process.env.AI_RECOGNITION_ENABLED === "true"
  const endpoint = process.env.AI_RECOGNITION_ENDPOINT

  // 模式 1：外部 AI 服务
  if (enabled && endpoint) {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ taskId, imageCount, modelId }),
    })
    if (!response.ok) {
      throw new Error(`AI recognition service returned ${response.status}`)
    }
    return (await response.json()) as RecognitionResult
  }

  // 模式 2：本地 Python 推理
  const modelPath = MODEL_WEIGHT_PATHS[modelId]
  const sourcePath = imageDir || path.join(SERVER_ROOT, "uploads", taskId)

  if (
    modelPath &&
    fs.existsSync(modelPath) &&
    fs.existsSync(sourcePath)
  ) {
    const device = process.env.CUDA_VISIBLE_DEVICES || "cpu"
    const pyResult = await runPythonInference(modelPath, sourcePath, {
      conf: 0.25,
      iou: 0.7,
      device: device === "cpu" ? "cpu" : "0",
      imgsz: Number(process.env.MODEL_IMGSZ || 640),
    })

    if (pyResult.success && pyResult.data) {
      const parsed = parseYoloResults(taskId, pyResult.data, modelId)
      return {
        taskId,
        totalImages: parsed.totalImages,
        completedCount: parsed.totalImages,
        detections: parsed.detections,
      }
    }

    // Python 执行失败，打印日志但不抛错，降级到模拟模式
    console.warn(
      `[AI] Python inference failed for ${modelId}: ${pyResult.error}. Falling back to mock.`
    )
  }

  // 模式 3：模拟数据（fallback）
  await new Promise((resolve) => setTimeout(resolve, 1200))
  const fallbackDetections = Array.from(
    { length: Math.min(6, imageCount) },
    (_, index) => makeDetection(index)
  )
  // persist fallback detections too
  const fallPersist: PersistentDetection[] = fallbackDetections.map((det, idx) => ({
    ...det, bbox: undefined, modelId, taskId,
    imagePath: String(idx), createdAt: new Date().toISOString(),
  }))
  // 同样整体替换，避免重复累积
  persistentDetections.set(taskId, fallPersist)
  persistDetections()

  return {
    taskId,
    totalImages: imageCount,
    completedCount: imageCount,
    detections: fallbackDetections,
  }
}

/** 根据 taskId 获取持久化的检测记录 */
export function getPersistentDetections(taskId: string): PersistentDetection[] {
  return persistentDetections.get(taskId) || []
}

/** 删除任务的检测记录缓存 */
export function clearPersistentDetections(taskId: string): void {
  persistentDetections.delete(taskId)
  persistDetections()
}

export function restorePersistentDetections(taskId: string, dets: PersistentDetection[]): void {
  persistentDetections.set(taskId, dets)
  persistDetections()
}

export function getAllPersistentDetections(): Map<string, PersistentDetection[]> {
  return persistentDetections
}



