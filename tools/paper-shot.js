/* 按 A4 宽度渲染单据纸张并截图：用的是与 PDF 相同的那份 CSS */
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  const main = new BrowserWindow({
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
  await main.loadFile(path.join(__dirname, '..', 'src', 'index.html'));
  for (let i = 0; i < 40; i += 1) {
    const ready = await main.webContents.executeJavaScript('Boolean(window.__YJ_TEST__ && window.__YJ_TEST__.isReady())');
    if (ready) break;
    await sleep(400);
  }
  await main.webContents.executeJavaScript(`(async function(){
    window.__YJ_TEST__.activate('quote');
    window.PIApp.setData({
      buyer: 'Al Noor Trading LLC', buyerAddress: 'Plot 12, Jebel Ali Free Zone, Dubai, UAE',
      buyerContact: 'Ahmed Al Noor', buyerPhone: '+971 50 123 4567', buyerEmail: 'ahmed@alnoor.example',
      piNo: 'PI-20261202-229', date: '2026-12-02', tradeTerm: 'CIF',
      portLoading: 'Qingdao, China', portDestination: 'Lagos, Nigeria',
      payment: '20% T/T deposit, balance before shipment',
      delivery: 'Within 30 days after receipt of deposit',
      packages: 2, grossWeight: 9200, volume: 46, freight: 2600, insurance: 120,
      warranty: '12 months or 20,000km, whichever comes first',
      remarks: 'Packing: shipped in containers, 2 units per 40HQ.',
      items: [{ description: 'HOWO 6x4 Dump Truck', spec: '371hp, 20CBM, Euro V', hsCode: '8704.23', qty: 2, unit: '辆', unitPrice: 52000 }],
    });
    window.PIApp.setTab('pi');
  })()`);
  await sleep(1200);

  const html = await main.webContents.executeJavaScript(`(function(){
    const paper = document.getElementById('piPaper');
    if (!paper) return '';
    return '<!DOCTYPE html><html><head><meta charset="utf-8"><style>' +
      (window.YANJIE_PAPER_CSS || '') +
      ' body{margin:0;background:#fff}</style></head><body>' + paper.outerHTML + '</body></html>';
  })()`);

  const shotWin = new BrowserWindow({ width: 900, height: 1300, useContentSize: true, show: false });
  shotWin.setContentSize(794, 1123);
  await shotWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  await sleep(700);
  const geometry = await shotWin.webContents.executeJavaScript(`(function(){
    const el = document.querySelector('.quote-paper, .paper, .doc-paper');
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return {
      viewport: window.innerWidth,
      width: Math.round(r.width), left: Math.round(r.left), top: Math.round(r.top),
      paddingLeft: cs.paddingLeft, paddingRight: cs.paddingRight, boxSizing: cs.boxSizing,
      scrollWidth: document.documentElement.scrollWidth,
    };
  })()`);
  console.log('geometry', JSON.stringify(geometry));
  const image = await shotWin.webContents.capturePage();
  fs.writeFileSync(path.join(__dirname, '..', 'paper-shot.png'), image.toPNG());
  console.log('saved paper-shot.png', html.length);
  app.quit();
}).catch((error) => {
  console.error('FAILED', error);
  app.exit(1);
});
