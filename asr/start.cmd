@echo off
REM 启动本地语音识别服务（端口 3100）
REM
REM 为什么要有这个脚本：项目里有两个 venv。
REM   .venv-sv  装了 torch/funasr（SenseVoice 主引擎），识别质量明显更好
REM   .venv     只有 faster-whisper（兜底引擎），体积小
REM app.py 会自动检测哪个引擎可用，所以只要选对解释器就行。
REM 这里优先用 .venv-sv，不存在才退回 .venv。

setlocal
cd /d "%~dp0"

set VENV=.venv-sv
if not exist "%VENV%\Scripts\python.exe" (
  set VENV=.venv
)
if not exist "%VENV%\Scripts\python.exe" (
  echo [错误] 找不到虚拟环境。请先执行：
  echo     python -m venv .venv
  echo     .venv\Scripts\python.exe -m pip install -r requirements.txt
  exit /b 1
)

echo [ASR] 使用解释器：%VENV%\Scripts\python.exe
"%VENV%\Scripts\python.exe" -m uvicorn app:app --host 127.0.0.1 --port 3100
endlocal
