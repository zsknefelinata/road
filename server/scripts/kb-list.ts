import { KB_CARDS } from "../src/kb/index.js"

// 从 kb/index.ts 取去重后的真实索引，不再自己拼卡片文件列表——
// 此前这里硬编码了 5 个文件，粤语卡与平台卡都没列出来，列出来的清单是残缺的。
for (const c of KB_CARDS) {
  console.log(`${c.id}\t${c.domain}\t${c.title}`)
}
