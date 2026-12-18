# 停止 3001 / 3100 / 5173 三个服务（只按端口精确杀，不动其他程序）
$root = $PSScriptRoot
Write-Host '正在停止路面 AI 系统的三个服务...' -ForegroundColor Cyan
foreach ($p in 3001, 3100, 5173) {
    $conns = Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue
    if (-not $conns) { Write-Host ("  端口 {0} 本来就没在跑" -f $p) -ForegroundColor DarkGray; continue }
    foreach ($pid_ in ($conns.OwningProcess | Select-Object -Unique)) {
        try {
            Stop-Process -Id $pid_ -Force -ErrorAction Stop
            Write-Host ("  已停止端口 {0} 上的进程 {1}" -f $p, $pid_) -ForegroundColor Green
        } catch {
            Write-Host ("  端口 {0} 上的进程 {1} 停止失败：{2}" -f $p, $pid_, $_.Exception.Message) -ForegroundColor Red
        }
    }
}
Start-Sleep -Seconds 2
$left = Get-NetTCPConnection -LocalPort 3001, 3100, 5173 -State Listen -ErrorAction SilentlyContinue
if ($left) { Write-Host '还有端口在监听，请再执行一次。' -ForegroundColor Yellow }
else { Write-Host '全部已停止。' -ForegroundColor Green }
Start-Sleep -Seconds 3
