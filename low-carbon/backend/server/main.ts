/**
 * 启动入口。
 * ------------------------------------------------------------
 *   node server/main.ts
 *   LC_PORT=8787 LC_DATA_DIR=./server/data node server/main.ts
 *
 * 启动后：
 *   页面   http://127.0.0.1:8787/
 *   探活   http://127.0.0.1:8787/api/health
 *   说明   http://127.0.0.1:8787/api/meta
 */

import { createApp } from "./app.ts";

const app = createApp();

app.server.listen(app.config.port, app.config.host, () => {
  const base = `http://${app.config.host}:${app.config.port}`;
  const stats = app.store.stats();
  console.log("");
  console.log("  路面养护低碳决策工作台 · 后端");
  console.log("  ─────────────────────────────────────────────");
  console.log(`  服务    ${base}`);
  console.log(`  页面    ${base}/`);
  console.log(`  探活    ${base}/api/health`);
  console.log(`  说明    ${base}/api/meta`);
  console.log(`  数据    ${app.config.dataDir}`);
  console.log(`  规模    因子 ${stats.factors} 条 · 方案 ${stats.schemes} 个 · 运行记录 ${stats.runs} 条`);
  console.log(`  模式    ${app.config.readonly ? "只读" : "可写"}${app.config.accessLog ? " · 访问日志开" : ""}`);
  console.log("  ─────────────────────────────────────────────");
  console.log("  Ctrl+C 停止");
  console.log("");
});

let closing = false;
async function shutdown(signal: string): Promise<void> {
  if (closing) return;
  closing = true;
  console.log(`\n收到 ${signal}，正在关闭……`);
  // 兜底：5 秒内没关干净就强退，避免卡住 CI
  const timer = setTimeout(() => process.exit(1), 5000);
  timer.unref();
  try {
    await app.close();
    console.log("已关闭。");
    process.exit(0);
  } catch (e) {
    console.error("关闭时出错", e);
    process.exit(1);
  }
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
