# low-carbon · 路面养护低碳决策专项

本目录是「路智巡养」项目中**低碳决策**模块的专项成果，与仓库根目录的原型前端相互独立，不改动原型代码。

## 目录内容

| 路径 | 说明 |
| --- | --- |
| [`backend/`](backend/) | 可独立运行的低碳决策后端 + 工作台网页（零第三方依赖，Node ≥ 22.6） |
| [`backend/路面养护低碳决策工作台.html`](backend/路面养护低碳决策工作台.html) | 单文件工作台网页，也可直接双击离线打开 |
| [`backend/README.md`](backend/README.md) | 使用说明：三步上手、验证脚本、黄金数字、环境变量、FAQ、边界 |
| [`backend/server/API.md`](backend/server/API.md) | 28 个接口逐字段说明与真实请求/响应示例 |
| [`backend/server/README.md`](backend/server/README.md) | 后端技术说明：目录约定、四层架构、错误码、数据持久化、测试 |
| [`docs/2026-12-18_最终代码与原始项目对比报告（低碳决策）.md`](docs/2026-12-18_最终代码与原始项目对比报告（低碳决策）.md) | 与原始项目的逐项对比报告 |

## 30 秒上手

```bash
cd backend
node -v                            # 需 >= v22.6.0
node scripts/verify.mjs            # 14 项复现验证，应全部 PASS
node --test server/test/*.test.ts  # 43 项测试，应 43 pass / 0 fail
node server/main.ts                # http://127.0.0.1:8787/
```

Windows 可直接双击 `backend/start.bat`；验证可双击 `backend/verify.bat`。

## 与原型的边界

- 原型 `src/views/decision/DecisionView.vue` 里的决策计算是写死在页面里的演示估算（3 个常量因子 + 6 个经验系数，无工艺清单、无寿命归一、无不确定性）。
- 本目录是对该能力的工程化重建：18 条带来源/版本/不确定度的排放因子、4 个带材料/油耗/台班/运输清单的工艺方案、逐行可追溯的三本账核算、碳强度归一、帕累托筛选、蒙特卡洛区间、区间重叠判据、敏感性分析、28 个接口与 CSV 导出。
- 两者数字口径不同（原型是「某任务 128.6 ㎡ 的周期总量」，本模块是「每延米」与「每延米每年」），**不能直接相减或放进同一张表**。
- 本模块只覆盖横向裂缝一种病害的四种工艺，不用于碳交易、碳认证、工程结算；完整边界见 [`backend/README.md`](backend/README.md) 第八节与 `/api/meta`。
