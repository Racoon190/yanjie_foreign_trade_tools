import io

root = 'C:/Users/Administrator/AccioWork/2026-12-02-11-17-52-734-121b6da7/repo/'

# ---------- quote.css：分隔条样式 ----------
p = root + 'src/quote.css'
s = io.open(p, encoding='utf-8').read()
if '.quote-splitter' not in s:
    s += '''
/* 左表单 / 右预览之间的拖动分隔条 */
.quote-splitter {
  position: relative;
  cursor: col-resize;
  background: transparent;
  touch-action: none;
}

.quote-splitter::before {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  left: 50%;
  width: 1px;
  transform: translateX(-50%);
  background: rgba(20, 40, 32, 0.12);
  transition: background 140ms ease, width 140ms ease;
}

.quote-splitter:hover::before,
body.is-splitting .quote-splitter::before {
  width: 2px;
  background: rgba(15, 107, 79, 0.55);
}

.quote-splitter::after {
  content: '';
  position: absolute;
  top: 50%;
  left: 50%;
  width: 4px;
  height: 46px;
  transform: translate(-50%, -50%);
  border-radius: 2px;
  background: rgba(20, 40, 32, 0.14);
}

body.is-splitting {
  cursor: col-resize;
  user-select: none;
}

body.is-splitting * {
  cursor: col-resize !important;
}
'''
    io.open(p, 'w', encoding='utf-8', newline='').write(s)
    print('css added')

# ---------- app.js：拖动逻辑 ----------
p = root + 'src/app.js'
s = io.open(p, encoding='utf-8').read()

if 'function initQuoteSplitter' not in s:
    fn = '''
/* 报价 / PI / 出口单据三块工作台，左右两栏中间加可拖动分隔条。
 * 宽度按像素记在本机，双击分隔条恢复默认；窄屏下自动让预览至少留 320px。 */
const SPLIT_KEY = 'yanjie:quote:split';

function readSplitWidth() {
  const raw = Number(window.localStorage.getItem(SPLIT_KEY));
  return Number.isFinite(raw) && raw > 0 ? raw : 0;
}

function applyQuoteSplit(space, width) {
  if (!space) return;
  const total = space.getBoundingClientRect().width || 0;
  if (!total) return;
  const minLeft = Math.min(420, Math.round(total * 0.42));
  const maxLeft = Math.max(minLeft, total - 330);
  const saved = width || readSplitWidth();
  const left = Math.min(maxLeft, Math.max(minLeft, Math.round(saved || total * 0.52)));
  space.style.gridTemplateColumns = `${left}px 10px minmax(0, 1fr)`;
}

function initQuoteSplitter() {
  const spaces = Array.from(document.querySelectorAll('[data-quote-pane]'));
  if (!spaces.length) return;
  for (const space of spaces) {
    if (!space.querySelector(':scope > .quote-splitter')) {
      const bar = document.createElement('div');
      bar.className = 'quote-splitter';
      bar.title = '拖动调整左右宽度，双击恢复默认';
      space.appendChild(bar);

      bar.addEventListener('pointerdown', (event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        bar.setPointerCapture(event.pointerId);
        document.body.classList.add('is-splitting');
        const rect = space.getBoundingClientRect();
        const move = (e) => {
          const total = rect.width;
          const minLeft = Math.min(420, Math.round(total * 0.42));
          const maxLeft = Math.max(minLeft, total - 330);
          const left = Math.min(maxLeft, Math.max(minLeft, Math.round(e.clientX - rect.left)));
          space.style.gridTemplateColumns = `${left}px 10px minmax(0, 1fr)`;
        };
        const up = () => {
          document.body.classList.remove('is-splitting');
          bar.removeEventListener('pointermove', move);
          bar.removeEventListener('pointerup', up);
          const left = parseFloat(space.style.gridTemplateColumns) || 0;
          if (left > 0) {
            try { window.localStorage.setItem(SPLIT_KEY, String(Math.round(left))); } catch { /* 忽略 */ }
          }
        };
        bar.addEventListener('pointermove', move);
        bar.addEventListener('pointerup', up);
      });

      bar.addEventListener('dblclick', () => {
        try { window.localStorage.removeItem(SPLIT_KEY); } catch { /* 忽略 */ }
        applyQuoteSplit(space, 0);
      });
    }
  }
  spaces.forEach((space) => applyQuoteSplit(space, 0));
}

window.addEventListener('resize', () => {
  Array.from(document.querySelectorAll('[data-quote-pane]')).forEach((space) => applyQuoteSplit(space, readSplitWidth()));
});
'''
    anchor = 'async function openSettings() {'
    if anchor not in s:
        raise SystemExit('app anchor missing')
    s = s.replace(anchor, fn + '\n' + anchor, 1)

    # 启动时初始化
    boot = "function boot() {"
    if boot in s:
        s = s.replace(boot, "function boot() {\n  initQuoteSplitter();", 1)
    io.open(p, 'w', encoding='utf-8', newline='').write(s)
    print('js added')
else:
    print('js already present')
