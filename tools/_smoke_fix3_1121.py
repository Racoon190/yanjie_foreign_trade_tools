# -*- coding: utf-8 -*-
"""报价页签没切过去，分栏容器仍是 display:none，补一次 setTab。"""
import io, sys

p = 'electron/main.js'
s = io.open(p, encoding='utf-8').read()

old = """      window.__YJ_TEST__.activate('quote');
      await wait(400);"""
new = """      window.__YJ_TEST__.activate('quote');
      window.PIApp.setTab('quote');
      await wait(400);"""

if old not in s:
    print('MISS splitter activate block')
    sys.exit(1)
s = s.replace(old, new, 1)
io.open(p, 'w', encoding='utf-8').write(s)
print('splitter assertion: setTab(quote) added')
