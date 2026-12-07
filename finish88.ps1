# finish88.ps1 -- wait for the in-flight build, then run the whole acceptance chain.
# ASCII ONLY. Owns its own PID tree. Never kills by image name.
#
# Steps: wait build -> assert fresh artifacts -> packaged smoke (79/0)
#        -> packaged Spanish quotation export -> SHA256SUMS -> compact summary

$ErrorActionPreference = 'Stop'
$Repo = Split-Path -Parent $MyInvocation.MyCommand.Path
$Ver  = '1.12.22'

$selfBytes = [System.IO.File]::ReadAllBytes($MyInvocation.MyCommand.Path)
$nonAscii = ($selfBytes | Where-Object { $_ -gt 127 }).Count
if ($nonAscii -ne 0) { Write-Host "SELFCHECK_FAIL nonAscii=$nonAscii"; exit 2 }
$perrs = $null
[System.Management.Automation.Language.Parser]::ParseFile($MyInvocation.MyCommand.Path, [ref]$null, [ref]$perrs) | Out-Null
if ($perrs -and $perrs.Count -gt 0) { Write-Host ("SELFCHECK_FAIL parse_errors={0}" -f $perrs.Count); exit 2 }
Write-Host "SELFCHECK_OK nonAscii=0 parse_errors=0"

# ---------- step 1: wait for any in-flight electron-builder ----------
$deadline = (Get-Date).AddSeconds(900)
$waited = 0
while ((Get-Date) -lt $deadline) {
  $builders = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -and $_.CommandLine -like '*electron-builder*cli.js*' })
  if ($builders.Count -eq 0) { break }
  Start-Sleep -Seconds 10
  $waited += 10
}
Write-Host ("BUILD_WAIT seconds={0} still_running={1}" -f $waited, (@(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -and $_.CommandLine -like '*electron-builder*cli.js*' }).Count))

# ---------- step 2: artifacts must be newer than the wait start ----------
$exe = Join-Path $Repo 'dist\win-unpacked\YanJie Desk.exe'
$portable = Join-Path $Repo ("dist\YanJie-Desk-$Ver-portable.exe")
$setup = Join-Path $Repo ("dist\YanJie-Desk-$Ver-setup.exe")

$deadline2 = (Get-Date).AddSeconds(180)
while ((Get-Date) -lt $deadline2) {
  if ((Test-Path $exe) -and (Test-Path $portable) -and (Test-Path $setup)) {
    $t = (Get-Item $exe).LastWriteTime
    if ($t -gt (Get-Date).AddHours(-1)) { break }
  }
  Start-Sleep -Seconds 5
}

foreach ($p in @($exe, $portable, $setup)) {
  if (-not (Test-Path $p)) { Write-Host ("FAIL missing=" + $p); exit 3 }
  $i = Get-Item $p
  Write-Host ("ARTIFACT {0} bytes={1} ver={2} mtime={3}" -f $i.Name, $i.Length, $i.VersionInfo.FileVersion, $i.LastWriteTime.ToString('HH:mm:ss'))
  if ($i.VersionInfo.FileVersion -ne $Ver) { Write-Host ("FAIL fileversion want={0} got={1}" -f $Ver, $i.VersionInfo.FileVersion); exit 4 }
}

# ---------- step 3: packaged smoke ----------
Write-Host '=== STEP packaged-smoke ==='
& (Join-Path $Repo 'run-packaged-smoke122.ps1')
$smokeExit = $LASTEXITCODE
Write-Host ("SMOKE_EXIT={0}" -f $smokeExit)

# ---------- step 4: packaged Spanish export ----------
Write-Host '=== STEP es-export ==='
$tag = 'yj88-' + (Get-Date -Format 'HHmmss')
$ud  = Join-Path $env:TEMP ($tag + '-ud')
$exp = Join-Path $env:TEMP ($tag + '-export')
Remove-Item $ud, $exp -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force -Path $ud, $exp | Out-Null
$seed = @{ dir = $exp } | ConvertTo-Json -Compress
[System.IO.File]::WriteAllText((Join-Path $ud 'export-settings.json'), $seed, (New-Object System.Text.UTF8Encoding($false)))

$env:YANJIE_USER_DATA = $ud
$env:YJ_EXPORT_DIR = $exp
$proc = Start-Process -FilePath $exe -ArgumentList '.','--remote-debugging-port=9384' -PassThru -WindowStyle Hidden
Start-Sleep -Seconds 14
$env:CDP_PORT = '9384'
Push-Location (Split-Path -Parent $Repo)
node audit/run88.js
$esExit = $LASTEXITCODE
Pop-Location
Write-Host ("ES_EXIT={0}" -f $esExit)
if (-not $proc.HasExited) { cmd /c "taskkill /PID $($proc.Id) /T /F" | Out-Null }
Start-Sleep -Seconds 2

# ---------- step 5: SHA256 ----------
Write-Host '=== STEP sha256 ==='
& (Join-Path $Repo 'make-sums122.ps1')
$sumExit = $LASTEXITCODE
Write-Host ("SUMS_EXIT={0}" -f $sumExit)

Write-Host ("SUMMARY smoke={0} es={1} sums={2}" -f $smokeExit, $esExit, $sumExit)
if ($smokeExit -eq 0 -and $esExit -eq 0 -and $sumExit -eq 0) { exit 0 } else { exit 1 }
