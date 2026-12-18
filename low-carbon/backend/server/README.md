# 路面养护低碳决策工作台 · 后端

单进程 Node 服务，零第三方依赖，只依赖 Node 内置模块。提供因子库、方案库、比选计算、
蒙特卡洛区间、敏感性扫描、运行留痕六类能力，并可直接托管同目录下的工作台页面。

- 运行环境：Node ≥ 22.6（需要原生 TypeScript 支持，本机验证于 v22.22.2）
- 依赖：**无**。不需要 `npm install`，没有 `package.json`
- 数据：JSON 文件落盘，原子写入（临时文件 + rename）
- 口径：与 `路面养护低碳决策工作台.html` 逐位一致，有测试守着（见第六节）

```bash
# 最简启动（默认 127.0.0.1:8787，数据落 server/data）
node server/main.ts

# 换端口与数据目录
LC_PORT=8791 LC_DATA_DIR=.tmp-data node server/main.ts
```

启动后：

| 地址 | 用途 |
|---|---|
| `http://127.0.0.1:8787/` | 工作台页面（静态托管项目根目录下的 HTML） |
| `http://127.0.0.1:8787/api/health` | 探活：进程、版本、因子/方案/记录数、因子指纹 |
| `http://127.0.0.1:8787/api/meta` | 方法页：组件许可、公式、与原模块差异、局限 |

---

## 一、目录结构

```
server/
├── API.md               接口文档：28 个接口逐个带真实请求/响应（对外调用看这份）
├── main.ts              启动入口：监听、启动横幅、SIGINT/SIGTERM 优雅关闭
├── app.ts               装配：中间件顺序、统一外壳、静态托管、错误兜底
├── config.ts            配置：全部来自环境变量，带安全默认值
├── store.ts             存储：JSON 原子写入、因子指纹、运行记录裁剪
├── core/                纯计算，不碰 HTTP，不碰磁盘
│   ├── types.ts         Factor / Scheme / SchemeResult / Interval / RunRecord
│   ├── seed.ts          种子数据：18 条因子、4 个方案（含每条出处）
│   ├── random.ts        种子化 RNG（mulberry32）+ 种子规范化
│   └── engine.ts        算式：材料/运输/机械、强度、帕累托、抽样、分位数、直方图
├── http/                协议层
│   ├── router.ts        方法 + 路径匹配，:param 解析，405 带 allowed
│   ├── validate.ts      requireString / requireNumber / requireArray / parseIntParam
│   ├── errors.ts        AppError + 常用工厂（badRequest / notFound / conflict / 413 …）
│   ├── respond.ts       ok / created / csv / text / errorReply
│   ├── body.ts          读体（带上限）+ JSON 解析
│   └── static.ts        静态托管（穿越防护、拒绝目录、MIME 白名单）
├── service/             业务层
│   ├── catalog.ts       因子与方案的增删改查、导入导出、引用检查
│   ├── calc.ts          比选、区间、敏感性、口径对比、CSV
│   └── meta.ts          方法页内容（组件许可、公式、差异、局限、来源）
├── routes/              接口层（只做参数解析 + 调 service）
│   ├── factors.ts  schemes.ts  calc.ts  meta.ts  runs.ts
└── test/
    ├── parity.test.ts   与页面逐位一致（3 项）
    └── api.test.ts      接口行为（40 项，进程内起真服务）
```

依赖方向单向，无循环：`types ← seed/random ← engine ← service ← routes ← app ← main`。

---

## 二、统一约定

### 响应外壳

成功：

```json
{ "ok": true, "data": { }, "meta": { "requestId": "1a2b…", "elapsedMs": 12 } }
```

失败：

```json
{ "ok": false, "error": { "code": "VALIDATION_FAILED", "message": "…", "details": { } },
  "meta": { "requestId": "1a2b…" } }
```

- 每个响应都带 `X-Request-Id` 响应头，值等于 `meta.requestId`，出错时可对照日志
- 错误码固定为：`BAD_REQUEST` `VALIDATION_FAILED` `NOT_FOUND` `METHOD_NOT_ALLOWED`
  `CONFLICT` `PAYLOAD_TOO_LARGE` `READONLY` `INTERNAL`
- `Content-Type` 为 `application/json; charset=utf-8`，`Cache-Control: no-store`
- CSV 导出不走外壳（要保证 Excel 打开不乱码，带 UTF-8 BOM + `Content-Disposition`）

### 状态码用法

| 码 | 何时 |
|---|---|
| 200 | 查询、更新、删除成功 |
| 201 | 新建成功（因子、方案） |
| 400 | JSON 语法错、URL 非法 |
| 403 | 只读模式下调用写接口（`LC_READONLY=1`） |
| 404 | 路径不存在、对象不存在 |
| 405 | 路径存在但方法不对，`details.allowed` 给出可用方法 |
| 409 | id / key 重复；**被方案引用的因子不允许删除** |
| 413 | 请求体超过 `LC_MAX_BODY` |
| 422 | 字段级校验失败，`message` 点名到具体字段 |
| 500 | 未预期异常（不返回堆栈） |

---

