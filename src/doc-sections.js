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

  /* #191 纸面地名：剥掉数据层的内部后缀，只影响纸面显示。
   *
   * 数据层（data-geo.js）必须留着 `(transit)` / `(rail)` / `(river)` / `ICD`：
   * 系统靠它判这个点是海港还是内陆清关点，界面也靠它让用户分辨。
   * 但纸面上不能印——提单、保险单写的是裸地名，PI 多一个括号就是「同一事实两种表述」，
   * 正是银行挑不符点的入口（口径 CALIBER §3 / §4）。
   *
   * 规则（逐条对应 CALIBER §3，不多不少）：
   *   · 只剥**结尾一次**：`Djibouti (transit)`→`Djibouti`、`Kinshasa ICD`→`Kinshasa`、
   *     `Villeta (river)`→`Villeta`；`X (transit) ICD` 这种只剥一层（口径没要求剥两层）。
   *   · 大小写不敏感。
   *   · **不按空格截断**：`Dar es Salaam`、`Tianjin Port China` 原样返回。
   *   · 剥完为空 → 保留原值（空地名比怪地名更糟）。
   *   · **只读**：调用方自己决定不回写状态（回写会改掉用户当初选的过境港）。
   */
  const PLACE_SUFFIX = /\s*(?:\((?:transit|rail|river)\)|\bICD)$/i;

  function stripPlace(value) {
    const raw = String(value == null ? '' : value);
    const trimmed = raw.trim();
    if (!trimmed) return '';
    const stripped = trimmed.replace(PLACE_SUFFIX, '').trim();
    return stripped || trimmed;
  }

  function isChineseLang(language) {
    const code = String(language == null ? '' : language).trim().toLowerCase();
    return !code || code === 'zh' || code === 'zh-cn' || code === 'zh-tw';
  }

  /* #240（Racyn 2026-12-11 裁定「英文单走英文地名」）：地名层加**确定性查表**。
   *
   * 为什么只能查表、绝不许进机翻：#191 实测「坦帕」→ `Tanga`（坦桑尼亚另一个真实港口），
   * 一张单两个港就是银行与海关的不符点。所以这里只做一件事——查 quote-i18n.js 的 PLACES 表：
   *   · 查得到 → 印英文名（`拉各斯` → `Lagos`）；
   *   · 查不到 → **印原文**，不猜、不音译、不留空（手打地名基本都落这一档）；
   *   · 已经是英文的（`Lagos`、`Matadi`）查不到中文键，原样返回，不需要特判。
   *
   * 三条纪律：
   *   · 表里的键是**剥过后缀**的裸地名，所以先剥再查，顺序不能反（`Kamalapur ICD` 要按 `Kamalapur` 查）；
   *   · `window.QuoteI18n` 必须**调用时**读，不在加载时存引用——脚本顺序一变，存下来的引用
   *     就会静默退化成「不查表」，纸面悄悄回到中文，而这不会报任何错；
   *   · 只读，不回写调用方状态（回写会改掉用户当初选的过境港）。
   */
  function lookUpPlace(base) {
    if (!base) return base;
    const i18n = window.QuoteI18n;
    const places = i18n && i18n.places;
    if (!places) return base; // 词表没加载上 → 印原文，退化成「多印个中文」而不是印错地名
    const hit = places[base];
    return typeof hit === 'string' && hit.trim() ? hit : base;
  }

  /** 显式要英文地名时用这个（PI / 出口单据那条 194 改道回来的港名也要过一遍） */
  function placeEnglish(value) {
    return lookUpPlace(stripPlace(value));
  }

  /* language 是**可选**的：老调用方不传 → 与 #191 逐字节相同（剥后缀、直出原文）。
   * 传了非中文语种才查表——中文档一个字都不许变。 */
  function paperPlace(value, language) {
    const base = stripPlace(value);
    if (isChineseLang(language)) return base;
    return lookUpPlace(base);
  }

  /* #194（Racyn 裁定 D-6）：CIF / CFR 落**内陆清关点**时，纸面自动改落该国的过境海港。
   *
   * 为什么要有这一步：CIF/CFR 卖方付主运费到**目的港**；而 `Kinshasa ICD` 是内陆集装箱场站，
   * 不在任何一条海运航线上。单据上把目的港印成 ICD，就是「运费付到哪儿」这件事说不清，
   * 保险段也接不上（保单只保到海港）。所以纸面落点必须是海港，内陆点只作为用户的选择存在。
   *
   * 取值全部**由 data-geo.js 派生**，不新建第二份港口表，也不编港名：
   *   ① 优先该国 `(transit)` 港——数据里已明确标注「过境海港」，如 `Djibouti (transit)`；
   *   ② 没有标注的，取该国**第一个无后缀普通港**——它本来就在数据里（如 CD 的 `Matadi`），
   *      不是凭印象补的。CD 没有 `(transit)` 标注，走这一档正好落在 `Matadi`，与裁定例子一致；
   *   ③ 两档都取不到（该国只有内陆点）→ 返回 `''`，纸面留空、界面标黄，绝不编港名。
   *
   * 返回值是三态，调用方必须分清：
   *   `null`  不是内陆点 / 没填 / 地理数据没加载 —— 调用方按原值印（降级，少改一层不等于印错）
   *   `''`    是内陆点但该国确实没有可用海港 —— 纸面留空（这是裁定要的缺口表现）
   *   `'X'`   改落 X
   */
  const INLAND_PORT = /\s*(?:\bICD|\((?:rail|river)\))\s*$/i;

  function isInlandPort(value) {
    const text = String(value == null ? '' : value).trim();
    return Boolean(text) && INLAND_PORT.test(text);
  }

  function gatewayOf(portValue, countryHint) {
    const geo = window.YanJieGeo;
    if (!geo || !Array.isArray(geo.countries)) return null; // 数据层没加载 → 降级，不动纸面
    if (!isInlandPort(portValue)) return null;
    const bare = paperPlace(portValue).toLowerCase();
    /* 先按港名反查归属国：这是精确相等匹配，比目的国的模糊匹配可靠。
     * 目的国只作兜底——用户改过目的国却没改目的港时，以「他选的那个点属于哪国」为准，
     * 否则会拿 B 国的海港去配 A 国的内陆点，印出一个既有单上从没出现过的港。 */
    let hit = geo.countries.find((item) =>
      (item.ports || []).some((port) => paperPlace(port).toLowerCase() === bare)) || null;
    if (!hit && countryHint) hit = geo.findCountry(countryHint);
    if (!hit) return '';
    const ports = hit.ports || [];
    const transit = ports.filter((port) => /\(transit\)/i.test(port) && !isInlandPort(port));
    if (transit.length) return paperPlace(transit[0]);
    const plain = ports.filter((port) => !isInlandPort(port) && !/\(transit\)/i.test(port));
    if (plain.length) return paperPlace(plain[0]);
    return '';
  }

  /**
   * 纸面落点：剥后缀 + （仅 CIF/CFR）内陆点改落过境海港。
   * @param {string} value    用户填的目的港（可能带内部后缀）
   * @param {string} term     贸易术语
   * @param {string} country  目的国（可空，空了靠港名反查）
   */
  function paperDestination(value, term, country, language) {
    const base = paperPlace(value, language);
    const code = String(term == null ? '' : term).trim().toUpperCase();
    /* 只有 CIF / CFR 改道。DDP 的 TERM_RULES.freight 也是 true，但它不在本卡裁定范围内，
     * 所以这里显式白名单，不用 termRule().freight 间接判断——那会把 DDP 一起卷进来。 */
    if (code !== 'CIF' && code !== 'CFR') return base;
    const gateway = gatewayOf(value, country);
    if (gateway === null || gateway === '') return gateway === '' ? '' : base;
    /* 改道回来的港名来自 data-geo.js，本来就是英文，查表是个空过；
     * 但仍要走一遍：万一以后数据层出现中文港名，这里不会漏。 */
    return isChineseLang(language) ? gateway : lookUpPlace(gateway);
  }

  window.YanJieSections = {
    grid,
    declaration,
    escapeHtml,
    paperPlace,
    paperDestination,
    placeEnglish,
    isInlandPort,
    gatewayOf,
  };
})();
