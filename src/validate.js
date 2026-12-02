/* 字段格式校验 —— 只提醒、不拦截。
 *
 * 为什么只提醒：外贸单据里的电话/邮箱经常是客户手写的半成品
 * （"+234 802 123 4567 ext.12"、"info(at)alnoor.ng"），硬拦会让业务填不下去。
 * 这里统一在字段下方给一条黄色提示，导出前由「检查单据」汇总。
 */
(function () {
  'use strict';

  const RULES = {
    email: {
      test: (value) => /^[^\s@]+@[^\s@]+\.[A-Za-z]{2,}$/.test(value),
      message: '邮箱格式不对，正确示例：sales@company.com',
      hint: '需要一个 @ 和域名后缀',
    },
    phone: {
      test: (value) => {
        const digits = String(value).replace(/[^\d]/g, '');
        if (digits.length < 7 || digits.length > 15) return false;
        // 允许 + ( ) - 空格 . 与 ext/转接写法
        return /^[+\d][\d\s().-]*(?:\s*(?:ext|转|x)\.?\s*\d{1,6})?$/i.test(String(value).trim());
      },
      message: '电话应为 7–15 位数字，可带 + 国家码、空格或短横线',
      hint: '例：+86 133 2511 9370',
    },
    url: {
      test: (value) => /^https?:\/\/[^\s/]+\.[^\s]{2,}$/i.test(String(value).trim()),
      message: '网址要带 http:// 或 https://，例如 https://www.company.com',
      hint: '例：https://www.wanchigroup.com',
    },
    swift: {
      test: (value) => /^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(String(value).replace(/\s/g, '').toUpperCase()),
      message: 'SWIFT/BIC 应为 8 位或 11 位字母数字（前 4 位银行、5–6 位国家）',
      hint: '例：SHRCCNSHXXX',
    },
    hsCode: {
      test: (value) => /^\d{4}(\.?\d{2}){0,3}$/.test(String(value).replace(/\s/g, '')),
      message: 'HS 编码应为 4–10 位数字，可带点号分隔',
      hint: '例：8704.23',
    },
    docNo: {
      test: (value) => /^[A-Za-z0-9][A-Za-z0-9/_.-]{2,31}$/.test(String(value).trim()),
      message: '单号建议用字母/数字与 / _ . -，长度 3–32 位',
      hint: '例：PI-20261202-229',
    },
  };

  const TYPE_BY_KEY = {
    email: 'email',
    buyerEmail: 'email',
    sellerEmail: 'email',
    contactEmail: 'email',
    phone: 'phone',
    buyerPhone: 'phone',
    sellerPhone: 'phone',
    contactPhone: 'phone',
    website: 'url',
    sellerWebsite: 'url',
    url: 'url',
    swift: 'swift',
    bankSwift: 'swift',
    hsCode: 'hsCode',
    piNo: 'docNo',
    quoteNo: 'docNo',
    invoiceNo: 'docNo',
    contractNo: 'docNo',
    draftNo: 'docNo',
  };

  function typeForKey(key) {
    return TYPE_BY_KEY[String(key || '')] || '';
  }

  function check(type, value) {
    const raw = String(value == null ? '' : value).trim();
    if (!raw) return '';
    const rule = RULES[type];
    if (!rule) return '';
    return rule.test(raw) ? '' : rule.message;
  }

  function hintNode(field) {
    let node = field.querySelector('.field-warn');
    if (!node) {
      node = document.createElement('em');
      node.className = 'field-warn';
      node.hidden = true;
      field.appendChild(node);
    }
    return node;
  }

  /* 给一个输入框挂上校验；返回可手动触发的 refresh() */
  function attach(input, type, options = {}) {
    if (!input || !RULES[type]) return () => '';
    const field = input.closest('.quote-field') || input.parentElement;
    const refresh = () => {
      const message = check(type, input.value);
      const node = field ? hintNode(field) : null;
      if (node) {
        node.textContent = message;
        node.hidden = !message;
      }
      field?.classList.toggle('is-invalid', Boolean(message));
      input.setAttribute('aria-invalid', message ? 'true' : 'false');
      if (!message) input.removeAttribute('title');
      else input.title = message;
      return message;
    };
    if (input.dataset.validateBound !== '1') {
      input.dataset.validateBound = '1';
      input.addEventListener('blur', refresh);
      input.addEventListener('input', () => {
        // 输入中只清掉旧提示，避免每按一个字就红一次
        if (field?.classList.contains('is-invalid')) refresh();
      });
    }
    if (options.initial !== false) refresh();
    return refresh;
  }

  /* 扫描容器里所有带 data-validate 的输入框并挂载 */
  function bindAll(root = document) {
    const nodes = root.querySelectorAll('[data-validate]');
    for (const input of nodes) attach(input, input.dataset.validate);
    return nodes.length;
  }

  /* 收集容器内所有当前无效字段，供「检查单据」复用 */
  function collect(root = document) {
    const out = [];
    for (const input of root.querySelectorAll('[data-validate]')) {
      const message = check(input.dataset.validate, input.value);
      if (!message) continue;
      out.push({
        field: input.id || input.dataset.docField || input.name || '',
        message,
        value: input.value,
      });
    }
    return out;
  }

  window.YanJieValidate = { rules: RULES, check, attach, bindAll, collect, typeForKey };
})();
