/* 货描与规格的语种开关（#123）：Racyn 裁决「可选允许或不允许」，默认关闭。
 *
 * 与 fee-lines-ui.js / freight-ui.js 同一套分工：
 *   「印英文还是印当地语、要不要标未审定」在 quote.js 的 itemText() 与 buildPdfHtml 里，
 *   这里**只提交开关、只显示提示**。
 *
 * 为什么默认关闭（不是偷懒，是生意）：
 *   1. 报关按英文 HS 编码走，货描一翻就和报关单对不上；
 *   2. UCP600 第 18 条要求各单据货描一致，报价单印西语、PI 印英文即属不符点；
 *   3. 型号一翻就错——6×4 会成 6 por 4，Q235B 会成 Q doscientos treinta y cinco B。
 * 打开是给「客户看不懂英文货描」的场景用的，打开后纸面必须标「未审定」：
 * 机翻稿没有价格效力，不能让客户以为它是终稿。
 */
(function () {
  'use strict';

  const q = (id) => document.getElementById(id);

  let els = null;

  function readInfo() {
    const api = window.QuoteApp;
    if (!api || typeof api.getItemDescTranslate !== 'function') return null;
    try {
      return api.getItemDescTranslate();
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
      setNote('关闭：四语纸面也印英文（报关按英文 HS、三单一致、型号不被误译）');
      return;
    }
    if (info.chinesePaper) {
      setNote('当前是中文单，货描本来就是中文，此开关只影响西/法/俄/阿四语');
      return;
    }
    setNote('已开启：货描与规格翻成客户语言，纸面标「未审定」——机翻稿不作报关与议付依据');
  }

  function onClick() {
    const api = window.QuoteApp;
    if (!api || typeof api.setItemDescTranslate !== 'function') return;
    const info = readInfo();
    api.setItemDescTranslate(!(info && info.enabled));
    sync();
  }

  function init() {
    els = { toggle: q('quoteItemDescTranslate'), note: q('quoteItemDescNote') };
    if (!els.toggle) return;
    els.toggle.addEventListener('click', onClick);
    /* quote.js 每次重绘完都会广播一次；语种切换会改变「当前是不是中文单」的提示 */
    window.addEventListener('yanjie:quote-rendered', sync);
    sync();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  window.YanJieItemDesc = { sync };
})();
