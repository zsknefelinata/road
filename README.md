# 路智巡养 · 基于 AI 的路面病害智能检测与低碳养护系统

面向县乡道路养护管理人员的业务系统，覆盖「上传 → 识别 → 量化 → 决策 → 报告」闭环。仓库包含三部分，定位不同、互相独立，均可单独运行：

| 部分 | 位置 | 定位 |
| --- | --- | --- |
| ① 全流程业务原型（含 AI 模块） | 仓库根目录 | Vue 3 单页应用 + Express 后端 + 本地语音服务（FastAPI）：8 个业务模块 + AI 智能问答 / 知识库 / 语音输入朗读（详见第四节），已接入真实 YOLO 分割推理 |
| ② 模型与训练 | [`training/`](training/) · [`训练过程说明.md`](训练过程说明.md) | 数据集构建、两阶段训练脚本、训练参数与逐轮指标、评估与可视化工具；权重在 `server/models/best.pt` |
| ③ 低碳决策专项 | [`low-carbon/`](low-carbon/) | 把「低碳决策」重做成可复算、可审计、可调用的独立核算服务（单文件网页 + 零依赖 TypeScript 后端 + 复现验证 + 对比报告） |

> 「低碳决策」在原型的 `src/views/decision/DecisionView.vue` 中是页面内的客户端估算；`low-carbon/` 是对该模块的专项重建与升级，不改动原型任何代码，两套数字口径不同，不可直接相减。详见 [对比报告](low-carbon/docs/2026-12-18_最终代码与原始项目对比报告（低碳决策）.md)。
>
> AI 模块的能力边界、知识库规模、语音引擎与质量门禁见 [第四节](#四ai-模块知识库问答语音)；改动清单与逐项数字见 [`文档/`](文档/)。

![识别页](docs/images/ui-recognition.png)

---

## 一、快速开始（把项目复现到你自己电脑）

### 1.1 环境要求

| 依赖 | 版本 | 用途 |
| --- | --- | --- |
| Node.js | ≥ 18（建议 20 或 22） | 前端、后端（低碳后端需 ≥ 22.6） |
| Python | 3.10 ~ 3.13（实测 3.13） | 真实模型推理、本地语音识别（均可选） |
| 系统 | Windows / macOS / Linux 均可 | — |

### 1.2 三步启动

```bash
git clone https://github.com/zsknefelinata/road.git
cd road

# 1. 前端依赖
npm install
# 2. 后端依赖
npm --prefix server install
```

**启动（二选一）**

- Windows：双击根目录 `启动服务.cmd`（前端 + 后端）；装好语音环境后也可双击 `启动系统.bat`（前端 5173 + 后端 3001 + 语音 3100，并自动打开浏览器）
- 手工开两个终端：

```bash
# 终端 A：后端（端口 3001）
npm --prefix server run start

# 终端 B：前端（端口 5173，/api 与 /uploads 已代理到 3001）
npm run dev
```

然后浏览器打开 **http://localhost:5173/**，左下角 AI 入口进入智能问答。

> 前端首次启动约 10~20 秒（Vite 预编译依赖），属于正常现象。

### 1.3 启用真实模型推理（可选但推荐）

后端在 `server/src/ai.ts` 中优先使用仓库根目录 `.venv` 下的 Python 解释器（其次 `server` 环境变量 `PYTHON_BIN`，最后系统 `python`）：

```bash
python -m venv .venv

# Windows
.venv\Scripts\python -m pip install ultralytics

# macOS / Linux
.venv/bin/python -m pip install ultralytics
```

> 下载慢或超时（官方源不稳）时换镜像，例如
> `-i https://pypi.tuna.tsinghua.edu.cn/simple` 或 `-i https://repo.huaweicloud.com/repository/pypi/simple`。

安装完成后**无需重启后端**，下一次上传识别会直接走真实模型（`server/inference.py`，YOLO26s-seg，22.3 MB，权重已随仓库提供，无需另外下载）。

- **没装 `.venv` 会怎样**：`ai.ts` 检测到 Python 不可用时自动降级为内置模拟结果并打印日志，页面其余功能（量化、决策、统计、报告）不受影响。
- 组件：`ultralytics` 会自动装 PyTorch（CPU 版约 2 GB），首次安装耗时较长；单张推理在纯 CPU 上约 1 秒级。
- 如果系统里已有装了 ultralytics 的解释器，可设环境变量 `PYTHON_BIN=/path/to/python` 覆盖。

### 1.4 AI 问答与语音服务（可选）

**大模型（可选，不配也能用）**：后端支持最多 4 家 OpenAI 兼容模型槽位（智谱 GLM / 豆包 / DeepSeek / 自定义），按优先级自动切换；**不配置任何 Key 时走本地知识库直答**。配置方法：

```bash
cp server/.env.example server/.env
# 编辑 server/.env：填入 LLM1_API_KEY（智谱 GLM 免费申请：https://bigmodel.cn）
```

**本地语音识别（可选，不装则语音按钮提示服务未启动）**：使用 SenseVoiceSmall（非自回归，约 0.8 s/句，粤语准确率优于 whisper）。

```bash
# 在 asr/ 下建虚拟环境并安装依赖（约 1.5 GB）
python -m venv asr/.venv-sv
asr/.venv-sv/Scripts/python -m pip install -r asr/requirements.txt   # macOS/Linux 用 asr/.venv-sv/bin/python
# 启动语音服务（端口 3100）
asr/.venv-sv/Scripts/python asr/app.py
```

启动后端 3001 时会把 `server/.env` 中的 `ASR_URL=http://127.0.0.1:3100` 作为语音服务地址；`启动系统.bat` 会优先使用 `asr/.venv-sv` 自动拉起 3100。

### 1.5 常见问题

| 现象 | 原因 / 处理 |
| --- | --- |
| `端口 3001 已被占用` | 上次的后端窗口没关干净：`netstat -ano \| findstr :3001` 找到 PID 后结束进程 |
| 识别结果一直是模拟数据 | 未安装 `.venv` 或其中没有 `ultralytics`；看后端窗口的 `[AI] ... falling back` 日志 |
| AI 回答都是「知识库直答」 | 正常：未配置模型 Key 或知识库命中足够可靠时不调用大模型；要接大模型请按 1.4 配置 `server/.env` |
| 语音按钮提示服务未启动 | 3100 未起或 `asr/.venv-sv` 未安装，见 1.4；`GET /health` 返回 `degraded: true` 表示引擎降级 |
| `npm run verify` 报错 | 需先 `npm --prefix server install`；测试不依赖网络与大模型 Key |
| 页面刷新后刚上传的数据没了 | 识别结果落盘在 `server/detections.json`，上传图片在 `server/uploads/`，请勿清理这两个位置 |
| 想清空演示数据 | 停止后端后删除 `server/detections.json` 与 `server/uploads/`，重启即恢复干净初始状态 |

---

## 二、模型与训练

### 2.1 当前部署的模型

| 项 | 值 |
| --- | --- |
| 权重 | `server/models/best.pt`（22.3 MB，11.4 M 参数） |
| 主干 | YOLO26s-seg（实例分割） |
| 类别 | 2 类：`0: D00 纵向裂缝`、`1: D40 坑槽` |
| 输出 | 检测框 + 实例掩膜（带孔洞，后端转为多边形并做锥桶底座误检抑制） |

在 75 张验证集上（与上线前同一套 val）：

| 指标 | 数值 |
| --- | --- |
| mask mAP50 | **0.6232** |
| mask mAP50-95 | **0.3771** |
| D00 单类 mAP50 / Recall | 0.2720 / 0.1848 |
| D40 单类 mAP50 / Recall | 0.9729 / 0.9151 |

> 说明：模型针对**实拍街景**做了类别均衡微调——把 D00 实例从 1019 削到 281（D00:D40 从 4.9:1 降到 1.36:1）。代价是验证集总 mAP 略降（0.682 → 0.623），换来的是实拍里坑槽不再被判成裂缝、对车辆的误检明显减少。详见 [`训练过程说明.md`](训练过程说明.md) 第 4 节。

![训练曲线](docs/images/training-curve.png)

### 2.2 训练数据

| 来源 | 标注类型 | 映射到 |
| --- | --- | --- |
| Kaggle `rukiyeaydn/road-crack-dataset` | 正射影像 + 类别索引掩膜 | D00、D20 |
| HF `keremberke/pothole-segmentation` | COCO 多边形 | D40 |
| HF `ashmeera/rdd2022-yolo`（RDD2022 China_Drone 子集） | YOLO 框 | D00 / D10 / D20 / D40 |
| 项目自采街景实拍 | 人工标注多边形 | D00 / D40 |

- 类别体系沿用 **RDD2022** 四级病害编码：D00 纵向裂缝 / D10 横向裂缝 / D20 龟裂 / D40 坑槽。
- **数据集本体不随仓库分发**（约 1.4 GB，超出 GitHub 仓库容量），仓库里保留全部构建、清洗、均衡、评估脚本。三种拿到数据的途径：
  1. 向项目成员要交付包 `road_damage_dataset_2026-12-13.zip`（229 MB，含 `seg_4cls` / `det_4cls` / `seg_d00_d40` 三套数据、`data.yaml`、`tools/`、`model/best.pt`、README）；
  2. 按下方命令用脚本从公开源重建；
  3. 直接用仓库自带的 `server/models/best.pt` 复现识别效果，训练数据仅研发阶段需要。

```bash
# 重建 4 类数据集（seg_4cls 806/140 张；det_4cls 281/49 张）
python training/scripts/build_delivery.py --out datasets/delivery

# 生成 2 类训练集与类别均衡版（阶段 2 用）
python training/scripts/balance_classes.py
# 打包交付（229 MB 压缩包）
python training/scripts/build_release.py
```

| 数据集 | 类别 | train | val |
| --- | --- | --- | --- |
| `seg_4cls` 掩膜 | 4 类命名（实含 D00/D20/D40，D10 为 0） | 806 张 / 2428 实例 | 140 张 / 439 实例 |
| `det_4cls` 框 | 4 类齐全 | 281 张 / 454 实例 | 49 张 / 79 实例 |
| `seg_d00_d40` 掩膜 | 2 类（线上模型） | 430 张 / 1226 实例 | 75 张 / 218 实例 |

![数据集样例](docs/images/dataset-seg-d00-d40.jpg)

### 2.3 两阶段训练策略（纯 CPU，无独显）

| | 阶段 1 | 阶段 2 |
| --- | --- | --- |
| 数据 | `mobile_seg`（D00 1019 : D40 207） | `mobile_seg_bal`（D00 281 : D40 207） |
| 起点 | 预训练 YOLO26s-seg | 阶段 1 的 `best.pt` |
| epochs | 16（实际 14 轮早停） | 12 |
| 优化器 | AdamW，lr0=1.667e-3，lrf=0.01 | auto，lr0=0.01，warmup 3 |
| batch / imgsz | 8 / 640 | 8 / 640 |
| 其他 | close_mosaic=10，seed=42，cache=ram，device=cpu | 同左，workers=2 |
| 最佳轮 | ep14：mask mAP50 0.6825 | ep11：mask mAP50 0.6232 |

完整过程（含数据清洗、增强取舍、踩坑、复现命令、改进方向）见 [`训练过程说明.md`](训练过程说明.md)；两阶段原始参数与逐轮指标在 `training/runs/` 的 `args.yaml`、`results.csv`。

### 2.4 训练目录与脚本

```
training/
├── README.md                 训练流水线说明（入口）
├── scripts/
│   ├── build_delivery.py     从公开源构建 seg_4cls / det_4cls
│   ├── balance_classes.py    每图只留 1 个 D00 实例，生成类别均衡版
│   ├── build_release.py      打包数据集交付 zip（含 README / 预览图 / 权重）
│   ├── train.py              训练入口（CPU 友好，支持断点续训）
│   ├── eval_per_class.py     按类别输出 AP / P / R
│   ├── plot_training_curve.py 生成两阶段训练曲线
│   ├── verify.py             训练后推理与可视化
│   └── 其余：数据集采集 / 转换 / 对照实验脚本
├── runs/
│   ├── mobile_seg_D00_D40/   args.yaml、results.csv（阶段 1）
│   └── mobile_seg_bal/       args.yaml、results.csv、results.png（阶段 2）
└── artifacts/                历史权重备份（已 .gitignore，不入库）
```

重新训练（换数据或调参后）：

```bash
# 阶段 1
yolo segment train model=yolo11s-seg.pt data=<seg_d00_d40>/data.yaml \
  epochs=16 batch=8 imgsz=640 device=cpu optimizer=AdamW lr0=0.001667 \
  close_mosaic=10 seed=42 deterministic=True cache=ram

# 阶段 2（在均衡集上微调）
yolo segment train model=<阶段1 best.pt> data=<seg_d00_d40_balanced>/data.yaml \
  epochs=12 batch=8 imgsz=640 device=cpu workers=2 lr0=0.01 lrf=0.01 \
  warmup_epochs=3 close_mosaic=10 seed=42 cache=ram

# 训练完把新的 best.pt 复制到 server/models/best.pt
```

> 踩坑提醒：`--resume` 会恢复 checkpoint 里保存的 `train_args`，命令行给的新参数会被忽略；改参数请新起 run。

---

## 三、全流程业务原型（仓库根目录）

### 3.1 模块

- 工作台：今日任务、待复核、病害分布、低碳效益与风险提示
- 任务管理：建任务、批量上传影像、状态流转与审计
- 智能识别：原图 / 增强 / 掩码叠加三段展示，逐条确认或标记误检，支持「导出标注图」
- 量化评估：相机参数、画面标尺、无标定三种模式，病害长度 / 面积 / 等级人工修正
- 低碳决策：参数实时重算碳排，方案比选并生成推荐理由
- 统计看板：病害、路段、复核与工艺方案图表汇总，明细可导出 CSV
- 报告中心：巡检 / 低碳养护 / 总结模板，生成队列与 PDF / Word 下载
- 系统设置：养护工艺、排放因子、模型版本与审计日志

### 3.2 技术栈

- 前端：Vue 3 + Vite + TypeScript，Vue Router 4 + Pinia 2，Element Plus，ECharts 5，lucide-vue-next
- 后端：Express 4 + multer + cors，tsx 运行，端口 3001
- 推理：Python 子进程（ultralytics / YOLO26s-seg），`server/inference.py`，结果以多边形存盘 `server/detections.json`

### 3.3 质量检查与构建

```bash
npm run type-check                    # 前端类型检查
npm run build                         # 生产构建（dist/）
npm --prefix server run type-check    # 后端类型检查
npm --prefix server run verify        # 后端类型 + 知识库体检 + 272 条自动化测试
npm --prefix server run kb:lint       # 知识库结构体检：别名冲突 / 缺出处 / id 撞车
```

> 合并后的基线：前端 `vue-tsc` 0 错误、后端 `tsc` 0 错误、server 测试 **272 pass / 0 fail**、`kb:lint` 0 条建议、`low-carbon` verify 14/14；语音服务单测在装好 `asr/.venv-sv` 后于 `asr/` 下运行 `python test_asr_logic.py` 等。

---

## 四、AI 模块（知识库 / 问答 / 语音）

AI 模块内嵌在根目录原型中，后端仍只有一个 Express 服务（3001），另加一个本地语音服务（3100，可选）。

### 4.1 能力清单

| 能力 | 说明 | 主要位置 |
| --- | --- | --- |
| 知识库 | **781 条**（新卡 282 + 旧库 499），27 个内核模块 + 9 个卡片库文件 + 5 个数据文件（因子 / 价格 / 工程量 / 标准号 / 碳方案） | `server/src/kb/`、`server/src/knowledge-*.ts` |
| 检索与防幻觉 | 三级召回（别名精确 → 编辑距离 → BM25，K1=1.2/B=0.75）+ 泛词过滤 + 长卡段打分；7 道输出闸门（标准号 / 数值 / 措辞 / 长度 / 出处 / 引用 / 支撑度） | `kb/retrieve.ts`、`kb/guard.ts`、`kb/grounded.ts` |
| 问答链路 | 知识库优先，有把握直接答、不花钱；否则按 4 个模型槽位路由（智谱 GLM / 豆包 / DeepSeek / 自定义，priority 或 roundrobin），限流/故障自动切下一家，全失败回落本地知识库；支持 SSE 流式、多轮指代、结构化 `{answer, citations}` | `server/src/llm.ts`、`kb/structured.ts`、`kb/context.ts` |
| 碳核算计算通道 | 18 条因子 + 4 个方案 + 25 张碳卡；问算量 / 碳排走确定性计算并给出三段账，不让大模型估数 | `kb/carbon.ts`、`kb/data/carbon.ts`、`kb/cards/carbon.ts` |
| 语音输入 | SenseVoiceSmall（非自回归，约 0.8 s/句），引擎自适应可回退；粤语双轨（原话 + 普通话归一）、语种判定、按粤拼读音纠错（同音干扰词表）；识别后进输入框二次确认再发送 | `asr/app.py`、`asr/phonetic.py`、`asr/hotwords.py` |
| 语音朗读 / 翻译 | 中英分段朗读、英文段自动切英文音色、清空对话即停；英文提问英文答、支持翻译；支持英文语音输入 | `src/utils/speech.ts`、`server/src/llm.ts` |
| 报告 / 解读 / 决策建议 | 报告成文（Word / Markdown / 复制）、识别结果解读、低碳决策建议、图片多模态解读 | `server/src/app.ts`、`server/src/llm.ts` |
| 本地化 | 江门价格库、地址与气候校正；粤语口语归一化 | `kb/data/prices.ts`、`kb/cards/local.ts`、`kb/lexicon.ts` |
| 成本与保护 | 无任何 Key 也能运行（本地知识库，零成本）；接口限流、答案缓存、每日额度 | `server/src/rateLimit.ts`、`server/.env.example` |

### 4.2 接口一览（`/api/ai/*`，共 13 个）

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/api/ai/status` | 已配置的模型槽位与当前策略 |
| GET | `/api/ai/kb/stats` | 知识库规模与领域分布 |
| GET / POST | `/api/ai/asr/status`、`/api/ai/asr` | 语音服务健康状态 / 上传音频转写（含粤语归一与纠错） |
| POST | `/api/ai/chat` | 问答（支持 `stream: true` 走 SSE） |
| POST | `/api/ai/report`、`/api/ai/report-gen` | 报告正文 / 报告成文 |
| POST | `/api/ai/analyze`、`/api/ai/decision-advice` | 识别结果解读 / 低碳决策建议 |
| POST | `/api/ai/vision` | 图片多模态解读 |
| POST | `/api/ai/translate`、`/api/ai/tts` | 翻译 / 朗读 |
| POST | `/api/ai/provider-toggle` | 运行时开关某个模型槽位（写本机 `.llm-toggles.json`） |

### 4.3 质量证据

| 指标 | 数值 |
| --- | --- |
| 后端自动化测试 | **272 条全绿**（`npm --prefix server run verify`） |
| 知识库体检 | 781 条 / 727 条生效（54 条重复已去重），`kb:lint` 0 条建议 |
| 金标集（249 条） | 首位/前三命中 100%，意图族 99.6% |
| 留出集（59 条） | 首次未调参 72.7% / 86.4%（对外报这一组更稳）；调参后用于定位失败项 |
| 语音引擎 | SenseVoiceSmall；粤语 TTS 留出集 CER 8.1% → 4.2%；真人粤语实录 CER 18.8% → 16.5%（按粤拼纠错后） |
| 碳因子 | 报告路径 5 条按 GB/T 51366-2019 重校 + 18 条审计规则；4 项仍标「待核」（见 `文档/`） |

> 语音的真人录音评测目前只覆盖粤语（见 `文档/粤语地道版实录评测报告_v1.0.md`）；普通话真人录音尚未闭环，现场噪声场景下的表现仍需实测。

---

## 五、低碳决策专项（`low-carbon/`）

独立于原型的一套可复算核算服务：18 条排放因子、4 个横向裂缝养护方案、点值 + 蒙特卡洛区间 + 敏感性分析、28 个 REST 接口、43 项自动化测试、14 项一键复现验证，零第三方依赖（需 Node ≥ 22.6）。

```bash
cd low-carbon/backend
node scripts/verify.mjs              # 14 项复现验证应全部 PASS
node --test server/test/*.test.ts    # 43 项测试应 43 pass
node server/main.ts                  # http://127.0.0.1:8787/
```

详细用法、基准结果与边界声明见 [`low-carbon/README.md`](low-carbon/README.md)，接口字段见 [`low-carbon/backend/server/API.md`](low-carbon/backend/server/API.md)。

---

## 六、仓库结构

```
.
├── src/                          前端源码（Vue 3）
│   ├── views/                    8 个业务页 + ai/AiView.vue（AI 问答页）
│   ├── components/               图表、通用组件（含 AI 悬浮入口）、绘图工作台
│   ├── api/  stores/  router/  utils/   接口封装、Pinia、路由、朗读工具
│   └── assets/                   样式与样例图
├── mock/                         本地 mock 数据与接口
├── server/                       后端（Express + TypeScript，端口 3001）
│   ├── src/                      路由与业务（42 条路由）
│   │   ├── kb/                   知识库内核（检索 / 意图 / 闸门 / 碳核算 / 卡片 / 数据）
│   │   ├── llm.ts                多模型路由 / 结构化输出 / SSE / 翻译 / 朗读分段
│   │   ├── knowledge-*.ts        旧版扁平知识（已降级为兜底）
│   │   └── ...
│   ├── tests/                    272 条自动化测试
│   ├── scripts/                  kb:lint / 评测 / 因子审计 / 术语导出
│   ├── eval/                     金标集、留出集与评分脚本
│   ├── inference.py              推理入口（模型加载 / 多边形 / 锥桶底座抑制）
│   ├── models/best.pt            线上权重（YOLO26s-seg，2 类，22.3 MB）
│   ├── uploads/  detections.json 演示用上传图片与已落盘的识别结果
│   └── README.md                 后端说明
├── asr/                          本地语音服务（FastAPI，端口 3100）
│   ├── app.py                    SenseVoice 转写 / 双轨 / 语种判定
│   ├── phonetic.py  hotwords.py  粤拼读音纠错 / 热词
│   ├── test_*.py  eval_*.py      语音单测与评测脚本
│   └── requirements.txt  requirements-lock.txt
├── training/                     训练流水线（脚本 / 参数 / 指标 / 文档）
├── low-carbon/                   低碳决策专项（详见其 README）
├── docs/images/                  README 配图
├── 文档/                          AI 模块文档：改动报告、评测报告、白皮书等
├── 训练过程说明.md                训练全流程说明（给协作方 / 评审）
├── 启动服务.cmd 启动服务.sh       一键启动前端 + 后端
├── 启动系统.bat 停止系统.bat       一键启动 / 停止 5173 + 3001 + 3100（AI 完整版）
├── _launcher.ps1  _stopper.ps1    上述脚本的 PowerShell 实现
├── index.html  vite.config.ts  package.json  tsconfig.json
└── server/.env.example          模型槽位 / 限流 / 缓存 / ASR 配置样例
```

---

## 七、文档索引

| 文档 | 内容 |
| --- | --- |
| [`文档/AI模块真实基线改动报告_v2.0.md`](文档/AI模块真实基线改动报告_v2.0.md) | 以 GitHub 原始版为基线的 AI 改动报告（阶段 0–6，逐项数字可核） |
| [`文档/AI模块完整改动报告_v1.0.md`](文档/AI模块完整改动报告_v1.0.md) | 功能明细最全的一版（含朗读 / 翻译 / 本地化 / 长卡等），基线以 v2.0 为准 |
| [`文档/AI模块合并入库与完整改动报告_v3.0.md`](文档/AI模块合并入库与完整改动报告_v3.0.md) | 最新：对旧基线 `road-main(1).zip` 的完整改动 + 与队友最新 main 的合并入库说明 |
| [`文档/粤语地道版实录评测报告_v1.0.md`](文档/粤语地道版实录评测报告_v1.0.md) | 真人粤语录音评测（CER 18.8% → 16.5%） |
| [`文档/粤语识别改进报告_v1.0.md`](文档/粤语识别改进报告_v1.0.md) | 粤语双轨、读音纠错与评测方法 |
| [`文档/路面病害AI系统_技术白皮书_严谨版_v1.0.md`](文档/路面病害AI系统_技术白皮书_严谨版_v1.0.md) | 系统与 AI 模块技术白皮书 |
| [`训练过程说明.md`](训练过程说明.md) | 训练全流程：硬件、数据来源与清洗、两阶段参数、逐轮指标、踩坑与复现、改进方向 |
| [`training/README.md`](training/README.md) | 训练流水线目录与脚本说明 |
| [`server/README.md`](server/README.md) | 后端结构、接口、Python 推理接入与降级机制 |
| [`low-carbon/README.md`](low-carbon/README.md) | 低碳决策专项说明 |
| [`low-carbon/backend/server/API.md`](low-carbon/backend/server/API.md) | 低碳后端 28 个接口逐字段说明 |
| [`low-carbon/docs/2026-12-18_最终代码与原始项目对比报告（低碳决策）.md`](low-carbon/docs/2026-12-18_最终代码与原始项目对比报告（低碳决策）.md) | 终版与原始项目逐项对比 |

---

## 八、约定

- **不提交运行期产物**：`node_modules/`、`dist/`、`dist_live/`、`.venv/`、`asr/.venv*/`、`asr/models/`、`datasets/`、训练中间权重与可视化（`training/artifacts/`、`training/runs/*/weights/` 等）均在 `.gitignore` 中；`server/uploads/` 与 `server/detections.json` 是演示数据，随仓库保留。
- **不提交密钥**：模型 Key 只写在本地 `server/.env`（已在 `.gitignore`），仓库只提供 `server/.env.example`；`.llm-toggles.json` 为本机运行时开关，也不入库。
- **权重文件**：仓库内仅保留线上使用的 `server/models/best.pt`（22.3 MB，低于 GitHub 100 MB 单文件上限，无需 LFS）；历史权重请向项目成员索取或按 `training/` 复现。
- **AI 模块测试**：改动 `server/src/kb/` 或 `server/src/app.ts` 后跑 `npm --prefix server run verify`；新增知识卡需通过 `kb:lint`；碳因子改动需同步 `tests/factors-audit.test.ts`。
- **Node 版本**：低碳后端需 Node ≥ 22.6；原型前端与后端需 Node ≥ 18。
- **行尾**：`.gitattributes` 对 `low-carbon/backend/**` 设 `-text`，交付文件按原样字节保存，任意平台克隆后均可 `sha256sum -c MANIFEST.sha256.txt` 校验。
