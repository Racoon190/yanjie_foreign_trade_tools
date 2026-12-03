# -*- coding: utf-8 -*-
import io, json

pkg = json.load(io.open('package.json', encoding='utf-8'))
pkg['version'] = '1.12.4'
io.open('package.json', 'w', encoding='utf-8').write(json.dumps(pkg, ensure_ascii=False, indent=2) + '\n')

h = io.open('src/index.html', encoding='utf-8').read().replace('v1.12.3', 'v1.12.4')
io.open('src/index.html', 'w', encoding='utf-8').write(h)

entry = """## v1.12.4 — 2026-12-03

- **预览按 A4 排版并自动适配**：纸张宽度从写死的 492px 改回 A4 版心 794px，默认按面板宽度等比缩放；手动调过就不再自动，窗口变化会重算。修掉了 110% 缩放时正文挤成一条竖线的问题。
- **单号改公司口径**：`WANCHI-Q-20261203-001` / `WANCHI-PI-20261203-001`，当日真实递增（PI 尾号不再是随机数），连字符可关。
- **报价单新增 FCA**：含内陆运输与出口报关，不含海运费、保险、关税。

"""
c = io.open('CHANGELOG.md', encoding='utf-8').read()
if '## v1.12.4' not in c:
    c = c.replace('# 更新日志\n\n', '# 更新日志\n\n' + entry, 1)
    io.open('CHANGELOG.md', 'w', encoding='utf-8').write(c)
print('bumped 1.12.4')
