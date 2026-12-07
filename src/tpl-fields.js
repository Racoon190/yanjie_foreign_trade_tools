/*
 * 模板字段的唯一来源。三处引用同一份，不许各自再抄一遍：
 *   1) electron/template-ai.js  → FIELD_KEYS（AI 可以返回哪些字段）
 *   2) src/image-tpl.js         → FIELD_LABELS（把字段盖到原图上的标签）
 *   3) 将来的结构渲染器          → 字段落哪个槽位
 *
 * 为什么要有这张表：2026-12-04 之前，AI 侧用 `piNo / portDestination / paymentTerms`、
 * 渲染侧用 `docNo / destination / payment`，四组名字对不上，还有 `hsCode` 渲染层压根没有
 * 单据级槽位。结果是「AI 认得的字段，纸面接不住」——不报错，只是永远填不上去。
 *
 * 两条纪律：
 *   - **只有这里能定义字段**。加字段改这张表，然后跑 audit/tpl86.test.js。
 *   - 每个字段必须能落到纸面上的某一处（scope 标明是单据级还是明细行级）。
 *     落不下去的字段不许留在这张表里，否则就是「看着抽到了，其实永远填不上」。
 *
 * 双模导出：主进程 require 得到 module.exports；渲染层 <script> 得到 window.YanJieTplFields。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (root) root.YanJieTplFields = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /*
   * 改表必须让 VERSION +1。
   * 模板解析缓存的失效键是「文件 SHA256 + parserVersion + 字段表 VERSION」，
   * 表变了而版本没变，旧缓存会被继续用，于是新字段永远不生效。
   */
  const VERSION = '1';

  /*
   * scope:
   *   doc  —— 单据级，整张单只有一个值，能作为原图模板上的一个覆盖块（image-tpl 的 data[key] 取得到）
   *   item —— 明细行级，跟着商品行走（纸面在明细行里，如 pi.js:1333 的 `HS <code>`）
   *
   * aliases: 历史写法。旧缓存/旧草稿里存的是别名，靠它归一，不许改名后就不认旧数据。
   *
   * aiExtract: false 表示「模板 AI 不抽这个字段」。默认 doc 级可抽。
   *   明细行级一律 false——AI 返回的是「某一块文字 → 某字段」的单值映射，
   *   多行明细它给不出来，硬抽只会给出半截数据。
   */
  const FIELDS = {
    /* ── 单据级 ───────────────────────────────────────────────── */
    docNo: { scope: 'doc', label: '单号', aliases: ['piNo', 'quoteNo', 'docNumber'] },
    date: { scope: 'doc', label: '日期' },
    validity: { scope: 'doc', label: '有效期' },
    seller: { scope: 'doc', label: '卖方' },
    buyer: { scope: 'doc', label: '买方' },
    destination: { scope: 'doc', label: '目的港', aliases: ['portDestination', 'destinationPort'] },
    portLoading: { scope: 'doc', label: '启运港', aliases: ['portOfLoading'] },
    tradeTerm: { scope: 'doc', label: '贸易术语', aliases: ['incoterm'] },
    payment: { scope: 'doc', label: '付款方式', aliases: ['paymentTerms'] },
    delivery: { scope: 'doc', label: '交货期', aiExtract: false, note: '纸面有槽位；是否让 AI 抽取待 #82 第四步一起定' },
    bank: { scope: 'doc', label: '银行信息', aiExtract: false, note: '银行块多行、易与声明混淆，暂不让 AI 抽' },
    total: { scope: 'doc', label: '合计金额' },
    deposit: { scope: 'doc', label: '定金', aiExtract: false },
    balance: { scope: 'doc', label: '尾款', aiExtract: false },
    currency: { scope: 'doc', label: '币种' },
    remarks: { scope: 'doc', label: '备注', aiExtract: false },
    items: {
      scope: 'doc',
      label: '商品明细（多行）',
      aiExtract: false,
      note: '多行区域，不是单值。AI 不做多行抽取，明细由表单自己收集。',
    },

    /* ── 明细行级 ─────────────────────────────────────────────── */
    description: { scope: 'item', label: '品名/规格', aiExtract: false },
    qty: { scope: 'item', label: '数量', aiExtract: false },
    unit: { scope: 'item', label: '单位', aiExtract: false },
    unitPrice: { scope: 'item', label: '单价', aiExtract: false },
    amount: { scope: 'item', label: '金额', aiExtract: false },
    hsCode: {
      scope: 'item',
      label: 'HS 编码',
      aiExtract: false,
      note: '纸面在明细行内（pi.js:1333），不是单据级槽位。由明细表单手填或 Extern HS 查询回填（#55），模板 AI 不抽。',
    },
  };

  const ALIAS = Object.create(null);
  for (const key of Object.keys(FIELDS)) {
    const row = FIELDS[key];
    ALIAS[key] = key;
    for (const alias of row.aliases || []) ALIAS[alias] = key;
  }

  /** 别名 → 规范键。认不出返回 ''（调用方自己决定丢弃还是报错） */
  function canonical(key) {
    const raw = String(key == null ? '' : key).trim();
    if (!raw) return '';
    return ALIAS[raw] || '';
  }

  function scopeOf(key) {
    const canon = canonical(key);
    return canon ? FIELDS[canon].scope : '';
  }

  /** 该字段在纸面上有没有落点。false = 表里的 bug，回归会判红 */
  function hasSlot(key) {
    const canon = canonical(key);
    return Boolean(canon && (FIELDS[canon].scope === 'doc' || FIELDS[canon].scope === 'item'));
  }

  /** 模板 AI 允许返回的字段（只用这些去拼提示词） */
  function aiKeys() {
    return Object.keys(FIELDS).filter((key) => {
      const row = FIELDS[key];
      if (row.scope !== 'doc') return false;
      return row.aiExtract !== false;
    });
  }

  function docKeys() {
    return Object.keys(FIELDS).filter((key) => FIELDS[key].scope === 'doc');
  }

  function itemKeys() {
    return Object.keys(FIELDS).filter((key) => FIELDS[key].scope === 'item');
  }

  function label(key) {
    const canon = canonical(key);
    return canon ? FIELDS[canon].label : String(key == null ? '' : key);
  }

  /** {key: label} 平表，给 image-tpl 那种直接查表的地方用（含别名，旧数据也能显示中文） */
  function labels() {
    const out = {};
    for (const key of Object.keys(ALIAS)) out[key] = FIELDS[ALIAS[key]].label;
    return out;
  }

  /**
   * 回归钩子：给定一批字段名，返回「渲染层接不住」的那些。
   * 空数组才算过。构造：(a) 不认识的键 (b) 认识但 scope 不合法。
   */
  function unrenderable(keys) {
    const list = Array.isArray(keys) ? keys : [];
    const bad = [];
    for (const key of list) {
      const canon = canonical(key);
      if (!canon) {
        bad.push({ key, reason: 'UNKNOWN_FIELD' });
        continue;
      }
      if (!hasSlot(canon)) bad.push({ key, reason: 'NO_SLOT', canonical: canon });
    }
    return bad;
  }

  return {
    VERSION,
    FIELDS,
    ALIAS,
    canonical,
    scopeOf,
    hasSlot,
    aiKeys,
    docKeys,
    itemKeys,
    label,
    labels,
    unrenderable,
  };
});
