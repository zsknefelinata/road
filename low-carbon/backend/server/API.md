# 接口文档（API Reference）

- 基础地址：`http://127.0.0.1:8787`（端口可用 `LC_PORT` 改）
- 数据格式：请求与响应均为 UTF-8 JSON（CSV 导出除外）
- 认证：无。默认只监听 `127.0.0.1`，对外提供服务需自行加反向代理与鉴权
- 本文所有响应示例都是真实运行输出，不是手写示意

---

## 0. 通用约定

### 0.1 响应外壳

成功（HTTP 200 / 201）：

```json
{
  "ok": true,
  "data": { },
  "meta": { "requestId": "9f2c1b7a4e5d6c03", "elapsedMs": 3 }
}
```

失败（HTTP 4xx / 5xx）：

```json
{
  "ok": false,
  "error": {
    "code": "VALIDATION_FAILED",
    "message": "key 必须是字符串",
    "details": { "got": "undefined" }
  },
  "meta": { "requestId": "fb928913403ba51a" }
}
```

- 每个响应（含错误）都有 `X-Request-Id` 响应头，值等于 `meta.requestId`
- 前端或调用方只判断 `ok` 即可；HTTP 状态码同时可用
- `error.details` 可选，校验失败时会给出 `got` / `allowed` / `hint` 等定位信息

### 0.2 错误码

| HTTP | code | 含义 |
|---|---|---|
| 400 | `BAD_REQUEST` | JSON 语法错误、URL 非法 |
| 403 | `READONLY` | 只读模式（`LC_READONLY=1`）下调用了写接口 |
| 404 | `NOT_FOUND` | 路径不存在 / 因子、方案、运行记录不存在 |
| 405 | `METHOD_NOT_ALLOWED` | 路径存在但方法不对，`details.allowed` 列出可用方法 |
| 409 | `CONFLICT` | id/key 重复；**删除仍被方案引用的因子** |
| 413 | `PAYLOAD_TOO_LARGE` | 请求体超过 `LC_MAX_BODY`（默认 1 MB） |
| 422 | `VALIDATION_FAILED` | 字段校验失败，`message` 点名到具体字段 |
| 500 | `INTERNAL` | 未预期异常（不回传堆栈） |

### 0.3 怎么用命令行调

```bash
# macOS / Linux / Windows 的 Git Bash
curl -s http://127.0.0.1:8787/api/health
curl -s -X POST http://127.0.0.1:8787/api/calc/run \
  -H "Content-Type: application/json" -d '{}'
```

```powershell
# Windows PowerShell（curl 是 Invoke-WebRequest 别名，请用 curl.exe）
curl.exe -s http://127.0.0.1:8787/api/health
curl.exe -s -X POST http://127.0.0.1:8787/api/calc/run -H "Content-Type: application/json" -d "{}"
```

---

## 1. 数据模型

### 1.1 Factor（排放因子，十个必填字段 + 两个可选）

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | string | 形如 `MAT-SEAL-001`。前缀决定分类：`MAT` 材料 / `ENE` 能源 / `TRA` 运输 / `MAC` 机械 |
| `name` | string | 名称 |
| `value` | number | 数值，正数 |
| `unit` | string | 单位，必须在分类白名单内（见 1.4） |
| `boundary` | string | 核算边界，如「摇篮到大门 A1–A3」 |
| `region` | string | 地域 |
| `source` | string | 出处（标准号 + 条款 / 代理说明） |
| `version` | string | 版本，如 `v1.0 / 2026-12` |
| `unc` | number | 相对不确定度，0–1，如 `0.15` 表示 ±15%。**必填**，缺了拒绝入库 |
| `type` | string | `direct` 直接引用 / `derived` 派生计算 / `proxy` 代理替代 / `gap` 缺口自建 |
| `alloc` | string? | 分配方法（涉及再生料时必填），如 `Cut-off` |
| `note` | string? | 备注（用途、局限、替代声明） |

真实样例（`GET /api/factors/MAT-SEAL-001`）：

