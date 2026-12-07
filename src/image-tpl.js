'use strict';

/*
 * 图片模板渲染器：底图 = 用户投喂的单据照片，上面按识别出的文字块盖「字段」。
 *
 * 为什么这么做：扫描件要还原成 HTML 表格，得先 OCR 再重建合并单元格，
 * 中文扫描件识别率并不可靠；把原图当底版、只把要变的字段盖上去，
 * 版式 100% 保真，而且用户点一下就能改字段，导出的 PDF 也是同一张 DOM。
 */
(function () {
  /*
   * 标签与字段名都来自统一字段表 src/tpl-fields.js——这里不再自己抄一份。
   * 之前这 20 条和 electron/template-ai.js 的字段名对不上（piNo/docNo、
   * portDestination/destination、paymentTerms/payment），结果是 AI 认得的字段纸面接不住。
   */
  const F = (typeof window !== 'undefined' && window.YanJieTplFields) || null;
  const FIELD_LABELS = F ? F.labels() : {};

  /** 字段 → 中文标签。表在就用表，表没加载（脚本顺序错了）就退回键名，不崩。 */
  function labelOf(key) {
    if (F && typeof F.label === 'function') return F.label(key);
    return FIELD_LABELS[key] || String(key || '');
  }

  function text(id) {
    return document.getElementById(id)?.textContent?.trim() || '';
  }

  function value(id) {
    return document.getElementById(id)?.value?.trim() || '';
  }

  function readItems(container) {
    if (!container) return [];
    return Array.from(container.querySelectorAll('.quote-item')).map((node) => {
      const field = (name) => node.querySelector(`[data-item-field="${name}"]`)?.value?.trim() || '';
      return {
        description: field('description'),
        qty: field('qty'),
        unit: field('unit'),
        unitPrice: field('unitPrice'),
        amount: node.querySelector('[data-item-amount]')?.textContent?.trim() || '',
      };
    });
  }

  function collect(kind) {
    if (kind === 'pi') {
      return {
        docNo: value('piNo'),
        date: value('piDate'),
        validity: value('piValidity'),
        buyer: value('piBuyer'),
        seller: '',
        destination: value('piPortDestination'),
        portLoading: value('piPortLoading'),
        tradeTerm: value('piTradeTerm'),
        payment: value('piPayment'),
        delivery: value('piDelivery'),
        currency: value('piCurrency'),
        total: text('piMetricTotal'),
        deposit: text('piMetricDeposit'),
        balance: text('piMetricBalance'),
        remarks: value('piRemarks'),
        items: readItems(document.getElementById('piItems')),
      };
    }
    return {
      docNo: value('quoteNo'),
      date: value('quoteDate'),
      validity: value('quoteValidity'),
      buyer: value('quoteCustomer'),
      seller: '',
      destination: value('quoteDestination'),
      portLoading: '',
      tradeTerm: value('quoteTradeTerm'),
      payment: '',
      delivery: '',
      currency: value('quoteCurrency'),
      total: text('quoteMetricTotal'),
      deposit: '',
      balance: '',
      remarks: '',
      items: readItems(document.getElementById('quoteItems')),
    };
  }

  function escapeHtml(input) {
    return String(input == null ? '' : input).replace(/[&<>"']/g, (character) => {
      const map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
      return map[character];
    });
  }

  function itemLines(items) {
    return items
      .filter((item) => item.description || item.unitPrice)
      .map((item) => {
        const left = [item.description, item.qty && `${item.qty} ${item.unit || ''}`.trim()]
          .filter(Boolean)
          .join('   ');
        return { left, price: item.unitPrice, amount: item.amount };
      });
  }

  function blockHtml(block, data) {
    /*
     * 老模板里 block.field 存的是旧写法（piNo / portDestination / paymentTerms），
     * 而 collect() 返回的是规范名（docNo / destination / payment）。
     * 不归一就会「标签显示对了、值永远空着」——比报错更难发现。
     */
    const fieldKey = (F && typeof F.canonical === 'function' && F.canonical(block.field)) || block.field;
    const currency = data.currency || 'USD';
    const style = [
      `left:${block.x}%`,
      `top:${block.y}%`,
      `width:${block.w}%`,
      `height:${block.h}%`,
      `font-size:${(block.h * 0.62).toFixed(2)}cqh`,
    ].join(';');
    const align = block.align === 'right' ? 'right' : block.align === 'center' ? 'center' : 'left';

    if (fieldKey === 'items') {
      const lines = itemLines(data.items || []);
      if (!lines.length) {
        return `<div class="imgtpl-block is-empty" style="${style};text-align:${align}" data-block="${block.id}">${escapeHtml(labelOf('items'))}</div>`;
      }
      const rows = lines
        .map(
          (line) =>
            `<span class="imgtpl-item"><b>${escapeHtml(line.left)}</b><i>${escapeHtml(
              line.price ? `${currency} ${line.price}` : ''
            )}</i><em>${escapeHtml(line.amount || '')}</em></span>`
        )
        .join('');
      return `<div class="imgtpl-block imgtpl-items" style="${style}" data-block="${block.id}">${rows}</div>`;
    }

    const raw = data[fieldKey];
    const shown = Array.isArray(raw) ? '' : String(raw || '');
    const label = labelOf(fieldKey);
    if (!shown) {
      return `<div class="imgtpl-block is-empty" style="${style};text-align:${align}" data-block="${block.id}">${escapeHtml(
        label
      )}</div>`;
    }
    return `<div class="imgtpl-block" style="${style};text-align:${align}" data-block="${block.id}">${escapeHtml(
      shown
    )}</div>`;
  }

  function build(tpl, kind) {
    const layout = tpl.layout || {};
    const data = collect(kind);
    const blocks = Array.isArray(layout.blocks) ? layout.blocks : [];
    const overlays = blocks
      .filter((block) => block.field)
      .map((block) => blockHtml(block, data))
      .join('');
    const ratio = layout.width && layout.height ? `${layout.width} / ${layout.height}` : '707 / 1000';
    return `
      <div class="imgtpl-stage" style="aspect-ratio:${ratio};--imgtpl-paper:${escapeHtml(
        layout.accent || '#ffffff'
      )};background-image:url('${layout.image}')">
        ${overlays}
      </div>`;
  }

  const observers = new Map();
  const busy = new Set();

  function paperFor(kind) {
    if (kind === 'doc') return document.getElementById('docPaper');
    return document.getElementById(kind === 'pi' ? 'piPaper' : 'quotePaper');
  }

  function activeTpl(kind) {
    const lib = window.YanJieTemplates;
    if (!lib || typeof lib.byId !== 'function') return null;
    const id = lib.activeFor(kind);
    const tpl = lib.byId(id);
    return tpl && tpl.layout ? tpl : null;
  }

  function paint(kind) {
    const paper = paperFor(kind);
    const tpl = activeTpl(kind);
    if (!paper) return;
    if (!tpl) {
      if (paper.dataset.imgtpl === '1') {
        paper.dataset.imgtpl = '';
        paper.classList.remove('is-imgtpl');
        paper.innerHTML = '';
        // 交还原渲染器，否则纸面会一直空着
        const App = kind === 'pi' ? window.PIApp : window.QuoteApp;
        const lang = App && App.getPreviewLanguage ? App.getPreviewLanguage() : 'zh';
        App?.setPreviewLanguage?.(lang);
      }
      return;
    }
    if (busy.has(kind)) return;
    busy.add(kind);
    paper.classList.add('is-imgtpl');
    paper.dataset.imgtpl = '1';
    paper.innerHTML = build(tpl, kind);
    busy.delete(kind);
  }

  // 表单改动会让单据模块整块重渲染，这里盯着 paper 把图片版式补回去
  function watch(kind) {
    if (observers.has(kind)) return;
    const paper = paperFor(kind);
    if (!paper) return;
    const observer = new MutationObserver(() => {
      if (busy.has(kind)) return;
      const tpl = activeTpl(kind);
      if (!tpl) return;
      if (paper.querySelector('.imgtpl-stage')) return;
      window.requestAnimationFrame(() => paint(kind));
    });
    observer.observe(paper, { childList: true });
    observers.set(kind, observer);
  }

  function applyAll() {
    ['quote', 'pi'].forEach((kind) => {
      watch(kind);
      paint(kind);
    });
  }

  window.YanJieImageTpl = {
    FIELD_LABELS,
    build,
    paint,
    applyAll,
    collect,
    label: labelOf,
  };
})();
