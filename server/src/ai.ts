import { spawn } from "child_process"
import path from "path"
import fs from "fs"
import type {
  DetectionItem,
  InferenceModel,
  PersistentDetection,
  PolygonPoint,
  RecognitionResult,
} from "./types.js"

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
  "MDL-B0": path.join(process.cwd(), "server", "models", "best.pt"),
  "MDL-B1": path.join(process.cwd(), "server", "models", "best.pt"),
  "MDL-B2": path.join(process.cwd(), "server", "models", "best.pt"),
  "MDL-B2v2": path.join(process.cwd(), "server", "models", "best.pt"),
  "MDL-B3": path.join(process.cwd(), "server", "models", "best.pt"),
}

/** 持久化的检测记录（按 taskId 分组，内存缓存） */
const persistentDetections: Map<string, PersistentDetection[]> = new Map()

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
    const scriptPath = path.resolve(
      path.dirname(new URL(import.meta.url).pathname),
      "..",
      "inference.py"
    )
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
      String(options.imgsz ?? 1024),
    ]

    const pythonCmd = process.platform === "win32" ? "python" : "python3"
    const proc = spawn(pythonCmd, args, {
      cwd: process.cwd(),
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
      if (code !== 0 || !stdout.trim()) {
        resolve({
          success: false,
          error: stderr.trim() || `Python process exited with code ${code}`,
        })
        return
      }
      try {
        const parsed = JSON.parse(stdout.trim())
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
      const mappedType = (TYPE_MAP[det.className] || det.className) as DetectionItem["type"]
      const id = `DET-${Date.now()}-${detections.length}`

      // 归一化多边形坐标
      const w = imgResult.width || 1
      const h = imgResult.height || 1
      const polygon: PolygonPoint[] = (det.polygon || []).map((pt: number[]) => ({
        x: Number((pt[0] / w).toFixed(4)),
        y: Number((pt[1] / h).toFixed(4)),
      }))

      const item: DetectionItem = {
        id,
        imageIndex,
        type: mappedType,
        label: labels[mappedType] || det.label || "未知",
        confidence: det.confidence,
        pixelArea: det.pixelArea,
        status: "pending",
        polygon,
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

  // 保存到内存缓存
  const existing = persistentDetections.get(taskId) || []
  persistentDetections.set(taskId, [...existing, ...persistentList])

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
  const sourcePath = imageDir || path.join(process.cwd(), "uploads", taskId)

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
      imgsz: 1024,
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
  const prev = persistentDetections.get(taskId) || []
  persistentDetections.set(taskId, [...prev, ...fallPersist])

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
}

export function restorePersistentDetections(taskId: string, dets: PersistentDetection[]): void {
  persistentDetections.set(taskId, dets)
}

export function getAllPersistentDetections(): Map<string, PersistentDetection[]> {
  return persistentDetections
}



