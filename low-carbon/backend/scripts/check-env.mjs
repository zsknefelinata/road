/**
 * 环境自检：在启动服务之前跑，判断这台电脑能不能跑起来。
 * ------------------------------------------------------------
 * 只需要检查一件事：Node.js 版本 >= 22.6.0。
 * 原因是后端用 .ts 源文件直接运行，依赖 Node 内置的类型剥离能力，
 * 22.6 之前的版本会报 "Unknown file extension .ts"。
 *
 * 用法：node scripts/check-env.mjs
 * 退出码：0 可以跑；1 不满足（并把解决步骤打出来）
 */

const MIN = [22, 6, 0];

function parse(v) {
  return v.replace(/^v/, "").split(".").map((x) => parseInt(x, 10) || 0);
}

function lessThan(a, b) {
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) < b[i]) return true;
    if ((a[i] ?? 0) > b[i]) return false;
  }
  return false;
}

const cur = parse(process.version);
const tag = lessThan(cur, MIN) ? "✗" : "✓";

console.log("");
console.log("  环境自检");
console.log("  ─────────────────────────────────────────────");
console.log(`  ${tag} Node.js ${process.version}   （需要 >= v${MIN.join(".")}）`);
console.log(`  ${tag} 平台 ${process.platform} / ${process.arch}`);
console.log(`  ${tag} 工作目录 ${process.cwd()}`);

if (lessThan(cur, MIN)) {
  console.log("");
  console.log("  [不满足] 当前 Node.js 版本过低，无法直接运行 TypeScript 源文件。");
  console.log("  解决：到 https://nodejs.org/ 下载安装 Node.js 22 LTS（或更高），");
  console.log("        装完后重开一个终端，再执行 node -v 确认版本 >= v22.6.0。");
  console.log("");
  process.exit(1);
}

console.log("");
console.log("  自检通过，可以启动服务。");
console.log("");
