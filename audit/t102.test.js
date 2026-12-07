/* #102 金额勾稽断言：一致时不报 / 真漏费用必报 / 重复计入必报。
 *
 * 不重写判据：全部调用真机里的 window.DocCheck.rulesFor()，
 * 数据一部分来自真实 QuoteApp 状态（quoteModel），一部分是构造的模型对象
 * （用来制造「漏费用」「重复计入」这些正常代码路径下产生不出来的坏状态）。
 *
 * 跑法：node audit/t102.test.js
 */
'use strict';

const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO = path.join(__dirname, '..');
const ELECTRON = path.join(REPO, 'node_modules', 'electron', 'dist', 'electron.exe');
const PORT = 9334;
const KEY = 'yj.quote.trade.current';

/* 截图那组：CIF Halifax / CAD / 其他费用 640 / 保费 158.61 / 货运池 144,353.63 */
const DRAFT = {
  quoteNo: 'Q20261207001',
  date: '2026-12-07',
  validityDays: 14,
  currency: 'CAD',
  rates: { CAD: 1.4234 },
  tradeTerm: 'CIF',
  customer: 'Gary Cormier',
  contact: 'Gary Cormier',
  portLoading: 'Qingdao, China',
  country: 'Canada',
  payment: '30% T/T deposit, balance before shipment',
  destination: 'Halifax',
  profitRate: 0,
  discountRate: 0,
  fees: { domestic: 0, freight: 143555.02, insurance: 158.61, other: 640, duty: 0 },
  insuranceCalc: { enabled: true, markupPct: 110, ratePermille: 1 },
  items: [{ name: 'SANY STC800 Crane', qty: 1, unit: 'unit', mode: 'price', price: 144352.93 }],
};

const EXPR = `(() => {
  const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;
  const moneyish = (list) => list.filter((i) => /总额|费用/.test(i.title)).map((i) => ({ title: i.title, detail: i.detail }));

  // ① 真机状态：固定单价 CIF，费用单列进合计（#91 正确形态）
  const m = window.DocCheck.quoteModel();
  const issuesReal = window.DocCheck.rulesFor(m);

  // ② 反例：费用漏掉（total 只等于货值）—— 这就是 #91 那个 bug 的形状
  const leak = { ...m, feeNotInSubtotal: 0, feeLines: [], total: m.subtotal, spreadIntoUnit: false,
                 freight: 143555.02, insurance: 158.61, other: 640, duty: 0 };
  const issuesLeak = window.DocCheck.rulesFor(leak);

  // ③ 反例：费用既摊进单价又单列（收两遍）
  const twice = { ...m, spreadIntoUnit: true, feeNotInSubtotal: 144353.63, total: 288706.56,
                  feeLines: m.feeLines };
  const issuesTwice = window.DocCheck.rulesFor(twice);

  // ④ 反例：纸面各费用行相加 ≠ 合计里的费用
  const broken = { ...m, feeLines: [{ key: 'freight', amount: 143555.02 }, { key: 'insurance', amount: 158.61 }] };
  const issuesBroken = window.DocCheck.rulesFor(broken);

  // ⑤ 恒等式被破坏（总额与货值+费用−折扣对不上）
  const drift = { ...m, total: r2(m.total - 100) };
  const issuesDrift = window.DocCheck.rulesFor(drift);

  return JSON.stringify({
    model: { subtotal: m.subtotal, fee: m.feeNotInSubtotal, discount: m.discount, total: m.total,
             feeLines: m.feeLines, spreadIntoUnit: m.spreadIntoUnit },
    real: moneyish(issuesReal),
    leak: moneyish(issuesLeak),
    twice: moneyish(issuesTwice),
    broken: moneyish(issuesBroken),
    drift: moneyish(issuesDrift),
    allReal: issuesReal.map((i) => i.title),
  });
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
  const ud = fs.mkdtempSync(path.join(os.tmpdir(), 't102-ud-'));
  const child = spawn(ELECTRON, ['.', `--remote-debugging-port=${PORT}`], {
    cwd: REPO,
    env: { ...process.env, YANJIE_USER_DATA: ud },
    stdio: 'ignore',
  });

  let data = null;
  let fatal = null;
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
    const payload = JSON.stringify(DRAFT);
    await send('Page.addScriptToEvaluateOnNewDocument', {
      source: `try{localStorage.setItem(${JSON.stringify(KEY)}, ${JSON.stringify(payload)});}catch(e){}`,
    });
    send('Page.reload', {}).catch(() => {});
    await sleep(3500);
    const res = await send('Runtime.evaluate', { expression: EXPR, returnByValue: true });
    if (res.exceptionDetails) {
      throw new Error('eval: ' + JSON.stringify(res.exceptionDetails.exception || res.exceptionDetails));
    }
    data = JSON.parse(res.result.value);
    ws.close();
  } catch (e) {
    fatal = String((e && e.message) || e);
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

  if (fatal) {
    console.log(JSON.stringify({ fatal }, null, 2));
    process.exit(1);
  }

  const has = (list, word) => (list || []).some((i) => String(i.title).includes(word));
  const results = [];
  const check = (name, ok, detail) => results.push({ name, ok: Boolean(ok), detail });

  // 真机状态必须先自证是 #91 正确形态，否则后面全是空转
  check('model-is-91-shape', data.model.fee === 144353.63 && data.model.total === 288706.56, data.model);
  check('identity-holds', Math.abs(data.model.subtotal + data.model.fee - data.model.discount - data.model.total) < 0.02, data.model);

  // ① 一致时不报
  check('consistent-no-money-issue', data.real.length === 0, data.real);

  // ② 真漏费用必报
  check('leak-reported', has(data.leak, '费用没有进合计'), data.leak);

  // ③ 重复计入必报
  check('double-count-reported', has(data.twice, '费用重复计入'), data.twice);

  // ④ 纸面行加不平必报
  check('line-sum-reported', has(data.broken, '费用行合计与总额里的费用不符'), data.broken);

  // ⑤ 恒等式破坏必报
  check('drift-reported', has(data.drift, '总额与货值、费用、折扣对不上'), data.drift);

  const failed = results.filter((r) => !r.ok);
  console.log(JSON.stringify({ assertions: results.length, failed: failed.length, results, data }, null, 2));
  process.exit(failed.length ? 1 : 0);
})();
