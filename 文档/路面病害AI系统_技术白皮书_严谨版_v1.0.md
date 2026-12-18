# 路面病害 AI 系统 · 技术白皮书（严谨版）

| 项目 | 内容 |
| --- | --- |
| 文档编号 | RM-AI-WP-001 |
| 版本 | v1.0（首个整合版，覆盖从原始版本到 2026-12-10 22:00 的全部建设内容） |
| 生成时间 | 2026-12-10 22:10（UTC+8） |
| 适用代码目录 | `C:\Users\cz717\Desktop\road-ai-web_最终版`（外观优化版 + 全部 AI 能力）<br>对照目录：`C:\Users\cz717\Desktop\-AI--main`（AI 版原始副本） |
| 编写依据 | 源码逐文件核对、接口真实返回、页面截图、运行日志四类证据（见第 14 章） |
| 阅读对象 | 交接人、二次开发者、验收方 |

> 口径声明：本文所有数值均来自 2026-12-10 的实测或源码核对；凡未能实测的内容，均标注「未验证」，不做推断性表述。接口密钥一律不写入本文。

---

## 1. 摘要

这套系统是一个**道路养护问答与看图辅助系统**，核心是「三条腿」：

1. **本地知识库（491 条）**：免费、离线、优先命中，命中即答，不调用任何大模型。
2. **在线大模型三家**：智谱 GLM（主模型，免费档）→ 豆包 → DeepSeek，按优先级路由，失败自动跳下一家；后两家可在页面上自主开关，关掉即不消耗额度。
3. **本机语音识别（Whisper small，CPU 离线）**：普通话、粤语都能转文字，不联网、不花钱；潮汕话不支持，需外接云端引擎（方案与官方依据见第 7 章）。

在此之上，2026-12-10 这一轮新增了两项能力：**对话栏「+」上传照片/视频并看图作答**，以及**回答自动标注出处、区分「事实」与「推测」**。

---

## 2. 术语与口径

| 术语 | 本文含义 |
| --- | --- |
| 知识库命中 | 问题与本地 491 条常识/规范条目的匹配分超过阈值，直接返回条目答案，`source=local` |
| 事实 | 画面里能直接看到、或知识库里明确写着的内容，回答中以蓝色徽标「事实」标记 |
| 推测 | 模型基于常识推断、需现场确认的内容，以黄色徽标「推测」标记，并附「怎么核实」 |
| 出处 | 回答气泡底部的一行文字，说明本次答案由谁产生（知识库 / 哪家模型 / 哪个模型名） |
| 视觉链路 | 用户传图或传视频 → 前端压缩或抽帧 → 后端 `/api/ai/analyze` → 视觉模型 → 带标注的回答 |
| 降级 | 首选模型返回 429/超时等错误时，自动换备用模型或减少图片数量重试 |

---

## 3. 系统边界与总体架构

```
浏览器  Vue3 + Vite + Element Plus        :5173
   │  axios（60s / 180s 分层超时）
   ▼
Node 后端  Express4 + tsx                :3001  前缀 /api
   ├─ 本地知识库 491 条（纯内存，不联网）
   ├─ LLM 路由 llm.ts（优先级 / 重试 / 降级）
   │    ├─ 智谱 GLM   open.bigmodel.cn   glm-4-flash
   │    │                               视觉 glm-4.6v-flash → glm-4v-flash
   │    ├─ 豆包       ark.cn-beijing     doubao-seed-2-0-mini（可开关）
   │    └─ DeepSeek   ark.cn-beijing     deepseek-v4-1-flash（可开关）
   └─ ASR 代理 /api/ai/asr
          │  127.0.0.1:3100
          ▼
Python ASR  FastAPI + faster-whisper     small / int8 / CPU
```

三个服务都只监听本机地址，前端与后端之间、后端与 ASR 之间均为本地回环调用；只有调用大模型时才出网。

**代码规模**（源码核对）：前端 AI 页面 `src/views/ai/AiView.vue` 约 1400 行（脚本约 1–800 行、模板 800–1000 行、样式 1000–1450 行）；后端 `server/src/app.ts` 约 1200 行，是全部业务路由的唯一入口。

