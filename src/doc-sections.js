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
    return `
      <section class="paper-decl-block">
        <div class="paper-decl-col">
          <u class="pg-label">${escapeHtml(opts.title || 'Declaration')}</u>
          ${list}
        </div>
        <div class="paper-decl-col paper-decl-sign">
          <u class="pg-label">${escapeHtml(opts.signTitle || 'SIGNATURE & DATE')}</u>
          <div class="paper-decl-sealer">
            <span>${escapeHtml(opts.sealerLabel || 'SELLER')}：${escapeHtml(opts.company || '')}</span>
            <span>${escapeHtml(opts.byLabel || 'By')}：</span>
            <span>${escapeHtml(opts.nameLabel || 'Name')}：</span>
            <span>${escapeHtml(opts.titleLabel || 'Title')}：</span>
            <span>${escapeHtml(opts.dateLabel || 'Date')}：</span>
          </div>
          <div class="paper-decl-seal">${opts.sealHtml || ''}</div>
        </div>
      </section>`;
  }

  window.YanJieSections = { grid, declaration, escapeHtml };
})();
