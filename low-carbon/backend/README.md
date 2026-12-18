# 路面养护低碳决策工作台 · 后端

这是 `路面养护低碳决策工作台.html` 这套网页的**完整后端**：把网页里算的东西（18 条排放因子、4 个养护方案、碳强度、帕累托筛选、蒙特卡洛区间）搬到服务端，用接口提供，任意程序都能调。

**零第三方依赖**：不需要 `npm install`，只用 Node.js 自带模块，拷到任何一台装了 Node 的电脑上就能跑。

---

## 一、别人电脑上怎么跑（三步）

### 第一步：装 Node.js

到 <https://nodejs.org/> 下载 **Node.js 22 LTS**（或更高版本）安装。装完重开终端，确认：

```bash
node -v      # 必须 >= v22.6.0
```

> 为什么要求 22.6：后端直接用 `.ts` 源文件运行，依赖 Node 内置的类型剥离能力。
> 版本不对时 `start.bat` 会直接提示，不会给一堆看不懂的报错。

### 第二步：启动

- **Windows**：双击 `start.bat`
- **macOS / Linux / Git Bash**：`bash start.sh`
- **或者命令行**（任何系统，在项目根目录）：

```bash
node server/main.ts
```

看到这段就成功了：

```
  路面养护低碳决策工作台 · 后端
  ─────────────────────────────────────────────
  服务    http://127.0.0.1:8787
  页面    http://127.0.0.1:8787/
  探活    http://127.0.0.1:8787/api/health
  说明    http://127.0.0.1:8787/api/meta
  数据    ...\server\data
  规模    因子 18 条 · 方案 4 个 · 运行记录 0 条
  模式    可写 · 访问日志开
  ─────────────────────────────────────────────
  Ctrl+C 停止
```

### 第三步：打开

浏览器访问 <http://127.0.0.1:8787/>，看到的就是那份工作台页面；接口在 `/api/*`。

### 改端口 / 改数据目录 / 只读演示

| 环境变量 | 默认 | 说明 |
|---|---|---|
| `LC_PORT` | `8787` | 端口 |
| `LC_HOST` | `127.0.0.1` | 监听地址，局域网访问设 `0.0.0.0` |
| `LC_DATA_DIR` | `server/data` | 数据目录（因子、方案、运行记录 4 个 JSON） |
| `LC_STATIC_DIR` | `.` | 静态根目录，默认项目根，`/` 直接给网页 |
| `LC_READONLY` | `0` | `1` 时所有写接口返回 403，只读演示用 |
| `LC_CORS` | `*` | 允许跨域来源 |
| `LC_MAX_BODY` | `1048576` | 请求体上限（字节） |
| `LC_MAX_RUNS` | `200` | 运行记录保留条数 |
| `LC_ACCESS_LOG` | `1` | `0` 关闭访问日志 |

```bash
# Windows cmd
set LC_PORT=8791 && node server/main.ts
# Windows PowerShell
$env:LC_PORT=8791; node server/main.ts
# macOS / Linux / Git Bash
LC_PORT=8791 node server/main.ts
```

---

## 二、怎么证明「复现对了」

不用相信文档里的数字，跑验证就行。

### 一键复现验证（14 项）

- Windows：双击 `verify.bat`
- 其他：`node scripts/verify.mjs` 或 `bash verify.sh`

脚本会：随机找空闲端口起一个真服务（数据目录用系统临时目录，不碰项目文件）→ 打 14 项接口断言 → 关进程清临时目录 → 退出码 0/1。

```
  验证结果：通过 14 项，失败 0 项
  全部通过：后端算出的数字与工作台页面一致，可在本机复现。
```

### 完整测试（43 项）

```bash
node --test server/test/*.test.ts
```

- `parity.test.ts`（3 项）：把网页里的脚本抠出来，与后端同进程对照，四方案点值**逐位相等**（`===`，不是近似）、同种子下 **500 次抽样序列逐位相等**
- `api.test.ts`（40 项）：进程内起真服务，覆盖 28 个接口的成功路径与 400/403/404/405/409/413/422 错误路径

> 注意：`node --test` 传目录在 TS 模式下会报 MODULE_NOT_FOUND，要用通配符 `server/test/*.test.ts`。

### 黄金数字（对照表）

| 方案 | 合计 kgCO₂e/m | 碳强度 kgCO₂e/(m·a) | 年均造价 元/(m·a) | 帕累托 |
|---|---|---|---|---|
| A 不开槽灌缝 | 0.162790 | 0.065116 | 3.20 | 前沿 |
| B 开槽灌缝 | 0.372625 | 0.093156 | 4.50 | 前沿 |
| C 局部挖补 | 7.442308 | 1.240385 | 20.00 | 前沿 |
| D 冷补（应急） | 0.514544 | 0.257272 | 12.50 | **被 A、B 支配** |

蒙特卡洛（`seed=42`、1000 次、三角分布）：

| 方案 | P5 | P50 | P95 |
|---|---|---|---|
| A | 0.053156 | 0.065525 | 0.082621 |
| B | 0.075251 | 0.094392 | 0.119411 |
| C | 1.038705 | 1.260250 | 1.561769 |
| D | 0.205446 | 0.262656 | 0.338184 |

**只有 A 与 B 的区间重叠**（A 上界 0.0826 > B 下界 0.0753）→ 按严格判据只能说「A 中位数更低」，不能说「A 比 B 低碳」。A 与 D 不重叠 → 「冷补更差」可以说满，差 3.95 倍。

---

## 三、目录结构