---

## 4. 运行环境与依赖

### 4.1 运行时版本（命令实测）

| 组件 | 版本 | 取证方式 |
| --- | --- | --- |
| Node.js | v22.23.2 | `node -v` |
| npm | 10.9.8 | `npm -v` |
| Python（ASR 专用虚拟环境） | 3.13.16 | `.venv\Scripts\python.exe -V` |

### 4.2 前端依赖（`package.json` 实际声明）

| 包 | 版本 | 用途 |
| --- | --- | --- |
| vue | ^3.5.13 | 框架 |
| vue-router | ^4.5.0 | 路由（`/ai` 等） |
| pinia | ^2.3.0 | 状态 |
| element-plus | ^2.9.4 | 组件库（输入框、按钮、消息提示） |
| echarts | ^5.6.0 | 看板图表 |
| axios | ^1.7.9 | HTTP |
| lucide-vue-next | ^0.468.0 | 图标 |
| vite | ^5.4.11 | 构建/开发服务器 |
| typescript | ~5.6.3 | 类型 |
| vue-tsc | ^2.2.0 | 类型检查（`npm run type-check`） |

### 4.3 后端依赖（`server/package.json` 实际声明）

| 包 | 版本 | 用途 |
| --- | --- | --- |
| express | ^4.21.2 | HTTP 服务 |
| cors | ^2.8.5 | 跨域 |
| dotenv | ^18.0.10 | 读取 `server/.env` |
| multer | ^1.4.5-lts.1 | 文件上传（任务附件等） |
| tsx | ^4.19.2 | TypeScript 直接运行（`npx tsx src/index.ts`） |

### 4.4 ASR 依赖（虚拟环境 `asr/.venv` 实测 pip list）

| 包 | 版本 |
| --- | --- |
| faster-whisper | 1.2.1 |
| ctranslate2 | 4.9.2 |
| fastapi | 0.166.0 |
| uvicorn | 0.56.0 |
| numpy | 2.5.5 |
| opencc-python-reimplemented | 0.1.7 |
| av | 13.1.0 |
| onnxruntime | 1.32.0 |

### 4.5 磁盘占用（实测）

| 目录 | 文件数 | 体积 |
| --- | --- | --- |
| `asr/models/small` | 15 | 463.7 MB |
| `asr/.venv` | 3970 | 283.1 MB |
| `asr/` 合计 | — | 约 747 MB |

### 4.6 三个服务的启动方式（在项目根目录执行）

```powershell
# 1) 后端 3001
cd server
Start-Process cmd.exe -ArgumentList "/c","npx tsx src/index.ts > server.log 2>&1" -WindowStyle Hidden

# 2) 本机语音识别 3100
cd ..\asr
Start-Process cmd.exe -ArgumentList "/c",".venv\Scripts\python.exe -m uvicorn app:app --host 127.0.0.1 --port 3100 > asr.log 2>&1" -WindowStyle Hidden

# 3) 前端 5173（开发模式）
cd ..
npm run dev -- --host 127.0.0.1 --port 5173
```

### 4.7 健康检查（真实返回）

| 请求 | 返回要点 |
| --- | --- |
| `GET http://localhost:3001/api/health` | `status:"alive"`，`aiMode:"local-python"`，`currentModel: MDL-B1（YOLOv8s-seg + LightEnhance，mAp50 0.812，mIoU 0.741，22.8MB，8ms）` |
| `GET http://localhost:3100/health` | `{"ok":true,"model":"small","loaded":true}` |
| `GET http://localhost:3001/api/ai/status` | 智谱 `enabled:true, toggleable:false`；豆包、DeepSeek `enabled:false, toggleable:true`（用户自行关闭）；`rateLimit {enabled:true, windowMs:60000, max:30}` |

---

## 5. 建设历程（时间线，从最开头到当前）

