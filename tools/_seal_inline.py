import io

root = 'C:/Users/Administrator/AccioWork/2026-12-02-11-17-52-734-121b6da7/repo/'

for name in ['src/pi.js', 'src/quote.js', 'src/docs.js']:
    p = root + name
    s = io.open(p, encoding='utf-8').read()
    before = s
    s = s.replace('<div class="paper-sign">', '<div class="paper-sign" style="position:relative">')
    if s != before:
        io.open(p, 'w', encoding='utf-8', newline='').write(s)
        print('patched', name)

print('done')
