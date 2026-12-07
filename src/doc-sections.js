/* 单据信息区的标准版式：像报关 / 信用证单据那样「标签 + 值」分格排列。
 * 之前是把值直接摊在纸上，客户没法一眼找到 Port of Loading 在哪一格；
 * 这里统一成两列网格，标签带下划线，值另起一行，左右两栏对应模板的固定位置。
 */
(function () {
  'use strict';

  function escapeHtml(text) {
    return String(text == null ? '' : text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function cell(side) {
    if (!side) return '<td class="pg-cell is-empty"></td>';
    const lines = String(side.html == null ? side.value == null ? '' : side.value : side.html);
    return (
      '<td class="pg-cell">' +
      `<u class="pg-label">${escapeHtml(side.label)}</u>` +
      `<div class="pg-value">${lines || '<span class="pg-blank">&nbsp;</span>'}</div>` +
      '</td>'
    );
  }

  /** rows: [{left:{label, html}, right:{label, html}}] */
  function grid(rows) {
    const body = (rows || [])
      .filter(Boolean)
      .map((row) => `<tr>${cell(row.left)}${cell(row.right)}</tr>`)
      .join('');
    return `<table class="paper-grid" role="presentation"><tbody>${body}</tbody></table>`;
  }

  /** 声明条款 + 签字栏，左侧条款、右侧签字，和模板一样并排 */
  function declaration(config) {
    const opts = config || {};
    const items = (opts.items || []).filter(Boolean);
    const list = items.length
      ? `<ol class="paper-decl-list">${items.map((text) => `<li>${escapeHtml(text)}</li>`).join('')}</ol>`
      : '';
    /*
     * 冒号按语种拼，不进词条：
     *   - 中文用全角「：」，其余语种用半角「: 」；
     *   - 阿语 RTL 下把冒号写进词条会被 bidi 重排到错侧（#105 已踩过）。
     * 默认仍是全角：PI 与出口单据暂时没传 lang，保持它们当前的纸面一字不变；
     * 报价单（#117）传了 lang，英文单上的全角冒号就是这次修掉的那处。
     */
    const colon = opts.colon || ((opts.lang || 'zh') === 'zh' ? '：' : ': ');
    const row = (label) => `<span>${escapeHtml(label)}${colon}</span>`;
    return `
      <section class="paper-decl-block">
        <div class="paper-decl-col">
          <u class="pg-label">${escapeHtml(opts.title || 'Declaration')}</u>
          ${list}
        </div>
        <div class="paper-decl-col paper-decl-sign">
          <u class="pg-label">${escapeHtml(opts.signTitle || 'SIGNATURE & DATE')}</u>
          <div class="paper-decl-sealer">
            <span>${escapeHtml(opts.sealerLabel || 'SELLER')}${colon}${escapeHtml(opts.company || '')}</span>
            ${row(opts.byLabel || 'By')}
            ${row(opts.nameLabel || 'Name')}
            ${row(opts.titleLabel || 'Title')}
            ${row(opts.dateLabel || 'Date')}
          </div>
          <div class="paper-decl-seal">${opts.sealHtml || ''}</div>
        </div>
      </section>`;
  }

  window.YanJieSections = { grid, declaration, escapeHtml };
})();
