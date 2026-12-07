# Packaged smoke runner for YanJie Desk 1.12.22
# ASCII ONLY. Machine-checked at startup: nonAscii must be 0 and the parser must accept this file.
# Rule: never kill by image name. Only this run's PID tree is killed.

$ErrorActionPreference = 'Stop'

$Repo = Split-Path -Parent $MyInvocation.MyCommand.Path
$Ver  = '1.12.22'
$Exe  = Join-Path $Repo 'dist\win-unpacked\YanJie Desk.exe'

# --- machine self-check: encoding ---
$selfBytes = [System.IO.File]::ReadAllBytes($MyInvocation.MyCommand.Path)
$nonAscii  = ($selfBytes | Where-Object { $_ -gt 127 }).Count
if ($nonAscii -ne 0) {
  Write-Host "SELFCHECK_FAIL nonAscii=$nonAscii"
  exit 2
}
$errs = $null
[System.Management.Automation.Language.Parser]::ParseFile($MyInvocation.MyCommand.Path, [ref]$null, [ref]$errs) | Out-Null
if ($errs -and $errs.Count -gt 0) {
  Write-Host "SELFCHECK_FAIL parse_errors=$($errs.Count)"
  $errs | ForEach-Object { Write-Host ("  " + $_.Message) }
  exit 2
}
Write-Host "SELFCHECK_OK nonAscii=0 parse_errors=0"

if (-not (Test-Path $Exe)) {
  Write-Host "FAIL exe_missing=$Exe"
  exit 3
}

$fi = Get-Item $Exe
Write-Host ("EXE bytes={0} fileversion={1} mtime={2}" -f $fi.Length, $fi.VersionInfo.FileVersion, $fi.LastWriteTime.ToString('yyyy-MM-dd HH:mm:ss'))
if ($fi.VersionInfo.FileVersion -ne $Ver) {
  Write-Host ("FAIL fileversion_mismatch want={0} got={1}" -f $Ver, $fi.VersionInfo.FileVersion)
  exit 4
}

# --- isolated dirs under %TEMP% ---
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$tag   = "yj122-$stamp"
$Ud    = Join-Path $env:TEMP ($tag + '-ud')
$Sd    = Join-Path $env:TEMP ($tag + '-sd')
Remove-Item $Ud, $Sd -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force -Path $Ud, $Sd | Out-Null

$env:YANJIE_USER_DATA  = $Ud
$env:YANJIE_SMOKE_DIR  = $Sd
Write-Host ("ISOLATION user_data={0}" -f $Ud)
Write-Host ("ISOLATION smoke_dir={0}" -f $Sd)

# Export dir does NOT follow YANJIE_USER_DATA: defaultExportDirectory() uses app.getPath('documents').
# Seed export-settings.json so the smoke's PDFs land in %TEMP%, never in the real Documents folder.
$Exp = Join-Path $env:TEMP ($tag + '-export')
New-Item -ItemType Directory -Force -Path $Exp | Out-Null
$seed = @{ dir = $Exp } | ConvertTo-Json -Compress
[System.IO.File]::WriteAllText((Join-Path $Ud 'export-settings.json'), $seed, (New-Object System.Text.UTF8Encoding($false)))
Write-Host ("ISOLATION export_dir={0}" -f $Exp)

# Baseline of the real export folder so we can prove nothing was written there.
# Folder name is CJK, so build it from code points to keep this file pure ASCII.
$realExportFolder = Join-Path ([Environment]::GetFolderPath('MyDocuments')) `
  ([string][char]0x8A00 + [char]0x754C + [char]0x5355 + [char]0x636E)
$realBefore = @()
if (Test-Path $realExportFolder) {
  $realBefore = @(Get-ChildItem $realExportFolder -File -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Name)
}
Write-Host ("ISOLATION real_export_baseline_count={0}" -f $realBefore.Count)

$outLog = Join-Path $Sd 'stdout.log'
$errLog = Join-Path $Sd 'stderr.log'

$p = Start-Process -FilePath $Exe -ArgumentList '--smoke-test' -PassThru -WindowStyle Hidden `
      -RedirectStandardOutput $outLog -RedirectStandardError $errLog
Write-Host ("STARTED pid={0}" -f $p.Id)

$finished = $false
try {
  $p | Wait-Process -Timeout 900 -ErrorAction Stop
  $finished = $true
} catch {
  Write-Host "TIMEOUT waiting 900s"
}

if (-not $finished -and -not $p.HasExited) {
  cmd /c "taskkill /PID $($p.Id) /T /F" | Out-Null
  Write-Host ("KILLED pid_tree={0}" -f $p.Id)
}
Start-Sleep -Seconds 2

# --- evidence ---
$assertPath = Join-Path $Sd 'smoke-assertions.json'
$metaPath   = Join-Path $Sd 'smoke-run-meta.json'

