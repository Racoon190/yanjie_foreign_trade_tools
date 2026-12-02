/* 出口单据页签截图：用于人工核对版式 */
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1440,
    height: 940,
    show: true,
    frame: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'electron', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true,
      backgroundThrottling: false,
    },
  });
  await win.loadFile(path.join(__dirname, '..', 'src', 'index.html'));
  for (let i = 0; i < 40; i += 1) {
    const ready = await win.webContents.executeJavaScript(
      'Boolean(window.__YJ_TEST__ && window.__YJ_TEST__.isReady())'
    );
    if (ready) break;
    await sleep(500);
  }
  await win.webContents.executeJavaScript(`(async function(){
    window.__YJ_TEST__.activate('quote');
    window.PIApp.setData({
      buyer: 'Al Noor Trading LLC', buyerAddress: 'Jebel Ali, Dubai, UAE',
      piNo: 'PI-20261202-778', date: '2026-12-02', tradeTerm: 'CIF',
      portLoading: 'Qingdao, China', portDestination: 'Jebel Ali, UAE',
      payment: '30% T/T deposit, balance before shipment',
      packages: 6, grossWeight: 18000, volume: 42, freight: 2600, insurance: 120,
      items: [
        { description: 'Hot-rolled Steel Plate Q235B', spec: '3.0mm x 1500mm x 6000mm', hsCode: '7208.51', qty: 20, unit: '吨', unitPrice: 520 },
        { description: 'Prefab Container House', spec: '6m x 3m, sandwich panel, with doors and windows', hsCode: '9406.00', qty: 2, unit: '套', unitPrice: 4800 }
      ]
    });
    window.PIApp.setTab('doc');
    window.DocApp.setState({ vessel: 'COSCO SHIPPING ARIES', voyage: 'V.021E', etd: '2026-12-20', eta: '2027-01-15', blNo: 'COSU6123456789', packageType: 'PALLET' });
  })()`);
  await sleep(1500);
  const shot = await win.webContents.capturePage();
  fs.writeFileSync(path.join(__dirname, '..', 'doc-pane.png'), shot.toPNG());
  console.log('saved doc-pane.png');
  app.quit();
}).catch((error) => {
  console.error('FAILED', error);
  app.exit(1);
});