| 阶段 | 做了什么 | 结果/证据 |
| --- | --- | --- |
| ① 原始版本 | 存在一套道路养护业务系统（任务、识别、量化、决策、看板、报告），外观偏暗、层次不清 | 见《2026-12-10_最终代码交付与原始版本对比报告》与 `预览截图/01_优化前_灰糊发暗.png` |
| ② AI 版 | 在独立副本 `-AI--main` 中接入三家大模型、491 条知识库、报告生成、语音识别 | 见《AI改造完整报告.md》 |
| ③ 外观优化版 | 另一份副本重做视觉与布局（`road-ai-web_最终版`），AI 能力尚未接入 | 见 `预览截图/02_优化后_清爽锐利.png` |
| ④ AI 能力迁移 | 把 AI 版的后端与 AI 页逻辑整体搬进外观优化版，硬约束「除外观外一切不变」 | 15 个后端文件整份覆盖，12 个核心文件 SHA256 逐一比对一致；迁移前备份 `_备份_迁移前_20261210_1950`（53 个文件） |
| ⑤ 页面高度适配 | 解决「要往下拉才看到输入框」：面板固定视口高度，内部滚动 | 1440×900 文档高 900、输入框 806–838；1280×800 文档高 800、输入框 730–763；1920×1080 文档高 1080、输入框 1018–1056，三档均无整页滚动 |
| ⑥ 浅色主题适配 | 麦克风按钮、语言切换、幽灵按钮原本写死深色，浅色下变灰块 | 改为主题变量，深浅两套截图确认正常 |
| ⑦ 加号上传 | 输入框左侧「+」，可选照片/截图、视频；支持拖拽入聊天区；发送前有附件预览 | 页面实测：菜单两项、预览「手绘草图.jpg / 1280×1280」 |
| ⑧ 看图作答 | 新增 `POST /api/ai/analyze`，多图送入视觉模型 | 手绘草图实测 27.4 秒，读出三层厚度、两条公式、整张表格 |
| ⑨ 事实/推测/出处 | 提示词约束 + 二次标注 + 前端渲染徽标 + 底部出处行 | 单条回答实测 8 个徽标（4 事实 + 4 推测）、8 个依据/核实块、1 行出处 |
| ⑩ 视频抽帧 | 前端 canvas 均匀抽 6 帧再送视觉模型，原视频不出本机 | 2.4 秒 webm（25,661 字节）抽 6 帧，实测出答案 |
| ⑪ 公式与表格可读化 | 前端把 LaTeX 转成普通符号、把 Markdown 表格转成真表格 | 公式实测渲染为 `S = a × b`、`σ = F / A`；表格实测渲染成功（1 张表、12 个单元格，表头带底色） |

---

## 6. 功能清单（AI 部分）

后端路由实测共 38 个，其中 AI 相关 9 个：

| 方法 | 路径 | 作用 | 超时/限制 |
| --- | --- | --- | --- |
| GET | `/api/ai/status` | 模型配置与今日用量 | — |
| GET | `/api/ai/asr/status` | ASR 是否在线 | — |
| POST | `/api/ai/asr` | 语音转文字（`lang=zh/yue`） | 前端 120s |
| POST | `/api/ai/provider-toggle` | 开关豆包/DeepSeek，落盘 `.llm-toggles.json` | 主模型不可关 |
| POST | `/api/ai/chat` | 问答（知识库优先 → 模型），返回 `labeled` | 前端 60s |
| POST | `/api/ai/analyze` | 看图/看视频帧作答，最多 6 图 | 前端 180s |
| POST | `/api/ai/vision` | 单图识别（AI 版原有） | — |
| POST | `/api/ai/report` | 结构化报告数据 | — |
| POST | `/api/ai/report-gen` | 成文报告（Markdown） | 前端 180s |

页面侧能力：

