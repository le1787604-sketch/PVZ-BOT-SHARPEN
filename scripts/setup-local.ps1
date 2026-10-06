$ErrorActionPreference = 'Stop'
$hunterWorkspace = Split-Path -Parent $PSScriptRoot
$hunterRuntime = Join-Path $env:LOCALAPPDATA 'LazadaPriceHunter'
$hunterBin = Join-Path $hunterRuntime 'pgsql/bin'
$hunterData = Join-Path $hunterRuntime 'data'
$hunterEnv = Join-Path $hunterRuntime '.env'
function New-HunterSecret {
 $secretBytes = New-Object byte[] 32
 $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
 try { $rng.GetBytes($secretBytes); return ([BitConverter]::ToString($secretBytes)).Replace('-', '').ToLowerInvariant() } finally { $rng.Dispose() }
}
if (!(Test-Path -LiteralPath (Join-Path $hunterBin 'initdb.exe'))) { throw 'PostgreSQL binaries are not installed.' }
if (Test-Path -LiteralPath $hunterEnv) { Write-Output 'Existing configuration preserved.'; exit 0 }
if (Test-Path -LiteralPath (Join-Path $hunterData 'PG_VERSION')) { throw 'Existing database needs its original configuration; no data was changed.' }
if (Get-NetTCPConnection -State Listen -LocalPort 5433 -ErrorAction SilentlyContinue) { throw 'Local database port is occupied.' }
$hunterPassword = New-HunterSecret
$hunterAdmin = New-HunterSecret
$hunterKey = New-HunterSecret
$hunterPasswordFile = Join-Path $hunterRuntime 'init-password.tmp'
[IO.File]::WriteAllText($hunterPasswordFile, $hunterPassword, [Text.Encoding]::ASCII)
try {
 & (Join-Path $hunterBin 'initdb.exe') -D $hunterData -U price_hunter --auth=scram-sha-256 --encoding=UTF8 --locale=C --pwfile=$hunterPasswordFile
 if ($LASTEXITCODE -ne 0) { throw 'Could not initialize PostgreSQL.' }
} finally { if (Test-Path -LiteralPath $hunterPasswordFile) { Remove-Item -LiteralPath $hunterPasswordFile } }
Add-Content -LiteralPath (Join-Path $hunterData 'postgresql.conf') -Encoding ASCII -Value @"
listen_addresses = '127.0.0.1'
port = 5433
shared_buffers = '32MB'
max_connections = 20
"@
$hunterControlLog = Join-Path $hunterRuntime 'pg-control.log'
$hunterControlError = Join-Path $hunterRuntime 'pg-control-error.log'
$hunterStart = Start-Process -FilePath (Join-Path $hunterBin 'pg_ctl.exe') -ArgumentList @('-D', ('"' + $hunterData + '"'), '-l', ('"' + (Join-Path $hunterRuntime 'postgres.log') + '"'), '-w', 'start') -WindowStyle Hidden -PassThru -RedirectStandardOutput $hunterControlLog -RedirectStandardError $hunterControlError
$hunterStart.WaitForExit()
if ($hunterStart.ExitCode -ne 0) { throw 'PostgreSQL could not start. See pg-control-error.log.' }
$env:PGPASSWORD = $hunterPassword
try {
 & (Join-Path $hunterBin 'createdb.exe') -h 127.0.0.1 -p 5433 -U price_hunter price_hunter
 if ($LASTEXITCODE -ne 0) { throw 'Could not create the application database.' }
} finally { Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue }
$hunterTemplate = [IO.File]::ReadAllText((Join-Path $hunterWorkspace '.env.example'))
$hunterValues = @{
 DATABASE_URL = ('postgresql://price_hunter:' + $hunterPassword + '@127.0.0.1:5433/price_hunter')
 DATABASE_SSL = 'false'
 ADMIN_TOKEN = $hunterAdmin
 ENCRYPTION_KEY = $hunterKey
 HOST = '127.0.0.1'
}
foreach ($hunterEntry in $hunterValues.GetEnumerator()) {
 if ($hunterTemplate -match ('(?m)^' + $hunterEntry.Key + '=')) { $hunterTemplate = [regex]::Replace($hunterTemplate, ('(?m)^' + $hunterEntry.Key + '=[^\r\n]*'), ($hunterEntry.Key + '=' + $hunterEntry.Value)) }
 else { $hunterTemplate += "`r`n" + $hunterEntry.Key + '=' + $hunterEntry.Value }
}
[IO.File]::WriteAllText($hunterEnv, $hunterTemplate, (New-Object Text.UTF8Encoding($false)))
[IO.File]::WriteAllText((Join-Path $hunterRuntime 'LOGIN.txt'), ("Mã đăng nhập Lazada Price Hunter trên máy này:`r`n`r`n" + $hunterAdmin + "`r`n"), (New-Object Text.UTF8Encoding($false)))
Write-Output 'PostgreSQL and private application configuration created. Secrets were not printed.'
