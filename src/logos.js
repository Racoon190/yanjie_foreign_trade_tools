/* 公司标识（LOGO）：内置万驰 LOGO，可再上传别的主体（不同公司/部门）的标，
 * 单据抬头用当前标识。图片以 dataURL 存本机，导出 PDF 时内联。 */
(function () {
  'use strict';

  const LIST_KEY = 'yanjie:logos:v1';
  const ACTIVE_KEY = 'yanjie:logos:active:v1';

  function builtins() {
    return Array.isArray(window.YANJIE_BUILTIN_LOGOS) ? window.YANJIE_BUILTIN_LOGOS : [];
  }

  function readCustom() {
    try {
      const list = JSON.parse(window.localStorage.getItem(LIST_KEY) || '[]');
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }

  function writeCustom(list) {
    try {
      window.localStorage.setItem(LIST_KEY, JSON.stringify(list));
    } catch {
      /* 存不下就只影响下次启动 */
    }
  }

  function all() {
    return builtins().concat(readCustom());
  }

  function activeId() {
    return window.localStorage.getItem(ACTIVE_KEY) || 'wanchi';
  }

  function active() {
    const list = all();
    return list.find((logo) => logo.id === activeId()) || list[0] || null;
  }

  function setActive(id) {
    try {
      window.localStorage.setItem(ACTIVE_KEY, String(id));
    } catch {
      /* 忽略 */
    }
    document.dispatchEvent(new CustomEvent('yanjie:logo-changed', { detail: { id } }));
    return active();
  }

  function add(input) {
    const name = String((input && input.name) || '').trim() || '未命名标识';
    const data = String((input && input.data) || '');
    if (!data) return null;
    const list = readCustom();
    const logo = { id: 'logo-' + Date.now().toString(36), name, data, builtin: false };
    list.push(logo);
    writeCustom(list);
    return logo;
  }

  function remove(id) {
    const list = readCustom().filter((logo) => logo.id !== id);
    writeCustom(list);
    if (activeId() === id) setActive((builtins()[0] && builtins()[0].id) || (list[0] && list[0].id) || '');
    return true;
  }

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/"/g, '&quot;');
  }

  /* 单据抬头的 LOGO 节点；没有标识时给个文字占位 */
  function html(fallbackText) {
    const logo = active();
    if (!logo) {
      return `<div class="paper-mark">${esc(fallbackText || 'YJ')}</div>`;
    }
    return `<img class="paper-logo" style="height:26px;width:auto;max-width:150px;object-fit:contain;mix-blend-mode:multiply" src="${esc(logo.data)}" alt="${esc(logo.name)}" />`;
  }

  window.YanJieLogos = { all, active, activeId, setActive, add, remove, html };
})();
