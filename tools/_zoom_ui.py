import io

root = 'C:/Users/Administrator/AccioWork/2026-12-02-11-17-52-734-121b6da7/repo/'

# app.js：加缩放按钮条 + 键盘快捷键，wheel 保留
p = root + 'src/app.js'
s = io.open(p, encoding='utf-8').read()

if 'function mountZoomControls' not in s:
    fn = '''
/* 预览右上角的缩放控制：Ctrl + 滚轮、按钮、Ctrl +/- 三种方式都能用 */
function mountZoomControls() {
  const heads = document.querySelectorAll('.quote-preview-head');
  let index = 0;
  for (const head of heads) {
    if (head.querySelector('.preview-zoom')) continue;
    const box = document.createElement('div');
    box.className = 'preview-zoom';
    box.innerHTML =
      '<button type="button" data-zoom="out" title="缩小预览">−</button>' +
      '<span id="' + (index === 0 ? 'previewZoomLabel' : 'previewZoomLabel' + index) + '">' + Math.round(previewZoomValue() * 100) + '%</span>' +
      '<button type="button" data-zoom="in" title="放大预览">＋</button>';
    head.appendChild(box);
    box.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-zoom]');
      if (!btn) return;
      const step = btn.dataset.zoom === 'in' ? 0.1 : -0.1;
      const next = Math.min(2, Math.max(0.5, Math.round((previewZoomValue() + step) * 100) / 100));
      try { window.localStorage.setItem(PREVIEW_ZOOM_KEY, next.toFixed(2)); } catch { /* 忽略 */ }
      applyPreviewZoom(next);
    });
    index += 1;
  }
  applyPreviewZoom();
}

window.addEventListener('keydown', (event) => {
  if (!event.ctrlKey) return;
  if (event.key === '0') {
    try { window.localStorage.setItem(PREVIEW_ZOOM_KEY, '1'); } catch { /* 忽略 */ }
    applyPreviewZoom(1);
    event.preventDefault();
    return;
  }
  const isPlus = event.key === '+' || event.key === '=' || event.code === 'NumpadAdd';
  const isMinus = event.key === '-' || event.code === 'NumpadSubtract';
  if (!isPlus && !isMinus) return;
  const next = Math.min(2, Math.max(0.5, Math.round((previewZoomValue() + (isPlus ? 0.1 : -0.1)) * 100) / 100));
  try { window.localStorage.setItem(PREVIEW_ZOOM_KEY, next.toFixed(2)); } catch { /* 忽略 */ }
  applyPreviewZoom(next);
  event.preventDefault();
});
'''
    anchor = 'function initPreviewZoom() {'
    if anchor not in s:
        raise SystemExit('initPreviewZoom missing')
    s = s.replace(anchor, fn + '\n' + anchor, 1)

    # 让 applyPreviewZoom 也刷新所有百分比标签
    s = s.replace("""  const label = document.getElementById('previewZoomLabel');
  if (label) label.textContent = Math.round(zoom * 100) + '%';""",
"""  const labels = document.querySelectorAll('[id^="previewZoomLabel"]');
  for (const label of labels) label.textContent = Math.round(zoom * 100) + '%';""", 1)

    # 初始化时挂上控制条
    s = s.replace('  initPreviewZoom();\n}', '  initPreviewZoom();\n  mountZoomControls();\n}', 1)
    s = s.replace('async function bootstrap() {\n  initQuoteSplitter();\n  initPreviewZoom();',
                  'async function bootstrap() {\n  initQuoteSplitter();\n  initPreviewZoom();\n  mountZoomControls();', 1)

    io.open(p, 'w', encoding='utf-8', newline='').write(s)
    print('app patched')

# quote.css：按钮样式
p = root + 'src/quote.css'
s = io.open(p, encoding='utf-8').read()
if '.preview-zoom' not in s:
    s += '''
.preview-zoom {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-left: 6px;
  padding: 2px 4px;
  border: 1px solid rgba(20, 40, 32, 0.12);
  border-radius: 8px;
  background: #fff;
}

.preview-zoom button {
  width: 20px;
  height: 20px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: #2c4438;
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
}

.preview-zoom button:hover {
  background: rgba(15, 107, 79, 0.1);
}

.preview-zoom span {
  min-width: 38px;
  text-align: center;
  font-size: 10.5px;
  color: #4b6157;
}
'''
    io.open(p, 'w', encoding='utf-8', newline='').write(s)
    print('css patched')