if (-not (Test-Path $assertPath)) { Write-Host "FAIL no_smoke_assertions at $assertPath"; exit 5 }
if (-not (Test-Path $metaPath))   { Write-Host "FAIL no_run_meta at $metaPath"; exit 6 }

$assertions = Get-Content $assertPath -Raw -Encoding UTF8 | ConvertFrom-Json
$meta       = Get-Content $metaPath   -Raw -Encoding UTF8 | ConvertFrom-Json

$total  = @($assertions).Count
$failed = @($assertions | Where-Object { $_.ok -ne $true })
$failedCount = $failed.Count

Write-Host ("ASSERTIONS total={0} failed={1}" -f $total, $failedCount)
if ($failedCount -gt 0) {
  # Assertion objects use name / ok / value. Earlier this printed .id / .detail,
  # which do not exist, so every red line came out as "FAILED:  :: " and a human
  # had to go dig through the JSON to find out which check broke.
  $failed | Select-Object -First 20 | ForEach-Object {
    $detail = ''
    try { $detail = ($_.value | ConvertTo-Json -Compress -Depth 4) } catch { $detail = [string]$_.value }
    if ($detail.Length -gt 400) { $detail = $detail.Substring(0, 400) + '...' }
    Write-Host ("  FAILED: {0} :: {1}" -f $_.name, $detail)
  }
}

# isolation self proof comes from the app itself, not from our assumptions
$tempResolved = (Resolve-Path $env:TEMP).Path.ToLower()
$udFromApp    = [string]$meta.userDataDir
$udOk         = $udFromApp.ToLower().StartsWith($tempResolved)
Write-Host ("SELFPROOF userDataDir={0}" -f $udFromApp)
Write-Host ("SELFPROOF userDataIsolated={0} underTemp={1}" -f $meta.userDataIsolated, $udOk)
Write-Host ("SELFPROOF completed={0} assertions={1} failed={2}" -f $meta.completed, $meta.assertions, $meta.failed)

$crashLog = Join-Path $Ud 'main-crash.log'
$epipeErr = 0
if (Test-Path $errLog) {
  $er = Get-Content $errLog -Raw -Encoding UTF8
  if ($er) { $epipeErr = ([regex]::Matches($er, 'EPIPE')).Count }
}
$crashExists = Test-Path $crashLog
Write-Host ("EPIPE stderr_count={0} crash_log={1}" -f $epipeErr, $crashExists)

# Side-effect proof: the real Documents export folder must be untouched by this run.
$realAfter = @()
if (Test-Path $realExportFolder) {
  $realAfter = @(Get-ChildItem $realExportFolder -File -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Name)
}
$realNew = @($realAfter | Where-Object { $realBefore -notcontains $_ })
Write-Host ("SIDEEFFECT real_export_new_files={0}" -f $realNew.Count)
if ($realNew.Count -gt 0) { $realNew | Select-Object -First 5 | ForEach-Object { Write-Host ("  LEAK: " + $_) } }

$expFiles = @(Get-ChildItem $Exp -File -ErrorAction SilentlyContinue)
Write-Host ("EXPORTS isolated_pdf_count={0}" -f $expFiles.Count)

# --- archive evidence ---
$audit = Join-Path $Repo 'audit'
New-Item -ItemType Directory -Force -Path $audit | Out-Null
Copy-Item $assertPath (Join-Path $audit "smoke-$Ver-packaged.json") -Force
Copy-Item $metaPath   (Join-Path $audit "smoke-$Ver-packaged-meta.json") -Force
if (Test-Path $errLog) { Copy-Item $errLog (Join-Path $audit "smoke-$Ver-packaged-stderr.log") -Force }
Copy-Item $outLog (Join-Path $audit "smoke-$Ver-packaged-stdout.log") -Force

$verdict = 'PASS'
if ($failedCount -ne 0)                                { $verdict = 'FAIL_ASSERTIONS' }
elseif ($total -ne 79)                                 { $verdict = 'FAIL_TOTAL' }
elseif ($meta.completed -ne $true)                     { $verdict = 'FAIL_NOT_COMPLETED' }
elseif ($meta.userDataIsolated -ne $true -or -not $udOk) { $verdict = 'FAIL_ISOLATION' }
elseif ($epipeErr -ne 0 -or $crashExists)              { $verdict = 'FAIL_EPIPE' }
elseif ($realNew.Count -gt 0)                          { $verdict = 'FAIL_SIDEEFFECT' }

Write-Host ("VERDICT {0}" -f $verdict)
Write-Host ("EVIDENCE {0}" -f (Join-Path $audit "smoke-$Ver-packaged.json"))

if ($verdict -eq 'PASS') { exit 0 } else { exit 1 }
