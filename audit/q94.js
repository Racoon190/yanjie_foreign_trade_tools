/* #94 真机探针：卡车版分层价接入后，API 是否按引擎口径出数。
 * 跑法：node audit/q94.js
 */
'use strict';

const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO = path.join(__dirname, '..');
const ELECTRON = path.join(REPO, 'node_modules', 'electron', 'dist', 'electron.exe');
const PORT = 9336;

const DRAFT = {
  quoteNo: 'WANCHI-T-Q20261207001',
  date: '2026-12-07',
  currency: 'CAD',
  rates: { CAD: 4.6858, USD: 6.6685 },
  tradeTerm: 'CIF',
  customer: 'Gary Cormier',
  contact: 'Gary Cormier',
  portLoading: 'Qingdao, China',
  country: 'Canada',
  destination: 'Halifax',
  profitRate: 0,
  discountRate: 0,
  fees: { domestic: 0, freight: 0, insurance: 0, other: 0, duty: 0 },
  insuranceCalc: { enabled: false, markupPct: 110, ratePermille: 1 },
  truckPricing: {
    priceSource: 'factory',
    priceCny: 424000,
    priceIncludesCert: false,
    portGlueUseDetail: true,
    portGlueRt: 0,
    portGlueBl: 2,
    portGlueTicket: 1,
    volumeCbm: 166,
    weightTon: 50,
    unitFreightUsd: 220,
    freightQty: 1,
    destPortCharges: 1000,
    importClearance: 2000,
    destTax: 5000,
    destTrucking: 3000,
  },
  freightCalc: { enabled: true, mode: 'wm', rows: { sku1: { vol: 166, wt: 50, rate: 220 } } },
  items: [{ id: 'sku1', name: 'SANY STC800', qty: 1, unit: '台', mode: 'price', price: 144352.93 }],
};

const EXPR = `(() => {
  const tp = window.QuoteApp.getTruckPrice();
  return JSON.stringify({
    mode: tp.mode, applicable: tp.applicable, currency: tp.currency,
    rate: tp.rate, usdRate: tp.usdRate,
    ok: tp.ok, warnings: tp.warnings,
    totals: tp.totals,
    insurance: tp.insurance, sea: tp.sea, portGlue: tp.portGlue,
    layers: (tp.layers || []).map(l => ({ key: l.key, amount: l.amount, parts: l.parts })),
    pricingRoundTrip: window.QuoteApp.setTruckPricing({ inlandFreightCny: 6000 }).inlandFreightCny,
    afterPatchFOB: (window.QuoteApp.getTruckPrice().totals || {}).FOB,
    rtAutoFilled: tp.rtAutoFilled,
    rtZeroCase: (function(){
      const base = window.QuoteApp.getTruckPrice().totals || {};
      const z = window.QuoteApp.setTruckPricing({ portGlueUseDetail: true, portGlueRt: 0, portGlueBl: 2, portGlueTicket: 1 });
      const after = window.QuoteApp.getTruckPrice();
      return { baseFOB: base.FOB, glueTotal: after.portGlue.total, incomplete: after.portGlue.incomplete, reason: after.portGlue.reason, FOB: (after.totals||{}).FOB, warns: after.warnings };
    })(),
  });
})()`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const getJson = (url) =>
  new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => {
        try {
          resolve(JSON.parse(body));
        } catch (e) {
          reject(e);
        }
      });
    });
    req.on('error', reject);
    req.setTimeout(3000, () => req.destroy(new Error('timeout')));
  });

async function waitTarget(deadlineMs) {
  const until = Date.now() + deadlineMs;
  while (Date.now() < until) {
    try {
      const list = await getJson(`http://127.0.0.1:${PORT}/json/list`);
      const page = (list || []).find((t) => t.type === 'page' && /index\.html/.test(String(t.url || '')));
      if (page && page.webSocketDebuggerUrl) return page;
    } catch {
      /* 还没起来 */
    }
    await sleep(300);
  }
  return null;
}

function rpc(ws) {
  let id = 0;
  const pending = new Map();
  ws.addEventListener('message', (ev) => {
    let m;
    try {
      m = JSON.parse(ev.data);
    } catch {
      return;
    }
    if (m.id && pending.has(m.id)) {
      const { resolve, reject } = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) reject(new Error(JSON.stringify(m.error)));
      else resolve(m.result);
    }
  });
  return (method, params) =>
    new Promise((resolve, reject) => {
      const mid = ++id;
      pending.set(mid, { resolve, reject });
      ws.send(JSON.stringify({ id: mid, method, params: params || {} }));
      setTimeout(() => {
        if (pending.has(mid)) {
          pending.delete(mid);
          reject(new Error(`CDP timeout: ${method}`));
        }
      }, 20000);
    });
}

(async () => {
  const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'q94-ud-'));
  const child = spawn(ELECTRON, ['.', `--remote-debugging-port=${PORT}`], {
    cwd: REPO,
    env: { ...process.env, YANJIE_USER_DATA: ud },
    stdio: 'ignore',
  });
  let out = null;
  try {
    const page = await waitTarget(45000);
    if (!page) throw new Error('CDP target not found');
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((res, rej) => {
      ws.addEventListener('open', res);
      ws.addEventListener('error', rej);
      setTimeout(() => rej(new Error('ws open timeout')), 15000);
    });
    const send = rpc(ws);
    await send('Page.enable');
    const boot = [
      `try{localStorage.setItem('yanjie:mode:v1','truck');}catch(e){}`,
      `try{localStorage.setItem('yj.quote.truck.current', ${JSON.stringify(JSON.stringify(DRAFT))});}catch(e){}`,
    ].join('\n');
    await send('Page.addScriptToEvaluateOnNewDocument', { source: boot });
    send('Page.reload', {}).catch(() => {});
    await sleep(3800);
    const res = await send('Runtime.evaluate', { expression: EXPR, returnByValue: true });
    if (res.exceptionDetails) {
      throw new Error('eval: ' + JSON.stringify(res.exceptionDetails.exception || res.exceptionDetails));
    }
    out = JSON.parse(res.result.value);
    ws.close();
  } catch (e) {
    out = { error: String((e && e.message) || e) };
  } finally {
    try {
      spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } catch {
      /* ignore */
    }
    await sleep(600);
    try {
      fs.rmSync(ud, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
  console.log(JSON.stringify(out, null, 2));
  process.exit(out && !out.error ? 0 : 1);
})();
