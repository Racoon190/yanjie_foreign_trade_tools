/* 把 mock-data/customers.json 里的一套模拟客户灌进言界，出 PI 与商业发票截图。
 * 用法：npx electron tools/seed-mock.js [场景下标，默认 0] */
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const index = Number(process.argv[2] || 0);

app.whenReady().then(async () => {
  const data = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'mock-data', 'customers.json'), 'utf8'));
  const scenario = data.scenarios[index] || data.scenarios[0];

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

  const applied = await win.webContents.executeJavaScript(`(function(){
    const s = ${JSON.stringify(scenario)};
    window.__YJ_TEST__.activate('quote');
    window.PIApp.setData(s.pi);
    if (window.DocApp && s.docs) window.DocApp.setState(s.docs);
    window.PIApp.setTab('pi');
    const computed = window.PIApp.getComputed();
    return { total: computed.total, subtotal: computed.subtotal, buyer: s.pi.buyer };
  })()`);
  await sleep(1200);
  fs.writeFileSync(path.join(__dirname, '..', 'mock-pi.png'), (await win.webContents.capturePage()).toPNG());

  await win.webContents.executeJavaScript("window.PIApp.setTab('doc'); window.DocApp.setDoc('ci');");
  await sleep(1200);
  fs.writeFileSync(path.join(__dirname, '..', 'mock-ci.png'), (await win.webContents.capturePage()).toPNG());

  console.log('SEEDED ' + JSON.stringify({ id: scenario.id, title: scenario.title, applied }));
  app.quit();
}).catch((error) => {
  console.error('FAILED', error);
  app.exit(1);
});
