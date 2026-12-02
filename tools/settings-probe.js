/* 设置页探针：检查印章/LOGO 分区是否重复、库是否加载、卡片是否渲染 */
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1440,
    height: 940,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'electron', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true,
    },
  });
  const errors = [];
  win.webContents.on('console-message', (event) => {
    const msg = (event && event.message) || '';
    if (msg) errors.push(String(msg).slice(0, 160));
  });
  await win.loadFile(path.join(__dirname, '..', 'src', 'index.html'));
  for (let i = 0; i < 40; i += 1) {
    if (await win.webContents.executeJavaScript('Boolean(window.__YJ_TEST__ && window.__YJ_TEST__.isReady())')) break;
    await sleep(400);
  }
  await win.webContents.executeJavaScript('window.__YJ_TEST__.openSettings()');
  await sleep(700);

  const report = await win.webContents.executeJavaScript(`(function(){
    const ids = ['sealGrid','sealFile','sealUpload','sealStatus','logoGrid','logoFile','logoUpload','logoStatus'];
    const dup = {};
    for (const id of ids) dup[id] = document.querySelectorAll('#' + id).length;
    const sections = Array.prototype.slice.call(document.querySelectorAll('#yanjieSettingsModal .settings-section h3')).map(function(h){ return h.textContent; });
    return {
      modules: { seals: typeof window.YanJieSeals, logos: typeof window.YanJieLogos },
      builtin: { seals: (window.YANJIE_BUILTIN_SEALS || []).length, logos: (window.YANJIE_BUILTIN_LOGOS || []).length },
      cards: {
        sealGrid: document.querySelectorAll('#sealGrid .seal-card').length,
        logoGrid: document.querySelectorAll('#logoGrid .seal-card').length,
      },
      dup: dup,
      sections: sections,
    };
  })()`);
  console.log('REPORT ' + JSON.stringify(report, null, 2));
  console.log('CONSOLE ' + JSON.stringify(errors.slice(0, 6)));
  const shot = await win.webContents.capturePage();
  fs.writeFileSync(path.join(__dirname, '..', 'settings-shot.png'), shot.toPNG());
  app.quit();
}).catch((error) => {
  console.error('FAILED', error);
  app.exit(1);
});
