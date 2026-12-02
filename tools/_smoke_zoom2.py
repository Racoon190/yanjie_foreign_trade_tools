import io
import re

p = 'C:/Users/Administrator/AccioWork/2026-12-02-11-17-52-734-121b6da7/repo/electron/main.js'
s = io.open(p, encoding='utf-8').read()

start = s.find("  // 预览 Ctrl + 滚轮缩放")
end = s.find("  // 银行信息粘贴解析")
if start < 0 or end < 0:
    raise SystemExit('zoom assertion block missing')

block = '''  // 预览缩放：按钮 + Ctrl 滚轮 + 快捷键都要能改纸张 zoom，并记住比例
  await runCheck(
    'preview-zoom',
    `(async function () {
      const wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
      window.__YJ_TEST__.activate('quote');
      window.PIApp.setTab('quote');
      try { window.localStorage.removeItem('yanjie:preview:zoom'); } catch (e) {}
      await wait(300);

      const pane = document.querySelector('[data-quote-pane="quote"]');
      const plus = pane.querySelector('[data-zoom="in"]');
      const minus = pane.querySelector('[data-zoom="out"]');
      const labelFor = function () { return pane.querySelector('[id^="previewZoomLabel"]').textContent; };
      const paperZoom = function () { var p = pane.querySelector('.quote-paper'); return p ? p.style.zoom : ''; };

      if (!plus || !minus) return { ok: false, error: 'no zoom buttons' };
      plus.click();
      await wait(150);
      const afterPlus = { zoom: paperZoom(), label: labelFor() };
      plus.click();
      await wait(150);
      const afterTwo = paperZoom();
      minus.click();
      minus.click();
      await wait(150);
      const afterReset = { zoom: paperZoom(), label: labelFor() };

      // Ctrl + 滚轮（走 document 捕获监听）
      const area = pane.querySelector('.quote-paper-scroll');
      const rect = area.getBoundingClientRect();
      const wheel = new WheelEvent('wheel', {
        deltaY: -120, ctrlKey: true, bubbles: true, cancelable: true,
        clientX: Math.round(rect.x + rect.width / 2), clientY: Math.round(rect.y + rect.height / 2),
      });
      area.dispatchEvent(wheel);
      await wait(150);
      const afterWheel = { zoom: paperZoom(), label: labelFor(), saved: window.localStorage.getItem('yanjie:preview:zoom') || '' };

      try { window.localStorage.removeItem('yanjie:preview:zoom'); } catch (e) {}
      var paper = pane.querySelector('.quote-paper');
      if (paper) paper.style.zoom = '';

      return {
        ok:
          afterPlus.zoom === '1.1' && afterPlus.label === '110%' &&
          afterTwo === '1.2' && afterReset.zoom === '' && afterReset.label === '100%' &&
          afterWheel.zoom === '1.1' && afterWheel.saved === '1.10',
        afterPlus: afterPlus,
        afterTwo: afterTwo,
        afterReset: afterReset,
        afterWheel: afterWheel,
      };
    })()`
  );

'''

s = s[:start] + block + s[end:]
io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('ok')