```json
{
  "id": "MAT-SEAL-001",
  "name": "灌缝胶（热灌型密封胶）",
  "value": 295.91,
  "unit": "kgCO₂e/t",
  "boundary": "摇篮到大门 A1–A3（代理）",
  "region": "中国",
  "source": "代理：GB/T 51366-2019 附录 D SBS 改性沥青",
  "version": "v1.0-proxy / 2026-12",
  "unc": 0.2,
  "type": "proxy",
  "alloc": "—",
  "note": "行业空白：GB/T 51366、天工、CPCD、ICE 均无热灌缝密封胶独立词条。用 SBS 改性沥青保守近似（密封胶聚合物含量更高，故实际值可能低 10%~25%）。引用时必须声明替代关系。",
  "category": "material"
}
```

### 1.2 Scheme（养护方案）

```json
{
  "key": "A",
  "name": "不开槽灌缝",
  "criteria": "缝宽 < 3 mm",
  "life": 2.5,
  "cost": 8,
  "materials": [{ "fid": "MAT-SEAL-001", "qty": 0.4, "unit": "kg" }],
  "fuel": [
    { "name": "灌缝机", "lph": 6, "hours": 0.002 },
    { "name": "吹风机", "lph": 2, "hours": 0.002 }
  ],
  "shift": [],
  "trans": [{ "fid": "TRA-8T-001", "ton": 0.0004, "km": 30, "label": "灌缝胶进场" }]
}
```

| 字段 | 说明 |
|---|---|
| `key` | 方案编号（1–4 位大写字母数字），**响应里 JSON 键名是 `key`** |
| `life` | 寿命延长年数，进入碳强度的分母 |
| `cost` | 单次造价（元/m） |
| `materials[].qty` | 主材用量，单位随因子（kg 或 t） |
| `fuel[].lph` / `hours` | 机械每小时油耗（L/h）× 作业小时数 |
| `shift[]` | 台班路径（未使用；与 `fuel` 互斥，不可对同一机械两条都算） |
| `trans[]` | 运输：重量（t）× 距离（km）× 运输因子；第一条是主材进场，其余按 `round(km × 0.67)` 联动 |

### 1.3 SchemeResult（单方案计算结果）

```json
{
  "key": "A",
  "name": "不开槽灌缝",
  "criteria": "缝宽 < 3 mm",
  "life": 2.5,
  "cost": 8,
  "mat": 0.118364,
  "tra": 0.002148,
  "mac": 0.0422784,
  "total": 0.1627904,
  "intensity": 0.06511616,
  "annualCost": 3.2,
  "detail": {
    "mat": [
      {
        "name": "灌缝胶（热灌型密封胶）",
        "mode": "material",
        "fid": "MAT-SEAL-001",
        "quantity": 0.4,
        "factorValue": 295.91,
        "emission": 0.118364,
        "formula": "0.4 kg ÷ 1000 × 295.91 kgCO₂e/t"
      }
    ],
    "tra": [
      {
        "name": "灌缝胶进场",
        "mode": "transport",
        "fid": "TRA-8T-001",
        "quantity": 0.012,
        "factorValue": 0.179,
        "emission": 0.002148,
        "formula": "0.0004 t × 30 km × 0.179 kgCO₂e/(t·km)"
      }
    ],
    "mac": ["…每条机械的算式，结构同上…"]
  }
}
```

- `mat` / `tra` / `mac` / `total` 单位均为 kgCO₂e（每延米）
- `intensity` = `total ÷ life`，单位 kgCO₂e/(m·a)
- `annualCost` = `cost ÷ life`，单位 元/(m·a)
- `detail` 每条带 `formula` 字符串，可直接贴进报告作为算式溯源

### 1.4 单位白名单（新建/导入因子时校验）

| 分类 | 允许的单位 |
|---|---|
| material | `kgCO₂e/t` `kgCO2e/t` `tCO₂e/t` `tCO2e/t` |
| energy | `kgCO₂e/L` `kgCO2e/L` `kgCO₂e/kWh` `kgCO2e/kWh` `kgCO₂e/kg` `kgCO2e/kg` |
| transport | `kgCO₂e/(t·km)` `kgCO2e/(t·km)` `kgCO₂e/(tkm)` `kgCO2e/(tkm)` |
| machine | `kgCO₂e/台班` `kgCO2e/台班` `kgCO₂e/台时` `kgCO2e/台时` |

