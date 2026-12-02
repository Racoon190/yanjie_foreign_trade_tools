import io
import re

root = 'C:/Users/Administrator/AccioWork/2026-12-02-11-17-52-734-121b6da7/repo/'

# 1) app.js: escapeHtml 不存在，统一改用已有的 escapeAttribute
p = root + 'src/app.js'
s = io.open(p, encoding='utf-8').read()
count = s.count('escapeHtml(')
s = s.replace('escapeHtml(', 'escapeAttribute(')
io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('app.js escapeHtml ->escapeAttribute:', count)

# 2) index.html: 删掉重复的第二个「印章」分区
p = root + 'src/index.html'
lines = io.open(p, encoding='utf-8').read().split('\n')

starts = [i for i, line in enumerate(lines) if line.strip() == '<h3>印章</h3>']
print('seal headings at lines:', [i + 1 for i in starts])
if len(starts) < 2:
    raise SystemExit('no duplicate to remove')

# 第二个标题向上找 <section，向下找 </section>
second = starts[1]
start = second
while start > 0 and '<section class="settings-section">' not in lines[start]:
    start -= 1
end = second
while end < len(lines) and lines[end].strip() != '</section>':
    end += 1

# 连同后面的空行一起去掉
while end + 1 < len(lines) and lines[end + 1].strip() == '':
    end += 1

del lines[start:end + 1]
io.open(p, 'w', encoding='utf-8', newline='').write('\n'.join(lines))
print('removed duplicate seal section lines', start + 1, '-', end + 1)
