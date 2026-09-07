import fs from "fs"
import path from "path"
import type { PersistentDetection, TaskItem } from "./types.js"

const DATA_FILE = path.join(process.cwd(), "data.json")

interface StoredData {
  tasks: TaskItem[]
  detections: Record<string, PersistentDetection[]>
}

export function loadData(): { tasks: TaskItem[]; detections: Map<string, PersistentDetection[]> } | null {
  if (!fs.existsSync(DATA_FILE)) return null
  try {
    const raw = fs.readFileSync(DATA_FILE, "utf-8")
    const parsed: StoredData = JSON.parse(raw)
    const detections = new Map<string, PersistentDetection[]>()
    for (const [key, value] of Object.entries(parsed.detections || {})) {
      detections.set(key, value)
    }
    return { tasks: parsed.tasks || [], detections }
  } catch {
    return null
  }
}

export function saveData(tasks: TaskItem[], detections: Map<string, PersistentDetection[]>): void {
  const obj: Record<string, PersistentDetection[]> = {}
  for (const [key, value] of detections.entries()) {
    obj[key] = value
  }
  const data: StoredData = { tasks, detections: obj }
  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2), "utf-8")
}
