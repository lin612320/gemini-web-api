@echo off
chcp 65001 >nul
REM ============================================
REM  重启 Gemini Web API(让改过的代码生效)
REM  会先结束监听 8317 的 node 进程,再拉起新的。
REM  注意:如果你的编辑器/助手正通过 8317 跑模型,重启期间那一轮会断,重试即可。
REM ============================================
cd /d "%~dp0"

echo 3 秒后重启 API 服务,期间正在进行的单轮请求会中断 ...
timeout /t 3 /nobreak >nul

node watchdog.js --restart
if errorlevel 1 (
    echo [x] 重启失败,看 data\server.out.log
    pause
    exit /b 1
)

echo.
echo 新进程已就绪:
curl -s --max-time 8 http://127.0.0.1:8317/health
echo.
pause
