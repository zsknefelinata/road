#!/usr/bin/env bash
# 启动后端(3001) + 前端(5173)，macOS / Linux / Git Bash 通用。
# 依赖：Node.js >= 18；真实模型推理另需根目录 .venv 安装 ultralytics。
set -e
cd "$(dirname "$0")"

if [ ! -d node_modules ]; then
  echo "[0/2] 安装前端依赖..."
  npm install
fi
if [ ! -d server/node_modules ]; then
  echo "[0/2] 安装后端依赖..."
  npm --prefix server install
fi

echo "[1/2] 启动后端 http://localhost:3001 ..."
(cd server && npx tsx src/index.ts) &
BACK_PID=$!

cleanup() { kill "$BACK_PID" 2>/dev/null || true; }
trap cleanup EXIT INT TERM

echo "[2/2] 启动前端 http://localhost:5173 ..."
echo "    启动完成后浏览器打开 http://localhost:5173/"
npm run dev -- --host 127.0.0.1
