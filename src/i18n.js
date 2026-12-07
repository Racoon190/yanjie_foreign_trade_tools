/* 言界多语取词层。
 *
 * 设计原则：
 *   1) 不做运行时机器翻译。机翻每导一次措辞都可能不同，术语会飘（deposit 可能有
 *      押金 / 保证金 / 首付三种说法），商业单据不能这样。
 *   2) 词表是受控词表：每个 key 每语一条定稿，缺一条就拦住导出，宁可导不出，
 *      也不让半中半西的单子流到客户手上。
 *   3) 回退只用于「提示」，不能当作已翻译。t() 缺 key 时返回英文并在 missing 里记账，
 *      调用 gate() 才能决定这份单据能不能出。
 *
 * 词表由各模块自己 register()（pi.js / quote.js 的 LABELS 就是 zh/en 词表），
 * 口岸/术语类新增语言由口径专家补一份同结构词表即可，不必改渲染代码。
 */
'use strict';

(() => {
  // 六语受控集合：dir 决定纸面方向，date 决定日期写法，digits 决定数字形态。
  // Incoterms（FOB/CIF/EXW…）与货币 ISO 代码（USD/EUR/CNY）在任何语种下都不译、不用符号。
  const LANGS = {
    zh: { code: 'zh', label: '中文', dir: 'ltr', date: 'iso', digits: 'western' },
    en: { code: 'en', label: 'English', dir: 'ltr', date: 'iso', digits: 'western' },
    es: { code: 'es', label: 'Español', dir: 'ltr', date: 'dmy-slash', digits: 'western' },
    fr: { code: 'fr', label: 'Français', dir: 'ltr', date: 'dmy-slash', digits: 'western' },
    ru: { code: 'ru', label: 'Русский', dir: 'ltr', date: 'dmy-dot', digits: 'western' },
    ar: { code: 'ar', label: 'العربية', dir: 'rtl', date: 'dmy-slash', digits: 'western' },
  };
  const FALLBACK = 'en';

  const registry = new Map(); // ns -> { lang -> { key: value } }
  const missing = new Map(); // `${ns}\u0000${lang}` -> Set(key)

  function has(code) {
    return Object.prototype.hasOwnProperty.call(LANGS, String(code || '').toLowerCase());
  }

  /** 未知语言一律回落 zh（老草稿、脏数据都不能让单据渲染炸掉） */
  function resolveLang(code) {
    const key = String(code || '').toLowerCase();
    return has(key) ? key : 'zh';
  }

  /** 词表登记：同一 namespace 可分多次登记（LABELS 一次、补充短语一次），按 key 合并 */
  function register(ns, lang, dict) {
    if (!ns || !dict || typeof dict !== 'object') return;
    // 只接受真实语种：词表对象里混着 _note / _aliasOf 这类元数据键，
    // 若在这里回落成 zh，批注会直接覆盖中文正文（曾经把「定金」写成一段注释）。
    if (!has(lang)) return;
    const code = String(lang).toLowerCase();
    if (!registry.has(ns)) registry.set(ns, {});
    const bucket = registry.get(ns);
    bucket[code] = Object.assign(bucket[code] || {}, dict);
  }

  function dictOf(ns, lang) {
    return (registry.get(ns) || {})[lang] || {};
  }

  /**
   * 该语种「自己」有没有这个键（不看英文兜底）。
   * 接线时必须用这个判断：labels() 会把英文兜底值一并返回，
   * 拿它当「已存在」会把四语误判成齐全，于是永远不登记，最后纸面印英文。
   */
  function hasOwnKey(ns, lang, key) {
    const dict = dictOf(ns, resolveLang(lang));
    return Object.prototype.hasOwnProperty.call(dict, key) && dict[key] != null && dict[key] !== '';
  }

  function markMissing(ns, lang, key) {
    const id = `${ns}\u0000${lang}`;
    if (!missing.has(id)) missing.set(id, new Set());
    missing.get(id).add(key);
  }

  /**
   * 取词：目标语有就用，没有就用英文，并记入 missing。
   * 英文也缺时返回 key 本身，让漏词在界面上暴露出来，而不是静默变空。
   */
  function t(ns, key, lang) {
    const code = resolveLang(lang);
    const own = dictOf(ns, code);
    if (Object.prototype.hasOwnProperty.call(own, key) && own[key] != null && own[key] !== '') {
      return own[key];
    }
    if (code !== FALLBACK) markMissing(ns, code, key);
    const fallback = dictOf(ns, FALLBACK);
    if (Object.prototype.hasOwnProperty.call(fallback, key) && fallback[key] != null) {
      return fallback[key];
    }
    return key;
  }

  /**
   * 该命名空间下「所有已注册语种」出现过的键。
   *
   * 为什么要并集而不是只看英文：原来 labels()/gate() 都拿英文词表的键当骨架，
   * 于是「只在四语里有、英文里没有」的键永远掉进缝里——labels() 取到 undefined，
   * gate() 也永远不检查它（假通过）。这就是「词条文件里明明六语齐全、
   * 纸面却印中文、界面还说 0 处未翻译」的那条缝。
   */
  function allKeys(ns) {
    const bucket = registry.get(ns) || {};
    const keys = new Set();
    for (const dict of Object.values(bucket)) {
      for (const key of Object.keys(dict)) {
        // 函数类键（depositLine 之类）不参与翻译与缺词统计
        if (typeof dict[key] === 'string') keys.add(key);
      }
    }
    return keys;
  }

  /** 整张词表：以英文为底，目标语覆盖；目标语缺的 key 记入 missing */
  function labels(ns, lang) {
    const code = resolveLang(lang);
    const base = dictOf(ns, FALLBACK);
    const own = dictOf(ns, code);
    const out = Object.assign({}, base);
    if (code === FALLBACK) return out; // 英文就是骨架本身，逐字不变

    for (const key of allKeys(ns)) {
      if (Object.prototype.hasOwnProperty.call(own, key) && own[key] != null && own[key] !== '') {
        out[key] = own[key];
      } else {
        markMissing(ns, code, key);
      }
    }
    return out;
  }

  function missingKeys(ns, lang) {
    const code = resolveLang(lang);
    if (code === FALLBACK) return [];
    const set = missing.get(`${ns}\u0000${code}`);
    return set ? Array.from(set).sort() : [];
  }

  /** 导出闸：目标语词表不全就不许出单，避免中英/西英混排 */
  function gate(ns, lang) {
    const code = resolveLang(lang);
    const own = dictOf(ns, code);
    /*
     * 需求集合 = 该命名空间所有已注册语种的键并集，不再只看英文骨架。
     * 只看英文骨架时，「四语有、英文没有」的键永远不会被核对，于是：
     *   词条在文件里 → 运行时 undefined → 纸面印中文 → gate 仍报 OK。
     * 反过来也不能把「某个语种独有的键」漏掉，否则那种语言会静默印出 key 名。
     *
     * 兼容说明：不改「只要求文本键」这条——函数类键本来就该沿用英文实现，
     * 算进缺口会让任何语种永远拦死。
     */
    const need = Array.from(allKeys(ns));
    const lack = need.filter(
      (key) => !Object.prototype.hasOwnProperty.call(own, key) || own[key] == null || own[key] === ''
    );
    return { ok: lack.length === 0, lang: code, missing: lack.sort() };
  }

  /**
   * 日期：ISO 入参（YYYY-MM-DD），按语种出。
   * zh/en 原样返回 ISO —— 中英单据的日期字符串必须与改动前逐字一致。
   * es/fr 用 DD/MM/YYYY，ru 用 DD.MM.YYYY，ar 用西文数字 DD/MM/YYYY（不用东阿拉伯数字，避免误读）。
   */
  function formatDate(value, lang) {
    const raw = String(value || '').trim();
    const hit = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
    if (!hit) return raw;
    const code = resolveLang(lang);
    const [, year, month, day] = hit;
    if (code === 'es' || code === 'fr' || code === 'ar') return `${day}/${month}/${year}`;
    if (code === 'ru') return `${day}.${month}.${year}`;
    return raw.slice(0, 10);
  }

  function dirOf(lang) {
    return LANGS[resolveLang(lang)].dir;
  }

  window.YanJieI18n = {
    LANGS,
    FALLBACK,
    resolveLang,
    register,
    t,
    labels,
    hasOwnKey,
    missingKeys,
    gate,
    formatDate,
    dirOf,
  };
})();
