# Road AI Maintenance Server

Express 4 + TypeScript 后端，端口默认 `3001`（`PORT` 可覆盖）。前端通过 Vite 代理把 `/api` 与 `/uploads` 转发到这里。

```bash
npm install
npm run start      # tsx src/index.ts（生产式启动）
npm run dev        # tsx watch src/index.ts（热重载）
```

## 目录

| 文件 | 作用 |
| --- | --- |
| `src/index.ts` | 启动与端口监听 |
| `src/app.ts` | 全部 `/api/*` 路由：任务、上传、识别、量化、决策、统计、报告、设置、模型版本 |
| `src/ai.ts` | 识别流程：挑选模型 → 调 Python 推理 → 归一化 → 落盘 `detections.json`；Python 不可用时自动降级 mock |
| `src/data.ts` / `src/types.ts` | 种子数据与类型定义 |
| `src/storage.ts` | 任务数据的 JSON 持久化辅助 |
| `inference.py` | Python 推理入口（ultralytics YOLO26s-seg），输出含框、掩膜多边形（含孔洞）的 JSON |
| `models/best.pt` | 线上权重（2 类 D00/D40，22.3 MB） |
| `uploads/` | 上传图片（随仓库附带两份演示上传） |
| `detections.json` | 识别结果落盘（按 `taskId` 分组；重启不丢） |

## 静态资源

- `GET /uploads/<taskId>/<file>` 直接读取 `server/uploads/`。
- 其余接口统一返回 `{ code, message, data }` 外壳（错误走 `app.ts` 底部统一错误处理）。

## Python 推理

`ai.ts` 的 `resolvePythonBin()` 按以下顺序找解释器：

1. 环境变量 `PYTHON_BIN`
2. 仓库根目录 `.venv/Scripts/python.exe`（Windows）或 `.venv/bin/python`（macOS/Linux）
3. 系统 `python`（Windows）/ `python3`

推理子进程参数：`--model <best.pt> --source <图片> --conf 0.25 --device cpu`，输出 JSON 经 `ai.ts` 归一化为前端所需字段（`polygons: [{ outer, holes }]`，坐标归一化 4 位小数）。

两个后处理细节（都经过实拍验证）：

- **掩膜孔洞保留**：Python 端用 `RETR_CCOMP` 按层级配对轮廓，外层作 `outer`、内层洞作 `holes`，前端用 `fill-rule="evenodd"` 渲染，避免环形裂缝被填平、面积虚高。
- **锥桶底座误检抑制**：橙/红 HSV 定位锥桶本体，向下扫暗行找黑色底座并抠掉对应掩膜，防止模型沿黑色底座把锥桶套进裂缝轮廓（矩形内掩膜过少或移除后剩余面积过小会自动放弃，避免误伤）。

未安装 `.venv`（或没有 ultralytics）时，识别请求会打印
`[AI] Python inference failed ... Falling back to mock.` 并返回内置模拟结果，其余模块不受影响。

## 环境变量（见 `.env.example`）

| 变量 | 说明 |
| --- | --- |
| `PORT` | 监听端口，默认 3001 |
| `PYTHON_BIN` | 指定解释器路径（优先级最高） |
| `PYTHON_CMD` | 旧配置，兼容保留 |
| `DEFAULT_MODEL_ID` | 默认模型 ID，当前 `MDL-B1` |
| `CUDA_VISIBLE_DEVICES` | 默认 `cpu` |

完整接口清单见前端 `src/api/index.ts`；`/api/recognition/rerun` 可用 `POST { taskId, imageIndex }` 对已有任务重新跑推理（改推理逻辑后无需重传图片）。
