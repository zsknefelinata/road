@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ============================================
echo  Road AI - 启动后端(3001) + 前端(5173)
echo ============================================
echo.

if not exist node_modules (
  echo [0/2] 首次运行：安装前端依赖 ...
  call npm install
)
if not exist server\node_modules (
  echo [0/2] 首次运行：安装后端依赖 ...
  call npm --prefix server install
)

echo [1/2] 启动后端 ...
start "road-ai-backend" cmd /k "cd /d %~dp0server && npx tsx src/index.ts"
echo [2/2] 启动前端 ...
start "road-ai-web" cmd /k "cd /d %~dp0 && npx vite --host 127.0.0.1"

echo.
echo 两个窗口正在打开，等 5~15 秒后浏览器访问：
echo     http://127.0.0.1:5173/
echo.
echo 说明：
echo   - 真实模型推理需要根目录 .venv 已装 ultralytics，未安装时会自动降级为模拟结果
echo   - 关闭两个新开的窗口即可停止服务
echo.
pause