下标 2 允许是 Unicode `₂` 或 ASCII `2`，其余字符必须完全一致。

### 1.5 Interval（区间，蒙特卡洛输出）

| 字段 | 说明 |
|---|---|
| `p5` `p50` `p95` | 5% / 50% / 95% 分位（线性插值，与 numpy.percentile 一致） |
| `mean` `sd` | 均值、样本标准差（n−1） |
| `relWidth` | 相对区间宽度 = (p95 − p5) ÷ p50 |

`pairwise[]` 每项：`{ a, b, medianDiffPct, overlap, verdict, text }`。
`overlap=true` 表示两方案 P5–P95 区间有交叠，此时只能说「中位数不同」，**不能说「谁更低碳」**。

---

## 2. 接口总表（28 个）

| # | 方法 | 路径 | 用途 |
|---|---|---|---|
| 1 | GET | `/api/health` | 探活 |
| 2 | GET | `/api/meta` | 方法页：组件许可、公式、差异、局限、来源 |
| 3 | GET | `/api/routes` | 当前监听地址 |
| 4 | GET | `/api/factors` | 因子列表（可筛） |
| 5 | GET | `/api/factors/:id` | 因子详情 |
| 6 | GET | `/api/factors/:id/usage` | 被哪些方案引用 |
| 7 | GET | `/api/factors/export` | 导出 CSV / JSON |
| 8 | POST | `/api/factors` | 新建因子 |
| 9 | PUT | `/api/factors/:id` | 更新因子 |
| 10 | DELETE | `/api/factors/:id` | 删除因子（被引用时 409） |
| 11 | POST | `/api/factors/import` | 批量导入 |
| 12 | POST | `/api/factors/reset` | 恢复种子因子 |
| 13 | GET | `/api/schemes` | 方案列表 |
| 14 | GET | `/api/schemes/:key` | 方案详情 |
| 15 | POST | `/api/schemes` | 新建方案 |
| 16 | PUT | `/api/schemes/:key` | 更新方案 |
| 17 | PUT | `/api/schemes/:key/params` | 只改四个输入框参数 |
| 18 | DELETE | `/api/schemes/:key` | 删除方案 |
| 19 | POST | `/api/calc/run` | 点值 + 明细 + 帕累托 + 结论（写记录） |
| 20 | POST | `/api/calc/one` | 单方案点值 |
| 21 | POST | `/api/calc/pareto` | 只做非支配筛选 |
| 22 | POST | `/api/calc/montecarlo` | 区间 + 直方图 + 两两比较 |
| 23 | POST | `/api/calc/sensitivity` | 单参数扫描 |
| 24 | POST | `/api/calc/metric-compare` | 总量口径 vs 强度口径 |
| 25 | GET | `/api/calc/overview` | 首屏数据（点值 + 区间 + 参考线） |
| 26 | GET | `/api/calc/export.csv` | 结果导出 CSV |
| 27 | GET | `/api/runs` | 运行记录列表 |
| 28 | GET | `/api/runs/:id` | 运行记录详情 |

后文示例省略外层 `{ok,data,meta}`，只写 `data` 的内容。

---

## 3. 逐个接口

### 3.1 `GET /api/health`

```json
{
  "status": "ok",
  "tool": "路面养护低碳决策工作台 · 后端",
  "version": "1.0.0",
  "node": "v22.22.2",
  "pid": 39684,
  "uptimeSeconds": 14,
  "readonly": false,
  "counts": { "factors": 18, "schemes": 4, "runs": 1, "factorRevision": 0, "factorDigest": "1047e6743a0e" },
  "dataDir": "D:\\work buddy\\2026-12-13-14-52-09\\.tmp-capture"
}
```

`factorDigest` 是当前因子库内容指纹；因子一改它必变，可与运行记录里的 `factorVersion` 对账。

