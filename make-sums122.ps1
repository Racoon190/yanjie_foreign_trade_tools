# Build SHA256SUMS for 1.12.22.
# Format contract (sha256sum -c compatible): lowercase hex, TWO spaces, filename, CRLF, no BOM, trailing newline.
# ASCII ONLY.

$ErrorActionPreference = 'Stop'
$Repo = Split-Path -Parent $MyInvocation.MyCommand.Path
$Ver  = '1.12.22'

$selfBytes = [System.IO.File]::ReadAllBytes($MyInvocation.MyCommand.Path)
$nonAscii = ($selfBytes | Where-Object { $_ -gt 127 }).Count
if ($nonAscii -ne 0) { Write-Host "SELFCHECK_FAIL nonAscii=$nonAscii"; exit 2 }

$files = @(
  "YanJie-Desk-$Ver-portable.exe",
  "YanJie-Desk-$Ver-setup.exe"
)

$lines = New-Object System.Collections.Generic.List[string]
foreach ($f in $files) {
  $full = Join-Path $Repo (Join-Path 'dist' $f)
  if (-not (Test-Path $full)) { Write-Host "FAIL missing_asset=$f"; exit 3 }
  $h = (Get-FileHash -Path $full -Algorithm SHA256).Hash.ToLowerInvariant()
  $len = (Get-Item $full).Length
  Write-Host ("HASH {0} {1} {2}" -f $h, $len, $f)
  $lines.Add("$h  $f")
}

$out = Join-Path $Repo (Join-Path 'dist' "SHA256SUMS-$Ver.txt")
$text = ($lines -join "`r`n") + "`r`n"
[System.IO.File]::WriteAllText($out, $text, (New-Object System.Text.UTF8Encoding($false)))

# --- verify by re-reading the file, not by trusting what we just wrote ---
$raw = [System.IO.File]::ReadAllBytes($out)
$bom = ($raw.Length -ge 3 -and $raw[0] -eq 0xEF -and $raw[1] -eq 0xBB -and $raw[2] -eq 0xBF)
$hasCrlf = $text.Contains("`r`n")
$trailing = $text.EndsWith("`n")
Write-Host ("SUMS bytes={0} bom={1} crlf={2} trailing_nl={3} lines={4}" -f $raw.Length, $bom, $hasCrlf, $trailing, $lines.Count)

$verify = Get-Content $out -Encoding UTF8
$ok = 0
foreach ($line in $verify) {
  if (-not $line.Trim()) { continue }
  $parts = $line -split '  ', 2
  if ($parts.Count -ne 2) { Write-Host "FAIL bad_line=[$line]"; continue }
  $want = $parts[0]; $name = $parts[1]
  $full = Join-Path $Repo (Join-Path 'dist' $name)
  $got = (Get-FileHash -Path $full -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($got -eq $want) { $ok++; Write-Host ("VERIFY_OK {0}" -f $name) }
  else { Write-Host ("VERIFY_FAIL {0} want={1} got={2}" -f $name, $want, $got) }
}
Write-Host ("VERIFY total={0} ok={1}" -f $verify.Count, $ok)
Write-Host ("SUMS_FILE {0}" -f $out)
if ($ok -eq $files.Count -and -not $bom -and $hasCrlf -and $trailing) { exit 0 } else { exit 1 }