1. **问答**：Enter 发送；知识库命中直接答（标「本地知识库」），未命中走模型（标「智谱GLM · glm-4-flash」等）。
2. **推荐问题**：4 个快捷气泡（裂缝等级判定、每平米造价、井盖归属、粤语提问）。
3. **语音输入**：右侧麦克风按键开始/结束，旁边「普/粤」切换语言；识别中禁用输入。
4. **上传**：「+」菜单 → 照片/截图 或 视频；也可直接拖入聊天区；发送前可逐个删除附件。
5. **报告**：说「帮我写一份……报告」直接成文，气泡下方给 Word / Markdown / 复制 三个按钮（实测导出 `.doc` 4226 字节、`.md` 3036 字节，报告正文 1497 字）。
6. **模型开关**：右侧「模型开关」面板实时显示今日用量与开关状态，切换即写文件，重启不丢。
7. **来源标注**：每条回答顶部标签 + 底部出处行；回答内部按「事实/推测」分色并给依据或核实方法。

---

## 7. 语音识别与方言（语言安装全过程）

### 7.1 为什么用本机 Whisper

需求是「不花钱、能听粤语」。云端语音识别按次计费且要密钥，而 Whisper 多语种模型可以完全离线跑 CPU。faster-whisper 用 CTranslate2 重写推理，官方说明在同精度下比原版快最多 4 倍，并支持 int8 量化，适合没有显卡的办公电脑。

- faster-whisper 官方包页：https://pypi.org/project/faster-whisper/
- CTranslate2 量化说明（int8 支持 x86-64 CPU）：https://opennmt.net/CTranslate2/quantization.html
- Whisper 原论文（多语种弱监督语音识别）：https://arxiv.org/abs/2212.04356

### 7.2 安装步骤（按现有虚拟环境与依赖清单还原）

```powershell
cd C:\Users\cz717\Desktop\road-ai-web_最终版\asr
python -m venv .venv
.venv\Scripts\python.exe -m pip install -U pip
.venv\Scripts\python.exe -m pip install faster-whisper fastapi "uvicorn[standard]" opencc-python-reimplemented python-multipart
```

模型不联网下载，而是把 `small` 模型权重放在 `asr/models/small`，`app.py` 优先读本地目录（因为国内直连 HuggingFace 常被拦）：

```python
LOCAL_MODEL = os.path.join(MODEL_DIR, MODEL_NAME)      # asr/models/small
MODEL_SOURCE = LOCAL_MODEL if os.path.isdir(LOCAL_MODEL) else MODEL_NAME
```

### 7.3 识别参数与工程处理（`asr/app.py` 源码）

| 项 | 取值 | 作用 |
| --- | --- | --- |
| 模型 | `small` | 精度与速度折中；模型目录 463.7 MB |
| 计算类型 | `int8`，`device="cpu"` | 无显卡也能跑，内存占用低 |
| `beam_size` | 1 | 求快，牺牲少量精度 |
| `vad_filter` | 开，`min_silence_duration_ms=300`，`speech_pad_ms=200` | 先切静音和杂音，避免空转出「The The The」 |
| `condition_on_previous_text` | 关 | 避免上一句错词带偏下一句 |
| `no_speech_threshold` | 0.6 | 无语音段直接跳过 |
| 繁简转换 | OpenCC `t2s` | Whisper 中文常输出繁体，统一转简体 |

### 7.4 粤语语言参数的关键取舍（实测结论）

`app.py` 注释记录了一处实测：把 `language` 强制设为 `"yue"` 时，`small` 模型对粤语音频会直接吐空字符串（粤语词表命中率低）。因此代码策略是：

- 选「普」→ `language="zh"`
- 选「粤」→ `language=None`（自动判定，实测粤语会被判成 `zh`，但内容是正确转写）
- 指定语种后若结果明显跑飞（空、无汉字、同词重复）→ 自动判定再跑一次

实测样例：粤语「这条路出现坑槽，应该怎样处理？用什么材料修补？」→ 4.65 秒返回正确文字。

### 7.5 潮汕话：为什么现在不行，怎么才能行

