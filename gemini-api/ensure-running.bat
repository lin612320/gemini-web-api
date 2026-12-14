@echo off
REM 确保本机 gemini-web API(8317)在线,不在线则拉起看门狗
REM 可在切换到 gemini-web / gemini-guest 模型前运行
setlocal
set HERE=%~dp0
curl -s --max-time 3 http://127.0.0.1:8317/health >nul 2>&1
if %errorlevel%==0 (
  echo [OK] gemini-web API 在线 : 8317
) else (
  echo [START] gemini-web API 未响应,正在拉起看门狗...
  wscript /b "%HERE%watchdog-hidden.vbs"
  timeout /t 5 /nobreak >nul
  curl -s --max-time 5 http://127.0.0.1:8317/health >nul 2>&1 && echo [OK] 已恢复 : 8317 || echo [WARN] 尚未就绪,请稍候几秒后重试或查看 data\watchdog.log
)
endlocal
