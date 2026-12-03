# -*- coding: utf-8 -*-
"""给「文件→路径→解析」这条链补断言，并把版本升到 1.12.2。"""
import io, json, sys

p = 'electron/main.js'
s = io.open(p, encoding='utf-8').read()
anchor = "  // ---- v1.12.1：去掉拖动分栏、聊天可用性、DeepSeek 可断开 ----"
if anchor not in s:
    print('MISS anchor')
    sys.exit(1)

block = r'''  // 真实缺陷回归：Electron 45 没有 File.path，模板选择必须经 webUtils 才能拿到路径
  await runCheck(
    'tpl-file-path',
    `(async function () {
      const sample = ${JSON.stringify(sample)};
      const hasBridge = typeof window.desktop.pathForFile === 'function';
      const probe = new File(['x'], 'PI_G20261125-A_Tanzania One Food.xlsx', {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      probe.path = sample;
      window.YanJieTplUI.add('quote');
      await new Promise(function (r) { setTimeout(r, 200); });
      await window.YanJieTplUI.handleFile(probe);
      await new Promise(function (r) { setTimeout(r, 400); });
      const note = (document.getElementById('tplParseNote') || {}).textContent || '';
      const named = (document.getElementById('tplName') || {}).value || '';
      document.getElementById('tplAddModal').hidden = true;
      return {
        ok: hasBridge && /已读取/.test(note) && !/文件不存在/.test(note) && named.length > 0,
        hasBridge: hasBridge,
        note: note.slice(0, 90),
        name: named.slice(0, 40),
      };
    })()`
  );

'''

s = s.replace(anchor, block + anchor, 1)
io.open(p, 'w', encoding='utf-8').write(s)
print('tpl-file-path assertion inserted')

pkg = json.load(io.open('package.json', encoding='utf-8'))
pkg['version'] = '1.12.2'
io.open('package.json', 'w', encoding='utf-8').write(json.dumps(pkg, ensure_ascii=False, indent=2) + '\n')
h = io.open('src/index.html', encoding='utf-8').read().replace('v1.12.1', 'v1.12.2')
io.open('src/index.html', 'w', encoding='utf-8').write(h)

entry = """## v1.12.2 — 2026-12-03

- **修「添加模板」报文件不存在**：Electron 32 起 `File.path` 已被移除，拖拽/选择文件后渲染进程拿不到真实路径，解析必然失败。改为经 `webUtils.getPathForFile` 取路径，拿不到时给出明确提示而不是「文件不存在」。
- 新增冒烟 `tpl-file-path`：覆盖「文件 → 路径 → 解析」整条链，防止同类回归。

"""
c = io.open('CHANGELOG.md', encoding='utf-8').read()
if '## v1.12.2' not in c:
    c = c.replace('# 更新日志\n\n', '# 更新日志\n\n' + entry, 1)
    io.open('CHANGELOG.md', 'w', encoding='utf-8').write(c)
print('bumped 1.12.2')
