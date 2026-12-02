/* 分隔条探针：真实鼠标拖动，确认左右栏宽度变化并落盘 */
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1440,
    height: 940,
    show: true,
    webPreferences: {
      preload: path.join(__dirname, '..', 'electron', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true,
    },
  });
  await win.loadFile(path.join(__dirname, '..', 'src', 'index.html'));
  for (let i = 0; i < 40; i += 1) {
    if (await win.webContents.executeJavaScript('Boolean(window.__YJ_TEST__ && window.__YJ_TEST__.isReady())')) break;
    await sleep(400);
  }
  await win.webContents.executeJavaScript("window.__YJ_TEST__.activate('quote')");
  await sleep(800);

  const read = () =>
    win.webContents.executeJavaScript(`(function(){
      const space = document.querySelector('[data-quote-pane="quote"]');
      const bar = space && space.querySelector(':scope > .quote-splitter');
      if (!bar) return { bar: false };
      const r = bar.getBoundingClientRect();
      return {
        bar: true,
        cols: space.style.gridTemplateColumns,
        x: Math.round(r.x + r.width / 2),
        y: Math.round(r.y + r.height / 2),
        width: Math.round(space.getBoundingClientRect().width),
        saved: window.localStorage.getItem('yanjie:quote:split') || '',
      };
    })()`);

  const before = await read();
  if (!before.bar) {
    console.log('RESULT ' + JSON.stringify({ ok: false, reason: 'no splitter' }));
    app.quit();
    return;
  }
  win.webContents.sendInputEvent({ type: 'mouseMove', x: before.x, y: before.y });
  win.webContents.sendInputEvent({ type: 'mouseDown', x: before.x, y: before.y, button: 'left', clickCount: 1 });
  for (let dx = 20; dx <= 160; dx += 20) {
    win.webContents.sendInputEvent({ type: 'mouseMove', x: before.x + dx, y: before.y, button: 'left' });
    await sleep(40);
  }
  win.webContents.sendInputEvent({ type: 'mouseUp', x: before.x + 160, y: before.y, button: 'left', clickCount: 1 });
  await sleep(400);
  const after = await read();

  const shot = await win.webContents.capturePage();
  fs.writeFileSync(path.join(__dirname, '..', 'split-shot.png'), shot.toPNG());
  console.log('RESULT ' + JSON.stringify({ ok: before.cols !== after.cols && Number(after.saved) > 0, before, after }));
  app.quit();
}).catch((error) => {
  console.error('FAILED', error);
  app.exit(1);
});
