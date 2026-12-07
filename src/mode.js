/*
 * 双版本注册中心：卡车机械部专用版 / 外贸通用版。
 *
 * 设计原则（别改，改之前先想清楚）：
 *   1. **只有这里能定义两版差异**。费用项、公式 id、控件取舍、单号前缀、提示文案，
 *      全部收敛到 PLAN 这一个对象；其它文件只许读，不许各自 if (mode === 'truck')。
 *   2. **数据靠命名空间隔离，不靠过滤**。不是"读出来再筛掉对方的数据"，
 *      而是两版从一开始就写在不同键上，怎么可能串。
 *   3. **切换靠整页重载**。所有消费方都在模块加载时取一次键（const），
 *      切版本后重载，各模块自然拿到新键；不需要在每个读写点重算，也不会漏改一处。
 *   4. **不迁移、不清理对方**。切回来原样就在；唯一例外是首次升级时把老键
 *      （yanjie:*）原样播给「外贸通用版」，因为默认版本就是它、老用户的数据本就属于它。
 *
 * 双模导出：渲染层 <script> 拿 window.YanJieMode；主进程 require 拿 module.exports。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (root) root.YanJieMode = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /* 版本键本身必须与版本无关，否则读不到"现在是哪一版" */
  const MODE_KEY = 'yanjie:mode:v1';
  const SEED_FLAG = 'yj.meta.seeded';
  const DEFAULT_MODE = 'trade'; // 不改变现有用户习惯：默认仍是外贸通用版

  /*
   * 两版差异全集。
   * formula 只是"用哪套算法"的标识，具体公式在 #94 实现——本文件不写算钱逻辑。
   */
  const PLAN = {
    trade: {
      id: 'trade',
      label: '外贸通用版',
      short: '通用',
      formula: 'margin', // 现状口径：成本 + 费用 + 利润率摊入单价
      notice: '', // 通用版不需要额外警示
      // 现有费用项，顺序即界面顺序
      fees: ['domestic', 'freight', 'insurance', 'other'],
      // 该版默认展示的贸易术语（顺序即下拉顺序）
      terms: ['FOB', 'CIF', 'CFR', 'EXW', 'FCA', 'DDP'],
      controls: {
        freightCalc: true, // 运费计算器
        insuranceCalc: true, // 保险费计算器
        layeredTerms: false, // 分层贸易术语（EXW→FCA→…）不做分层展示
        portGlue: false, // 港杂明细面板
      },
      docNoPrefix: 'WANCHI',
    },
    truck: {
      id: 'truck',
      label: '卡车机械部专用版',
      short: '卡车',
      formula: 'layered', // EXW→FCA→FOB→CIF→CFR→DDP 分层口径（#94 实现）
      // Racyn 原话要求：必须标明适用范围，防止被误用到别的品类
      notice: '本计算口径仅适用于卡车/工程机械部',
      // 卡车版多出的费用项（外贸版没有）；freight/insurance 两版共用
      fees: [
        'domesticTrucking', // 国内陆地运输（默认 5000 RMB）
        'exportCustoms', // 出口报关费（默认 100 RMB）
        'licenseFee', // 许可证费（默认 13000 RMB，含证书则不加）
        'portGlue', // 港杂（30/RT + 550/BL + 100/票，可改）
        'freight', // 海运费（体积或重量取大 × 单位运价）
        'insurance', // 保险费（默认货值×1.1/1000）
        'destPortCharges', // 目的港杂费
        'importClearance', // 进口清关费
        'destTax', // 目的国关税及税费
        'destTrucking', // 目的国内陆运费
      ],
      // 卡车版按分层顺序列术语（口径原文：EXW→FCA→FOB→CIF→CFR→DDP）
      terms: ['EXW', 'FCA', 'FOB', 'CIF', 'CFR', 'DDP'],
      controls: {
        freightCalc: true,
        insuranceCalc: true,
        layeredTerms: true,
        portGlue: true,
      },
      // 单号前缀分开，避免两版号段混用（用户仍可在设置里改）
      docNoPrefix: 'WANCHI-T',
    },
  };

  const MODES = Object.keys(PLAN);
  let cached = null;

  function normalize(value) {
    const raw = String(value == null ? '' : value).trim().toLowerCase();
    return MODES.includes(raw) ? raw : DEFAULT_MODE;
  }

  function mode() {
    if (cached) return cached;
    let stored = '';
    try {
      stored = (typeof localStorage !== 'undefined' && localStorage.getItem(MODE_KEY)) || '';
    } catch (error) {
      stored = '';
    }
    cached = stored ? normalize(stored) : DEFAULT_MODE;
    return cached;
  }

  function is(which) {
    return mode() === String(which || '').toLowerCase();
  }

  function cfg() {
    return PLAN[mode()];
  }

  function label(which) {
    return PLAN[normalize(which || mode())].label;
  }

  function notice() {
    return cfg().notice;
  }

  /*
   * 命名空间键：yj.<域>.<版本>.<其余>
   *   key('quote:current')        → yj.quote.trade.current
   *   key('docno:seq:Q:20261204') → yj.docno.trade.seq.Q.20261204
   */
  function key(name) {
    const parts = String(name == null ? '' : name)
      .split(':')
      .map((part) => part.trim())
      .filter(Boolean);
    if (!parts.length) throw new Error('YanJieMode.key: 需要形如 "quote:current" 的键名');
    return ['yj', parts[0], mode(), ...parts.slice(1)].join('.');
  }

  /* 草稿镜像文件名：drafts/quote.trade.json / quote.truck.json */
  function draftName(kind) {
    const base = String(kind == null ? '' : kind).replace(/[^a-z0-9_-]/gi, '') || 'quote';
    return `${base}.${mode()}`;
  }

  /*
   * 老键 → 新键。只在「外贸通用版」下播种，因为老数据本来就属于默认版。
   * 固定键用表；带日期的流水键按前缀处理（数量不定，不能穷举）。
   */
  const LEGACY_EXACT = {
    'yanjie:quote:current:v1': 'quote:current',
    'yanjie:quote:library:v1': 'quote:library',
    'yanjie:pi:current:v1': 'pi:current',
    'yanjie:pi:library:v1': 'pi:library',
    'yanjie:docno:v1': 'docno:config',
    'yanjie:templates:v1': 'templates:list',
    'yanjie:template:active:v1': 'templates:active',
  };
  const LEGACY_PREFIX = [
    ['yanjie:quote:seq:', 'quote:seq:'],
    ['yanjie:pi:seq:', 'pi:seq:'],
    ['yanjie:docno:seq:', 'docno:seq:'],
  ];

  /*
   * 首次升级：把老键原样播一份到当前版本的命名空间。
   * - 只在新键为空时写，绝不覆盖已存在的值；
   * - **不删除老键**（留着可回退，也防止播种出错后无法恢复）；
   * - 只在 trade 下做（默认版即老数据的归属）。
   */
  function seed() {
    const report = { ok: true, mode: mode(), seeded: 0, skipped: 0, done: false, error: '' };
    try {
      if (mode() !== DEFAULT_MODE) return { ...report, reason: 'not-default-mode' };
      if (localStorage.getItem(SEED_FLAG)) return { ...report, reason: 'already-seeded' };

      const put = (legacyKey, name) => {
        const target = key(name);
        if (localStorage.getItem(target) != null) {
          report.skipped += 1;
          return;
        }
        const raw = localStorage.getItem(legacyKey);
        if (raw == null) return;
        localStorage.setItem(target, raw);
        report.seeded += 1;
      };

      for (const [legacyKey, name] of Object.entries(LEGACY_EXACT)) put(legacyKey, name);

      const all = [];
      for (let i = 0; i < localStorage.length; i += 1) all.push(localStorage.key(i));
      for (const raw of all) {
        if (!raw) continue;
        for (const [prefix, namePrefix] of LEGACY_PREFIX) {
          if (raw.startsWith(prefix)) put(raw, namePrefix + raw.slice(prefix.length));
        }
      }

      localStorage.setItem(SEED_FLAG, new Date().toISOString());
      report.done = true;
    } catch (error) {
      report.ok = false;
      report.error = String((error && error.message) || error);
    }
    return report;
  }

  /*
   * 切版本。只写版本键，**不动任何一版的数据**。
   * 返回 ok 后由调用方 reload——本函数不 reload，方便单测。
   */
  function set(next) {
    const target = String(next == null ? '' : next).trim().toLowerCase();
    if (!MODES.includes(target)) return { ok: false, message: '未知版本：' + next };
    const from = mode();
    try {
      localStorage.setItem(MODE_KEY, target);
      cached = target;
      return { ok: true, mode: target, from };
    } catch (error) {
      return { ok: false, message: String((error && error.message) || error) };
    }
  }

  /* 两版共用的部分：列清楚，免得以后有人以为"共性"是随口说的 */
  const SHARED = [
    '单据骨架与纸面版式（paper-css，三张单同一套）',
    '六语词表与导出闸（i18n / terms）',
    '导出 PDF / Excel 与文件命名',
    '公司档案与报价方信息',
    '模板库结构与字段表（tpl-fields）',
    'doc-check 检查器',
    '汇率与外部数据层（Extern）',
  ];

  function describe(which) {
    const id = normalize(which || mode());
    const row = PLAN[id];
    return {
      id: row.id,
      label: row.label,
      formula: row.formula,
      fees: row.fees.slice(),
      terms: row.terms || [],
      notice: row.notice,
      controls: { ...row.controls },
      keys: {
        quoteCurrent: key('quote:current'),
        piCurrent: key('pi:current'),
        docNoConfig: key('docno:config'),
        templates: key('templates:list'),
      },
      draft: draftName('quote'),
    };
  }

  /*
   * 加载即播种：老键（yanjie:*）→ 当前版本命名空间。
   * 放在这里而不是 app.js，是因为 mode.js 是第一个加载的模块，
   * 而 quote/pi/docno/templates 在这之后才取键——播种必须早于它们。
   * 主进程 require 时没有 localStorage，跳过。
   */
  let seedReport = { ok: true, skipped: true, reason: 'no-localstorage' };
  if (typeof localStorage !== 'undefined') {
    try {
      seedReport = seed();
    } catch (error) {
      seedReport = { ok: false, error: String((error && error.message) || error) };
    }
  }

  return {
    MODE_KEY,
    DEFAULT_MODE,
    get seedReport() {
      return seedReport;
    },
    MODES,
    PLAN,
    SHARED,
    mode,
    is,
    cfg,
    label,
    notice,
    key,
    draftName,
    seed,
    set,
    describe,
    /** 测试用：清掉内存缓存（切换后本进程内立即生效） */
    _reset: () => {
      cached = null;
    },
  };
});
