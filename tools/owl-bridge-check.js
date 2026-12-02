/* 在真实扩展页面里打一次本地桥接，验证 PNA 预检不再拦请求 */
const { app, BrowserWindow, session } = require('electron');
const path = require('path');
const bridge = require('../electron/accio-bridge');

const EXT = path.join(__dirname, '..', 'extensions', 'owl-translate');

app.whenReady().then(async () => {
  const started = await bridge.start({ port: 47821, token: '' });
  console.log('BRIDGE ' + JSON.stringify(started));

  const ses = session.fromPartition('persist:owl-bridge-check');
  const ext = await ses.loadExtension(EXT, { allowFileAccess: true });
  const id = ext && (ext.id || ext);
  console.log('EXT_ID ' + id);

  const win = new BrowserWindow({
    show: false,
    webPreferences: { session: ses, contextIsolation: true },
  });
  await win.loadURL(`chrome-extension://${id}/popup.html`);
  await new Promise((r) => setTimeout(r, 600));

  const result = await win.webContents.executeJavaScript(`
    (async function () {
      try {
        const res = await fetch('http://127.0.0.1:47821/health');
        const body = await res.json();
        return { ok: res.ok, status: res.status, tools: body.gateway && body.gateway.tools, reachable: body.gateway && body.gateway.reachable };
      } catch (error) {
        return { ok: false, error: String(error && error.message) };
      }
    })()
  `);

  console.log('EXT_FETCH ' + JSON.stringify(result));
  bridge.stop();
  app.quit();
});
