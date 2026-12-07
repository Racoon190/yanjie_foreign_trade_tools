/* 设置面板的扩展：多套公司资料、单据编号、排版与样式。
 * 目的：公司资料独立存档（清空单据不丢）、单号前缀/分隔符可设置、
 * 排版（字段怎么摆）与样式（颜色/网格）分开调。
 */
(function () {
  'use strict';

  const STYLE_KEY = 'yanjie:docstyle:v1';
  const DEFAULTS = { layout: 'grid', grid: 'line', theme: 'classic' };

  function $(id) {
    return document.getElementById(id);
  }

  function readStyle() {
    try {
      const raw = window.localStorage.getItem(STYLE_KEY);
      return raw ? { ...DEFAULTS, ...JSON.parse(raw) } : { ...DEFAULTS };
    } catch {
      return { ...DEFAULTS };
    }
  }

  function saveStyle(patch) {
    const next = { ...readStyle(), ...patch };
    try {
      window.localStorage.setItem(STYLE_KEY, JSON.stringify(next));
    } catch {}
    applyStyle(next);
    return next;
  }

  function applyStyle(style) {
    const conf = style || readStyle();
    for (const id of ['quotePaper', 'piPaper', 'docPaper']) {
      const paper = $(id);
      if (!paper) continue;
      paper.dataset.layout = conf.layout;
      paper.dataset.gridStyle = conf.grid;
      paper.dataset.theme = conf.theme;
      paper.dataset.tpl = conf.theme; // 兼容旧的模板配色选择器
    }
  }

  // ---------- 公司资料 ----------
  const SELLER_FIELDS = {
    settingsSellerCompany: 'company',
    settingsSellerCompanyEn: 'companyEn',
    settingsSellerContact: 'contact',
    settingsSellerPhone: 'phone',
    settingsSellerEmail: 'email',
    settingsSellerWebsite: 'site',
    settingsSellerAddress: 'address',
    settingsSellerAddressEn: 'addressEn',
  };

  const BANK_FIELDS = {
    settingsBankBeneficiary: 'bankAccount',
    settingsBankName: 'bank',
    settingsBankSwift: 'swift',
    settingsBankAddress: 'bankAddr',
  };

  function fillCompanyForm(profile) {
    const source = profile || (window.YanJieCompanies ? window.YanJieCompanies.active() : {});
    for (const [id, field] of Object.entries(SELLER_FIELDS)) {
      const node = $(id);
      if (node) node.value = source[field] || '';
    }
    for (const [id, field] of Object.entries(BANK_FIELDS)) {
      const node = $(id);
      if (node) node.value = source[field] || '';
    }
  }

  function renderCompanyPicker() {
    const pick = $('settingsCompanyPick');
    if (!pick || !window.YanJieCompanies) return;
    const list = window.YanJieCompanies.list();
    const activeId = window.YanJieCompanies.activeId();
    pick.innerHTML = list
      .map(
        (item) =>
          `<option value="${item.id}"${item.id === activeId ? ' selected' : ''}>${(item.company || '未命名公司').replace(/</g, '&lt;')}</option>`
      )
      .join('');
  }

  function bindCompanies() {
    const pick = $('settingsCompanyPick');
    if (!pick || !window.YanJieCompanies) return;
    pick.addEventListener('change', () => {
      const profile = window.YanJieCompanies.setActive(pick.value);
      fillCompanyForm(profile);
      window.QuoteApp?.applySellerProfile?.(window.YanJieCompanies.active());
      window.PIApp?.onActivate?.();
      applyStyle();
    });

    $('settingsCompanyAdd')?.addEventListener('click', () => {
      const profile = window.YanJieCompanies.add();
      renderCompanyPicker();
      fillCompanyForm(profile);
      $('settingsSellerCompany')?.focus();
    });

    $('settingsCompanyDel')?.addEventListener('click', () => {
      const id = window.YanJieCompanies.activeId();
      if (!window.YanJieCompanies.remove(id)) {
        return;
      }
      renderCompanyPicker();
      fillCompanyForm();
    });

    // 任何公司字段改动都落到当前公司档案，不依赖「保存」按钮
    const persist = () => {
      const patch = {};
      for (const [id, field] of Object.entries(SELLER_FIELDS)) {
        const node = $(id);
        if (node) patch[field] = node.value;
      }
      for (const [id, field] of Object.entries(BANK_FIELDS)) {
        const node = $(id);
        if (node) patch[field] = node.value;
      }
      window.YanJieCompanies.save(patch);
      window.QuoteApp?.applySellerProfile?.(window.YanJieCompanies.active());
      window.PIApp?.onActivate?.();
      renderCompanyPicker();
    };
    for (const id of [...Object.keys(SELLER_FIELDS), ...Object.keys(BANK_FIELDS)]) {
      $(id)?.addEventListener('input', persist);
      $(id)?.addEventListener('change', persist);
    }
  }

  // ---------- 单据编号 ----------
  // 表单里的值才是现场值：示例行必须跟着输入实时变，不能读旧存档
  function docNoForm() {
    return {
      prefix: (($('settingsDocPrefix') || {}).value || '').trim(),
      dash: Boolean(($('settingsDocDash') || {}).checked),
      padding: Number(($('settingsDocPadding') || {}).value || 3),
    };
  }

  function docNoExample(conf) {
    const day = window.YanJieDocNo ? window.YanJieDocNo.dateKey() : '';
    const sep = conf.dash ? '-' : '';
    const serial = String(1).padStart(Number(conf.padding) || 3, '0');
    const one = (kind) => [conf.prefix, kind, day, serial].filter(Boolean).join(sep);
    return `示例：${one('Q')} / ${one('PI')}${conf.prefix ? '' : '（前缀为空，单号只剩类型+日期+序号）'}`;
  }

  function renderDocNo() {
    if (!window.YanJieDocNo) return;
    const conf = window.YanJieDocNo.read();
    const prefix = $('settingsDocPrefix');
    const dash = $('settingsDocDash');
    const padding = $('settingsDocPadding');
    if (prefix) prefix.value = conf.prefix;
    if (dash) dash.checked = conf.dash;
    if (padding) padding.value = String(conf.padding);
    const preview = $('docNoPreview');
    if (preview) preview.textContent = docNoExample(docNoForm());
  }

  function bindDocNo() {
    if (!window.YanJieDocNo) return;
    const update = () => {
      const conf = window.YanJieDocNo.save(docNoForm());
      const preview = $('docNoPreview');
      if (preview) preview.textContent = docNoExample({ ...conf, ...docNoForm() });
      // 通知报价单 / PI 把当前单号按新规则重排
      window.YanJieDocNo.announce();
    };
    $('settingsDocPrefix')?.addEventListener('input', update);
    $('settingsDocDash')?.addEventListener('change', update);
    $('settingsDocPadding')?.addEventListener('change', update);
    $('settingsDocReset')?.addEventListener('click', () => {
      window.YanJieDocNo.save({ prefix: 'WANCHI', dash: true, padding: 3 });
      renderDocNo();
      window.YanJieDocNo.announce();
    });
  }

  // ---------- 排版与样式 ----------
  function renderStyleForm() {
    const conf = readStyle();
    const layout = $('settingsLayout');
    const grid = $('settingsGridStyle');
    const theme = $('settingsTheme');
    if (layout) layout.value = conf.layout;
    if (grid) grid.value = conf.grid;
    if (theme) theme.value = conf.theme;
  }

  function bindStyle() {
    const apply = () => {
      saveStyle({
        layout: ($('settingsLayout') || {}).value || 'grid',
        grid: ($('settingsGridStyle') || {}).value || 'line',
        theme: ($('settingsTheme') || {}).value || 'classic',
      });
    };
    $('settingsLayout')?.addEventListener('change', apply);
    $('settingsGridStyle')?.addEventListener('change', apply);
    $('settingsTheme')?.addEventListener('change', apply);
  }

  function boot() {
    renderCompanyPicker();
    bindCompanies();
    renderDocNo();
    bindDocNo();
    renderStyleForm();
    bindStyle();
    applyStyle();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  window.YanJieSettingsExt = { applyStyle, readStyle, fillCompanyForm, renderCompanyPicker };
})();
