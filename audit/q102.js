/* #102 诊断探针：用真实 computeQuote 拆出五项，判断检查器与算钱谁错。
 *
 * 不重写公式：只把状态注入 localStorage，读 QuoteApp.getComputed() 的返回值。
 * 注入用 Page.addScriptToEvaluateOnNewDocument —— 在文档脚本之前写入，
 * 避免页面 unload 回写覆盖注入状态（#93 踩过：writtenLen 599 被打回 1047）。
 *
 * 跑法：node audit/q102.js price
 *       node audit/q102.js cost
 */
'use strict';

const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO = path.join(__dirname, '..');
const ELECTRON = path.join(REPO, 'node_modules', 'electron', 'dist', 'electron.exe');
const PORT = 9333;
// mode.js:key() → ['yj', 域, 模式, 其余].join('.')，即 yj.quote.trade.current
const KEY = 'yj.quote.trade.current';

const MODE = process.argv[2] || 'price';

/* 截图那组数（v1.12.23 · CIF Halifax · 1 USD = 1.4234 CAD）
 * 保险费基数 144,195.02 = freightIncluded + other + dutyIncluded（利润率 0、内陆 0）
 *                      → freightIncluded = 144,195.02 - 640 = 143,555.02
 * 保费 = 144,195.02 × 110 × 1 / 100000 = 158.6145 → 158.61（与截图同值）
 * 若探针复现出这两个数，说明这组重建是对的。 */
const BASE = {
  quoteNo: 'Q20261207001',
  date: '2026-12-07',
  currency: 'CAD',
  rates: { CAD: 1.4234 },
  tradeTerm: 'CIF',
  destination: 'Halifax',
  profitRate: 0,
  discountRate: 0,
  fees: { domestic: 0, freight: 143555.02, insurance: 158.61, other: 640, duty: 0 },
  insuranceCalc: { enabled: true, markupPct: 110, ratePermille: 1 },
};

const STATE =
  MODE === 'cost'
    ? {
        ...BASE,
        // 成本加成：单价由 成本/汇率 + 费用池 摊出来，总额=货值（费用已在单价里）
        items: [
          {
            desc: 'SANY STC800 Crane', qty: 1, unit: 'unit', mode: 'cost', costCny: 205488.83,
          },
        ],
      }
    : {
        ...BASE,
        // 固定单价：客户看到的价固定，费用单独计入合计（#91）
        items: [{ desc: 'SANY STC800 Crane', qty: 1, unit: 'unit', mode: 'price', price: 144352.93 }],
      };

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
      const page = (list || []).find(
        (t) => t.type === 'page' && /index\.html/.test(String(t.url || ''))
      );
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

const EXPR = `(() => {
  const c = window.QuoteApp.getComputed();
  const d = window.QuoteApp.getData();
  const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;
  const aiFormula = r2(c.subtotal + c.freightIncluded + c.insuranceIncluded);
  return {
    term: d.tradeTerm, currency: d.currency, rate: c.rate,
    items: (c.items || []).map(i => ({ mode: i.mode, qty: i.qty, unitPrice: i.unitPrice, amount: i.amount })),
    subtotal: r2(c.subtotal),
    freightIncluded: r2(c.freightIncluded),
    insuranceIncluded: r2(c.insuranceIncluded),
    other: 640, duty: 0, domestic: 0,
    feeNotInSubtotal: r2(c.feeNotInSubtotal),
    total: r2(c.total),
    feeLines: c.feeLines || [],
    sumLines: r2((c.feeLines || []).reduce((s, l) => s + Number(l.amount || 0), 0)),
    aiFormula,
    aiDelta: r2(c.total - aiFormula),
    identity: r2(c.subtotal + c.feeNotInSubtotal - c.total)
  };
})()`;

(async () => {
  if (!fs.existsSync(ELECTRON)) throw new Error('electron.exe not found: ' + ELECTRON);
  const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'q102-ud-'));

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
    // 不用 await 等 reload 的返回值：导航会销毁执行上下文，await 永不结算（#91 踩过）
    send('Page.reload', {}).catch(() => {});
    await sleep(3500);

    const res = await send('Runtime.evaluate', {
      expression: EXPR,
      returnByValue: true,
      awaitPromise: false,
    });
    if (res.exceptionDetails) {
      throw new Error('eval: ' + JSON.stringify(res.exceptionDetails.exception || res.exceptionDetails));
    }
    out = res.result.value;
    ws.close();
  } catch (e) {
    out = { error: String(e && e.message ? e.message : e) };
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
