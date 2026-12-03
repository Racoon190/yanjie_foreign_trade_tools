# -*- coding: utf-8 -*-
"""splitter 断言改成用离屏探针读 CSS 默认列数，不再依赖当前页面是否可见。"""
import io, json, sys

p = 'electron/main.js'
s = io.open(p, encoding='utf-8').read()

start = s.index("    'splitter-removed',")
end = s.index("    })()`", start) + len("    })()`")

new = """    'splitter-removed',
    `(function () {
      const bars = document.querySelectorAll('.quote-splitter');
      const panes = Array.from(document.querySelectorAll('[data-quote-pane]'));
      const inlineLeft = panes.map(function (p) { return p.style.gridTemplateColumns || ''; }).filter(Boolean);
      const saved = window.localStorage.getItem('yanjie:quote:split');
      // 用离屏探针读 CSS 默认列数：不受当前停在哪个页签影响
      const probe = document.createElement('div');
      probe.className = 'quote-workspace';
      probe.style.cssText = 'position:fixed;left:-9999px;top:0;width:1200px;height:600px';
      document.body.appendChild(probe);
      const cols = getComputedStyle(probe).gridTemplateColumns.split(/\\s+/).filter(Boolean).length;
      probe.remove();
      return {
        ok: bars.length === 0 && inlineLeft.length === 0 && !saved && cols === 2,
        bars: bars.length,
        inlineLeft: inlineLeft,
        cols: cols,
        saved: saved,
      };
    })()`"""

s = s[:start] + new + s[end:]
io.open(p, 'w', encoding='utf-8').write(s)
print('splitter assertion -> offscreen probe')

# 版本 1.12.1
pkg = json.load(io.open('package.json', encoding='utf-8'))
pkg['version'] = '1.12.1'
io.open('package.json', 'w', encoding='utf-8').write(json.dumps(pkg, ensure_ascii=False, indent=2) + '\n')
h = io.open('src/index.html', encoding='utf-8').read().replace('v1.12.0', 'v1.12.1')
io.open('src/index.html', 'w', encoding='utf-8').write(h)

entry = """## v1.12.1 — 2026-12-03

- **去掉左右拖动**：拖拽条在窄窗口下会把预览区挤成 0 宽，且宽度写进 localStorage 后重开也恢复不了。现在启动即复位为标准两栏，旧宽度自动清除。
- **DeepSeek 可主动断开**：设置页新增「断开连接」，清掉本机 Key 并中止在跑的请求，聊天立刻回到未配置，不用重启。
- **计费口径写明**：徽标与气泡注明当前这条是谁答的——Accio 网关有推理时标「Accio 积分」，没有时标「推理扣 DeepSeek 额度」，并说明 Accio 只开工具、不扣积分。
- 新增冒烟：`splitter-removed`、`chat-accio-send`、`deepseek-disconnect`。

"""
c = io.open('CHANGELOG.md', encoding='utf-8').read()
if '## v1.12.1' not in c:
    c = c.replace('# 更新日志\n\n', '# 更新日志\n\n' + entry, 1)
    io.open('CHANGELOG.md', 'w', encoding='utf-8').write(c)
print('bumped 1.12.1')
