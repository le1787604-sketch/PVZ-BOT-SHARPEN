$ErrorActionPreference = 'Stop'
$hunterWorkspace = Split-Path -Parent $PSScriptRoot
$hunterRuntime = Join-Path $env:LOCALAPPDATA 'LazadaPriceHunter'
$hunterEnv = Join-Path $hunterRuntime '.env'
$hunterBrowserEnv = Join-Path $hunterRuntime '.env.browser'
$hunterChrome = Join-Path $env:ProgramFiles 'Google/Chrome/Application/chrome.exe'
if (!(Test-Path -LiteralPath $hunterChrome)) { throw 'Google Chrome is not installed at the configured path.' }
$hunterConfig = Get-Content -LiteralPath $hunterEnv | Where-Object { $_ -notmatch '^(SCAN_ENGINE|BROWSER_EXECUTABLE_PATH|BROWSER_PROFILE_DIR)=' }
$hunterConfig += @('SCAN_ENGINE=browser-script',('BROWSER_EXECUTABLE_PATH="'+$hunterChrome+'"'),('BROWSER_PROFILE_DIR="'+(Join-Path $hunterRuntime 'browser-profile')+'"'))
Set-Content -LiteralPath $hunterBrowserEnv -Value $hunterConfig -Encoding utf8
$hunterListener = Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if ($hunterListener) {
 $hunterProcess = Get-CimInstance Win32_Process -Filter "ProcessId=$($hunterListener.OwningProcess)"
 if ($hunterProcess.Name -eq 'node.exe' -and $hunterProcess.CommandLine -match 'apps/api/server\.js') {
  & taskkill.exe /PID $hunterProcess.ProcessId /T /F | Out-Null
  if ($LASTEXITCODE -ne 0 -and (Get-Process -Id $hunterProcess.ProcessId -ErrorAction SilentlyContinue)) { throw 'Could not stop the application process tree.' }
 }
 else { throw 'Port 3000 belongs to another application.' }
}
Start-Process -FilePath (Join-Path $env:ProgramFiles 'nodejs/node.exe') -ArgumentList @(('--env-file="'+$hunterBrowserEnv+'"'),'apps/api/server.js') -WorkingDirectory $hunterWorkspace -WindowStyle Hidden -RedirectStandardOutput (Join-Path $hunterRuntime 'app.log') -RedirectStandardError (Join-Path $hunterRuntime 'app-error.log') | Out-Null
Write-Output 'Browser mode started. Use http://127.0.0.1:3000. Chrome opens when a product is scanned.'
