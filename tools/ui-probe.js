/* 快速探针：直接加载界面，检查模板按钮与弹窗是否可用（不依赖打包/烟雾） */
const { app, BrowserWindow } = require('electron');
const path = require('path');

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    show: false,
    webPreferences: { contextIsolation: false, nodeIntegration: false },
  });
  win.webContents.on('console-message', (_e, _level, message) => {
    if (/yanjie|template|error/i.test(message)) console.log('CONSOLE ' + message.slice(0, 200));
  });
  await win.loadFile(path.join(__dirname, '..', 'src', 'index.html'));
  await new Promise((r) => setTimeout(r, 2500));

  const before = await win.webContents.executeJavaScript(`
    ({
      lib: Boolean(window.YanJieTemplates),
      ui: Boolean(window.YanJieTplUI),
      btn: Boolean(document.getElementById('quoteTplChange')),
      modal: Boolean(document.getElementById('tplModal')),
      hidden: document.getElementById('tplModal') ? document.getElementById('tplModal').hidden : null,
      ready: Boolean(window.__YJ_TEST__ && window.__YJ_TEST__.isReady()),
    })
  `);
  console.log('BEFORE ' + JSON.stringify(before));

  const after = await win.webContents.executeJavaScript(`
    (function () {
      try {
        const btn = document.getElementById('quoteTplChange');
        if (!btn) return { error: 'no button' };
        btn.click();
        const modal = document.getElementById('tplModal');
        return {
          clicked: true,
          hidden: modal ? modal.hidden : null,
          cards: document.querySelectorAll('#tplGrid .tpl-card').length,
        };
      } catch (error) {
        return { error: String(error && error.message) };
      }
    })()
  `);
  console.log('AFTER ' + JSON.stringify(after));
  app.quit();
});
