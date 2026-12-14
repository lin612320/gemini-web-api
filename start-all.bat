@echo off
chcp 65001 >nul
REM ============================================
REM  Gemini Web API 一键启动
REM  1) 自检并补齐依赖/浏览器/调试端口(缺什么补什么)
REM  2) 启动 OpenAI 兼容 API 服务
REM ============================================

set "APPDIR=%~dp0"
cd /d "%APPDIR%"

where node >nul 2>&1
if errorlevel 1 (
    echo [x] 找不到 node,请先安装 Node.js 18+ 并重开窗口。
    pause
    exit /b 1
)

echo [1/3] 环境自检 ...
if not exist node_modules (
    echo     node_modules 不存在,先装依赖 ...
    call npm install --no-audit --no-fund
)
node lib\selfsetup.js

echo.
echo [2/3] 检查 API 服务 8317 ...
curl -s --max-time 3 http://127.0.0.1:8317/health >nul 2>&1
if %errorlevel%==0 (
    echo     服务已在运行。
    echo     如果刚改过代码,请先结束旧的 node 进程再运行本脚本,否则跑的仍是旧代码。
) else (
    echo     启动 API 服务 ...
    start "GeminiWebAPI" /min node server.js
    timeout /t 4 /nobreak >nul
)

echo.
echo [3/3] 状态确认
curl -s --max-time 8 http://127.0.0.1:8317/health
echo.
echo.
echo 额度面板: http://127.0.0.1:8317/
echo 能力清单: http://127.0.0.1:8317/v1/capabilities
echo 关闭此窗口不影响服务运行。
echo.
echo 首次使用:在弹出的 Chrome 窗口里登录 Google 账号(只需一次,登录态会留下)。
pause
