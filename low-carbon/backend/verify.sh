#!/usr/bin/env bash
# 一键复现验证（macOS / Linux / Git Bash）
# 用法：bash verify.sh
set -e
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "[ERROR] 没有找到 Node.js。请先安装 Node.js 22 LTS 或更高版本：https://nodejs.org/"
  exit 1
fi

node scripts/check-env.mjs
node scripts/verify.mjs
