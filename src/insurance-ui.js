/* 保险费计算器：开关 + 加成率 / 费率。
 *
 * 与 freight-ui.js 同一套分工：公式与回填都在 quote.js 的 computeQuote 里，
 * 这里只消费结果、只提交参数，绝不自己再算一遍（否则两处公式必然分叉）。
 *   getInsuranceCalc() → { enabled, markupPct, ratePermille, active, base, value, termIncludesInsurance }
 *   setInsuranceCalc({ enabled | markupPct | ratePermille })
 *
 * 三条硬约束：
 *   1. 关掉开关**不许清零**已填的保险费（运费那里踩过这个坑：行数对不上就把 288 冲成 0）；
 *   2. EXW / FOB 下该术语由买方投保 → 开关置灰并写明原因，不许「算了却不上纸」；
 *   3. 算法与 PI 对齐：货值 × 加成率% × 费率‰（pi.js 的 insuranceAuto = 货值 × 1.1 / 1000）。
 */
(function () {
  'use strict';

  const TERM_BUYER_INSURES = {
    EXW: 'EXW 由买方投保，保险费不计入本报价',
    FOB: 'FOB 由买方投保，保险费不计入本报价',
    FCA: 'FCA 由买方投保，保险费不计入本报价',
    FAS: 'FAS 由买方投保，保险费不计入本报价',
  };

  let els = null;

  const q = (id) => document.getElementById(id);

  const rawNumber = (value) => {
    const n = Number(value);
    if (!Number.isFinite(n)) return '';
    return String(Number(n.toFixed(3)));
  };

  const money = (value) => {
    const n = Number(value);
    const safe = Number.isFinite(n) ? n : 0;
    return safe.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  };

  /* 币种符号：**以纸面口径为准**。
   *
   * quote.js 的 formatMoney 用 `CURRENCIES[code].symbol`，所以这里镜像同一张表——
   * 卡片与纸面才会印出同一个符号（CAD → C$，而不是 $）。
   * 这张表必须与 quote.js:13 的 CURRENCIES 保持一致；新增币种两边都要加。
   *
   * 表里没有的币种一律退化成「代码 + 数字」，**绝不猜一个 $ 顶上**：
   * 这里原来写死 `USD`，导出一张 CAD 的单，卡片印「USD 144,195.02」，
   * 报价币种被当成美元，人照抄进邮件就是报错价（#103）。 */
  const SYMBOLS = {
    USD: '$',
    EUR: '€',
    GBP: '£',
    JPY: '¥',
    AUD: 'A$',
    CAD: 'C$',
    AED: 'AED ',
    SAR: 'SAR ',
    RUB: '₽',
    CNY: '¥',
  };

  function currencyCode() {
    let code = '';
    try {
      const api = window.QuoteApp;
      if (api && typeof api.getData === 'function') {
        code = String(api.getData().currency || '');
      }
    } catch (error) {
      code = '';
    }
    if (!code) {
      const el = q('quoteCurrency');
      code = el ? String(el.value || '') : '';
    }
    return code.trim().toUpperCase();
  }

  /** 带币种的金额文本。币种未知时只印数字，不编符号 —— 宁可少一个符号，也不能印错币种。 */
  function amountText(value) {
    const code = currencyCode();
    if (!code) return money(value);
    const symbol = SYMBOLS[code];
    return `${symbol || `${code} `}${money(value)}`;
  }

  function readState() {
    const api = window.QuoteApp;
    if (!api || typeof api.getInsuranceCalc !== 'function') return null;
    try {
      return api.getInsuranceCalc();
    } catch (error) {
      return null;
    }
  }

  function paint(calc) {
    if (!els || !calc) return;
    const termOk = calc.termIncludesInsurance !== false;
    const on = calc.enabled === true && termOk;

    els.panel.hidden = !on;
    els.toggle.setAttribute('aria-pressed', on ? 'true' : 'false');
    els.toggle.classList.toggle('is-on', on);

    /* EXW/FOB：置灰 + 说明原因。用户得知道「为什么点不动」，只置灰不给原因等于没做。 */
    els.toggle.disabled = !termOk;
    const term = String((window.QuoteApp.getData && window.QuoteApp.getData().tradeTerm) || '').toUpperCase();
    const buyerInsures = TERM_BUYER_INSURES[term] || '';
    els.toggle.title = termOk
      ? '打开 / 关闭保险费计算器'
      : buyerInsures || `当前 ${term || '所选条款'} 由买方投保`;

    const autoFilled = on && calc.active === true;
    if (els.insurance) els.insurance.readOnly = autoFilled;
    if (els.auto) els.auto.hidden = !autoFilled;

    /* 开关关着时保持手填值不动；开着时把状态里的数同步进输入框（quote.js 只在 fillForm 回写） */
    if (autoFilled && els.insurance && document.activeElement !== els.insurance) {
      const total = window.QuoteApp.getData().fees.insurance;
      const next = String(total == null || total === '' ? 0 : total);
      if (els.insurance.value !== next) els.insurance.value = next;
    }

    if (!on) return;

    if (els.markup && document.activeElement !== els.markup) {
      const next = rawNumber(calc.markupPct);
      if (els.markup.value !== next) els.markup.value = next;
    }
    if (els.rate && document.activeElement !== els.rate) {
      const next = rawNumber(calc.ratePermille);
      if (els.rate.value !== next) els.rate.value = next;
    }

    if (els.formula) {
      els.formula.textContent = `货值 × ${rawNumber(calc.markupPct)}% × ${rawNumber(calc.ratePermille)}‰`;
    }
    if (els.result) {
      els.result.textContent = amountText(calc.value);
    }

    /* 基数说明单独一行。报价单的货值**已含**摊进单价的海运费，写成「不含运费」会让人
     * 以为漏算——口径 #85 明确纠正过这句。 */
    if (els.base) {
      const hasBase = Number(calc.base) > 0;
      els.base.textContent = hasBase
        ? `基数：货值（已含摊入单价的海运费，不含保险费本身）${amountText(calc.base)}`
        : '';
      els.base.hidden = !hasBase;
    }

    /* 基数为 0 时不能只显示一个 0.00 就完事——那看着像「算出来了」，实际是没商品行。
     * INCOTERMS：CIF 要求保险金额不低于合同价 110%，低于这个数**标黄但不拦截**——
     * 拦截会挡住真实的商业决定，静默放过则单子在法律上站不住。 */
    if (els.hint) {
      const markup = Number(calc.markupPct);
      const belowIncoterms = Number.isFinite(markup) && markup > 0 && markup < 110;
      let message = '';
      let warn = false;
      if (!termOk) {
        message = buyerInsures;
        warn = true;
      } else if (!(Number(calc.base) > 0)) {
        message = '还没有商品货值，先填商品行与成本单价';
        warn = true;
      } else if (belowIncoterms) {
        message = `加成率 ${rawNumber(markup)}% 低于 Incoterms 2020 CIF 最低 110% 要求：保额不足时按比例赔付，出险可能赔不满`;
        warn = true;
      }
      els.hint.textContent = message;
      els.hint.hidden = !message;
      els.hint.classList.toggle('is-warn', warn);
    }
  }

  function sync() {
    paint(readState());
  }

  function bind() {
    els.toggle.addEventListener('click', () => {
      if (els.toggle.disabled) return;
      const current = readState();
      window.QuoteApp.setInsuranceCalc({ enabled: !(current && current.enabled) });
      sync();
    });

    if (els.close) {
      els.close.addEventListener('click', () => {
        window.QuoteApp.setInsuranceCalc({ enabled: false });
        sync();
      });
    }

    const commit = (patch) => {
      window.QuoteApp.setInsuranceCalc(patch);
      sync();
    };

    if (els.markup) {
      els.markup.addEventListener('input', () => commit({ markupPct: els.markup.value }));
    }
    if (els.rate) {
      els.rate.addEventListener('input', () => commit({ ratePermille: els.rate.value }));
    }

    window.addEventListener('yanjie:quote-rendered', sync);

    // 换术语（EXW/FOB ↔ CIF）时开关的可用态要跟着变
    const termSelect = q('quoteTradeTerm');
    if (termSelect) termSelect.addEventListener('change', () => sync());

    /* 换币种时卡片上的符号必须立刻跟着变（USD → CAD 不能等重开面板）。
     * change 之后 quote.js 会重算并广播 yanjie:quote-rendered，但那一刻币种已写入状态，
     * 这里再补一次双保险，避免币种先画、金额后到的闪回。 */
    const currencySelect = q('quoteCurrency');
    if (currencySelect) currencySelect.addEventListener('change', () => sync());
  }

  function start() {
    els = {
      toggle: q('quoteInsuranceToggle'),
      panel: q('quoteInsuranceCalc'),
      close: q('quoteInsuranceClose'),
      markup: q('quoteInsuranceMarkup'),
      rate: q('quoteInsuranceRate'),
      formula: q('quoteInsuranceFormula'),
      result: q('quoteInsuranceResult'),
      base: q('quoteInsuranceBase'),
      hint: q('quoteInsuranceHint'),
      insurance: q('quoteInsurance'),
      auto: q('quoteInsuranceAuto'),
    };
    if (!els.toggle || !els.panel) return;
    bind();
    sync();
    // 草稿异步载入时先画一次默认态，避免面板一直空着
    window.setTimeout(sync, 300);
    window.setTimeout(sync, 1200);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }

  window.InsuranceCalcUI = { sync, getState: () => readState() };
})();
