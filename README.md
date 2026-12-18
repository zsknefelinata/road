# 路智巡养 · 基于 AI 的路面病害智能检测与低碳养护系统

面向县乡道路养护管理人员的业务系统，覆盖「上传 → 识别 → 量化 → 决策 → 报告」闭环。仓库包含三部分，定位不同、互相独立，均可单独运行：

| 部分 | 位置 | 定位 |
| --- | --- | --- |
| ① 全流程业务原型 | 仓库根目录 | Vue 3 单页应用 + Express 后端（已接入真实 YOLO 分割推理），覆盖 8 个业务模块 |
| ② 模型与训练 | [`training/`](training/) · [`训练过程说明.md`](训练过程说明.md) | 数据集构建、两阶段训练脚本、训练参数与逐轮指标、评估与可视化工具；权重在 `server/models/best.pt` |
| ③ 低碳决策专项 | [`low-carbon/`](low-carbon/) | 把「低碳决策」重做成可复算、可审计、可调用的独立核算服务（单文件网页 + 零依赖 TypeScript 后端 + 复现验证 + 对比报告） |

> 「低碳决策」在原型的 `src/views/decision/DecisionView.vue` 中是页面内的客户端估算；`low-carbon/` 是对该模块的专项重建与升级，不改动原型任何代码，两套数字口径不同，不可直接相减。详见 [对比报告](low-carbon/docs/2026-12-18_最终代码与原始项目对比报告（低碳决策）.md)。

![识别页](docs/images/ui-recognition.png)

---

## 一、快速开始（把项目复现到你自己电脑）

### 1.1 环境要求

| 依赖 | 版本 | 用途 |
| --- | --- | --- |
| Node.js | ≥ 18（建议 20 或 22） | 前端、后端 |
| Python | 3.10 ~ 3.13（实测 3.13） | 仅真实模型推理需要，可选 |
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

- Windows：双击根目录 `启动服务.cmd`
- 手工开两个终端：

```bash
# 终端 A：后端（端口 3001）
npm --prefix server run start

# 终端 B：前端（端口 5173，/api 与 /uploads 已代理到 3001）
npm run dev
```

然后浏览器打开 **http://localhost:5173/**。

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

### 1.4 常见问题

| 现象 | 原因 / 处理 |
| --- | --- |
| `端口 3001 已被占用` | 上次的后端窗口没关干净：`netstat -ano \| findstr :3001` 找到 PID 后结束进程 |
| 识别结果一直是模拟数据 | 未安装 `.venv` 或其中没有 `ultralytics`；看后端窗口的 `[AI] ... falling back` 日志 |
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
npm run type-check       # 前端类型检查
npm run build            # 生产构建（dist/）
npm --prefix server run type-check
```

---

## 四、低碳决策专项（`low-carbon/`）

独立于原型的一套可复算核算服务：18 条排放因子、4 个横向裂缝养护方案、点值 + 蒙特卡洛区间 + 敏感性分析、28 个 REST 接口、43 项自动化测试、14 项一键复现验证，零第三方依赖（需 Node ≥ 22.6）。

```bash
cd low-carbon/backend
node scripts/verify.mjs              # 14 项复现验证应全部 PASS
node --test server/test/*.test.ts    # 43 项测试应 43 pass
node server/main.ts                  # http://127.0.0.1:8787/
```

详细用法、基准结果与边界声明见 [`low-carbon/README.md`](low-carbon/README.md)，接口字段见 [`low-carbon/backend/server/API.md`](low-carbon/backend/server/API.md)。

---

## 五、仓库结构

```
.
├── src/                          前端源码（Vue 3）
│   ├── views/                    8 个业务页
│   ├── components/               图表、通用组件、绘图工作台
│   ├── api/  stores/  router/    接口封装、Pinia、路由
│   └── assets/                   样式与样例图
├── mock/                         本地 mock 数据与接口
├── server/                       后端（Express + TypeScript）
│   ├── src/                      路由与业务（ai.ts 调用 Python 推理）
│   ├── inference.py              推理入口（模型加载 / 多边形 / 锥桶底座抑制）
│   ├── models/best.pt            线上权重（2 类，22.3 MB）
│   ├── uploads/  detections.json 演示用上传图片与已落盘的识别结果
│   └── README.md                 后端说明
├── training/                     训练流水线（脚本 / 参数 / 指标 / 文档）
├── low-carbon/                   低碳决策专项（详见其 README）
├── docs/images/                  README 配图
├── 训练过程说明.md                训练全流程说明（给协作方 / 评审）
├── 启动服务.cmd 启动服务.sh       一键启动前后端
├── index.html  vite.config.ts  package.json  tsconfig.json
└── 前端设计方案.md
```

---

## 六、文档索引

| 文档 | 内容 |
| --- | --- |
| [`训练过程说明.md`](训练过程说明.md) | 训练全流程：硬件、数据来源与清洗、两阶段参数、逐轮指标、踩坑与复现、改进方向 |
| [`training/README.md`](training/README.md) | 训练流水线目录与脚本说明 |
| [`server/README.md`](server/README.md) | 后端结构、接口、Python 推理接入与降级机制 |
| [`low-carbon/README.md`](low-carbon/README.md) | 低碳决策专项说明 |
| [`low-carbon/backend/server/API.md`](low-carbon/backend/server/API.md) | 低碳后端 28 个接口逐字段说明 |
| [`low-carbon/docs/2026-12-18_最终代码与原始项目对比报告（低碳决策）.md`](low-carbon/docs/2026-12-18_最终代码与原始项目对比报告（低碳决策）.md) | 终版与原始项目逐项对比 |
| [`前端设计方案.md`](前端设计方案.md) | 页面与交互设计方案 |

---

## 七、约定

- **不提交运行期产物**：`node_modules/`、`dist/`、`dist_live/`、`.venv/`、`datasets/`、训练中间权重与可视化（`training/artifacts/`、`training/runs/*/weights/` 等）均在 `.gitignore` 中；`server/uploads/` 与 `server/detections.json` 是演示数据，随仓库保留。
- **权重文件**：仓库内仅保留线上使用的 `server/models/best.pt`（22.3 MB，低于 GitHub 100 MB 单文件上限，无需 LFS）；历史权重请向项目成员索取或按 `training/` 复现。
- **Node 版本**：低碳后端需 Node ≥ 22.6；原型前端与后端需 Node ≥ 18。
- **行尾**：`.gitattributes` 对 `low-carbon/backend/**` 设 `-text`，交付文件按原样字节保存，任意平台克隆后均可 `sha256sum -c MANIFEST.sha256.txt` 校验。
