<#
.SYNOPSIS
  给本地构建产物做自签名，让「本机」不再提示「未知发布者」。

.DESCRIPTION
  自签名证书只在这台机器（或手动导入过该证书的机器）上被信任，
  对外分发仍然会触发 SmartScreen。要彻底消除对外警告，必须用 CA 签发的
  代码签名证书（Azure Trusted Signing / DigiCert / SSL.com 的 OV、EV 证书）。

.PARAMETER Install
  同时把证书装进「受信任的根证书颁发机构」和「受信任的发布者」，
  只有装了才会被本机信任。

.PARAMETER Subject
  证书主题，默认 CN=YanJie Desk (Self-Signed)。

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File tools\sign-selfsigned.ps1 -Install
#>
[CmdletBinding()]
param(
  [switch]$Install,
  [string]$Subject = 'CN=YanJie Desk (Self-Signed)',
  [string]$DistDir = 'dist'
)

$ErrorActionPreference = 'Stop'

$files = Get-ChildItem -Path $DistDir -Filter *.exe -ErrorAction SilentlyContinue
if (-not $files) { throw "在 $DistDir 下没找到 exe，先跑 npm run build:win" }

$cert = Get-ChildItem Cert:\CurrentUser\My |
  Where-Object { $_.Subject -eq $Subject -and $_.HasPrivateKey } |
  Select-Object -First 1

if (-not $cert) {
  Write-Host "创建自签名代码签名证书：$Subject"
  $cert = New-SelfSignedCertificate `
    -Type CodeSigningCert `
    -Subject $Subject `
    -KeyUsage DigitalSignature `
    -FriendlyName 'YanJie Desk Self-Signed Code Signing' `
    -CertStoreLocation 'Cert:\CurrentUser\My' `
    -NotAfter (Get-Date).AddYears(3)
}

if ($Install) {
  foreach ($store in @('Cert:\CurrentUser\Root', 'Cert:\CurrentUser\TrustedPublisher')) {
    $existing = Get-ChildItem $store | Where-Object { $_.Thumbprint -eq $cert.Thumbprint }
    if (-not $existing) {
      $tmp = Join-Path $env:TEMP "$($cert.Thumbprint).cer"
      Export-Certificate -Cert $cert -FilePath $tmp | Out-Null
      Import-Certificate -FilePath $tmp -CertStoreLocation $store | Out-Null
      Remove-Item $tmp -Force
      Write-Host "已导入 $store"
    }
  }
}

foreach ($file in $files) {
  $result = Set-AuthenticodeSignature `
    -FilePath $file.FullName `
    -Certificate $cert `
    -TimestampServer 'http://timestamp.digicert.com' `
    -HashAlgorithm SHA256
  Write-Host ("{0} -> {1}" -f $file.Name, $result.Status)
  if ($result.Status -ne 'Valid') {
    Write-Warning $result.StatusMessage
  }
}

Write-Host ''
Write-Host "证书指纹: $($cert.Thumbprint)"
Write-Host "有效期至: $($cert.NotAfter)"
if (-not $Install) {
  Write-Host '仅签名未导入信任，本机仍可能提示未知发布者；加 -Install 导入本机信任。'
}
Write-Host '对外分发需要 CA 签发的代码签名证书（Azure Trusted Signing 约 9.99 美元/月起）。'