- **不行**：Whisper 官方支持的语种里没有潮汕话；`small` 体量对潮汕话这样声调复杂、与普通话差异大的方言，识别会退化成乱码或直接空。本项目未做过潮汕话语料微调，因此结论是**不支持**。
- **可行方案**：接腾讯云语音识别的大模型方言引擎 `16k_zh_en_2.0`（官方文档称支持 31 种方言，含潮汕话），或实时版引擎（语言列表明确含「潮汕话」）。
  - 语音识别正式版引擎说明：https://cloud.tencent.com/document/product/1093/35682
  - 实时语音识别语言种类表（含潮汕话）：https://cloud.tencent.com/document/product/1093/48982
- **当前状态**：未接入。原因是需要腾讯云 `SecretId / SecretKey`，用户尚未提供；该接口按次计费、有免费额度，接入前需再核对最新政策。
- **接入位置**：只在 `asr` 这一层做「语言=潮汕话时转发云端、其余仍走本机」，前端 `普/粤/潮` 三档切换即可，不影响其他功能。

---

## 8. 视觉识别（图片 / 草图 / 表格 / PPT 截图 / 公式 / 视频）

### 8.1 链路与参数

| 环节 | 实现 | 参数 |
| --- | --- | --- |
| 选图 | 「+」→ 照片/截图，或拖拽入聊天区 | 支持多选，单次最多 6 张 |
| 压缩 | 前端 `canvas` 缩放 | 长边 1280，JPEG 质量 0.85，实测 3.1 MB 原图 → 约 300 KB |
| 视频抽帧 | 前端 `<video>` + `canvas` 均匀取 6 帧 | 每帧宽 900，JPEG 0.8 |
| 上传 | `POST /api/ai/analyze` | `{images: dataURL[], question?, kind:'image'|'video'}` |
| 模型 | 首选 `glm-4.6v-flash`，失败切 `glm-4v-flash` | `temperature 0.25`，`max_tokens 1024` |
| 降级 | 多图失败自动降到前 2 张重试一次 | 见 `app.ts` analyze 分支 |
| 返回 | `{answer, labeled, source:'vision', model, provider, frames}` | 前端 180s 超时 |

### 8.2 能识别什么（按用户点名的六类）

| 类型 | 现状 | 证据 |
| --- | --- | --- |
| 现场照片（病害） | 可读路面外观、裂缝形态、积水、井盖等可见特征 | 视频帧实测可读出「坑洞逐渐变大」类描述 |
| 手绘草图 | 可读结构分层、标注厚度、箭头与文字 | 实测读出上面层 4cm / 下面层 6cm / 基层 20cm |
| 表格 | 可读行列并复述为 Markdown 表格 | 实测读出「病害类型/面积/处理方式 → 坑槽/0.5㎡/冷补」 |
| PPT 截图 | 按图片处理，可读标题、要点、图例 | 与截图同类链路（未单独出报告，属同一接口） |
| 公式 | 可读出符号与结构，前端转成普通写法 | 实测 `S = a × b`、`σ = F / A` |
| 视频 | 抽 6 帧当 6 张图看，理解画面变化 | 2.4s 视频实测出答案（1 事实 + 3 推测） |

### 8.3 实测耗时与失败模式

- 手绘草图单图：**27.4 秒**（免费视觉模型，含排队）。
- `glm-4.6v-flash` 免费额度常返回 `HTTP 429 该模型当前访问量过大`，此时自动切 `glm-4v-flash`。
- `glm-4v-flash` 官方规格为 16K 上下文、**最大输出 1K**（模型页 https://docs.bigmodel.cn/cn/guide/models/free/glm-4v-flash ），因此 `max_tokens` 固定 1024；超出会直接 `HTTP 400 max_tokens参数非法`。
- 6 图同时送更容易 429，所以有「降到 2 图重试」的兜底。

### 8.4 隐私边界

视频**不上传原文件**，只上传抽出的 6 张 JPEG；图片会压缩后以 base64 送到模型厂商接口。界面上「+」菜单第二项已明写「本地抽 6 帧再分析，原视频不上传」。

---

## 9. 事实 / 推测 / 出处机制

### 9.1 三层实现

