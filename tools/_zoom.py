import io

p = 'C:/Users/Administrator/AccioWork/2026-12-02-11-17-52-734-121b6da7/repo/src/app.js'
s = io.open(p, encoding='utf-8').read()

if 'initPreviewZoom' in s:
    print('already present')
    raise SystemExit(0)

fn = '''
/* 预览区 Ctrl + 滚轮缩放：只缩右边纸张，不动整个界面，比例记在本机 */
const PREVIEW_ZOOM_KEY = 'yanjie:preview:zoom';

function previewZoomValue() {
  const raw = Number(window.localStorage.getItem(PREVIEW_ZOOM_KEY));
  if (!Number.isFinite(raw) || raw <= 0) return 1;
  return Math.min(2, Math.max(0.5, raw));
}

function applyPreviewZoom(value) {
  const zoom = value || previewZoomValue();
  const targets = document.querySelectorAll('.quote-paper-scroll .quote-paper');
  for (const node of targets) {
    node.style.zoom = zoom === 1 ? '' : String(zoom);
  }
  const label = document.getElementById('previewZoomLabel');
  if (label) label.textContent = Math.round(zoom * 100) + '%';
}

function initPreviewZoom() {
  const scrolls = document.querySelectorAll('.quote-paper-scroll');
  for (const area of scrolls) {
    if (area.dataset.zoomBound === '1') continue;
    area.dataset.zoomBound = '1';
    area.addEventListener(
      'wheel',
      (event) => {
        if (!event.ctrlKey) return;
        event.preventDefault();
        const next = Math.min(2, Math.max(0.5, previewZoomValue() - Math.sign(event.deltaY) * 0.1));
        try {
          window.localStorage.setItem(PREVIEW_ZOOM_KEY, next.toFixed(2));
        } catch {
          /* 忽略 */
        }
        applyPreviewZoom(next);
      },
      { passive: false }
    );
  }
  applyPreviewZoom();
}
'''

anchor = 'const SPLIT_KEY = \'yanjie:quote:split\';'
if anchor not in s:
    raise SystemExit('split anchor missing')
s = s.replace(anchor, fn + '\n' + anchor, 1)

# 启动时初始化 + 切页签后重新套用
s = s.replace('async function bootstrap() {\n  initQuoteSplitter();',
              'async function bootstrap() {\n  initQuoteSplitter();\n  initPreviewZoom();', 1)
s = s.replace("  spaces.forEach((space) => applyQuoteSplit(space, 0));\n}",
              "  spaces.forEach((space) => applyQuoteSplit(space, 0));\n  initPreviewZoom();\n}", 1)

io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('ok')
