/**
 * 打包：把「别人电脑上复现所需的最小文件集」拷进 dist/ 并生成校验清单。
 * ------------------------------------------------------------
 * 只拷运行/验证/阅读需要的文件，不拷学习资料、报告、旧草稿。
 * 打包完成后可按脚本末尾提示压缩成 zip 发给别人。
 *
 * 用法：node scripts/make-package.mjs
 */

import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const NAME = `路智巡养低碳决策-后端-v${pkg.version}`;
const DIST = join(ROOT, "dist");
const OUT = join(DIST, NAME);

/** 需要进包的文件（相对项目根） */
const INCLUDE = [
  "README.md",
  "package.json",
  "start.bat",
  "verify.bat",
  "start.sh",
  "verify.sh",
  "路面养护低碳决策工作台.html",
  "server",
  "scripts",
];

function walk(dir) {
  const list = [];
  for (const name of readdirSync(dir)) {
    const abs = join(dir, name);
    if (statSync(abs).isDirectory()) list.push(...walk(abs));
    else list.push(abs);
  }
  return list;
}

function sha256(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

if (existsSync(OUT)) rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

let count = 0;
for (const rel of INCLUDE) {
  const src = join(ROOT, rel);
  if (!existsSync(src)) {
    console.error(`[打包] 缺少文件：${rel}`);
    process.exit(1);
  }
  const dst = join(OUT, rel);
  mkdirSync(dirname(dst), { recursive: true });
  cpSync(src, dst, {
    recursive: true,
    filter: (p) => !p.includes(`${join("server", "data")}`) && !p.endsWith(".tmp"),
  });
}

const files = walk(OUT)
  .map((abs) => relative(OUT, abs).replace(/\\/g, "/"))
  .sort();

const lines = files.map((rel) => `${sha256(join(OUT, rel))}  ${rel}`);
writeFileSync(join(OUT, "MANIFEST.sha256.txt"), lines.join("\n") + "\n", "utf8");
count = files.length;

const totalBytes = walk(OUT).reduce((s, f) => s + statSync(f).size, 0);

console.log("");
console.log("  打包完成");
console.log("  ─────────────────────────────────────────────");
console.log(`  目录    ${OUT}`);
console.log(`  文件    ${count} 个（不含清单自身）`);
console.log(`  大小    ${(totalBytes / 1024).toFixed(1)} KB`);
console.log("  清单    MANIFEST.sha256.txt");
console.log("");
console.log("  压缩成 zip（在项目根执行）：");
console.log(`    powershell -NoProfile -Command "Compress-Archive -Path 'dist/${NAME}' -DestinationPath 'dist/${NAME}.zip' -Force"`);
console.log("");