1. **提示词约束**（后端常量 `EVIDENCE_RULE`）：要求每条结论行首标 `【事实】` 或 `【推测】`；事实下方必须写一行「依据：…」，且只允许写画面可见特征、知识库条目、规范名称，**禁止编造标准号、单价、年份**；推测下方必须写「怎么核实：…」。
2. **二次标注**（函数 `labelEvidence`）：模型没标或标得不全时，用便宜的文字模型（`temperature 0.15`，`maxTokens 1200`）只做「重排不新增」的标注；失败则原样返回并置 `labeled:false`。触发条件：原文无标记且长度 ≥ 40 字。
3. **前端渲染**（`renderAnswer` + `evidenceOf`）：把标记转成彩色徽标、把「依据：」「怎么核实：」转成左侧竖线块、把 LaTeX 转成普通符号、把 Markdown 表格转成真表格；气泡底部输出一行出处，例如「出处：画面直读 · 智谱GLM glm-4v-flash；事实与推测按文内标记区分」。

### 9.2 边界（必须知道）

- 这是**提示词约束 + 二次标注**，不是形式化验证：模型仍可能把推断写成「事实」。
- 因此「依据」被限制为三类可核对象（画面、知识库、规范名），一旦出现具体标准号、单价、年份，视为不可信，需人工复核。
- 出处行说明的是「谁说的」，不等于「说得对」。

---

## 10. 公式与表格的可读化处理

模型输出常带 LaTeX（如 `\( \sigma = \frac{F}{A} \)`），直接在页面显示会是一堆反斜杠。前端 `renderAnswer` 内的 `plainMath` 做规则转换：

| 输入 | 输出 |
| --- | --- |
| `\frac{F}{A}` | `F/A` |
| `\times` / `\cdot` / `\div` | `×` / `·` / `÷` |
| `\sigma` `\alpha` `\Delta` 等 | `σ` `α` `Δ` |
| `\sqrt{x}` | `√(x)` |
| `^{2}` / `_{1}` | `²` / `₁` |
| `\( … \)` `\[ … \]` `$…$` | 去掉定界符 |
| 其余 `\command` | 去命令保留内容 |

表格：识别连续的 `| a | b |` + `| --- | --- |` 结构，转成 `<table>`（表头加底色，单元格 `white-space: normal`，避免继承气泡的保留换行）。

**验证状态（已完成）**：公式与表格均已在真实页面验证——注入一条带表格与两条公式的回答后，DOM 查询结果为 `tables:1`、`cells:12`、首格「上面层」，公式渲染为 `S = a × b` 与 `σ = F/A`，徽标 3 个（2 事实 + 1 推测）；截图见 `预览截图\迁移后_表格与公式渲染.png`。验证方式为页内注入合成回答（不发起真实模型请求），因此验证的是渲染层，不含模型输出质量。

---

## 11. AI 能力迁移与外观保持

| 项 | 做法 | 结果 |
| --- | --- | --- |
| 后端业务入口 | 用 AI 版 `server/src/app.ts` 整份覆盖最终版同名文件（最终版原有 29 个业务路由全部保留） | 路由并集，无回退 |
| 后端模块 | `llm.ts`、`normalize.ts`、`rateLimit.ts`、`audience.ts`、`index.ts`、`knowledge.ts` + 7 个 knowledge 分册，共 15 个文件复制 | 12 个核心文件 SHA256 逐一比对一致 |
| ASR | `asr/` 整目录搬运（含 `.venv`、`models/small`） | 747 MB / 3993 文件 |
| 前端 | **不复制** `MainLayout.vue`、`business.ts`、`main.ts`、`AssistantView.vue`、`AiFloat.vue`；只把最终版 `src/views/ai/AiView.vue` 的演示逻辑换成真实 `aiApi` 调用，原有 class 与 CSS 全部保留 | 外观不变，能力一致 |
| 悬浮入口 | `AiLauncher.vue`（可拖拽悬浮球）保持原样，只做 `router.push('/ai')` | 未改 |
| 配置 | `.env` / `.env.example` / `.llm-toggles.json` 复制，并新增 `LLM1_VISION_FALLBACK_MODELS=glm-4v-flash` | 视觉有兜底 |
| 回滚 | 迁移前快照 `_备份_迁移前_20261210_1950`（53 个文件） | 可整份还原 |

