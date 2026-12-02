const fs = require('fs');

// 1) 报价单：加一个 2 秒一次的补翻扫描，避免隐藏页签时不触发渲染导致漏翻
let q = fs.readFileSync('src/quote.js', 'utf8');
if (!q.includes('yanjieQuoteSweep')) {
  const anchor = '  function init() {';
  if (!q.includes(anchor)) throw new Error('quote init anchor missing');
  const sweep = `  // 隐藏页签时不渲染，也就不会触发预翻译；这里定时补扫，保证英文版不留中文。
  let quoteSweepTimer = null;
  function startQuoteSweep() {
    if (quoteSweepTimer) return;
    quoteSweepTimer = window.setInterval(() => {
      if (document.hidden) return;
      window.QuoteI18n?.prefetch?.(
        [
          quoteState.customer,
          quoteState.destination,
          quoteState.payment,
          quoteState.delivery,
          quoteState.notes,
          ...quoteState.items.map((item) => item.name),
          ...quoteState.items.map((item) => item.spec),
        ],
        () => renderComputed()
      );
    }, 2000);
  }

`;
  q = q.replace(anchor, sweep + anchor);
  q = q.replace('    bindEvents();\n    setTab', '    bindEvents();\n    startQuoteSweep();\n    setTab');
  if (!q.includes('startQuoteSweep();')) {
    q = q.replace('    bindEvents();', '    bindEvents();\n    startQuoteSweep();');
  }
  fs.writeFileSync('src/quote.js', q);
}

// 2) PI：同样补扫
let p = fs.readFileSync('src/pi.js', 'utf8');
if (!p.includes('yanjiePiSweep')) {
  const anchor = '  function init() {';
  const sweep = `  // 与报价单一致：定时补扫，保证英文单据不留中文。
  let piSweepTimer = null;
  function startPiSweep() {
    if (piSweepTimer) return;
    piSweepTimer = window.setInterval(() => {
      if (document.hidden) return;
      window.QuoteI18n?.prefetch?.(
        [
          piState.buyer,
          piState.buyerAddress,
          piState.portLoading,
          piState.portDestination,
          piState.payment,
          piState.delivery,
          piState.bankCharge,
          piState.warranty,
          piState.remarks,
          piState.marks,
          ...piState.items.map((item) => item.description),
          ...piState.items.map((item) => item.spec),
        ],
        () => renderComputed()
      );
    }, 2000);
  }

`;
  p = p.replace(anchor, sweep + anchor);
  p = p.replace('    bindEvents();', '    bindEvents();\n    startPiSweep();');
  fs.writeFileSync('src/pi.js', p);
}

// 3) 冒烟：量版式前先关掉设置弹窗，否则测量结果不可信
let m = fs.readFileSync('electron/main.js', 'utf8');
m = m.replace(
  "      window.__YJ_TEST__.activate('quote');\n      await new Promise(function (resolve) { setTimeout(resolve, 300); });\n      window.PIApp.setTab('pi');",
  "      window.__YJ_TEST__.closeSettings();\n      await new Promise(function (resolve) { setTimeout(resolve, 200); });\n      window.__YJ_TEST__.activate('quote');\n      await new Promise(function (resolve) { setTimeout(resolve, 300); });\n      window.PIApp.setTab('pi');"
);
fs.writeFileSync('electron/main.js', m);

console.log('patched:', fs.readFileSync('src/quote.js', 'utf8').includes('startQuoteSweep'), fs.readFileSync('src/pi.js', 'utf8').includes('startPiSweep'));
