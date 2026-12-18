/**
 * 把真人录音的识别结果按服务端的粤语归一化规则转成普通话。
 *
 * 为什么要用服务端的函数、而不是另写一份：用户看到的输入框文字和检索用的是
 * 同一条链路，评测若自己实现一份转换，测的就不是产品实际行为。
 *
 * 用法：npx tsx scripts/asr-normalize-real.ts [in.json] [out.json]
 */
import fs from "fs"
import path from "path"
import { cantoneseToMandarin, fixAsrErrors } from "../src/kb/lexicon.js"

const inPath = process.argv[2] ?? "../asr/.eval_cache/real_raw.json"
const outPath = process.argv[3] ?? "../asr/.eval_cache/real_norm.json"

type Row = { file: string; text?: string; lang?: string; [k: string]: unknown }

const rows = JSON.parse(fs.readFileSync(path.resolve(inPath), "utf-8")) as Row[]
const out = rows.map((r) => ({
  ...r,
  fixed: r.text ? fixAsrErrors(r.text) : "",
  zh: r.text ? cantoneseToMandarin(fixAsrErrors(r.text)) : "",
}))

fs.writeFileSync(path.resolve(outPath), JSON.stringify(out, null, 1), "utf-8")
const changed = out.filter((r) => r.text && r.zh !== r.text).length
console.log(`${out.length} 条已处理，${changed} 条粤语被转成普通话 → ${outPath}`)
