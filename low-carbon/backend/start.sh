#!/usr/bin/env bash
# 启动后端的脚本（macOS / Linux / Git Bash）
# 用法：bash start.sh   或   ./start.sh
set -e
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "[ERROR] 没有找到 Node.js。请先安装 Node.js 22 LTS 或更高版本：https://nodejs.org/"
  exit 1
fi

node scripts/check-env.mjs
exec node server/main.ts
