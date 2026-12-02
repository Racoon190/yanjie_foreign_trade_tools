$root = 'C:\Users\Administrator\AccioWork\2026-12-02-11-17-52-734-121b6da7\repo'
$logo = [Convert]::ToBase64String([IO.File]::ReadAllBytes("$root\assets\seals\_logo.jpg"))
$seal = [Convert]::ToBase64String([IO.File]::ReadAllBytes("$root\assets\seals\_seal2.jpg"))

$js = @"
/* 内置品牌素材：万驰 LOGO 与公章（设置 → 标识 / 印章 里可切换或替换成别的公司、部门）
 * 都用 dataURL 内联，导出的 PDF 不依赖外部文件；白底图叠纸时用 mix-blend-mode: multiply。 */
window.YANJIE_BUILTIN_LOGOS = [
  {
    id: 'wanchi',
    name: '山东万驰 WANCHI GROUP',
    builtin: true,
    data: 'data:image/jpeg;base64,$logo',
  },
];

window.YANJIE_BUILTIN_SEALS = [
  {
    id: 'wanchi',
    name: '山东万驰机械有限公司',
    builtin: true,
    data: 'data:image/jpeg;base64,$seal',
  },
];
"@

[IO.File]::WriteAllText("$root\src\seal-builtin.js", $js, (New-Object Text.UTF8Encoding($false)))
Write-Output ("bytes=" + (Get-Item "$root\src\seal-builtin.js").Length)
