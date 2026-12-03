# -*- coding: utf-8 -*-
"""纸张按 A4 宽（794px）排版，预览默认自动适配面板宽度；手动调整后记住用户选择。"""
import io, sys

def patch(path, pairs):
    s = io.open(path, encoding='utf-8').read()
    for old, new, label in pairs:
        if old not in s:
            print('MISS', path, label)
            sys.exit(1)
        s = s.replace(old, new, 1)
        print('ok  ', label)
    io.open(path, 'w', encoding='utf-8').write(s)

patch('src/quote.css', [
    (
""".quote-paper {
  width: min(100%, 492px);""",
""".quote-paper {
  /* A4 版心按 794px 排，窄面板靠自动缩放看全，不再把内容挤成一条竖线 */
  width: 794px;
  min-width: 794px;
  max-width: 794px;""",
        'paper width',
    ),
])

patch('src/app.js', [
    (
"""function applyPreviewZoom(value) {
  const zoom = value || previewZoomValue();""",
"""/* 面板宽度 / A4 宽 = 刚好放得下的比例 */
function fittedPreviewZoom() {
  const pane = document.querySelector('.quote-paper-scroll');
  if (!pane) return 1;
  const available = pane.clientWidth - 56;
  if (!available || available <= 0) return 1;
  return Math.max(0.4, Math.min(1, available / 794));
}

function previewZoomAuto() {
  try {
    return window.localStorage.getItem('yanjie:preview:zoom:auto') !== '0';
  } catch {
    return true;
  }
}

function setPreviewZoomAuto(on) {
  try {
    window.localStorage.setItem('yanjie:preview:zoom:auto', on ? '1' : '0');
  } catch {
    /* 忽略 */
  }
}

function applyPreviewZoom(value) {
  // 手动调过就不再自动适配，否则每次重绘都会被拉回去
  if (value) setPreviewZoomAuto(false);
  const zoom = value || (previewZoomAuto() ? fittedPreviewZoom() : previewZoomValue());""",
        'applyPreviewZoom auto',
    ),
    (
"""  for (const label of labels) label.textContent = Math.round(zoom * 100) + '%';
}""",
"""  for (const label of labels) label.textContent = Math.round(zoom * 100) + '%';
}

// 窗口尺寸变了就重算，前提是用户没手动调过
window.addEventListener('resize', () => {
  if (previewZoomAuto()) applyPreviewZoom();
});""",
        'resize autofit',
    ),
])
print('done')