## 三、接口清单（28 个）

### 3.1 探活与方法（3）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 进程号、Node 版本、运行秒数、只读状态、因子/方案/记录数、因子指纹 |
| GET | `/api/meta` | 工具定位与免责声明、三条口径声明、组件许可与「可引入/不可引入」判定、9 条公式、与原模块的差异、局限、引用来源 |
| GET | `/api/routes` | 当前监听 host / port |

`/api/meta` 里 `components` 的 `adoption` 字段是判断依据：
`借范式` / `借结构` / `直接引用` / `数据源` / **`不可引入`**（无许可证的仓库，只可读不可抄）。

### 3.2 因子库（9）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/factors` | 列表。查询参数 `type`（direct/derived/proxy/gap）、`category`（material/energy/transport/machine）、`q`（搜 id/name/source/note）、`sort`。返回 `factorRevision` |
| GET | `/api/factors/:id` | 单条详情，附 `category` |
| GET | `/api/factors/:id/usage` | 被哪些方案引用（删除前先查这个） |
| GET | `/api/factors/export` | 全库导出 CSV（带 BOM）；`?format=json` 返回 JSON + 因子指纹 |
| POST | `/api/factors` | 新建，201。`id` 必须匹配 `^[A-Z]{3}-[A-Z0-9]{2,12}-\d{3}$`，单位必须在该分类白名单内 |
| PUT | `/api/factors/:id` | 局部更新，只传要改的字段 |
| DELETE | `/api/factors/:id` | 删除；**被引用时 409** |
| POST | `/api/factors/import` | 批量导入。`{items:[…]}` 或 `{csv:"…"}`，`mode=merge|replace`（默认 merge）。逐行收集错误，不因一行坏掉整批 |
| POST | `/api/factors/reset` | 恢复 18 条种子因子 |

因子字段（十个）：`id` `name` `value` `unit` `boundary` `region` `source` `version` `unc` `type`，
可选 `alloc`（分配方法）与 `note`。其中 `unc` 是**必填**：没有不确定度的因子不允许入库。

### 3.3 方案库（6）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/schemes` | 全部方案（4 个种子方案 A/B/C/D） |
| GET | `/api/schemes/:key` | 单个方案 |
| POST | `/api/schemes` | 新建，201。`key` 匹配 `^[A-Z0-9]{1,4}$` |
| PUT | `/api/schemes/:key` | 整体更新 |
| PUT | `/api/schemes/:key/params` | 只改页面上四个输入（`qty` / `cost` / `life` / `km`）。运距联动：第 2 条起 = `max(1, round(km × 0.67))`，与页面一致 |
| DELETE | `/api/schemes/:key` | 删除 |

方案字段：`key` `name` `criteria` `life`（寿命延长年数）`cost`（单次造价 元）`materials[{fid,qty,unit}]`
`fuel[{name,lph,hours}]` `shift[{…}]` `trans[{fid,ton,km,label}]`。

### 3.4 计算（7）

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/calc/run` | 一次算齐：点值 + 三段明细 + 帕累托 + 结论，默认写运行记录。body 可带 `schemeKeys`（只算指定几个）、`schemes`（临时方案，不落库）、`detail`（默认 true）、`persist`（默认 true） |
| POST | `/api/calc/one` | 单个方案点值 `{schemeKey:"A"}` |
| POST | `/api/calc/pareto` | 只做非支配筛选，不写记录 |
| POST | `/api/calc/montecarlo` | 区间估计。`n`（100–100000，默认 1000）、`bins`（5–200，默认 40）、`seed`、`samples`（是否回传排序样本）、`stream`（`sequential` 默认，与页面一致；`per-scheme` 每方案独立流） |
| POST | `/api/calc/sensitivity` | 单参数扫描。`{schemeKey, param:"qty"|"cost"|"life"|"km"}`，可给 `values[]` 或 `from/to/steps`（默认基点 50%–150% 取 11 档）。返回每档结果与弹性 |
| POST | `/api/calc/metric-compare` | 总量口径 vs 强度口径：两套排序、名次移动、极差倍数、文字结论 |
| GET | `/api/calc/overview` | 首屏一次拿齐：`view` + `monteCarlo` + 画参考线用的极值。`?n=&seed=` |
| GET | `/api/calc/export.csv` | 结果导出，可选 `?schemeKeys=A,B` |

计算口径（与页面同源，改一处即两边同时变）：

```
材料 = Σ(用量 × 材料因子)            单位统一到 kg / t 后相乘
运输 = Σ(重量 t × 运距 km × 运输因子)
机械 = Σ(油耗 L × 柴油因子) + Σ(台班 × 台班因子)     两条路径互斥，不可对同一机械重复计
合计 = 材料 + 运输 + 机械
碳强度 = 合计 ÷ 寿命延长年数          kgCO₂e/(m·a)
年均造价 = 单次造价 ÷ 寿命延长年数
```

帕累托：三个目标（碳强度、年均造价、单次造价）**全部最小化**；A 支配 B 当且仅当
A 每项都不差且至少一项更优。被支配的方案在 `pareto[].dominated` 为 `true`，
`dominators` 列出支配它的方案 —— 这是「伪低碳」的判定依据，可直接举证。

蒙特卡洛：因子按 `unc` 取三角分布（下界 −unc、上界 +unc×1.3），用量 ±20%，
运距 0.6–1.5 倍，寿命 ±25%；百分位用线性插值（与 numpy.percentile 一致）。

### 3.5 运行记录（2）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/runs` | 最近记录（`?limit=` 1–200，默认 20）。每条含 `digest`、`factorVersion`、各方案强度与是否被支配 |
| GET | `/api/runs/:id` | 单条完整记录：输入（方案原件 + 因子版本）、输出、digest |

