'use strict';

/**
 * terms-wire.js —— 把 i18n/terms.json 生成的定稿词按命名空间注册成六语。
 *
 * 为什么单独成文件，而且必须排在 quote.js / pi.js **之前**：
 * 语言下拉的 disabled 是「渲染那一刻」用 I18N.gate() 算出来的（quote.js:1233）。
 * 接线原来写在 pi.js 里，而 pi.js 在 quote.js 之后加载——报价单的下拉先渲染，
 * 那时西/法/俄/阿还是「缺 34 项」，于是一直置灰，之后补注册也不会重算。
 * 这是「gate 明明全 OK、界面却还是只有中英」的真正原因。
 *
 * 命名空间按 map 键的源文件判定：src/quote.js:* → 'quote'，其余 → 'pi'。
 * 原来一律 register('pi')，把报价单那 34 条全灌进了 PI 的桶里，
 * 结果报价单一条都拿不到——补多少词条都放不开。
 *
 * zh/en 一律跳过：中英两版必须与改动前逐字一致，只有新语种吃词表。
 */
(function () {
  const I18N = window.YanJieI18n;
  const TERMS = window.YanJieTerms;
  if (!I18N || !TERMS || !TERMS.map || !TERMS.groups) return;

  const namespaceOf = (srcKey) => (/^src\/quote\.js:/i.test(srcKey) ? 'quote' : 'pi');

  let registered = 0;
  for (const srcKey of Object.keys(TERMS.map)) {
    const labelKey = String(srcKey).split('.').pop();
    const target = String(TERMS.map[srcKey] || '');
    const dot = target.indexOf('.');
    if (!labelKey || dot < 0) continue;
    const entry = (TERMS.groups[target.slice(0, dot)] || {})[target.slice(dot + 1)];
    if (!entry || typeof entry !== 'object') continue;

    const ns = namespaceOf(srcKey);

    /* labels() 与 gate() 都拿「英文词表的键」当骨架：base = dictOf(ns,'en')，
     * 再遍历 base 的键做覆盖/核对。于是「只在四语里有、英文里没有」的键会掉进缝里——
     * labels() 永远不返回它（取到 undefined），gate() 也永远不检查它（假通过）。
     * 新加的报价单声明三句正好撞在这上面。
     * 这里只给「英文骨架里没有」的键补 en / zh，已有键一律不动，中英逐字不变。 */
    const enDict = I18N.labels(ns, 'en') || {};
    if (!Object.prototype.hasOwnProperty.call(enDict, labelKey)) {
      if (typeof entry.en === 'string' && entry.en) I18N.register(ns, 'en', { [labelKey]: entry.en });
      if (typeof entry.zh === 'string' && entry.zh) I18N.register(ns, 'zh', { [labelKey]: entry.zh });
    }

    for (const lang of Object.keys(entry)) {
      // 词条对象里混着 _note / _aliasOf 等元数据，不是语种，必须跳过
      if (lang.startsWith('_')) continue;
      if (lang === 'zh' || lang === 'en') continue;
      const value = entry[lang];
      if (!value || typeof value !== 'string') continue;
      I18N.register(ns, lang, { [labelKey]: value });
      registered += 1;
    }
  }

  /*
   * ② 没有 map 的组：不能「没 map 就一条都不注册」。
   *
   * map 是词表生成的副产物，口径每重新生成一次就可能漂；而接线只遍历 map，
   * 于是整组没有 map 的词条（例如 `付款条款` 15 条）一条都进不来——
   * 文件里有、gate 说 OK、运行时永远 undefined，纸面只能印中文。
   *
   * 这里按组自动登记，不再依赖 map 是否齐：
   *   · 组里的 key 就是渲染层用的 labelKey（`depositClause` 之类）；
   *   · 命名空间无法从 map 反推，就同时登记进 quote 与 pi ——
   *     多出来的键是惰性的（没人读），有害的是「有词条却取不到」；
   *   · 只登记六语齐全的条目：残缺条目会让 gate 把某种语言锁死，
   *     那属于词表没定稿，该由口径补词解决，不该由接线来承担；
   *   · 任何已存在的键一律不覆盖，中英逐字不变。
   */
  const mappedGroups = new Set();
  for (const srcKey of Object.keys(TERMS.map)) {
    const target = String(TERMS.map[srcKey] || '');
    const dot = target.indexOf('.');
    if (dot > 0) mappedGroups.add(target.slice(0, dot));
  }

  const FIVE_PLUS_ZH = ['zh', 'en', 'es', 'fr', 'ru', 'ar'];
  let autoRegistered = 0;

  for (const group of Object.keys(TERMS.groups)) {
    if (mappedGroups.has(group)) continue;
    const entries = TERMS.groups[group] || {};
    for (const key of Object.keys(entries)) {
      if (key.startsWith('_')) continue; // _note / _status 这类批注不是词条
      const entry = entries[key];
      if (!entry || typeof entry !== 'object') continue;
      if (!FIVE_PLUS_ZH.every((lang) => typeof entry[lang] === 'string' && entry[lang])) continue;

      for (const ns of ['quote', 'pi']) {
        for (const lang of FIVE_PLUS_ZH) {
          // 用 hasOwnKey 而不是 labels()：labels() 会把英文兜底值一并返回，
          // 拿它判断会把四语误判成「已有」，于是永不登记、纸面照旧印英文。
          if (I18N.hasOwnKey(ns, lang, key)) continue;
          I18N.register(ns, lang, { [key]: entry[lang] });
          if (lang !== 'zh' && lang !== 'en') {
            registered += 1;
            autoRegistered += 1;
          }
        }
      }
    }
  }

  // 排障用：断言与人工都能确认这段真的跑过、跑了几条
  window.YanJieTermsWire = { ok: true, registered, autoRegistered, mappedGroups: mappedGroups.size };
})();
