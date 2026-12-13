@echo off
chcp 65001 >nul
REM ============================================
REM  Gemini Web API 一键启动
REM  1) 启动带调试端口的 Chrome（已在运行则跳过）
REM  2) 启动 OpenAI 兼容 API 服务
REM ============================================

set "CHROME=C:\Users\86180\AppData\Local\Google\Chrome\Application\chrome.exe"
set "PROFILE=C:\gemini-chrome-profile"
set "NODE=C:\Users\86180\.workbuddy\binaries\node\versions\22.23.4-6\node.exe"
set "APPDIR=%~dp0"

echo [1/3] 检查 Chrome 调试端口 9222 ...
curl -s --max-time 2 http://127.0.0.1:9222/json/version >nul 2>&1
if %errorlevel%==0 (
    echo     Chrome 已在调试模式运行，跳过启动。
) else (
    echo     启动带调试端口的 Chrome ...
    start "" "%CHROME%" --remote-debugging-port=9222 --user-data-dir="%PROFILE%" --no-first-run --no-default-browser-check "https://gemini.google.com/app"
    timeout /t 6 /nobreak >nul
)

echo [2/3] 检查 API 服务 8317 ...
curl -s --max-time 3 http://127.0.0.1:8317/health >nul 2>&1
if %errorlevel%==0 (
    echo     服务已在运行，无需重启。
) else (
    echo     启动 API 服务 ...
    cd /d "%APPDIR%"
    start "GeminiWebAPI" /min "%NODE%" server.js
    timeout /t 4 /nobreak >nul
)

echo [3/3] 状态确认
curl -s --max-time 5 http://127.0.0.1:8317/health
echo.
echo.
echo 完成。额度面板: http://127.0.0.1:8317/
echo 关闭此窗口不影响服务运行。
pause
