# 路智巡养 · 基于 AI 的路面病害智能检测与低碳养护系统

面向县乡道路养护管理人员的业务系统，覆盖「上传 → 识别 → 量化 → 决策 → 报告」闭环。

仓库包含两部分，定位不同、互相独立，均可单独运行：

| 部分 | 位置 | 定位 |
| --- | --- | --- |
| ① 全流程业务原型 | 仓库根目录 | Vue 3 单页应用 + Express 原型后端（mock 数据），覆盖 8 个业务模块，用于演示完整养护流程 |
| ② 低碳决策专项 | [`low-carbon/`](low-carbon/) | 把「低碳决策」重做成可复算、可审计、可调用的独立核算服务：单文件工作台网页 + 零依赖 TypeScript 后端 + 复现验证 + 对比报告 |

> 「低碳决策」在原型的 `src/views/decision/DecisionView.vue` 中是写死在页面里的演示估算（3 个手填方案、3 个常量因子）；`low-carbon/` 是对该模块的专项重建与升级，**不改动原型任何代码**，两套数字口径不同，不可直接相减。详见 [对比报告](low-carbon/docs/2026-12-18_最终代码与原始项目对比报告（低碳决策）.md)。

---

## 一、仓库结构

```
.
├── src/                          前端源码（Vue 3）
│   ├── views/                    8 个业务页：工作台 / 任务 / 识别 / 量化 / 决策 / 统计 / 报告 / 设置
│   ├── components/               图表、通用组件、绘图工作台
│   ├── api/  stores/  router/    接口封装、Pinia、路由
│   └── assets/                   样式与样例图（SVG）
├── mock/                         本地 mock 数据与接口
├── server/                       原型配套后端（Express + TypeScript，含 YOLO 推理脚本与模型权重）
├── index.html  vite.config.ts  package.json  tsconfig.json
├── 前端设计方案.md
│
└── low-carbon/                   低碳决策专项
    ├── README.md                 本目录说明（入口）
    ├── backend/                  可独立运行的低碳决策后端 + 工作台网页
    │   ├── 路面养护低碳决策工作台.html   单文件网页（985 行，四标签页）
    │   ├── server/               零依赖后端：core 计算引擎 / http 协议层 / service 业务层 / routes 接口层 / test 测试
    │   ├── scripts/              check-env / verify（14 项复现验证）/ make-package
    │   ├── start.bat  start.sh   一键启动
    │   ├── verify.bat  verify.sh 一键复现验证
    │   ├── README.md             使用说明（三步上手、黄金数字、FAQ）
    │   └── MANIFEST.sha256.txt   交付包逐文件校验清单
    └── docs/
        └── 2026-12-18_最终代码与原始项目对比报告（低碳决策）.md
```

---

## 二、低碳决策专项（`low-carbon/`）

### 2.1 做了什么

| 能力 | 说明 |
| --- | --- |
| 排放因子库 | 18 条种子因子，12 个字段：`id / name / value / unit / boundary / region / source / version / unc / type / alloc / note`；支持增删改查、筛选排序、引用检查、CSV/JSON 导入导出、恢复出厂 |
| 工艺方案库 | 4 个横向裂缝养护方案（A 不开槽灌缝 / B 开槽灌缝 / C 局部挖补 / D 冷补应急），每个方案含材料、油耗、台班、运输四类清单 |
| 点值核算 | 引擎按「材料 / 运输 / 机械」三本账逐行计算，每行输出 `formula` 字符串，可逐行追溯 |
| 寿命归一 | 碳强度 `intensity = total / life`、年均造价 `annualCost = cost / life`，不拿不同寿命方案的总量直接比较 |
| 帕累托筛选 | 三目标（碳强度 ↓、年均造价 ↓、寿命 ↑）非支配筛选；前沿 ≠ 推荐，选择权交给管养单位 |
| 蒙特卡洛区间 | 三角分布抽样，可设次数与种子（mulberry32），输出 P5/P50/P95、均值、标准差、直方图分箱 |
| 区间重叠判据 | 两两比较：区间重叠只说明「中位数更低」，不重叠才说明「差异显著」 |
| 敏感性分析 | 单参数 11 档扫描，寿命对强度的弹性恰为 −1 |
| 接口 | 28 个 REST 接口（因子 9 / 方案 7 / 计算 8 / 元信息与运行 5），统一外壳 `{ ok, data, meta }` |
| 留痕与导出 | 每次比选写入 `runs.json`（含 digest、因子版本，默认留 200 条）；结果可导出 CSV（UTF-8 BOM） |
| 质量保障 | 43 项自动化测试（parity 3 + api 40）+ 14 项一键复现验证；网页与后端点值逐位相等（`===`） |

