/* #107 真机探针：其他费用按原币填写 → 折算成报价币种。
 * 三组（CNY→CAD / USD→CAD / EUR→CAD）+ 缺汇率 + 重开草稿是否漂移。
 * 跑法：node audit/q107.js
 */
'use strict';

const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO = path.join(__dirname, '..');
const ELECTRON = path.join(REPO, 'node_modules', 'electron', 'dist', 'electron.exe');
const PORT = 9337;

/* 汇率固定注入，避免主进程刷新干扰：rates[币种] = 1 单位该币种折多少人民币 */
const DRAFT = {
  quoteNo: 'Q20261207009',
  date: '2026-12-07',
  currency: 'CAD',
  rates: { CAD: 4.6858, USD: 6.6685, EUR: 7.8, CNY: 1 },
  tradeTerm: 'CIF',
  customer: 'Gary Cormier',
  otherInput: { amount: 640, currency: 'CNY', rate: 1 },
  fees: { domestic: 0, freight: 0, insurance: 0, other: 640, duty: 0 },
  items: [{ name: 'SANY STC800', qty: 1, unit: '台', mode: 'price', price: 100 }],
};

const EXPR = `(() => {
  const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;
  const set = (v) => window.QuoteApp.setOtherFee(v);
  const out = {};
  out.rate = window.QuoteApp.getComputed().rate;
  out.rates = window.QuoteApp.getData().rates;
  const cases = [
    ['CNY', 640, 1],
    ['USD', 100, 6.6685],
    ['EUR', 50, 7.8],
  ];
  cases.forEach(function (c) {
    const m = set({ amount: c[1], currency: c[0], rate: c[2] });
    out[c[0]] = { fee: m.otherFee, total: m.total, feeNotInSubtotal: m.feeNotInSubtotal };
  });
  // 缺汇率：把 EUR 汇率抹成 0
  const data = window.QuoteApp.getData();
  localStorage.setItem('t-inspect', JSON.stringify({ otherInput: data.otherInput }));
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
      }, 20000);
    });
}

(async () => {
  const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'q107-ud-'));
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
    const boot = `try{localStorage.setItem('yj.quote.trade.current', ${JSON.stringify(JSON.stringify(DRAFT))});}catch(e){}`;
    const injected = await send('Page.addScriptToEvaluateOnNewDocument', { source: boot });
    send('Page.reload', {}).catch(() => {});
    await sleep(3800);
    const res = await send('Runtime.evaluate', { expression: EXPR, returnByValue: true });
    if (res.exceptionDetails) {
      throw new Error('eval: ' + JSON.stringify(res.exceptionDetails.exception || res.exceptionDetails));
    }
    out = JSON.parse(res.result.value);

    // 缺汇率：把 EUR 抹成 0 再看一次
    const probe2 = await send('Runtime.evaluate', {
      expression: `(async function(){
        // 缺汇率的真实场景：报价币种汇率被清空（刷新失败或用户清零）
        window.QuoteApp.setOtherFee({ amount: 640, currency: 'CNY', rate: 1 });
        const rateEl = document.getElementById('quoteRate');
        const before = window.QuoteApp.getComputed().rate;
        rateEl.value = '0';
        rateEl.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise(function (r) { setTimeout(r, 250); });
        const m = window.QuoteApp.getComputed();
        const fee = m.otherFee;
        const hintMissing = (document.getElementById('quoteOtherHint') || {}).textContent || '';
        // 再恢复汇率，确认能自动恢复计入
        rateEl.value = String(before);
        rateEl.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise(function (r) { setTimeout(r, 250); });
        const back = window.QuoteApp.getComputed();
        return JSON.stringify({
          rateBefore: before, rateAfterZero: m.rate,
          fee, feesOther: window.QuoteApp.getData().fees.other,
          recovered: { fee: back.otherFee, total: back.total },
          hintMissing,
          hint: (document.getElementById('quoteOtherHint') || {}).textContent || ''
        });
      })()`,
      returnByValue: true,
      awaitPromise: true,
    });
    out.missing = JSON.parse(probe2.result.value);

    /* 重开草稿：把 USD 那条（快照 6.6685）存进去，重载页面后折算值必须还是 142.29，
     * 不能因为实时汇率变成 6.6687 而漂移。 */
    await send('Runtime.evaluate', {
      expression: `window.QuoteApp.setOtherFee({ amount: 100, currency: 'USD', rate: 6.6685 }); 1`,
      returnByValue: true,
    });
    // 注入脚本会在每个新文档重复执行，必须先摘掉，否则重载又被初始草稿盖回去
    await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: injected.identifier }).catch(function () {});
    // scheduleSave 是防抖的：不等它落盘就重载，读到的是上一条
    await sleep(1200);
    const saved = await send('Runtime.evaluate', {
      expression: `(function(){
        const raw = window.localStorage.getItem('yj.quote.trade.current') || '{}';
        const d = JSON.parse(raw);
        return JSON.stringify({ otherInput: d.otherInput, feesOther: d.fees && d.fees.other });
      })()`,
      returnByValue: true,
    });
    out.savedBeforeReload = JSON.parse(saved.result.value);
    send('Page.reload', {}).catch(() => {});
    await sleep(4000);
    const reload = await send('Runtime.evaluate', {
      expression: `(function(){
        const f = window.QuoteApp.getOtherFee();
        const data = window.QuoteApp.getData();
        return JSON.stringify({
          input: data.otherInput,
          liveUsd: data.rates.USD,
          value: f.value, total: window.QuoteApp.getComputed().total,
          hint: (document.getElementById('quoteOtherHint') || {}).textContent || ''
        });
      })()`,
      returnByValue: true,
    });
    out.reload = JSON.parse(reload.result.value);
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