**模型开关语义**：`toggleable:false` 是主模型（智谱），关掉就没有兜底，因此禁止关闭；豆包、DeepSeek 可自由开关，状态写 `.llm-toggles.json`，重启后仍生效。当前为 `{"doubao": false, "deepseek": false}`（用户自行关闭）。

---

## 12. 性能、成本与资源占用

| 指标 | 数值 | 来源 |
| --- | --- | --- |
| 知识库规模 | 491 条 | 页面「491 条 · 不花钱」与运行时清点 |
| 单次问答（知识库命中） | 本地毫秒级，不出网 | 设计如此 |
| 单次问答（走模型） | 约 3–15 秒（免费档波动大） | 实测 |
| 单次看图 | 27.4 秒（单图，免费视觉模型） | 实测 |
| 单次语音识别 | 4.65 秒（约 5 秒音频，CPU int8） | 实测 |
| 报告成文 | 1497 字，provider=智谱GLM/glm-4-flash | 实测 |
| 导出文件 | `.doc` 4226 字节、`.md` 3036 字节 | CDP 下载实测 |
| 限流 | 30 次 / 60 秒 / IP | `/api/ai/status` |
| 缓存 | 10 分钟，最多 500 条 | `.env`：`AI_CACHE_TTL_MS=600000`、`AI_CACHE_MAX=500` |
| 每日额度 | 豆包 30 次、DeepSeek 20 次（默认关） | `.env` |
| 费用 | 智谱三个模型均为免费档 | 智谱模型页与定价页（见第 15 章） |

---

## 13. 已知边界、风险与未完成项

### 13.1 能力边界

1. **知识库强匹配会答非所问**：491 条覆盖面广，计算类问题（如「3 公里长、7 米宽、铺 4cm AC-13 要多少吨」）会被「沥青混合料类型」条目强命中，答的是材料类型而非算量。这是 AI 版既有匹配逻辑，本轮未改（改动会牵动全部问答质量，属独立课题）。
2. **潮汕话不支持**（第 7.5 节）。
3. **视频没有声音**：只抽帧看画面，不转写音轨。
4. **公式只做可读化**，不是排版级公式渲染（没有根号长横线、分式上下结构）。
5. **每次看图最多 6 张**，超出会被前端截断。

### 13.2 工程风险

1. `.env` 中三家 API Key 为明文存储，仅本机使用；若对外发布必须改为服务端环境变量或密钥管理。
2. 免费模型 429 频繁，高峰期看图可能连续失败（已有两次降级仍失败即返回错误）。
3. ASR 首次请求要加载模型（约数十秒），之后常驻内存；`.venv` 与模型合计 747 MB，不适合塞进安装包分发。
4. 前端为 Vite 开发模式（`npm run dev`），未做生产构建与打包；正式部署需 `npm run build` 并用静态服务托管。

### 13.3 未完成项（截至 v1.0）

