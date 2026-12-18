# 路面病害 AI 系统 · 启动器（由「启动系统.bat」调用）
$ErrorActionPreference = 'Continue'
$root = $PSScriptRoot
$log = Join-Path $root 'logs'
if (-not (Test-Path $log)) { New-Item -ItemType Directory -Path $log | Out-Null }

function Test-Port([int]$p) {
    $c = Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue
    return [bool]$c
}

Write-Host '==================================================' -ForegroundColor Cyan
Write-Host '  路面病害 AI 系统 · 一键启动' -ForegroundColor Cyan
Write-Host '  三个服务会自动起好，然后打开浏览器' -ForegroundColor Cyan
Write-Host '  本窗口可以最小化，关掉也不影响运行' -ForegroundColor Cyan
Write-Host '==================================================' -ForegroundColor Cyan
Write-Host ''

# 1) 依赖检查
if (-not (Test-Path (Join-Path $root 'node_modules\vite'))) {
    Write-Host '[1/5] 首次运行，安装前端依赖（几分钟，只装一次）...' -ForegroundColor Yellow
    Push-Location $root; & npm install --no-audit --no-fund; Pop-Location
} else { Write-Host '[1/5] 前端依赖已就绪' }

if (-not (Test-Path (Join-Path $root 'server\node_modules\tsx'))) {
    Write-Host '[2/5] 安装后端依赖...' -ForegroundColor Yellow
    Push-Location (Join-Path $root 'server'); & npm install --no-audit --no-fund; Pop-Location
} else { Write-Host '[2/5] 后端依赖已就绪' }

# 语音识别有两个虚拟环境：.venv-sv 装了 SenseVoice（主引擎，粤语准），
# .venv 只有 whisper（兜底引擎，粤语明显差）。优先用 .venv-sv，和 asr\start.cmd 保持一致。
$pySv = Join-Path $root 'asr\.venv-sv\Scripts\python.exe'
$pyWh = Join-Path $root 'asr\.venv\Scripts\python.exe'
$py = $null
if (Test-Path $pySv) {
    $py = $pySv
    Write-Host '[3/5] 本机听写环境已就绪（SenseVoice 主引擎）'
} elseif (Test-Path $pyWh) {
    $py = $pyWh
    Write-Host '[3/5] 警告：没找到 asr\.venv-sv，只能用降级引擎 whisper，粤语识别会变差' -ForegroundColor Yellow
} else {
    Write-Host '[3/5] 警告：没找到 asr\.venv-sv / asr\.venv，语音功能将不可用（其他功能正常）' -ForegroundColor Yellow
}

# 2) 后端 3001
Write-Host ''
if (Test-Port 3001) {
    Write-Host '[4/5] 后端已在运行（3001），跳过' -ForegroundColor DarkGray
} else {
    Write-Host '[4/5] 启动后端 3001 ...'
    Start-Process -FilePath 'npx.cmd' -ArgumentList 'tsx','src/index.ts' -WorkingDirectory (Join-Path $root 'server') `
        -RedirectStandardOutput (Join-Path $log 'server.log') -RedirectStandardError (Join-Path $log 'server.err.log') `
        -WindowStyle Hidden
}

# 3) 听写 3100
if (-not (Test-Path $py)) {
    Write-Host '      跳过听写（没有运行环境）' -ForegroundColor DarkGray
} elseif (Test-Port 3100) {
    Write-Host '      听写已在运行（3100），跳过' -ForegroundColor DarkGray
} else {
    Write-Host '      启动听写 3100 ...'
    Start-Process -FilePath $py -ArgumentList '-m','uvicorn','app:app','--host','127.0.0.1','--port','3100' `
        -WorkingDirectory (Join-Path $root 'asr') `
        -RedirectStandardOutput (Join-Path $log 'asr.log') -RedirectStandardError (Join-Path $log 'asr.err.log') `
        -WindowStyle Hidden
}

# 4) 前端 5173
if (Test-Port 5173) {
    Write-Host '[5/5] 前端已在运行（5173），跳过' -ForegroundColor DarkGray
} else {
    Write-Host '[5/5] 启动前端 5173 ...'
    Start-Process -FilePath 'npx.cmd' -ArgumentList 'vite','--host','127.0.0.1','--port','5173' -WorkingDirectory $root `
        -RedirectStandardOutput (Join-Path $log 'vite.log') -RedirectStandardError (Join-Path $log 'vite.err.log') `
        -WindowStyle Hidden
}

# 5) 等前端就绪
Write-Host ''
Write-Host '正在等待服务就绪（第一次启动听写模型要几十秒）...' -ForegroundColor Yellow
$ok = $false
for ($i = 0; $i -lt 90; $i++) {
    if (Test-Port 5173) { $ok = $true; break }
    Start-Sleep -Seconds 1
}

if (-not $ok) {
    Write-Host ''
    Write-Host '等了 90 秒前端还没起来，请看 logs\vite.err.log 里的报错。' -ForegroundColor Red
    exit 1
}

# 6) 等后端与听写就绪再开浏览器：前端起来得比后端快，立刻打开会先看到一堆接口报错
for ($i = 0; $i -lt 60; $i++) {
    if (Test-Port 3001) { break }
    Start-Sleep -Seconds 1
}
if (-not (Test-Port 3001)) {
    Write-Host '后端 3001 还没响应，页面可能暂时报错；请看 logs\server.err.log' -ForegroundColor Yellow
}
if ($py) {
    for ($i = 0; $i -lt 90; $i++) {
        if (Test-Port 3100) { break }
        Start-Sleep -Seconds 1
    }
    if (-not (Test-Port 3100)) {
        Write-Host '听写 3100 还没响应（首次加载模型较慢），稍等片刻再按麦克风；仍不行请看 logs\asr.err.log' -ForegroundColor Yellow
    }
}

Write-Host ''
Write-Host '==================================================' -ForegroundColor Green
Write-Host '  已经起来了' -ForegroundColor Green
Write-Host '  网页：  http://127.0.0.1:5173/ai' -ForegroundColor Green
Write-Host '  接口：  http://127.0.0.1:3001/api/health'
Write-Host '  听写：  http://127.0.0.1:3100/health'
Write-Host ''
Write-Host "  日志：  $log"
Write-Host '  要关掉：双击同目录的「停止系统.bat」'
Write-Host '==================================================' -ForegroundColor Green

if ($env:ROADAI_NO_BROWSER -ne '1') {
    Start-Process 'http://127.0.0.1:5173/ai'
}
Start-Sleep -Seconds 5
exit 0