**零第三方依赖**：只用 Node.js 内置模块，不需要 `npm install`，拷贝目录即可运行。

### 2.2 快速开始

要求 Node.js **≥ 22.6**（直接运行 `.ts` 源文件，依赖内置类型剥离；本次实测 v22.22.2）。

```bash
cd low-carbon/backend
node -v                        # 确认 >= v22.6.0
node scripts/verify.mjs        # 14 项复现验证，应全部 PASS
node --test server/test/*.test.ts   # 43 项测试，应 43 pass / 0 fail
node server/main.ts            # 启动服务：http://127.0.0.1:8787/
```

也可以双击 `start.bat`（Windows）或执行 `bash start.sh`（macOS / Linux / Git Bash）。启动后浏览器打开 <http://127.0.0.1:8787/> 即是工作台页面，接口在 `/api/*`。

网页也可离线单独使用：直接双击 `low-carbon/backend/路面养护低碳决策工作台.html`。

### 2.3 基准结果（种子数据，实测）

| 方案 | 工艺 | 寿命(年) | 合计 kgCO₂e/m | 碳强度 kgCO₂e/(m·a) | 年均造价 元/(m·a) | 帕累托 |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| A | 不开槽灌缝（缝宽 < 3 mm） | 2.5 | 0.162790 | 0.065116 | 3.20 | 前沿 |
| B | 开槽灌缝（缝宽 ≥ 3 mm） | 4 | 0.372625 | 0.093156 | 4.50 | 前沿 |
| C | 局部挖补（缝宽大 / 网裂） | 6 | 7.442308 | 1.240385 | 20.00 | 前沿 |
| D | 冷补应急（任意缝宽） | 2 | 0.514544 | 0.257272 | 12.50 | **被 A、B 支配** |

蒙特卡洛（`seed=42`、1000 次）：只有 A 与 B 的区间重叠，因此只表述为「A 中位数更低」；A 与 D 不重叠，可表述为「冷补更差」，差 3.95 倍。

### 2.4 接口示例

```bash
curl -s http://127.0.0.1:8787/api/health
curl -s -X POST http://127.0.0.1:8787/api/calc/run -H "Content-Type: application/json" -d "{}"
curl -s -X POST http://127.0.0.1:8787/api/calc/montecarlo -H "Content-Type: application/json" -d '{"n":1000,"seed":42}'
curl -s http://127.0.0.1:8787/api/calc/export.csv -o result.csv
```

完整字段与真实请求/响应见 [`low-carbon/backend/server/API.md`](low-carbon/backend/server/API.md)。

### 2.5 边界声明（请原样保留，不要夸大）

- 只覆盖**横向裂缝**一种病害的四种工艺，坑槽、车辙、网裂未实现，不是「通用养护决策」。
- 灌缝胶因子是**代理值**（用 SBS 改性沥青 295.91 kgCO₂e/t 保守近似，标 `proxy`，±20% 不确定度），报告必须声明替代关系。
- 寿命 2.5 / 4 / 6 / 2 年为文献与规范经验值，不是实测，故给出 ±25% 不确定度。
- 模型形式不确定性大于参数不确定性：未含使用期行车排放、旧料再生、机械折旧，蒙特卡洛只解决参数那一半。
- 造价为区间中值估计，仅用于相对比较，不作结算依据。
- **不用于碳交易、碳认证、工程结算**；`/api/meta` 的 `disclaimer` 已写明。
- 不内置用户与鉴权，默认只监听 `127.0.0.1`；对外使用请自行加反向代理与账号。
- 单病害尺度，不做路网级排产与预算约束；后端是网页的独立复算与接口化，网页仍为浏览器内就地计算。

