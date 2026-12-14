#!/usr/bin/env bash
# setup.sh - 安装依赖并自检环境(macOS / Linux / Git Bash)
# 用法: ./setup.sh          安装 + 自检 + 需要时拉起浏览器
#       ./setup.sh --check  只看状态,不动手
set -u

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$DIR"

if ! command -v node >/dev/null 2>&1; then
  echo "[x] 找不到 node。请先安装 Node.js 18+ (https://nodejs.org)"
  exit 1
fi
echo "[1/3] Node: $(node -v)"

echo "[2/3] npm 依赖 ..."
if [ ! -d node_modules ]; then
  npm install --no-audit --no-fund || { echo "[x] npm install 失败"; exit 1; }
else
  echo "      node_modules 已存在,跳过"
fi

echo "[3/3] 浏览器与调试端口 ..."
if [ "${1:-}" = "--check" ]; then
  node lib/selfsetup.js --check-only
else
  node lib/selfsetup.js
fi
