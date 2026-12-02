import io

p = 'C:/Users/Administrator/AccioWork/2026-12-02-11-17-52-734-121b6da7/repo/electron/main.js'
s = io.open(p, encoding='utf-8').read()

anchor = "  // 银行信息粘贴解析"
if anchor not in s:
    raise SystemExit('anchor missing')

block = '''  // 预览 Ctrl + 滚轮缩放：纸张 zoom 要跟着变，并记住比例
  {
    try {
      await win.webContents.executeJavaScript(
        `(function () {
          window.__YJ_TEST__.activate('quote');
          window.PIApp.setTab('quote');
          try { window.localStorage.removeItem('yanjie:preview:zoom'); } catch {}
        })()`
      );
      await delay(600);
      const point = await win.webContents.executeJavaScript(
        `(function () {
          const area = document.querySelector('[data-quote-pane="quote"] .quote-paper-scroll');
          const r = area.getBoundingClientRect();
          return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
        })()`
      );
      win.webContents.sendInputEvent({ type: 'mouseMove', x: point.x, y: point.y });
      win.webContents.sendInputEvent({ type: 'mouseWheel', x: point.x, y: point.y, deltaY: -120, modifiers: ['control'], canScroll: false });
      await delay(400);
      const zoomed = await win.webContents.executeJavaScript(
        `(function () {
          const paper = document.querySelector('[data-quote-pane="quote"] .quote-paper');
          return { zoom: paper ? paper.style.zoom : '', saved: window.localStorage.getItem('yanjie:preview:zoom') || '' };
        })()`
      );
      // 还原
      await win.webContents.executeJavaScript(
        `(function () {
          try { window.localStorage.removeItem('yanjie:preview:zoom'); } catch {}
          const paper = document.querySelector('[data-quote-pane="quote"] .quote-paper');
          if (paper) paper.style.zoom = '';
        })()`
      );
      assertions.push({
        name: 'preview-zoom',
        ok: Boolean(zoomed.zoom && Number(zoomed.saved) > 1),
        value: zoomed,
      });
      console.log('[smoke] check preview-zoom: ' + JSON.stringify(zoomed));
    } catch (error) {
      assertions.push({ name: 'preview-zoom', ok: false, error: String(error && error.message) });
    }
  }

'''

s = s.replace(anchor, block + anchor, 1)
io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('ok')
