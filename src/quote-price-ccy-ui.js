/* 报价单价「录入币种」控件（#184）。
 *
 * 分工照 fee-lines-ui.js 的规矩：本文件只做两件事 ——
 *   1) 把用户选的录入币种交给 QuoteApp.setInputCurrency('price', code)；
 *   2) 把「折算后的报价币种值」画到行内（[data-price-conv]）。
 *
 * 钱一律不在这里算：折算值直接取 QuoteApp.fxConvert() —— 与 computeQuote 用的是
 * 同一个函数、同一份 rates，所以行内显示的值与纸面单价同源同值，不会出现两套公式。
 * 三色也不在这里判：颜色只认 quote.js 写在 input 上的 data-fx-state（#166），
 * 本文件不碰 data-fx-state，一个属性都不写。
 *
 * 为什么必须独立成文件：CSP 是 script-src 'self'（index.html:6），
 * 内联脚本与 onchange= 属性一律被拦，交互写不进 index.html。
 */
(function () {
  'use strict';

  const app = () =>
    typeof window.QuoteApp === 'object' && window.QuoteApp ? window.QuoteApp : null;

  /* 与 quote.js:1349 formatNumber 同一格式（en-US + 两位小数）。
   * 只复制格式，不复制金额逻辑。 */
  function fmt(value) {
    const number = Number(value);
    return (Number.isFinite(number) ? number : 0).toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  }

  /* 把状态刷到行内控件与折算值上。只读状态、只写文本与 hidden，不改任何业务值。 */
  function sync() {
    const Q = app();
    if (!Q || typeof Q.fxConvert !== 'function' || typeof Q.getData !== 'function') return false;
    let data = null;
    try {
      data = Q.getData();
    } catch (error) {
      return false;
    }
    if (!data) return false;

    const quoteCur = String(data.currency || '');
    const ccy = String((data.priceInput || {}).currency || '');
    const items = Array.isArray(data.items) ? data.items : [];
    const rows = document.querySelectorAll('#quoteItems .quote-item');

    Array.prototype.forEach.call(rows, (row) => {
      const select = row.querySelector('[data-item-ccy]');
      if (!select) return;
      /* 用户正拉着这个下拉时不要回写它的值，否则键盘操作会被打断 */
      if (document.activeElement !== select) select.value = ccy;
      const follow = select.options && select.options[0];
      if (follow && follow.value === '') follow.textContent = quoteCur || '—';

      const conv = row.querySelector('[data-price-conv]');
      if (!conv) return;
      const id = String(row.dataset.id || '');
      const item = items.filter((entry) => String(entry.id) === id)[0];
      const amount = item ? Math.max(0, Number(item.price) || 0) : 0;
      /* 跟随报价币种（没选别的币种）或还没填钱 → 不显示折算值。
       * 凭空的 0.00 会被看成「钱被改了」，这正是 #159 那类事故的形状。 */
      if (!ccy || ccy === quoteCur || !(amount > 0)) {
        conv.hidden = true;
        conv.textContent = '';
        return;
      }
      let out = null;
      try {
        out = Q.fxConvert(amount, ccy);
      } catch (error) {
        out = null;
      }
      /* 缺汇率时不编数字：input 已由 data-fx-state=fail 标红，这里不显示 0.00 冒充折算结果 */
      if (!out || !out.ok) {
        conv.hidden = true;
        conv.textContent = '';
        return;
      }
      conv.hidden = false;
      conv.textContent = `${fmt(out.quoted)} ${quoteCur}`;
    });
    return true;
  }

  function setCurrency(code) {
    const Q = app();
    if (!Q || typeof Q.setInputCurrency !== 'function') return false;
    try {
      Q.setInputCurrency('price', typeof code === 'string' ? code : '');
    } catch (error) {
      console.error('[quote-price-ccy] 切换报价单价录入币种失败', error);
      return false;
    }
    sync();
    return true;
  }

  /* change 用捕获阶段：select 在 #quoteItems 里，先拿到用户的动作，
   * 再让 quote.js 自己的 input 监听（它只认 [data-item-field]，本控件没有那个属性）走它的路。 */
  document.addEventListener(
    'change',
    (event) => {
      const target = event.target;
      const select = target && target.closest ? target.closest('[data-item-ccy]') : null;
      if (!select) return;
      setCurrency(select.value);
    },
    true
  );

  /* 明细行里任何输入（单价/数量/成本）都立即刷一次折算值，不必等防抖后的整轮渲染 */
  document.addEventListener(
    'input',
    (event) => {
      const target = event.target;
      if (!target || !target.closest) return;
      if (!target.closest('#quoteItems')) return;
      sync();
    },
    false
  );

  /* renderComputed 末尾会派发它（quote.js:2267）——刷新汇率、切报价币种、
   * 载入草稿、改任何字段最终都会走到这里，折算值随汇率一起更新。 */
  window.addEventListener('yanjie:quote-rendered', () => sync());
  window.addEventListener('yanjie:pi-rendered', () => sync());

  /* 增删行、切成本/固定单价会整段重写 #quoteItems，新行没有折算值 —— 重建后补一次。
   * 只看直接子节点，避免 sync() 写文本时把自己再触发一轮。 */
  function observeItems() {
    const host = document.getElementById('quoteItems');
    if (!host || typeof MutationObserver !== 'function') return;
    const observer = new MutationObserver(() => sync());
    observer.observe(host, { childList: true });
  }

  function boot() {
    observeItems();
    sync();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  /* 断言口（#184 探针用）：真正的取值仍走 QuoteApp，这里不另开机密接口 */
  window.YanJiePriceCcyUI = { sync, setCurrency };
})();
