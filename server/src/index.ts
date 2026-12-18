import 'dotenv/config'
import { createApp } from './app.js'

const port = Number(process.env.PORT || 3001)

// 兜底：Express 4 不会自动捕获 async 路由里抛出的异常，一旦漏网就会变成
// unhandledRejection，Node 默认直接把整个后端进程退出——一个异常请求就能让全站 502。
// 这里只记录并继续服务（输入校验仍在各路由里做，这是最后一道保险）。
process.on("unhandledRejection", (reason) => {
  console.error("[unhandledRejection]", reason instanceof Error ? reason.stack || reason.message : reason)
})
process.on("uncaughtException", (error) => {
  console.error("[uncaughtException]", error.stack || error.message)
})

createApp().listen(port, () => {
  console.log(`Road AI Maintenance Server listening on http://localhost:${port}`)
})
