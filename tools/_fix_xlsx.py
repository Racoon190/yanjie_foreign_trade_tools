import io

p = 'C:/Users/Administrator/AccioWork/2026-12-02-11-17-52-734-121b6da7/repo/electron/main.js'
s = io.open(p, encoding='utf-8').read()

old = """  const cells = [];
  const cellRe = /<c[^>]*?(?:t="([^"]*)")?[^>]*>([\\s\\S]*?)<\\/c>/g;
  while ((m = cellRe.exec(sheet)) !== null) {
    const type = m[1];
    const inner = m[2] || '';"""
new = """  const cells = [];
  // t 属性必须从开标签里单独取：写成可选组时，只要 <c> 还有别的属性就匹配不到，
  // 结果所有单元格都被当成数字下标，把 sharedStrings 的索引原样吐出来。
  const cellRe = /<c\\b([^>]*)>([\\s\\S]*?)<\\/c>/g;
  while ((m = cellRe.exec(sheet)) !== null) {
    const type = (m[1].match(/\\bt="([^"]*)"/) || [])[1];
    const inner = m[2] || '';"""
if old not in s:
    raise SystemExit('cell parser block missing')
s = s.replace(old, new, 1)

io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('ok')
