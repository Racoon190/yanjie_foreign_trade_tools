import io

p = 'C:/Users/Administrator/AccioWork/2026-12-02-11-17-52-734-121b6da7/repo/src/index.html'
s = io.open(p, encoding='utf-8').read()

old = """               填的是 Accio 的网关口令，只存本机；
                通道只开工具，不做模型计费。"""
new = """                口令默认自动读取本机 Accio（每台电脑各读各自的，不用互相转发），也可以手动粘贴覆盖；
                通道只开工具，不做模型计费。"""
if old not in s:
    # 文案可能被折行，退化为按行替换
    lines = s.split('\n')
    for i, line in enumerate(lines):
        if '填的是 Accio 的网关口令，只存本机；' in line:
            lines[i] = '                口令默认自动读取本机 Accio（每台电脑各读各自的，不用互相转发），也可以手动粘贴覆盖；'
        if '通道只开工具，不做模型计费。' in line:
            lines[i] = '                通道只开工具，不做模型计费。'
    s = '\n'.join(lines)
else:
    s = s.replace(old, new, 1)

io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('ok')
