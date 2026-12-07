/* 散杂 / 滚装船运费计算器：开关与表格 UI。
 *
 * 只消费 QuoteApp 已经算好的结果，不在这里重算公式：
 *   getComputed().freightCalc → { enabled, mode, rows:[{productId,name,qty,vol,wt,rate,billable,amount}], total, active }
 * 写回只走两个口：QuoteApp.setFreightCalc({enabled|mode}) / setFreightCalcRow(productId, field, value)。
 *
 * 三条硬约束（口径 #24）：
 *   1. 重量单位是 MT/吨，不是 kg；
 *   2. 开关打开且术语含运费时，海运费栏 readonly，否则手填会被算值静默覆盖；
 *   3. 术语不含运费时必须显式提示「未计入报价」，不许静默。
 */
(function () {
  'use strict';

  const RATE_UNIT = { wm: 'USD/计费吨', volume: 'USD/CBM', weight: 'USD/MT' };
  const NOT_INCLUDED = {
    FOB: '当前 FOB 不含海运费，本次结果未计入报价',
    FCA: '当前 FCA 不含海运费，本次结果未计入报价',
    EXW: '当前 EXW 不含海运费，本次结果未计入报价',
  };

  let els = null;
  let lastSignature = '';

  const q = (id) => document.getElementById(id);

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /** 输入框里放裸值：18.5 而不是 18.500，避免光标跳位 */
  const rawNumber = (value) => {
    const n = Number(value);
    if (!Number.isFinite(n) || n === 0) return n === 0 ? '0' : '';
    return String(Number(n.toFixed(3)));
  };

  const fixed = (value, digits) => {
    const n = Number(value);
    const safe = Number.isFinite(n) ? n : 0;
    return safe.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  };

  function buildRow(row) {
    return `<tr data-product-id="${escapeHtml(row.productId)}">
      <td><span class="qf-name"><b title="${escapeHtml(row.name)}">${escapeHtml(row.name || '未命名商品')}</b><span>× ${escapeHtml(rawNumber(row.qty) || '0')}</span></span></td>
      <td><input data-qf-field="vol" type="number" min="0" step="0.001" inputmode="decimal" value="${rawNumber(row.vol)}" placeholder="0.000" aria-label="单件体积 CBM" /></td>
      <td><input data-qf-field="wt" type="number" min="0" step="0.001" inputmode="decimal" value="${rawNumber(row.wt)}" placeholder="0.000" aria-label="单件重量 MT" /></td>
      <td class="qf-num" data-qf-billable>${fixed(row.billable, 3)}</td>
      <td><input data-qf-field="rate" type="number" min="0" step="0.01" inputmode="decimal" value="${rawNumber(row.rate)}" placeholder="0.00" aria-label="单位运价 USD" /></td>
      <td class="qf-num" data-qf-amount>${fixed(row.amount, 2)}</td>
    </tr>`;
  }

  /* 商品名与数量也进签名：改名、改数量要整行重建（只改数组下标式的局部更新会留下旧名字）。
   * 自己的 vol/wt/rate 不在签名里，所以在这三格里打字不会触发重建，光标不会丢。 */
  const signatureOf = (rows) =>
    rows.map((row) => `${row.productId}:${row.name}:${row.qty}`).join('|');

  function rebuildBody(rows) {
    els.body.innerHTML = rows.map(buildRow).join('');
    lastSignature = signatureOf(rows);
  }

  /** 不重建 DOM 的轻量更新：正在输入的那一格绝不回写，否则光标会被打回行首 */
  function patchBody(rows) {
    rows.forEach((row) => {
      const tr = els.body.querySelector(`tr[data-product-id="${CSS.escape(row.productId)}"]`);
      if (!tr) return;
      tr.querySelectorAll('[data-qf-field]').forEach((input) => {
        if (input === document.activeElement) return;
        const next = rawNumber(row[input.dataset.qfField]);
        if (input.value !== next) input.value = next;
      });
      const billable = tr.querySelector('[data-qf-billable]');
      if (billable) billable.textContent = fixed(row.billable, 3);
      const amount = tr.querySelector('[data-qf-amount]');
      if (amount) amount.textContent = fixed(row.amount, 2);
    });
  }

  function uniformRate(rows) {
    const rates = new Set(rows.filter((row) => row.rate > 0).map((row) => row.rate));
    if (rows.length === 0) return 0;
    if (rates.size === 0) return 0;
    if (rates.size === 1) return [...rates][0];
    return null; // 多档运价，脚注不写「× 单价」
  }

  /* 表尾折合段：只显示 #27 算好的 totalUsd / totalQuoted / factor，这里不除第二遍。
   * USD 报价不显示（没有噪音价值）；缺汇率时改成告警，且金额置灰，不许出现「已同步」这种话。 */
  function updateFx(calc, model) {
    if (!els.fx || !els.fxCell) return;
    const currency = String(model.currency || 'USD').toUpperCase();
    const ok = calc.ok !== false;
    const amountCell = els.sumAmount;

    if (!ok) {
      els.fx.hidden = false;
      els.fx.classList.add('is-warn');
      els.fxCell.textContent = `缺少汇率，运费未写入报价（报价币种 ${currency}）`;
      if (amountCell) amountCell.classList.add('is-muted');
      return;
    }

    if (amountCell) amountCell.classList.remove('is-muted');
    if (currency === 'USD') {
      els.fx.hidden = true;
      els.fxCell.textContent = '';
      return;
    }

    const usd = Number(calc.totalUsd) || 0;
    const quoted = Number(calc.totalQuoted) || 0;
    const factor = Number(calc.factor) || 0;
    const symbol = model.symbol || '';
    els.fx.hidden = false;
    els.fx.classList.remove('is-warn');
    els.fxCell.innerHTML =
      `<span class="qf-fx-main">USD ${fixed(usd, 2)} ≈ ${escapeHtml(currency)} ${fixed(quoted, 2)}</span>` +
      `<small>1 USD = ${factor.toFixed(4)} ${escapeHtml(currency)}</small>`;
  }

  function sync() {
    if (!els || !window.QuoteApp || typeof window.QuoteApp.getComputed !== 'function') return;
    const model = window.QuoteApp.getComputed();
    const calc = model.freightCalc || { enabled: false, rows: [], total: 0, active: false, mode: 'wm' };
    const on = calc.enabled === true;

    els.panel.hidden = !on;
    els.toggle.setAttribute('aria-pressed', on ? 'true' : 'false');
    els.toggle.classList.toggle('is-on', on);

    /* 海运费栏的可写状态：开关关着、术语不含运费、或缺汇率没写入——三种情况都还给用户手填。
     * 缺汇率时如果仍设 readonly，用户既看不到自动值也改不了，等于锁死。 */
    const autoFilled = on && calc.active === true && calc.ok !== false;
    if (els.freight) els.freight.readOnly = autoFilled;
    if (els.auto) els.auto.hidden = !autoFilled;

    /* 合计要真的显示在海运费栏里。quote.js 只在 fillForm() 时回写该 input，
     * 这里按同一份 state 再同步一次，避免「表里 3,285、框里还是 0」。 */
    if (autoFilled && els.freight && document.activeElement !== els.freight) {
      const total = window.QuoteApp.getData().fees.freight;
      const next = String(total == null || total === '' ? 0 : total);
      if (els.freight.value !== next) els.freight.value = next;
    }

    /* 标签单位本身由 quote.js 的 updateCurrencyUi() 跟着币种改（.quote-currency-code），
     * 这里只补它不会说的那句：这一栏的金额是折算过的，运价仍按 USD 填。 */
    if (els.fxHint) {
      const currency = String(model.currency || 'USD').toUpperCase();
      const showFx = autoFilled && currency !== 'USD';
      if (showFx) {
        const factor = Number(calc.factor) || 0;
        const unit = RATE_UNIT[calc.mode] || RATE_UNIT.wm;
        // 两行各自 nowrap：一句「折算」、一句「运价单位」，避免在 USD/计费吨 中间断行
        els.fxHint.innerHTML =
          `<span>已按 1 USD = ${factor.toFixed(4)} ${escapeHtml(currency)} 折算</span>` +
          `<span>运价按 ${escapeHtml(unit)}填写</span>`;
      }
      els.fxHint.hidden = !showFx;
    }

    if (!on) {
      lastSignature = '';
      els.body.innerHTML = '';
      if (els.fxHint) els.fxHint.hidden = true; // 关掉计算器就不该再提折算
      return;
    }

    els.modes
      ? els.modes.querySelectorAll('[data-freight-mode]').forEach((button) => {
          button.classList.toggle('is-active', button.dataset.freightMode === calc.mode);
        })
      : null;
    if (els.rateUnit) els.rateUnit.textContent = RATE_UNIT[calc.mode] || RATE_UNIT.wm;

    const rows = Array.isArray(calc.rows) ? calc.rows : [];
    if (signatureOf(rows) !== lastSignature) rebuildBody(rows);
    else patchBody(rows);

    const sumBillable = rows.reduce((sum, row) => sum + row.billable * row.qty, 0);
    const rate = uniformRate(rows);
    if (els.sumBillable) els.sumBillable.textContent = fixed(sumBillable, 3);
    if (els.sumRate) els.sumRate.textContent = rate === null ? '多档运价' : `× USD ${fixed(rate, 2)}`;
    if (els.sumAmount) els.sumAmount.textContent = `USD ${fixed(calc.total, 2)}`;

    updateFx(calc, model);

    if (els.note) {
      const term = String((window.QuoteApp.getData && window.QuoteApp.getData().tradeTerm) || '').toUpperCase();
      const message = calc.active === true ? '' : NOT_INCLUDED[term] || `当前 ${term || '所选条款'} 不含海运费，本次结果未计入报价`;
      els.note.textContent = message;
      els.note.hidden = !message;
    }
  }

  function bind() {
    els.toggle.addEventListener('click', () => {
      const current = window.QuoteApp.getComputed().freightCalc;
      window.QuoteApp.setFreightCalc({ enabled: !(current && current.enabled) });
      sync();
    });

    if (els.modes) {
      els.modes.addEventListener('click', (event) => {
        const button = event.target.closest('[data-freight-mode]');
        if (!button) return;
        window.QuoteApp.setFreightCalc({ mode: button.dataset.freightMode });
        sync();
      });
    }

    // 输入即写回状态：公式与合计都在 quote.js 里算，这里只负责把值交上去
    els.body.addEventListener('input', (event) => {
      const input = event.target.closest('[data-qf-field]');
      if (!input) return;
      const tr = input.closest('tr');
      if (!tr) return;
      window.QuoteApp.setFreightCalcRow(tr.dataset.productId, input.dataset.qfField, input.value);
    });

    window.addEventListener('yanjie:quote-rendered', sync);

    const items = q('quoteItems');
    if (items && window.MutationObserver) {
      new MutationObserver(() => sync()).observe(items, { childList: true });
    }
  }

  function start() {
    els = {
      toggle: q('quoteFreightToggle'),
      panel: q('quoteFreightCalc'),
      body: q('quoteFreightRows'),
      modes: document.querySelector('.quote-freight-modes'),
      sumBillable: q('quoteFreightSumBillable'),
      sumRate: q('quoteFreightSumRate'),
      sumAmount: q('quoteFreightSumAmount'),
      note: q('quoteFreightNote'),
      freight: q('quoteFreight'),
      auto: q('quoteFreightAuto'),
      rateUnit: document.querySelector('.qf-rate-unit'),
      fxHint: q('quoteFreightFx'),
      fx: null,
      fxCell: null,
    };

    // 折合段用整行跨 6 列，避免把那句话塞进 71px 的金额格里
    const tfoot = els.panel ? els.panel.querySelector('tfoot') : null;
    if (tfoot && !tfoot.querySelector('.qf-fx-row')) {
      const tr = document.createElement('tr');
      tr.className = 'qf-fx-row';
      tr.hidden = true;
      const td = document.createElement('td');
      td.colSpan = 6;
      tr.appendChild(td);
      tfoot.appendChild(tr);
    }
    if (tfoot) {
      els.fx = tfoot.querySelector('.qf-fx-row');
      els.fxCell = els.fx ? els.fx.firstElementChild : null;
    }

    if (!els.toggle || !els.panel || !els.body) return;
    bind();
    sync();
  }

  window.YanJieFreightUI = { sync };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