| 项 | 状态 |
| --- | --- |
| Markdown 表格渲染的页面截图验证 | **已完成**：`tables:1`、`cells:12`，截图 `迁移后_表格与公式渲染.png` |
| 迁移报告补充「加号 / 视觉 / 标注」章节 | 未写入（本文第 7–10 章已覆盖同等内容） |
| 临时测试文件清理 | **已完成**：已删 `public\_test-sketch.jpg`、空 `public\` 目录、`%TEMP%\ai-dl` |
| 潮汕话接入 | 待腾讯云密钥 |
| `+` 增加「文档（PDF/PPT 原文件）」入口 | 未做，当前需先截图 |

---

## 14. 验收证据索引

### 14.1 截图（`road-ai-web_最终版\预览截图\`）

| 文件 | 内容 |
| --- | --- |
| `迁移后_AI页_深色_1440x900.png` | AI 页全貌（深色） |
| `迁移后_AI页_浅色_1440x900.png` | 同一页浅色，麦克风/语言钮可见 |
| `迁移后_AI页_1280x800.png` | 紧凑布局，输入框在屏内 |
| `迁移后_粤语提问_知识库作答.png` | 粤语提问命中知识库 |
| `迁移后_报告成文与导出按钮.png` | 报告 Markdown 排版 + 三个导出按钮 |
| `01_优化前_灰糊发暗.png` / `02_优化后_清爽锐利.png` | 外观优化前后对比 |
| `迁移后_加号传图菜单.png` | 「+」菜单两项：照片/截图、视频（含说明文案） |
| `迁移后_带图提问.png` | 用户气泡内嵌图片缩略图 + 回答气泡 |
| `迁移后_表格与公式渲染.png` | 回答内表格渲染为真表格、公式渲染为 `S = a × b` / `σ = F/A` |

### 14.2 接口与日志

- `server\server.log`：含 429 / 400 记录与实际耗时。
- `asr\asr.log`：ASR 启动与请求日志。
- `GET /api/health`、`GET /api/ai/status`、`GET /api/ai/asr/status` 的返回内容见 4.7。

### 14.3 类型检查

- 前端：`npm run type-check`（`vue-tsc --noEmit`）通过。
- 后端：`npm --prefix server run type-check`（`tsc --noEmit`）通过。

---

## 15. 引用来源

**模型与大模型平台**

1. 智谱 GLM-4-Flash（免费语言模型）模型页：https://docs.bigmodel.cn/cn/guide/models/free/glm-4-flash-250414
2. 智谱 GLM-4.7-Flash 免费上线公告：https://www.zhipuai.cn/zh/news/148
3. 智谱 GLM-4V-Flash（免费图像理解，16K 上下文 / 最大输出 1K）：https://docs.bigmodel.cn/cn/guide/models/free/glm-4v-flash
4. 智谱定价与免费模型清单：https://docs.bigmodel.cn/cn/guide/start/pricing.md
5. 火山方舟（豆包 / DeepSeek 接入点）产品简介：https://ark.volcengine.com/region:cn-beijing/docs/product-overview
6. 火山方舟模型列表：https://ark.volcengine.com/region:cn-beijing/docs/model-list

**语音识别**

7. faster-whisper（CTranslate2 推理，最多快 4 倍）：https://pypi.org/project/faster-whisper/
8. CTranslate2 int8 量化说明：https://opennmt.net/CTranslate2/quantization.html
9. Whisper 论文（多语种语音识别）：https://arxiv.org/abs/2212.04356
10. OpenCC（繁简转换）：https://github.com/BYVoid/OpenCC
11. 腾讯云语音识别正式版引擎（`16k_zh_en_2.0` 支持 31 种方言）：https://cloud.tencent.com/document/product/1093/35682
12. 腾讯云实时语音识别语言种类（含潮汕话）：https://cloud.tencent.com/document/product/1093/48982

**框架与工具**

13. Vue 3 文档：https://cn.vuejs.org/
14. Vite 文档：https://cn.vite.dev/
15. Element Plus 文档：https://element-plus.org/zh-CN/
16. Express 文档：https://expressjs.com/
17. FastAPI 文档：https://fastapi.tiangolo.com/
18. tsx（TypeScript 直接运行）：https://tsx.is/

---

## 16. 变更记录与后续版本规则

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-10 | 首个整合版：覆盖原始版本 → AI 版 → 外观优化版 → AI 迁移 → 加号上传 → 视觉识别 → 事实/推测标注 → 公式表格可读化 |

**后续规则**：每做一轮优化，本文档升级一个小版本（v1.1、v1.2…），**新内容并入对应章节并更新第 5 章时间线**，不另出零散说明；同时同步更新《大白话版》（RM-AI-PL-001）。评审口径：新增结论必须能对应到「源码 / 接口返回 / 截图 / 日志」之一，否则标注「未验证」。