### 3.2 `GET /api/meta`

返回 `data` 的顶层键：

| 键 | 内容 |
|---|---|
| `tool` | 工具名、版本、定位、决策单位、免责声明 |
| `declarations` | 三条常驻声明：`boundary`（边界）、`excluded`（不计入项）、`allocation`（分配方法） |
| `components` | 9 项组件：名称、许可、用途、`adoption`（借范式/借结构/直接引用/数据源/**不可引入**）、备注 |
| `formulas` | 9 条公式（材料、运输、机械、合计、强度、年均造价、混合料因子、三角抽样、百分位） |
| `differences` | 与原模块的差异对照 |
| `limitations` | 已知局限 |
| `sources` | 引用来源清单 |
| `params` | 页面四个参数的说明 |
| `enums` | 类型/分类枚举与中文标签、id 前缀映射 |
| `data` | 当前因子数、方案数、记录数、指纹 |

`components` 里的两个无许可证仓库：

```json
{
  "name": "ua_pmlca",
  "license": "无许可证（保留所有权利）",
  "usage": "只读思路：路面管理 LCA 的不确定性如何挂到核算上",
  "adoption": "不可引入",
  "note": "仓库 1 star、2024-07 后无提交、无 License。无许可证默认保留所有权利，代码抄进产品有法律风险，只可读不可用"
}
```

### 3.3 `GET /api/routes`

```json
{ "host": "127.0.0.1", "port": 8787, "note": "完整接口清单见 README 第三节", "requestId": "…" }
```

### 3.4 `GET /api/factors`

查询参数（都可省略）：

| 参数 | 取值 | 说明 |
|---|---|---|
| `type` | `direct` `derived` `proxy` `gap` | 按因子类型筛 |
| `category` | `material` `energy` `transport` `machine` | 按分类筛（等价于按 id 前缀） |
| `q` | 任意文本 | 在 `id` / `name` / `source` / `note` 里做不区分大小写的包含匹配 |
| `sort` | `seed`（默认）`value` `unc` `id` | 排序：种子顺序 / 数值降序 / 不确定度降序 / 按 id 升序 |

响应：

```json
{
  "total": 18,
  "items": [ { "id": "MAT-ASPH-001", "name": "SBS 改性沥青", "value": 295.91, "unit": "kgCO₂e/t", "…": "…" } ],
  "counts": { "material": 8, "energy": 1, "transport": 4, "machine": 5 },
  "factorRevision": 0
}
```

示例：

```bash
curl -s "http://127.0.0.1:8787/api/factors?category=material"
curl -s "http://127.0.0.1:8787/api/factors?q=%E6%B2%A5%E9%9D%92"   # q=沥青
```

### 3.5 `GET /api/factors/:id`

返回单条因子，额外带 `category`。不存在返回 404。

### 3.6 `GET /api/factors/:id/usage`

```json
{
  "id": "MAT-SEAL-001",
  "usedBy": [
    { "key": "A", "name": "不开槽灌缝", "where": "materials[0]", "amount": 0.4 },
    { "key": "B", "name": "开槽灌缝", "where": "materials[0]", "amount": 1 }
  ]
}
```

`usedBy` 为空数组表示没被任何方案引用，可以安全删除。

### 3.7 `GET /api/factors/export`

- 默认：`text/csv; charset=utf-8`，带 UTF-8 BOM，`Content-Disposition: attachment; filename*=UTF-8''排放因子库.csv`
- `?format=json`：返回 `{ total, items, factorDigest }`

CSV 列为因子全部字段，可直接在 Excel 里改完再 `POST /api/factors/import` 导回。

### 3.8 `POST /api/factors`（201）

请求体就是 Factor（`category` 不用传，由 `id` 前缀决定）。

```bash
curl -s -X POST http://127.0.0.1:8787/api/factors \
  -H "Content-Type: application/json" \
  -d '{"id":"MAT-TEST-001","name":"测试材料","value":12.34,"unit":"kgCO₂e/t","boundary":"摇篮到大门 A1–A3","region":"中国","source":"单元测试","version":"v1.0","unc":0.2,"type":"direct"}'
```

响应 `data`：`{ "factor": {…}, "factorRevision": 1 }`。

常见 422：

| 情况 | message |
|---|---|
| 缺 `unc` | `unc 必须是有限数值` |
| id 不合格式 | `id 格式不合法（需形如 MAT-SEAL-001）` |
| 单位不在白名单 | `单位与分类不匹配：material 类只接受 …` |
| id 已存在 | 409 `CONFLICT` |

### 3.9 `PUT /api/factors/:id`

局部更新，只传要改的字段（如 `{ "value": 300 }`）。返回同上。

### 3.10 `DELETE /api/factors/:id`

被引用时 409：

```json
{
  "code": "CONFLICT",
  "message": "因子被 2 处方案引用，不能删除",
  "details": {
    "id": "MAT-SEAL-001",
    "usedBy": [ { "key": "A", "where": "materials[0]", "amount": 0.4 }, { "key": "B", "where": "materials[0]", "amount": 1 } ],
    "hint": "先修改或删除引用它的方案，或改用 PUT 修改数值"
  }
}
```

### 3.11 `POST /api/factors/import`

```json
{
  "mode": "merge",
  "items": [
    { "id": "ENE-TEST-001", "name": "测试燃料", "value": 2.5, "unit": "kgCO₂e/L", "boundary": "燃烧", "region": "中国", "source": "单元测试", "version": "v1", "unc": 0.2, "type": "derived" }
  ]
}
```

- `mode`：`merge`（默认，同 id 覆盖）或 `replace`（整库替换为这批数据）
- 也可传 `{ "csv": "id,name,value,…\n…" }`，或直接把数组当请求体
- `mode` 也可以放在查询串 `?mode=replace`
- 逐行校验，单行错误进 `errors[]`，不影响其余行

### 3.12 `POST /api/factors/reset`

恢复 18 条种子因子，返回 `{ total, items }`。

---

### 3.13 `GET /api/schemes`

```json
{
  "total": 4,
  "items": [ { "key": "A", "name": "不开槽灌缝", "life": 2.5, "cost": 8, "materials": [], "fuel": [], "shift": [], "trans": [] } ],
  "defaults": { "note": "默认方案来自种子数据，POST /api/schemes/reset 可恢复" }
}
```

### 3.14 `GET /api/schemes/:key`

返回单个方案对象（结构见 1.2）。

### 3.15 `POST /api/schemes`（201）

```bash
curl -s -X POST http://127.0.0.1:8787/api/schemes \
  -H "Content-Type: application/json" \
  -d '{"key":"T","name":"测试方案","criteria":"单元测试","life":3,"cost":10,"materials":[{"fid":"MAT-SEAL-001","qty":0.5,"unit":"kg"}],"fuel":[{"name":"灌缝机","lph":6,"hours":0.002}],"shift":[],"trans":[{"fid":"TRA-8T-001","ton":0.0005,"km":30,"label":"进场"}]}'
```

引用的 `fid` 必须已存在于因子库，否则 422。

### 3.16 `PUT /api/schemes/:key`

整体替换该方案（body 同上，不需要 `key` 重复）。

### 3.17 `PUT /api/schemes/:key/params`

只改页面四个输入框对应的参数，body 里传任意子集：

| 字段 | 含义 | 影响 |
|---|---|---|
| `qty` | 主材用量（`materials[0].qty`） | 线性影响材料项 |
| `cost` | 造价（元/m） | 只影响年均造价，不影响碳排放 |
| `life` | 寿命延长（年） | 进分母，与强度成反比 |
| `km` | 主材运输距离 | 第一条 → `km`；其余 → `max(1, round(km × 0.67))`（与服务台页面公式相同） |

```bash
curl -s -X PUT http://127.0.0.1:8787/api/schemes/A/params \
  -H "Content-Type: application/json" -d '{"life":5}'
```

### 3.18 `DELETE /api/schemes/:key`

删除方案（不阻止删除，只删除它本身）。

---

### 3.19 `POST /api/calc/run`

请求体（都可省略，`{}` 即全量默认）：

| 字段 | 默认 | 说明 |
|---|---|---|
| `schemeKeys` | 全部 | 只算指定方案，如 `["A","B"]` |
| `schemes` | — | 直接传临时方案数组（**不落库**），用于「改一个数试试」 |
| `detail` | `true` | 是否返回每条分项算式 |
| `persist` | `true` | 是否写运行记录 |

真实响应（节选）：

```json
{
  "at": "2026-12-15T02:24:46.970Z",
  "results": [
    {
      "key": "A", "name": "不开槽灌缝", "life": 2.5, "cost": 8,
      "mat": 0.118364, "tra": 0.002148, "mac": 0.0422784,
      "total": 0.1627904, "intensity": 0.06511616, "annualCost": 3.2
    },
    { "key": "B", "total": 0.372625,   "intensity": 0.0931562,  "annualCost": 4.5 },
    { "key": "C", "total": 7.44230769, "intensity": 1.2403846,  "annualCost": 20 },
    { "key": "D", "total": 0.514544,   "intensity": 0.2572718,  "annualCost": 12.5 }
  ],
  "pareto": [
    { "key": "A", "dominated": false, "dominators": [] },
    { "key": "B", "dominated": false, "dominators": [] },
    { "key": "C", "dominated": false, "dominators": [] },
    { "key": "D", "dominated": true,  "dominators": ["A", "B"] }
  ],
  "summary": {
    "front": ["A", "B", "C"],
    "dominated": ["D"],
    "lowestCarbon": "A",
    "cheapest": "A",
    "note": "前沿上有 3 个方案：A、B、C。被支配：D 被 A、B 支配，不应推荐。碳强度最低的是 A（0.0651 kgCO₂e/(m·a)），同时年均造价最低。"
  },
  "declarations": {
    "boundary": "材料：摇篮到大门 A1–A3；运输：车辆运行（含上游）；机械：台班能耗。施工阶段只计这三项。",
    "excluded": "不计入：人员工作与生活、施工机械生产与折旧、使用期行车排放、旧料再生处理（依据 T/CHTS 10219-2025 3.3.2）。",
    "allocation": "分配方法：RAP 采用 Cut-off（上游负担归上一生命周期）；其余因子不涉及多产品分配。换 50/50 会使 RAP 相关结果升高。"
  },
  "runId": "run_mxo2wewq_53a67c"
}
```

帕累托口径：三个目标（`intensity` 碳强度、`annualCost` 年均造价、`life` 寿命）**全部最小化**；
A 支配 B 当且仅当 A 三项都不差且至少一项更优。被支配的方案 `dominators` 列出所有支配它的方案。

### 3.20 `POST /api/calc/one`

```bash
curl -s -X POST http://127.0.0.1:8787/api/calc/one -H "Content-Type: application/json" -d '{"schemeKey":"A"}'
```

返回单个 `SchemeResult`（含 `detail`）。`schemeKey` 也可写成 `key`。

### 3.21 `POST /api/calc/pareto`

```json
{
  "pareto": [ { "key": "A", "dominated": false, "dominators": [] }, { "key": "D", "dominated": true, "dominators": ["A", "B"] } ],
  "front": ["A", "B", "C"],
  "dominated": ["D"],
  "note": "前沿上有 3 个方案：A、B、C。被支配：D 被 A、B 支配，不应推荐。碳强度最低的是 A（0.0651 kgCO₂e/(m·a)），同时年均造价最低。"
}
```

不写运行记录，除非 body 里传 `persist: true`。

### 3.22 `POST /api/calc/montecarlo`

| 字段 | 默认 | 取值 | 说明 |
|---|---|---|---|
| `n` | 1000 | 100 – 100000 | 抽样次数 |
| `bins` | 40 | 5 – 200 | 直方图分箱数（`bins` 是数字，不是数组） |
| `seed` | 随机 | 整数 | 同 seed 必得同结果；传给页面可复现 |
| `samples` | `false` | bool | 是否回传排序后的全部样本（体积大） |
| `stream` | `sequential` | `sequential` / `per-scheme` | `sequential` 与页面一致（一条随机流按方案顺序取数）；`per-scheme` 每方案独立流，使单方案结果不受同时算哪些方案影响 |
| `schemeKeys` | 全部 | string[] | 只算部分方案 |

真实响应（`n=1000, seed=42`，节选）：

```json
{
  "seed": 42,
  "iterations": 1000,
  "schemes": [
    { "key": "A", "name": "不开槽灌缝", "p5": 0.0531555, "p50": 0.0655254, "p95": 0.0826208, "mean": 0.0665454, "sd": 0.0090350, "relWidth": 0.4497 },
    { "key": "B", "name": "开槽灌缝",   "p5": 0.0752510, "p50": 0.0943920, "p95": 0.1194110 },
    { "key": "C", "name": "局部挖补",   "p5": 1.0387050, "p50": 1.2602500, "p95": 1.5617690 },
    { "key": "D", "name": "冷补（应急）","p5": 0.2054460, "p50": 0.2626560, "p95": 0.3381840 }
  ],
  "histograms": [
    { "key": "A", "counts": [985, 15, 0, "…共 bins 个…"], "normalized": [1, 0.015, 0, "…"] }
  ],
  "bins": 40,
  "range": { "min": 0.0448226, "max": 1.8288995, "step": 0.0446019 },
  "pairwise": [
    { "a": "A", "b": "B", "medianDiffPct": 44.05, "overlap": true, "verdict": "inconclusive", "text": "A 与 B 中位差 +44.1%，但区间重叠，尚不能判定谁更低碳" }
  ]
}
```

**重要口径**：
- `range` 是全部方案共用的一个横轴范围（与页面 `drawDist` 一致），每个方案的 `normalized` 按各自最大频次归一
- `pairwise` 共 n(n−1)/2 对；`overlap=true` 时 `verdict` 为 `inconclusive`，只能报中位数差，不能下「谁更低碳」的结论
- 抽样分布：因子按 `unc` 取三角分布（下界 −unc，上界 +unc×1.3），用量 ±20%，运距 0.6–1.5 倍，寿命 ±25%

### 3.23 `POST /api/calc/sensitivity`

| 字段 | 必填 | 说明 |
|---|---|---|
| `schemeKey` | 是 | 方案编号（`A`–`D`） |
| `param` | 是 | `qty` / `cost` / `life` / `km` |
| `values` | 否 | 直接给档位数组（≤ 50 个） |
| `from` `to` `steps` | 否 | 等差档位；不传时取基点 50%–150% 共 11 档 |

响应示例（`schemeKey=A, param=life`）：

```json
{
  "schemeKey": "A",
  "param": "life",
  "base": { "value": 2.5, "total": 0.1627904, "intensity": 0.06511616, "annualCost": 3.2 },
  "rows": [
    { "value": 1.25, "total": 0.1627904, "intensity": 0.1302323, "annualCost": 6.4 },
    { "value": 1.5,  "total": 0.1627904, "intensity": 0.1085269, "annualCost": 5.3333333 }
  ],
  "elasticity": -1
}
```

`elasticity` 用首尾两点取**对数弹性**：`ln(intensity₂/intensity₁) ÷ ln(param₂/param₁)`，
对幂函数精确等于指数。所以：寿命 → 强度 = **−1**（严格反比），造价 → 强度 = **0**（造价不进分子）。
用量 → 强度不是精确的 +1：它只影响材料项，运输与机械是固定项，所以 A 方案约 **0.69**（略低于材料占比 0.727）。
（普通差分 (Δy/y)÷(Δx/x) 会因端点跨度把寿命弹性算成 −1.333，故改用对数。）

### 3.24 `POST /api/calc/metric-compare`

真实响应（节选）：

```json
{
  "results": [ "…4 个 SchemeResult…" ],
  "byTotal": ["A", "B", "D", "C"],
  "byIntensity": ["A", "B", "D", "C"],
  "rankChanges": [
    { "key": "A", "totalRank": 1, "intensityRank": 1, "moved": 0 }
  ],
  "conclusions": [
    "两种口径排序完全相同：换指标不改变名次；但极差倍数会变，因为寿命进了分母（见下条）。",
    "极差倍数：总量口径 45.72 倍，强度口径 19.05 倍。差值来自寿命进入分母。"
  ]
}
```

### 3.25 `GET /api/calc/overview`

首屏一次拿齐，避免前端连发三个请求。查询参数：`?n=`（抽样次数）、`?seed=`。

```json
{
  "view": { "at": "…", "results": [], "pareto": [], "summary": {}, "declarations": {} },
  "monteCarlo": { "seed": 42, "iterations": 200, "schemes": [], "histograms": [], "bins": 40, "range": {}, "pairwise": [] },
  "interpretations": { "lowestIntensity": 0.06511616, "lowestAnnualCost": 3.2, "frontCount": 3 }
}
```

不写运行记录。

### 3.26 `GET /api/calc/export.csv`

可选 `?schemeKeys=A,B`。表头与页面导出一致：

```
方案,材料kg,运输kg,机械kg,合计kg,造价元,寿命年,碳强度kgCO2e/(m·a),年均造价元/(m·a),帕累托
```

UTF-8 BOM + 每行 `csvCell` 转义，中文 Excel 直接打开不乱码。

---

### 3.27 `GET /api/runs`

`?limit=` 1–200，默认 20。

```json
{
  "total": 2,
  "items": [
    {
      "id": "run_mxo2wewq_53a67c",
      "at": "2026-12-15T02:24:46.970Z",
      "schemeKeys": ["A", "B", "C", "D"],
      "factorVersion": "rev0@1047e6743a0e",
      "digest": "98aa9aee1b696705",
      "rows": [
        { "key": "A", "intensity": 0.06511616, "dominated": false },
        { "key": "D", "intensity": 0.2572718, "dominated": true }
      ]
    }
  ]
}
```

### 3.28 `GET /api/runs/:id`

完整记录：`id`、`at`、`input`（方案原件、`factorVersion`、`schemeKeys`）、`output.rows`、`digest`。不存在 404。

`digest` = `sha256(方案 JSON + 因子指纹)` 前 16 位。因子或方案改动后 digest 必变，用于回答「上次评审看的是哪一版数字」。

---

## 4. 计算口径

```
材料 = Σ(用量 × 材料因子)                     单位统一到 kg 与 t 后相乘
运输 = Σ(重量 t × 运距 km × 运输因子)
机械 = Σ(油耗 L × 柴油因子) + Σ(台班 × 台班因子)   两条路径互斥，不可对同一机械重复计
合计 = 材料 + 运输 + 机械
碳强度 = 合计 ÷ 寿命延长年数                   kgCO₂e/(m·a)
年均造价 = 单次造价 ÷ 寿命延长年数            元/(m·a)
```

柴油换算：`2.6424 kgCO₂e/L`（密度 0.84 kg/L × 3.1451 kgCO₂e/kg）。
完整公式与出处见 `GET /api/meta` 的 `formulas`、`components`、`sources`。

---

## 5. 复现验证对应关系

`scripts/verify.mjs` 的 14 项检查与接口对应：

| 检查 | 接口 |
|---|---|
| 1 外壳 + 种子数据 | `GET /api/health` |
| 2 页面可打开 | `GET /` |
| 3 源码不可下载 | `GET /server/app.ts` |
| 4–6 点值 / 帕累托 / 强度定义 | `POST /api/calc/run` |
| 7–8 区间与重叠判定 | `POST /api/calc/montecarlo` |
| 9 敏感性 | `POST /api/calc/sensitivity` |
| 10 CSV | `GET /api/calc/export.csv` |
| 11 错误码 | `POST /api/schemes` / `GET /api/nope` / `DELETE /api/factors/MAT-SEAL-001` |
| 12 元数据 | `GET /api/meta` |
| 13 运行留痕 | `GET /api/runs` |
| 14 同种子可复现 | `POST /api/calc/montecarlo` 两次 |
