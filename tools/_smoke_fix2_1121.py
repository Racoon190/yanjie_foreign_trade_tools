# -*- coding: utf-8 -*-
"""splitter 断言必须先切到报价页再量宽度：隐藏状态下量出来必然是 0。"""
import io, sys

p = 'electron/main.js'
s = io.open(p, encoding='utf-8').read()

old_start = "    'splitter-removed',\n    `(function () {"
if old_start not in s:
    print('MISS start')
    sys.exit(1)

old_block = s[s.index(old_start):s.index("    })()`", s.index(old_start)) + len("    })()`")]

new_block = """    'splitter-removed',
    `(async function () {
      const wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
      // 必须切到报价页再量，隐藏状态下 rect 恒为 0
      window.__YJ_TEST__.activate('quote');
      await wait(400);
      const pane = document.querySelector('[data-quote-pane="quote"]');
      const bars = document.querySelectorAll('.quote-splitter');
      const inline = pane ? pane.style.gridTemplateColumns : 'no-pane';
      const cols = pane ? getComputedStyle(pane).gridTemplateColumns.split(/\\s+/).filter(Boolean).length : 0;
      const saved = window.localStorage.getItem('yanjie:quote:split');
      const preview = pane ? pane.querySelector('.quote-preview-pane') : null;
      const previewWidth = preview ? Math.round(preview.getBoundingClientRect().width) : 0;
      return {
        ok: bars.length === 0 && inline === '' && !saved && cols === 2 && previewWidth > 320,
        bars: bars.length,
        inline: inline,
        cols: cols,
        previewWidth: previewWidth,
        saved: saved,
      };
    })()`"""

s = s.replace(old_block, new_block, 1)
io.open(p, 'w', encoding='utf-8').write(s)
print('splitter assertion now activates quote view first')
