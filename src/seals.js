/* 公司/部门印章：内置万驰公章一枚，可再上传任意公司的章，单据签字处自动盖章。
 * 图片以 dataURL 存在本机，导出 PDF 时随 HTML 内联，不依赖外链。 */
(function () {
  'use strict';

  const LIST_KEY = 'yanjie:seals:v1';
  const ACTIVE_KEY = 'yanjie:seals:active:v1';

  function builtins() {
    return Array.isArray(window.YANJIE_BUILTIN_SEALS) ? window.YANJIE_BUILTIN_SEALS : [];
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
      /* 存不下就算了，本次仍可用 */
    }
  }

  function all() {
    return builtins().concat(readCustom());
  }

  function activeId() {
    const id = window.localStorage.getItem(ACTIVE_KEY);
    return id || 'wanchi';
  }

  function active() {
    const list = all();
    return list.find((seal) => seal.id === activeId()) || list[0] || null;
  }

  function setActive(id) {
    try {
      window.localStorage.setItem(ACTIVE_KEY, String(id));
    } catch {
      /* 忽略 */
    }
    document.dispatchEvent(new CustomEvent('yanjie:seal-changed', { detail: { id } }));
    return active();
  }

  function add(input) {
    const name = String((input && input.name) || '').trim() || '未命名印章';
    const data = String((input && input.data) || '');
    if (!data) return null;
    const list = readCustom();
    const seal = { id: 'seal-' + Date.now().toString(36), name, data, builtin: false };
    list.push(seal);
    writeCustom(list);
    return seal;
  }

  function remove(id) {
    const list = readCustom().filter((seal) => seal.id !== id);
    writeCustom(list);
    if (activeId() === id) setActive((builtins()[0] && builtins()[0].id) || (list[0] && list[0].id) || '');
    return true;
  }

  function rename(id, name) {
    const list = readCustom();
    const target = list.find((seal) => seal.id === id);
    if (!target) return false;
    target.name = String(name || '').trim() || target.name;
    writeCustom(list);
    return true;
  }

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/"/g, '&quot;');
  }

  /* 单据签字处的印章节点；没有启用的章就返回空串 */
  function html(extraClass) {
    const seal = active();
    if (!seal) return '';
    // 样式内联，屏幕预览与 PDF（各自独立样式表）都不用再依赖外部 CSS
    return `<img class="paper-seal${extraClass ? ' ' + extraClass : ''}" style="position:absolute;right:0;top:-52px;width:86px;height:auto;mix-blend-mode:multiply;opacity:.88;pointer-events:none" src="${esc(seal.data)}" alt="${esc(seal.name)}" />`;
  }

  window.YanJieSeals = {
    all,
    active,
    activeId,
    setActive,
    add,
    remove,
    rename,
    html,
  };
})();
