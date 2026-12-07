/* #104 探针：保险基数在三种单据形态下的实际构成。
 *
 * 不重写公式：注入状态后读 QuoteApp.getComputed() 的 insuranceCalc.base 等字段。
 * 跑法：node audit/q104.js price|cost|mixed
 */
'use strict';

const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO = path.join(__dirname, '..');
const ELECTRON = path.join(REPO, 'node_modules', 'electron', 'dist', 'electron.exe');
const PORT = 9335;
const KEY = 'yj.quote.trade.current';
const MODE = process.argv[2] || 'price';

const COMMON = {
  quoteNo: 'Q20261207002',
  date: '2026-12-07',
  validityDays: 14,
  // CNY：currentRate() 恒返回 1，排除主进程实时汇率刷新造成的改前/改后不同条件
  currency: 'CNY',
  rates: { CNY: 1 },
  tradeTerm: 'CIF',
  customer: 'Gary Cormier',
  contact: 'Gary Cormier',
  portLoading: 'Qingdao, China',
  country: 'Canada',
  destination: 'Halifax',
  profitRate: 0,
  discountRate: 0,
  fees: { domestic: 0, freight: 0, insurance: 0, other: 0, duty: 0 },
  insuranceCalc: { enabled: true, markupPct: 110, ratePermille: 1 },
};

const PRICE_ITEM = { name: 'SANY STC800 Crane', qty: 1, unit: 'unit', mode: 'price', price: 144352.93 };
const COST_ITEM = { name: 'SANY STC800 Crane', qty: 1, unit: 'unit', mode: 'cost', costCny: 205488.83 };

const STATE = {
  price: { ...COMMON, items: [PRICE_ITEM] },
  cost: { ...COMMON, items: [COST_ITEM] },
  // 成本加成 + 海运费：验证「运费已摊进单价」时基数不再多加一遍
  costfreight: { ...COMMON, fees: { ...COMMON.fees, freight: 13500 }, items: [COST_ITEM] },
  mixed: { ...COMMON, items: [COST_ITEM, { ...PRICE_ITEM, name: 'Spare Parts Kit', price: 20000 }] },
}[MODE];

const EXPR = `(() => {
  const c = window.QuoteApp.getComputed();
  const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;
  return {
    rate: c.rate, currency: c.currency,
    items: (c.items || []).map(i => ({ mode: i.mode, qty: i.qty, unitPrice: i.unitPrice, amount: i.amount })),
    subtotal: r2(c.subtotal),
    freightIncluded: r2(c.freightIncluded),
    insuranceIncluded: r2(c.insuranceIncluded),
    feeNotInSubtotal: r2(c.feeNotInSubtotal),
    total: r2(c.total),
    base: r2(c.insuranceCalc && c.insuranceCalc.base),
    insuranceValue: r2(c.insuranceCalc && c.insuranceCalc.value),
    active: Boolean(c.insuranceCalc && c.insuranceCalc.active),
    // 供手算复核：基数 × 110% × 1‰
    recomputed: r2(r2(c.insuranceCalc && c.insuranceCalc.base) * 110 * 1 / 100000),
    // 纸面：打开「费用单独列行」后，保险费这一行是否真的印出来
    paper: (() => {
      try {
        window.QuoteApp.setFeesItemized(true);
        const txt = String(window.QuoteApp.getPreviewText() || '');
        const c2 = window.QuoteApp.getComputed();
        const ins = r2(c2.insuranceIncluded);
        return {
          hasInsuranceRow: /保险费|Insurance/i.test(txt),
          hasInsAmount: ins > 0 && (txt.indexOf(ins.toFixed(2)) >= 0 || txt.indexOf(String(ins)) >= 0),
          insAmount: ins,
          len: txt.length,
        };
      } catch (e) {
        return { error: String((e && e.message) || e) };
      }
    })()
  };
})()`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function getJson(url) {
  return new Promise((resolve, reject) => {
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
}

async function waitTarget(deadlineMs) {
  const until = Date.now() + deadlineMs;
  while (Date.now() < until) {
    try {
      const list = await getJson(`http://127.0.0.1:${PORT}/json/list`);
      const page = (list || []).find((t) => t.type === 'page' && /index\.html/.test(String(t.url || '')));
      if (page && page.webSocketDebuggerUrl) return page;
    } catch {
      /* 端点还没起来 */
    }
    await sleep(300);
  }
  return null;
}

function rpc(ws) {
  let id = 0;
  const pending = new Map();
  ws.addEventListener('message', (ev) => {
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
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
  const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'q104-ud-'));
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
    const payload = JSON.stringify(STATE);
    await send('Page.addScriptToEvaluateOnNewDocument', {
      source: `try{localStorage.setItem(${JSON.stringify(KEY)}, ${JSON.stringify(payload)});}catch(e){}`,
    });
    send('Page.reload', {}).catch(() => {});
    await sleep(3500);
    const res = await send('Runtime.evaluate', { expression: EXPR, returnByValue: true });
    if (res.exceptionDetails) {
      throw new Error('eval: ' + JSON.stringify(res.exceptionDetails.exception || res.exceptionDetails));
    }
    out = res.result.value;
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
  console.log(JSON.stringify({ mode: MODE, data: out }, null, 2));
  process.exit(out && !out.error ? 0 : 1);
})();
