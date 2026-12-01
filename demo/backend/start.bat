@echo off
chcp 65001 >nul
REM 英太文脉知识地图平台 Demo 启动脚本
REM 默认 PostgreSQL 主库模式（km_demo schema）；如需离线本地文件模式，传 json 参数。
REM 用法：start.bat         -> PG 模式
REM       start.bat json    -> 本地 JSON 模式（QA / 离线降级）

set STORE_DRIVER=json
if /I "%~1"=="json" set STORE_DRIVER=json
if "%~1"=="" set STORE_DRIVER=pg

echo [km-demo] STORE_DRIVER=%STORE_DRIVER%
"D:\Program Files\nodejs\node.exe" "%~dp0server.js"
pause
