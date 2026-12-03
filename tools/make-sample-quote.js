'use strict';

// 生成一张「QUOTATION / 報價單」样张（用于验收图生模板）。
// 用法：npx electron tools/make-sample-quote.js <输出 png>

const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const HTML = `<!doctype html><html><head><meta charset="utf-8" />
<style>
  * { box-sizing: border-box; }
  body { margin: 0; padding: 28px 26px; width: 707px; font-family: "Times New Roman", SimSun, serif; color: #111; }
  h1 { text-align: center; margin: 0; font-size: 26px; letter-spacing: 2px; }
  h2 { text-align: center; margin: 2px 0 14px; font-size: 17px; letter-spacing: 6px; font-weight: 400; }
  table { width: 100%; border-collapse: collapse; }
  td, th { border: 1px solid #333; padding: 5px 6px; font-size: 10.5px; vertical-align: top; }
  .head td { height: 96px; width: 50%; }
  .lbl { font-weight: 700; }
  .no-border td { border: none; padding: 0; }
  .items th { background: #f2f2f2; text-align: center; font-size: 10.5px; }
  .items td { height: 34px; }
  .items .c { text-align: center; }
  .items .r { text-align: right; }
  .total td { font-weight: 700; }
  .small { font-size: 10px; line-height: 1.55; }
  .sig { height: 190px; }
</style></head><body>
  <h1>QUOTATION</h1>
  <h2>報價單</h2>
  <table class="head">
    <tr>
      <td>
        <div class="lbl">From:</div>
        <div class="small">BEIJING U2BRIDGE INTERNATIONAL CO.,LTD<br />
        6F TO WER 2 WEST PROSPER CENTER, NO.5 GUANGHUA ROAD,<br />
        CHAOYANG, DISTRICT, BEIJING R.P.CHINA<br />
        TEL: 86-010-85731405 FAX: 86-010-59673835<br />
        E-Mail: karen@u2bridge.com</div>
        <div class="lbl" style="margin-top:8px">To:</div>
        <div class="small">AL NOOR TRADING LLC<br />12 MARINA ROAD, LAGOS, NIGERIA</div>
      </td>
      <td>
        <div class="lbl">Reference No:</div>
        <div class="small">WANCHI-Q-20261203-001</div>
        <div class="lbl" style="margin-top:10px">Quotation Date:</div>
        <div class="small">2026-12-03</div>
        <div class="lbl" style="margin-top:10px">Quotation Validity:</div>
        <div class="small">15 days</div>
        <div class="lbl" style="margin-top:10px">Other References:</div>
        <div class="small">&nbsp;</div>
      </td>
    </tr>
  </table>
  <table class="items">
    <tr><th style="width:7%">No.</th><th style="width:34%">Description of Goods</th><th style="width:17%">Picture</th><th style="width:11%">Quantity</th><th style="width:8%">Unit</th><th style="width:11%">Unit Price (FOB)</th><th style="width:12%">Amount</th></tr>
    <tr><td class="c">1</td><td>HOWO 6x4 Tractor Truck 371HP, China V</td><td></td><td class="c">2</td><td class="c">PCS</td><td class="r">US$0.00</td><td class="r">US$0.00</td></tr>
    <tr><td class="c">2</td><td>Semi Trailer 3 Axle 40FT, 12R22.5 Tyre</td><td></td><td class="c">3</td><td class="c">PCS</td><td class="r">US$0.00</td><td class="r">US$0.00</td></tr>
    <tr class="total"><td colspan="6" class="r">TOTAL:</td><td class="r">US$0.00</td></tr>
  </table>
  <table>
    <tr>
      <td style="width:50%">
        <div class="lbl">Amount Chargeable:</div>
        <div class="small">US DOLLARS</div>
        <div class="lbl" style="margin-top:8px">Shipment and Packing:</div>
        <div class="small">Shipment: FOB, Ship to appointed forwarder<br />Packing: Neutral cartons or customized packaging</div>
      </td>
      <td style="width:50%">
        <div class="lbl">Delivery Time:</div>
        <div class="small">10 days upon confirmation of purchasing and payment</div>
        <div class="lbl" style="margin-top:8px">Payment Terms:</div>
        <div class="small">T/T advance. 50% before production, balance 50% before shipment.</div>
      </td>
    </tr>
  </table>
  <table>
    <tr>
      <td style="width:50%">
        <div class="lbl">Bank Details:</div>
        <div class="small">1. Beneficiary Bank: BANK OF CHINA JINAN BRANCH<br />2. SWIFT BIC: BKCHCNBJ500<br />3. Bank Address: 59 LUO YUAN STREET, JINAN, CHINA<br />4. Beneficiary's Name: SHANDONG WANCHI GROUP CO., LTD.<br />5. A/C No. USD: 2280 1234 5678</div>
      </td>
      <td style="width:50%" class="sig">
        <div class="lbl">SIGNATURE &amp; DATE:</div>
        <div class="small" style="margin-top:8px">SEALER:<br />SHANDONG WANCHI GROUP CO., LTD.</div>
        <div class="small" style="margin-top:26px">By: ______________________</div>
        <div class="small" style="margin-top:10px">Name: RACYN</div>
        <div class="small">Title: EXPORT MANAGER</div>
        <div class="small">Date: 2026-12-03</div>
      </td>
    </tr>
  </table>
  <table>
    <tr><td>
      <div class="lbl">Remark and Declaration:</div>
      <div class="small">1. We certify that this invoice is in all respects true and correct both as regards to the price and description of the goods referred herein.<br />
      2. The invoice should be filled with in English and priced in U.S.dollar.<br />
      3. We hereby certify that the above mentioned goods are of China Origin.</div>
    </td></tr>
  </table>
</body></html>`;

app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  const out = path.resolve(process.argv[2] || 'tools/sample-quotation.png');
  const win = new BrowserWindow({
    width: 760,
    height: 1100,
    show: false,
    webPreferences: { offscreen: false, sandbox: false },
    useContentSize: true,
  });
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(HTML)}`);
  await new Promise((resolve) => setTimeout(resolve, 350));
  const image = await win.webContents.capturePage();
  // 放大 2 倍，模拟扫描件的分辨率（OCR 对 700px 宽的小字识别率很低）
  const bigger = image.resize({ width: 1414, height: Math.round(image.getSize().height * 2), quality: 'best' });
  fs.writeFileSync(out, bigger.toPNG());
  console.log('written', out, bigger.getSize().width + 'x' + bigger.getSize().height);
  app.exit(0);
});