---

## 三、全流程业务原型（仓库根目录）

### 3.1 模块

- 工作台：今日任务、待复核、病害分布、低碳效益与风险提示
- 任务管理：建任务、批量上传影像、状态流转与审计
- 智能识别：原图 / 增强 / 掩码叠加三段展示，逐条确认或标记误检
- 量化评估：相机参数、画面标尺、无标定三种模式，病害长度 / 面积 / 等级人工修正
- 低碳决策：参数实时重算碳排，方案比选并生成推荐理由
- 统计看板：病害、路段、复核与工艺方案图表汇总，明细可导出 CSV
- 报告中心：巡检 / 低碳养护 / 总结模板，生成队列与 PDF / Word 下载
- 系统设置：养护工艺、排放因子、模型版本与审计日志

### 3.2 技术栈

- 前端：Vue 3 + Vite + TypeScript，Vue Router 4 + Pinia 2，Element Plus，ECharts 5，lucide-vue-next，vite-plugin-mock（默认全部本地模拟）
- 原型后端：Express 4 + multer + cors，tsx 运行，端口 3001

### 3.3 本地运行

```bash
# 前端（仓库根目录）
npm install
npm run dev          # http://localhost:5173/

# 原型后端（可选）
cd server
npm install
npm run dev          # http://localhost:3001
```

### 3.4 质量检查与构建

```bash
npm run type-check
npm run build
```

---

## 四、文档索引

| 文档 | 内容 |
| --- | --- |
| [`low-carbon/README.md`](low-carbon/README.md) | 低碳决策专项目录说明 |
| [`low-carbon/backend/README.md`](low-carbon/backend/README.md) | 低碳后端使用说明：三步上手、验证脚本、黄金数字、环境变量、FAQ、边界 |
| [`low-carbon/backend/server/README.md`](low-carbon/backend/server/README.md) | 后端技术说明：目录约定、四层架构、错误码、数据持久化、测试 |
| [`low-carbon/backend/server/API.md`](low-carbon/backend/server/API.md) | 28 个接口逐字段说明与真实请求/响应示例 |
| [`low-carbon/docs/2026-12-18_最终代码与原始项目对比报告（低碳决策）.md`](low-carbon/docs/2026-12-18_最终代码与原始项目对比报告（低碳决策）.md) | 终版与原始项目的逐项对比：架构、核算方法、能力矩阵、工程质量、文件级对照、遗留问题与整合建议 |
| [`前端设计方案.md`](前端设计方案.md) | 原型的页面与交互设计方案 |
| [`server/README.md`](server/README.md) | 原型后端（Express）说明与 AI 识别接入方式 |

---

## 五、约定

- **不提交运行期数据**：`low-carbon/backend/server/data/`（因子、方案、运行记录 4 个 JSON）已在 `.gitignore` 中忽略；删掉该目录或调用 `POST /api/factors/reset`、`POST /api/schemes/reset` 即恢复出厂（18 因子 / 4 方案）。
- **Node 版本**：低碳后端需 Node ≥ 22.6（见 `low-carbon/backend/package.json` 的 `engines` 与 `scripts/check-env.mjs`）；原型前端需 Node 18+。
- **行尾**：`.gitattributes` 对 `low-carbon/backend/**` 设 `-text`，交付包文件按原样字节保存，不因平台转换行尾。
- **交付包校验**：`low-carbon/backend/` 通过 `.gitattributes` 设为 `-text`，按交付字节原样入库（不做行尾转换），任意平台克隆后都可在该目录下执行 `sha256sum -c MANIFEST.sha256.txt` 逐文件校验（36 项全部 OK）。
