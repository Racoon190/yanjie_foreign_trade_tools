/* 在真实 Chromium 里跑一遍猫头鹰扩展脚本，验证「收到翻译 + 发出预览」两条链路 */
const { app, BrowserWindow } = require('electron');
const path = require('path');

app.commandLine.appendSwitch('no-sandbox');

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 760,
    height: 620,
    show: false,
    webPreferences: { contextIsolation: false, nodeIntegration: false },
  });
  await win.loadFile(path.join(__dirname, 'owl-harness', 'index.html'));

  let result = null;
  for (let i = 0; i < 40; i += 1) {
    result = await win.webContents.executeJavaScript('window.__RESULT__');
    if (result) break;
    await new Promise((r) => setTimeout(r, 500));
  }

  const ok =
    result &&
    result.bar === true &&
    result.incomingHasCjk === true &&
    result.previewVisible === true &&
    result.previewIsEnglish === true &&
    result.purple === true &&
    result.enterSentTranslation === true &&
    /尼日利亚/.test(result.clockText || '');

  console.log('OWL_RESULT ' + JSON.stringify({ ok: Boolean(ok), ...result }));
  app.quit();
});
