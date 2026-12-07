/* 费用单列开关（#98）：运费 / 保险费 / 内陆及报关 / 其他 / 进口关税在纸面上单独成行。
 *
 * 与 freight-ui.js / insurance-ui.js 同一套分工：
 *   「印哪几行、每行多少钱」在 quote.js 的 computeQuote（feeLines）与 buildPdfHtml 里，
 *   这里**只提交开关、只显示提示**，绝不自己算一遍钱（两处公式必然分叉）。
 *
 * 三条硬约束（口径 FEE-LINES-SPEC.md 第四、五节）：
 *   1. 默认关。关着时纸面一个字都不许变——已发出的单据重开版式不能动。
 *   2. 成本加成单据（费用已摊进单价）不能单列，打开时要**明说**为什么没有行，
 *      不许静默什么都不发生——静默会让人以为开关坏了。
 *   3. 单列行之和恒等于 feeNotInSubtotal，合计由算法给；本文件不参与任何加减。
 */
(function () {
  'use strict';

  const q = (id) => document.getElementById(id);

  let els = null;

  function readInfo() {
    const api = window.QuoteApp;
    if (!api || typeof api.getFeesItemized !== 'function') return null;
    try {
      return api.getFeesItemized();
    } catch (e) {
      return null;
    }
  }

  function setNote(text) {
    if (!els || !els.note) return;
    if (!text) {
      els.note.hidden = true;
      els.note.textContent = '';
      return;
    }
    els.note.hidden = false;
    els.note.textContent = text;
  }

  function sync() {
    if (!els || !els.toggle) return;
    const info = readInfo();
    if (!info) return;
    const on = Boolean(info.enabled);
    els.toggle.setAttribute('aria-pressed', on ? 'true' : 'false');
    els.toggle.classList.toggle('is-on', on);

    if (!on) {
      setNote('');
      return;
    }
    if (info.spreadIntoUnit) {
      // 成本加成单据：费用已经在单价里，再列一遍就是收两遍
      setNote('本单费用已摊入单价，不单列（成本加成商品没有可分摊的费用行）');
      return;
    }
    const count = Array.isArray(info.lines) ? info.lines.length : 0;
    if (!count) {
      setNote('本单没有可单列的费用（运费 / 保险 / 内陆 / 其他 / 关税 均为 0，或该术语下由买方承担）');
      return;
    }
    const money = Number(info.feeNotInSubtotal) || 0;
    setNote(
      `已在纸面单列 ${count} 项费用，合计 ${money.toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })} 仍计入 TOTAL`
    );
  }

  function onClick() {
    const api = window.QuoteApp;
    if (!api || typeof api.setFeesItemized !== 'function') return;
    const info = readInfo();
    api.setFeesItemized(!(info && info.enabled));
    sync();
  }

  function init() {
    els = { toggle: q('quoteFeesItemized'), note: q('quoteFeeLinesNote') };
    if (!els.toggle) return;
    els.toggle.addEventListener('click', onClick);
    // quote.js 每次重绘完都会广播一次；费用行随商品模式、术语、金额变化，必须跟着刷新提示
    window.addEventListener('yanjie:quote-rendered', sync);
    sync();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  window.YanJieFeeLines = { sync };
})();
