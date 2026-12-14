@echo off
chcp 65001 >nul
REM ============================================
REM  Gemini Web API 一键安装 / 自检
REM  1) 检查 Node
REM  2) 安装 npm 依赖(playwright-core)
REM  3) 检查 Chrome 与 CDP 端口,缺的自动拉起
REM  用法: setup.bat            安装 + 自检 + 需要时拉起浏览器
REM        setup.bat --check    只看状态,不动手
REM ============================================

set "APPDIR=%~dp0"

where node >nul 2>&1
if errorlevel 1 (
    echo [x] 找不到 node。请先安装 Node.js 18+ ^(https://nodejs.org^)，然后重开这个窗口。
    pause
    exit /b 1
)

echo [1/3] Node 版本:
node -v

echo.
echo [2/3] npm 依赖 ...
cd /d "%APPDIR%"
if not exist node_modules (
    call npm install --no-audit --no-fund
    if errorlevel 1 (
        echo [x] npm install 失败。检查网络或换用国内镜像 ^(npm config set registry https://registry.npmmirror.com^)。
        pause
        exit /b 1
    )
) else (
    echo      node_modules 已存在,跳过。
)

echo.
echo [3/3] 浏览器与调试端口 ...
if "%~1"=="--check" (
    node lib\selfsetup.js --check-only
) else (
    node lib\selfsetup.js
)
set "RC=%errorlevel%"

echo.
if "%RC%"=="0" (
    echo 环境就绪。下一步:双击 start-all.bat 启动服务。
    echo 首次使用请在弹出的 Chrome 窗口里登录 Google 账号,登录态会保存在 data\chrome-profile-* 里。
) else (
    echo 有项目未就绪,看上面的报错。常见原因:没装 Chrome、调试端口被安全软件拦、需要手工登录。
)
pause
