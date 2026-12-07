/* #115 真机探针：新建商品行默认「固定单价」，老草稿保持原算法。
 *
 * 四个场景各 reload 一次：
 *   A 空状态（新单）        → 期望 mode='price'
 *   B 老草稿带 mode:'cost'  → 期望仍是 cost，金额与原算法一致
 *   C 极老草稿无 mode 字段  → 期望 cost（保当年的数）
 *   D 老草稿带 mode:'price' → 期望 price
 * 跑法：node audit/q115.js before|after   （before = stash 掉改动再跑，用于金额对照）
 */
'use strict';

const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO = path.join(__dirname, '..');
const ELECTRON = path.join(REPO, 'node_modules', 'electron', 'dist', 'electron.exe');
const PORT = 9339;
const KEY = 'yj.quote.trade.current';
const TAG = process.argv[2] || 'after';

const COST_ITEM = { id: 'a1', name: 'SANY STC800', qty: 1, unit: '台', costCny: 424000, mode: 'cost', price: 0 };
const PRICE_ITEM = { id: 'a1', name: 'SANY STC800', qty: 1, unit: '台', costCny: 424000, mode: 'price', price: 144341.21 };
const NO_MODE_ITEM = { id: 'a1', name: 'SANY STC800', qty: 1, unit: '台', costCny: 424000, price: 0 };

const baseDraft = (items) => ({
  quoteNo: 'Q20261207015',
  date: '2026-12-07',
  currency: 'CNY', // rate 恒 1，排除实时汇率干扰
  rates: { CNY: 1 },
  tradeTerm: 'CIF',
  customer: 'Gary Cormier',
  fees: { domestic: 0, freight: 0, insurance: 0, other: 0, duty: 0 },
  profitRate: 0,
  discountRate: 0,
  items,
});

const EXPR = `(function () {
  const r2 = function (n) { return Math.round(Number(n || 0) * 100) / 100; };
  const d = window.QuoteApp.getData();
  const m = window.QuoteApp.getComputed();
  const firstBtn = document.querySelector('.quote-item .quote-item-mode [data-item-mode], .quote-item [data-item-mode]');
  const activeTab = document.querySelector('.quote-item [data-item-mode].is-active, .quote-item [data-item-mode][aria-pressed="true"]');
  return JSON.stringify({
    itemModes: (d.items || []).map(function (i) { return i.mode; }),
    itemCount: (d.items || []).length,
    activeTabMode: activeTab ? activeTab.dataset.itemMode : null,
    unitPrices: (m.items || []).map(function (i) { return r2(i.unitPrice); }),
    amounts: (m.items || []).map(function (i) { return r2(i.amount); }),
    subtotal: r2(m.subtotal),
    total: r2(m.total),
    feeNotInSubtotal: r2(m.feeNotInSubtotal),
  });
})()`;

/* 手点「成本加成 → 固定单价」后的行，必须与默认新建的行逐字段一致 */
const MANUAL_EQUIV = `(function () {
  const snap = function (i) {
    return JSON.stringify({ name: i.name, spec: i.spec, hsCode: i.hsCode, qty: i.qty, unit: i.unit,
      costCny: i.costCny, mode: i.mode, price: i.price });
  };
  // 每次点击后 renderItems 会重建 DOM，必须重新查询，否则第二次点的是已脱离文档的旧节点
  const clickMode = function (mode) {
    const row = document.querySelector('.quote-item');
    const btn = row && row.querySelector('[data-item-mode="' + mode + '"]');
    if (btn) btn.click();
  };
  const target = window.QuoteApp.getData().items.length - 1;
  const before = snap(window.QuoteApp.getData().items[target]);
  clickMode('cost');
  clickMode('price');
  const after = snap(window.QuoteApp.getData().items[target]);
  return JSON.stringify({ before: before, after: after, equal: before === after });
})()`;

const ADD_NEW_ROW = `(function () {
  const before = window.QuoteApp.getData().items.length;
  document.getElementById('quoteAddItem').click();
  const d = window.QuoteApp.getData();
  return JSON.stringify({ before: before, after: d.items.length, modes: d.items.map(function (i) { return i.mode; }) });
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
  const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'q115-ud-'));
  const child = spawn(ELECTRON, ['.', `--remote-debugging-port=${PORT}`], {
    cwd: REPO,
    env: { ...process.env, YANJIE_USER_DATA: ud },
    stdio: 'ignore',
  });
  let out = {};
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

    let currentInjection = null;
    const load = async (bootSource) => {
      if (currentInjection) {
        await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: currentInjection }).catch(() => {});
      }
      currentInjection = (await send('Page.addScriptToEvaluateOnNewDocument', { source: bootSource })).identifier;
      send('Page.reload', {}).catch(() => {});
      await sleep(3600);
    };

    const scenarios = {
      A_empty: `try{localStorage.removeItem('${KEY}');}catch(e){}`,
      B_legacyCost: `try{localStorage.setItem('${KEY}', ${JSON.stringify(JSON.stringify(baseDraft([COST_ITEM])))});}catch(e){}`,
      C_noMode: `try{localStorage.setItem('${KEY}', ${JSON.stringify(JSON.stringify(baseDraft([NO_MODE_ITEM])))});}catch(e){}`,
      D_legacyPrice: `try{localStorage.setItem('${KEY}', ${JSON.stringify(JSON.stringify(baseDraft([PRICE_ITEM])))});}catch(e){}`,
    };

    for (const name of Object.keys(scenarios)) {
      await load(scenarios[name]);
      const res = await send('Runtime.evaluate', { expression: EXPR, returnByValue: true });
      if (res.exceptionDetails) throw new Error(name + ': ' + JSON.stringify(res.exceptionDetails.exception));
      out[name] = JSON.parse(res.result.value);
    }

    // 新增一行：默认值是否与手点一致
    const addRes = await send('Runtime.evaluate', { expression: ADD_NEW_ROW, returnByValue: true });
    out.E_addRow = JSON.parse(addRes.result.value);
    const manualRes = await send('Runtime.evaluate', { expression: MANUAL_EQUIV, returnByValue: true });
    out.F_manualEquiv = JSON.parse(manualRes.result.value);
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
  const outPath = path.join(__dirname, `q115-${TAG}.json`);
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
  process.exit(out && !out.error ? 0 : 1);
})();
