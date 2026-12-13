@echo off
chcp 65001 >nul
REM ============================================
REM  启动「匿名游客」通道的 Chrome（端口 9223）
REM  用一份全新、从不登录的 profile 访问 Gemini，
REM  请求记在匿名身份上，和你的 Google 账号完全隔离。
REM  只需运行一次，之后保持这个窗口的 Chrome 开着即可。
REM ============================================

set "CHROME=C:\Users\86180\AppData\Local\Google\Chrome\Application\chrome.exe"
set "PROFILE=C:\gemini-guest-profile"

if not exist "%CHROME%" (
    echo 找不到 Chrome: %CHROME%
    echo 请把脚本里的 CHROME 改成你本机的实际路径。
    pause
    exit /b 1
)

curl -s --max-time 2 http://127.0.0.1:9223/json/version >nul 2>&1
if %errorlevel%==0 (
    echo 游客 Chrome 已在 9223 运行，无需重复启动。
    pause
    exit /b 0
)

echo 启动游客 Chrome（profile: %PROFILE%）...
echo 注意：这个窗口里 ***不要登录任何 Google 账号***，否则就失去意义了。
start "" "%CHROME%" --remote-debugging-port=9223 --user-data-dir="%PROFILE%" --no-first-run --no-default-browser-check --disable-features=Translate "https://gemini.google.com/app"

timeout /t 8 /nobreak >nul
echo.
echo 校验端口 9223：
curl -s --max-time 3 http://127.0.0.1:9223/json/version
echo.
echo.
echo 完成。回到主程序用模型名 gemini-guest 即可走这条通道。
echo 关闭此窗口不影响 Chrome 运行。
pause