```
├── start.bat / start.sh        启动（含环境检查）
├── verify.bat / verify.sh      一键复现验证
├── package.json                npm 脚本（start / test / verify / package）
├── 路面养护低碳决策工作台.html   网页原件，与桌面那份逐字节相同
├── server/
│   ├── README.md               后端技术说明（目录、约定、配置、测试）
│   ├── API.md                  接口文档：28 个接口逐个带真实请求/响应
│   ├── main.ts                 启动入口
│   ├── app.ts                  装配：中间件、统一外壳、静态托管、错误兜底
│   ├── config.ts               环境变量配置
│   ├── store.ts                JSON 原子落盘、因子指纹、记录裁剪
│   ├── core/                   纯计算：types / seed / random / engine
│   ├── http/                   协议层：router / validate / errors / respond / body / static
│   ├── service/                业务层：catalog / calc / meta
│   ├── routes/                 接口层：factors / schemes / calc / meta / runs
│   └── test/                   parity.test.ts（3）+ api.test.ts（40）
└── scripts/
    ├── check-env.mjs           Node 版本检查
    ├── verify.mjs              复现验证
    └── make-package.mjs        重新打交付包到 dist/
```

---

## 四、接口怎么看、怎么调

完整接口文档：**[`server/API.md`](server/API.md)**（28 个接口、字段表、真实请求与响应、错误码）。
后端设计说明：**[`server/README.md`](server/README.md)**。

一分钟上手：

```bash
# 探活
curl -s http://127.0.0.1:8787/api/health

# 四方案比选
curl -s -X POST http://127.0.0.1:8787/api/calc/run -H "Content-Type: application/json" -d "{}"

# 蒙特卡洛（同 seed 可复现）
curl -s -X POST http://127.0.0.1:8787/api/calc/montecarlo \
  -H "Content-Type: application/json" -d '{"n":1000,"seed":42}'

# 导结果 CSV
curl -s http://127.0.0.1:8787/api/calc/export.csv -o 结果.csv
```

> Windows PowerShell 里 `curl` 是 `Invoke-WebRequest` 的别名，请写 `curl.exe`。

接口能力一览：因子库增删改查/导入导出/引用检查、方案库增删改查、比选、帕累托、蒙特卡洛、单参数敏感性、总量/强度口径对比、首屏聚合、CSV 导出、运行留痕。全部返回统一外壳 `{ ok, data, meta }`。

---

## 五、数据与恢复

- 运行后自动创建 `server/data/`：`factors.json`、`schemes.json`、`runs.json`、`state.json`
- 写入是「临时文件 + rename」原子替换，进程中途被杀不会留半截文件
- **恢复出厂**：删掉整个 `server/data/` 目录，重启即回到 18 条种子因子 + 4 个方案
- 也可以用接口恢复：`POST /api/factors/reset`、`POST /api/schemes/reset`
- 运行记录默认保留 200 条（`LC_MAX_RUNS` 可改）

---

## 六、常见问题

**Q：双击 `start.bat` 一闪而过？**
A：说明 Node 没装或没加进 PATH。按第一步装 Node 22，重开窗口。也可以在 cmd 里 `cd` 到本目录后跑 `node scripts/check-env.mjs` 看提示。

**Q：报 `Unknown file extension ".ts"`？**
A：Node 版本低于 22.6。升级到 Node 22 LTS 或更高。

**Q：端口被占用（EADDRINUSE）？**
A：换端口：`set LC_PORT=8791`（cmd）或 `LC_PORT=8791 node server/main.ts`。

**Q：中文乱码？**
A：`start.bat` 已设 `chcp 65001`；若是自己写的 bat，在开头加上这一句。CSV 导出带 UTF-8 BOM，Excel 直接打开正常。

**Q：打开 `http://127.0.0.1:8787/` 是 404？**
A：页面文件必须与 `start.bat` 同级。若你把网页挪走了，设 `LC_STATIC_DIR` 指向它所在目录。

**Q：想放到局域网给别人访问？**
A：`set LC_HOST=0.0.0.0`，然后用 `http://你的IP:8787/`。**后端没有登录鉴权**，只建议在内网或演示时这样用，长期对外请自己加反向代理和账号。

**Q：数据会丢吗？**
A：在 `server/data/` 的 JSON 里，不会被接口调用以外的操作改动。备份拷走这个目录即可。

---

## 七、打包发给别人

```bash
node scripts/make-package.mjs
```

会生成 `dist/路智巡养低碳决策-后端-v1.0.0/`（只含运行、验证、阅读所需文件）与 `MANIFEST.sha256.txt` 校验清单，并打印压缩命令。把整个文件夹或 zip 发给对方，对方按本文件第一节三步即可。

---

## 八、边界与不做的事（请原样保留）

- **只覆盖横向裂缝一种病害的四种工艺**，坑槽、车辙、网裂未实现，不要说成「通用养护决策」
- **灌缝胶因子是代理值**（用 SBS 改性沥青 295.91 kgCO₂e/t 保守近似），公开资源没有热灌缝密封胶的 LCA，报告里必须声明替代关系
- **不用于碳交易、碳认证、工程结算**；`GET /api/meta` 的 `disclaimer` 已写明，接口不提供配额或核证字段
- **不内置用户与鉴权**；默认只监听 `127.0.0.1`
- **模型形式不确定性大于参数不确定性**：蒙特卡洛只解决参数那一半，漏算运输方式、机械折旧的误差加抽样次数解决不了，只能靠声明边界
- 网页本身在浏览器里就地计算；后端是它的独立复算与接口化，两者数字逐位一致（有测试守着）。要让网页改成调用后端接口，属于前端改造，不在本包范围内
