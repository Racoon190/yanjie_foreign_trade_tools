'use strict';

/*
 * 国别行驶侧表（Racyn 2026-12-10 裁定 D-8）。
 *
 * 为什么要有这张表：检查器原来让 AI 自由判断「左舵车发往右舵市场」，
 * 它对刚果（金）报了这条——而刚果（金）是靠右行驶（左舵车），纯误报。
 * 按裁定：停掉 AI 判行驶侧，改查表；**只有表内明确标注右舵的国家才报警，表外一律不报**。
 *
 * 口径与来源
 *   表列的是 **LHT**（靠左行驶 = 右舵车/RHD）的司法辖区。
 *   依据：Wikipedia《Left- and right-hand traffic》各国通行方向表（该表逐条标注 LHT/RHT，
 *   并说明 RHT 用于 165 个国家与地区、LHT 用于 75 个）。抓取时该表列出 67 条 LHT 行，
 *   本文件逐条收录；条目名与表内一致。
 *   含义对应关系（该文原文）：LHT → 车通常右舵（RHD）；RHT → 车通常左舵（LHD）。
 *
 * 收录原则（按裁定「宁可漏报不许误报」）
 *   · **只收 LHT**。RHT 国家（含中国、刚果金、绝大多数非洲法语区国家）不列名——
 *     不列名即不报警，任何遗漏的后果是「少报一次」，不是「报错一次」。
 *   · 拿不准的不写。该表 75 条里有若干极小属地未在本快照的表行中，故未收录。
 *   · **未收录 ≠ 右舵**：调用方必须把 `sideOf() === 'RHD'` 当作唯一报警条件，
 *     不许把 `sideOf()` 返回 `'UNKNOWN'` 当成右舵处理（见 doc-check.js 的用法）。
 *
 * 降级：本文件缺失或加载失败时，`window.YanJieDrivingSide` 不存在，
 * doc-check.js 的这条判定**整体静默**，其余规则照常运行（不得抛错中断）。
 */

(function () {
  /* ISO 3166-1 alpha-2 → 当地通行方向标记。收录的都是 LHT（右舵车）辖区。 */
  const LHT = {
    AG: 'Antigua and Barbuda',
    AU: 'Australia',
    BS: 'Bahamas',
    BD: 'Bangladesh',
    BB: 'Barbados',
    BT: 'Bhutan',
    BW: 'Botswana',
    BN: 'Brunei',
    HK: 'Hong Kong',
    MO: 'Macau',
    CY: 'Cyprus',
    DM: 'Dominica',
    SZ: 'Eswatini',
    FJ: 'Fiji',
    GD: 'Grenada',
    GY: 'Guyana',
    IN: 'India',
    ID: 'Indonesia',
    IE: 'Ireland',
    JM: 'Jamaica',
    JP: 'Japan',
    KE: 'Kenya',
    KI: 'Kiribati',
    LS: 'Lesotho',
    MW: 'Malawi',
    MY: 'Malaysia',
    MV: 'Maldives',
    MT: 'Malta',
    MU: 'Mauritius',
    MZ: 'Mozambique',
    NA: 'Namibia',
    NR: 'Nauru',
    NP: 'Nepal',
    NZ: 'New Zealand',
    PK: 'Pakistan',
    PG: 'Papua New Guinea',
    KN: 'Saint Kitts and Nevis',
    LC: 'Saint Lucia',
    VC: 'Saint Vincent and the Grenadines',
    WS: 'Samoa',
    SC: 'Seychelles',
    SG: 'Singapore',
    SB: 'Solomon Islands',
    ZA: 'South Africa',
    LK: 'Sri Lanka',
    SR: 'Suriname',
    TZ: 'Tanzania',
    TH: 'Thailand',
    TL: 'Timor-Leste',
    TO: 'Tonga',
    TT: 'Trinidad and Tobago',
    TV: 'Tuvalu',
    UG: 'Uganda',
    GB: 'United Kingdom',
    BM: 'Bermuda',
    VG: 'British Virgin Islands',
    KY: 'Cayman Islands',
    FK: 'Falkland Islands',
    GG: 'Guernsey',
    IM: 'Isle of Man',
    JE: 'Jersey',
    PN: 'Pitcairn Islands',
    GS: 'South Georgia and the South Sandwich Islands',
    TC: 'Turks and Caicos Islands',
    VI: 'U.S. Virgin Islands',
    ZM: 'Zambia',
    ZW: 'Zimbabwe',
  };

  /* 少数 RHT 国家里存在「局部靠左」的特殊路段或属地，不足以改变整车市场口径，故不列。
   * 明确列出的只有整国口径的例外，目前没有需要列入的。 */

  const codes = Object.keys(LHT);

  /**
   * @param {string} iso2 ISO 3166-1 alpha-2，大小写不敏感
   * @returns {'RHD'|'LHD'|'UNKNOWN'}
   *   RHD     表内 LHT 辖区（右舵车市场）——唯一可以报警的取值
   *   LHD     已知靠右行驶（本表不收录 RHT，故不会返回 LHD；保留取值以免调用方写成二元判断）
   *   UNKNOWN 表外。**绝不可当 RHD 用**
   */
  function sideOf(iso2) {
    const code = String(iso2 || '').trim().toUpperCase();
    if (!code) return 'UNKNOWN';
    if (Object.prototype.hasOwnProperty.call(LHT, code)) return 'RHD';
    return 'UNKNOWN';
  }

  function nameOf(iso2) {
    const code = String(iso2 || '').trim().toUpperCase();
    return LHT[code] || '';
  }

  window.YanJieDrivingSide = {
    sideOf,
    nameOf,
    codes,
    size: codes.length,
    /* 出处，供回执与将来复核：不含可执行逻辑 */
    source: 'Wikipedia: Left- and right-hand traffic — 各国通行方向表（LHT 行逐条收录）',
  };
})();
