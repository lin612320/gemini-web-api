@echo off
REM 仅启动 API 服务（供计划任务调用，无交互）
set "NODE=C:\Users\86180\.workbuddy\binaries\node\versions\22.23.4-6\node.exe"
cd /d "C:\Users\86180\WorkBuddy\2026-12-13-20-29-51\gemini-api"
"%NODE%" server.js >> server.out.log 2>> server.err.log
