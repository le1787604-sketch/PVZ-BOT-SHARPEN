$ErrorActionPreference = 'Stop'
$hunterWorkspace = Split-Path -Parent $PSScriptRoot
$hunterRuntime = Join-Path $env:LOCALAPPDATA 'LazadaPriceHunter'
$hunterBin = Join-Path $hunterRuntime 'pgsql/bin'
$hunterData = Join-Path $hunterRuntime 'data'
$hunterEnv = Join-Path $hunterRuntime '.env'
if (!(Test-Path -LiteralPath $hunterEnv)) { throw 'Local configuration is missing.' }
& (Join-Path $hunterBin 'pg_ctl.exe') -D $hunterData status *> $null
if ($LASTEXITCODE -ne 0) {
 $hunterStart = Start-Process -FilePath (Join-Path $hunterBin 'pg_ctl.exe') -ArgumentList @('-D', ('"' + $hunterData + '"'), '-l', ('"' + (Join-Path $hunterRuntime 'postgres.log') + '"'), '-w', 'start') -WindowStyle Hidden -PassThru
 $hunterStart.WaitForExit()
 if ($hunterStart.ExitCode -ne 0) { throw 'Database could not start.' }
}
try { $hunterHealth = Invoke-RestMethod 'http://127.0.0.1:3000/readyz' -TimeoutSec 2 } catch { $hunterHealth = $null }
if ($hunterHealth.ok) { Write-Output 'Lazada Price Hunter is already running.'; exit 0 }
$hunterNode = Join-Path $env:ProgramFiles 'nodejs/node.exe'
Start-Process -FilePath $hunterNode -ArgumentList @(('--env-file="' + $hunterEnv + '"'),'apps/api/server.js') -WorkingDirectory $hunterWorkspace -WindowStyle Hidden -RedirectStandardOutput (Join-Path $hunterRuntime 'app.log') -RedirectStandardError (Join-Path $hunterRuntime 'app-error.log') | Out-Null
Write-Output 'Lazada Price Hunter started. Open http://127.0.0.1:3000.'
