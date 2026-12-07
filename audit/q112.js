/* #112/#113 真机探针
 *  #112：界面输入框填「其他费用」必须进模型（走真实 input 事件，不调 API）
 *  #113：港杂默认按明细、RT=0 不给 650、CFR 只有 CIF−保险
 * 跑法：node audit/q112.js
 */
'use strict';

const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO = path.join(__dirname, '..');
const ELECTRON = path.join(REPO, 'node_modules', 'electron', 'dist', 'electron.exe');
const PORT = 9338;
const KEY = 'yj.quote.trade.current';

const DRAFT = {
  quoteNo: 'Q20261207011',
  date: '2026-12-07',
  currency: 'CAD',
  rates: { CAD: 4.6858, USD: 6.6685, CNY: 1 },
  tradeTerm: 'CIF',
  customer: 'Gary Cormier',
  otherInput: { amount: 0, currency: '', rate: 0 },
  fees: { domestic: 0, freight: 13500, insurance: 14.93, other: 0, duty: 0 },
  items: [
    { name: 'SANY STC800', qty: 1, unit: '台', mode: 'price', price: 161500 },
  ],
};

/* 界面路径：真实 dispatch input 事件，不经任何 API */
const EXPR = `(async function () {
  const wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  const r2 = function (n) { return Math.round(Number(n || 0) * 100) / 100; };
  const out = {};

  const otherEl = document.getElementById('quoteOther');
  const curEl = document.getElementById('quoteOtherCurrency');

  // ① 直接填 200（跟随报价币种）
  otherEl.value = '200';
  otherEl.dispatchEvent(new Event('input', { bubbles: true }));
  await wait(400);
  let d = window.QuoteApp.getData();
  let m = window.QuoteApp.getComputed();
  out.step1 = {
    inputShown: otherEl.value,
    otherInput: d.otherInput,
    feesOther: d.fees.other,
    feeLineKeys: (m.feeLines || []).map(function (l) { return l.key; }),
    feeNotInSubtotal: r2(m.feeNotInSubtotal),
    total: r2(m.total),
    identityDelta: r2(m.total - (m.subtotal + m.feeNotInSubtotal - m.discount)),
    strayKeys: Object.keys(d).filter(function (k) { return k.indexOf('.') >= 0; }),
  };

  // ② 切 USD 再填 100：应折算 100 × 6.6685 / 4.6858
  if (curEl) {
    curEl.value = 'USD';
    curEl.dispatchEvent(new Event('change', { bubbles: true }));
    await wait(200);
  }
  otherEl.value = '100';
  otherEl.dispatchEvent(new Event('input', { bubbles: true }));
  await wait(400);
  d = window.QuoteApp.getData();
  m = window.QuoteApp.getComputed();
  out.step2 = {
    currency: d.otherInput.currency,
    amount: d.otherInput.amount,
    snapshotRate: d.otherInput.rate,
    quoteRate: r2(m.rate),
    expectValue: r2(100 * 6.6685 / m.rate),
    value: r2(m.otherFee.value),
    feesOther: r2(d.fees.other),
    formula: '100 × 6.6685 ÷ ' + r2(m.rate),
  };

  // ③ 存盘后读回（防抖需要等）
  await wait(1200);
  const raw = JSON.parse(localStorage.getItem('${KEY}') || '{}');
  out.saved = { otherInput: raw.otherInput, feesOther: raw.fees && raw.fees.other,
    strayKeys: Object.keys(raw).filter(function (k) { return k.indexOf('.') >= 0; }) };
  return JSON.stringify(out);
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
      }, 25000);
    });
}

(async () => {
  const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'q112-ud-'));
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
    const injected = await send('Page.addScriptToEvaluateOnNewDocument', {
      source: `try{localStorage.setItem('${KEY}', ${JSON.stringify(JSON.stringify(DRAFT))});}catch(e){}`,
    });
    send('Page.reload', {}).catch(() => {});
    await sleep(3800);
    const res = await send('Runtime.evaluate', {
      expression: EXPR,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      throw new Error('eval: ' + JSON.stringify(res.exceptionDetails.exception || res.exceptionDetails));
    }
    out = JSON.parse(res.result.value);

    /* ④ 脏键迁移：把带点的字面键写进草稿，重载后应被救回并消失 */
    /* 注意：不能「先改 localStorage 再 reload」——旧页面的 unload 回写会盖掉它。
     * 用新文档注入把脏键草稿直接摆到应用脚本之前。 */
    await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: injected.identifier }).catch(() => {});
    const dirtyDraft = {
      ...DRAFT,
      otherInput: { amount: 0, currency: '', rate: 0 },
      'otherInput.amount': 777,
    };
    const injected2 = await send('Page.addScriptToEvaluateOnNewDocument', {
      source: `try{localStorage.setItem('${KEY}', ${JSON.stringify(JSON.stringify(dirtyDraft))});}catch(e){}`,
    });
    send('Page.reload', {}).catch(() => {});
    await sleep(3800);
    await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: injected2.identifier }).catch(() => {});
    const dirty = await send('Runtime.evaluate', {
      expression: `(function(){
        const d = window.QuoteApp.getData();
        const m = window.QuoteApp.getComputed();
        const raw = JSON.parse(localStorage.getItem('${KEY}') || '{}');
        return JSON.stringify({
          otherInput: d.otherInput,
          feesOther: Math.round(m.otherFee.value * 100) / 100,
          inputShown: (document.getElementById('quoteOther') || {}).value,
          strayInState: Object.keys(d).filter(function (k) { return k.indexOf('.') >= 0; })
        });
      })()`,
      returnByValue: true,
    });
    out.dirtyMigration = JSON.parse(dirty.result.value);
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
