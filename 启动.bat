@echo off
chcp 65001 >nul
cd /d "%~dp0"

where npm >nul 2>nul
if errorlevel 1 (
  echo [提示] 当前电脑未检测到 Node.js 环境，请先安装 Node.js LTS 后再双击启动。
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo 首次启动正在安装依赖，请稍候...
  call npm install
  if errorlevel 1 (
    echo [错误] 依赖安装失败，请检查网络连接后重试。
    pause
    exit /b 1
  )
)

if not exist "node_modules\electron\dist\electron.exe" (
  echo 正在补齐桌面运行组件，请稍候...
  call npx install-electron
  if errorlevel 1 (
    echo [错误] 桌面运行组件下载失败，请检查网络连接后重试。
    pause
    exit /b 1
  )
)

echo 正在打开「炼丹炉」桌面端...
call npm run dev
if errorlevel 1 (
  echo.
  echo [错误] 「炼丹炉」未能正常启动，请查看上方提示信息。
  pause
  exit /b 1
)