留痕的意义：回答「上次评审看的是哪一版数字」。`digest = sha256(方案 + 因子指纹)` 前 16 位，
因子改了或方案改了，digest 必变。

---

## 四、配置（环境变量）

| 变量 | 默认 | 说明 |
|---|---|---|
| `LC_HOST` | `127.0.0.1` | 监听地址。要对局域网开放设 `0.0.0.0` |
| `LC_PORT` | `8787` | 端口，也可用 `PORT` |
| `LC_DATA_DIR` | `server/data` | 数据目录，相对当前工作目录 |
| `LC_STATIC_DIR` | `.` | 静态根目录。默认项目根，`/` 直接给工作台页面 |
| `LC_CORS` | `*` | `Access-Control-Allow-Origin` |
| `LC_MAX_BODY` | `1048576` | 请求体上限（字节），1 KB – 32 MB |
| `LC_READONLY` | `0` | `1` 时所有写接口返回 403，只读演示用 |
| `LC_MAX_RUNS` | `200` | 运行记录保留条数，超出按时间裁剪 |
| `LC_ACCESS_LOG` | `1` | 是否打印访问日志 |

数据目录下四个文件：`state.json`（revision、指纹）、`factors.json`、`schemes.json`、`runs.json`。
写入走「临时文件 + rename」，进程中途被杀不会留下半截 JSON。删掉整个目录即恢复出厂。

静态托管的拒绝清单：点文件、`node_modules`、`.git`、`.workbuddy`、**`server`**、**`code`**。
后两项是为了不把后端源码当文本吐出去（`/server/app.ts` 返回 404）。

---

## 五、跑测试

```bash
# 全量（43 项：3 项一致性 + 40 项接口）
node --test server/test/*.test.ts

# 只跑一致性
node --test server/test/parity.test.ts

# 只跑接口
node --test server/test/api.test.ts
```

注意：`node --test` 传目录在同时启用 TS 类型剥离时会被当成模块解析（报 MODULE_NOT_FOUND），
要用通配符 `server/test/*.test.ts`，让 shell 展开成文件列表。

测试在进程内 `createApp()` 起真服务、监听随机端口、用 `fetch` 打真实 HTTP，
跑完关闭并清理临时数据目录。不依赖任何测试库（用 `node:test` + `node:assert`）。

---

## 六、与页面的一致性怎么保证

`parity.test.ts` 做三件事：

1. **种子数据一致**：18 条因子的 `id/value/unit/type`、4 个方案的工程量逐字段对上
2. **点值逐位一致**：`A 0.162790 / B 0.372625 / C 7.442308 / D 0.514544`，容差 5e-6
3. **抽样序列逐位一致**：同一种子下，后端第 i 个样本与页面第 i 个样本相同

第 3 项是关键：只对齐「合计」不够，抽样序列也要对齐，否则区间（P5/P50/P95）会对不上，
而区间恰恰是本模块用来「不给点值」的核心产出。

已实测的现场结果（`seed=42`、1000 次）：

| 方案 | P5 | P50 | P95 |
|---|---|---|---|
| A 不开槽灌缝 | 0.053 | 0.065 | 0.083 |
| B 开槽灌缝 | 0.075 | 0.093 | 0.119 |
| C 局部挖补 | 1.039 | 1.240 | 1.562 |
| D 冷补 | 0.205 | 0.257 | 0.338 |

A 与 B 的中位差 43%，但区间重叠 → 只能说「中位数更低」，不能说「更低碳」。
A 与 D 不重叠 → 「冷补更差」可以说满。这个判定由 `pairwise[].overlap` 直接给出。

---

## 七、边界与不做的事

- **只覆盖横向裂缝**一种病害的四种工艺。坑槽、车辙、网裂未实现，不要说成「通用养护决策」
- **灌缝胶因子是代理值**（用 SBS 改性沥青 295.91 kgCO₂e/t 保守近似）。公开资源没有热灌缝密封胶的 LCA，报告里必须声明这条替代关系
- **不做碳交易、碳认证、工程结算**。`/api/meta` 的 `disclaimer` 已写明，接口层面不提供任何配额或核证字段
- **不内置用户体系与鉴权**。默认只监听 `127.0.0.1`；要对外必须自己加反向代理和鉴权
- **模型形式不确定性大于参数不确定性**。蒙特卡洛只解决参数那一半；漏算运输方式、机械折旧的误差，靠加抽样次数解决不了，只能靠声明边界
