import io

root = 'C:/Users/Administrator/AccioWork/2026-12-02-11-17-52-734-121b6da7/repo/'

# ---- app.js：改成 document 级监听 + 记录 Ctrl 按住状态 ----
p = root + 'src/app.js'
s = io.open(p, encoding='utf-8').read()

start = s.find('function initPreviewZoom() {')
end = s.find('\n}\n', start) + 3
if start < 0 or end < 3:
    raise SystemExit('initPreviewZoom missing')

new_fn = '''let ctrlHeld = false;

function initPreviewZoom() {
  if (window.__YJ_ZOOM_BOUND__) {
    applyPreviewZoom();
    return;
  }
  window.__YJ_ZOOM_BOUND__ = true;

  // 有些输入通道的 wheel 事件不带 ctrlKey，自己记 Ctrl 是否按住更稳
  window.addEventListener('keydown', (e) => { if (e.key === 'Control') ctrlHeld = true; }, true);
  window.addEventListener('keyup', (e) => { if (e.key === 'Control') ctrlHeld = false; }, true);

  document.addEventListener(
    'wheel',
    (event) => {
      const area = event.target && event.target.closest ? event.target.closest('.quote-paper-scroll') : null;
      if (!area) return;
      if (!event.ctrlKey && !ctrlHeld) return;
      event.preventDefault();
      const step = event.deltaY > 0 ? -0.1 : 0.1;
      const next = Math.min(2, Math.max(0.5, Math.round((previewZoomValue() + step) * 100) / 100));
      try {
        window.localStorage.setItem(PREVIEW_ZOOM_KEY, next.toFixed(2));
      } catch {
        /* 忽略 */
      }
      applyPreviewZoom(next);
    },
    { passive: false, capture: true }
  );

  applyPreviewZoom();
}
'''
s = s[:start] + new_fn + s[end:]
io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('app patched')

# ---- main.js：wheel 事件补 wheelTicksY，并在缩放后多等一会儿 ----
p = root + 'electron/main.js'
s = io.open(p, encoding='utf-8').read()
old = "win.webContents.sendInputEvent({ type: 'mouseWheel', x: point.x, y: point.y, deltaY: -120, modifiers: ['control'], canScroll: false });"
new = "win.webContents.sendInputEvent({ type: 'mouseWheel', x: point.x, y: point.y, deltaY: -120, wheelTicksY: -1, modifiers: ['control'], canScroll: false });"
if old not in s:
    raise SystemExit('wheel line missing')
s = s.replace(old, new, 1)
s = s.replace("""      await delay(400);
      const zoomed = await win.webContents.executeJavaScript(""",
"""      await delay(700);
      const zoomed = await win.webContents.executeJavaScript(""", 1)
io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('main patched')
