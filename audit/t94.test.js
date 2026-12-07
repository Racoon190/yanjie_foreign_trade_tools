/* #94 卡车机械部分层价格引擎：离线断言（纯函数，不启应用）
 *
 * 每个数都手算写在注释里，便于逐条复核。
 * 跑法：node audit/t94.test.js
 */
'use strict';

const path = require('path');
const TP = require(path.join(__dirname, '..', 'src', 'truck-price.js'));

const results = [];
const check = (name, ok, detail) => results.push({ name, ok: Boolean(ok), detail });
const eq = (a, b) => Math.abs(Number(a) - Number(b)) < 0.005;

// 换算：人民币 1:1 进报价币种；美元 1 = 7.10（只为手算好核对，不代表真实汇率）
const conv = { cnyToQuote: (v) => v, usdToQuote: (v) => v * 7.1 };

const BASE = {
  priceCny: 424000,
  priceIncludesCert: false, // 不含证书 → 加许可证费 13000
  inlandFreightCny: 5000,
  exportCustomsCny: 100,
  licenseCny: 13000,
  portGlueManualCny: 3000,
  volumeCbm: 166,
  weightTon: 50,
  unitFreightUsd: 220,
  freightQty: 1,
  profitMode: 'none',
  destPortCharges: 1000,
  importClearance: 2000,
  destTax: 5000,
  destTrucking: 3000,
};

const r = TP.compute(BASE, conv);
const t = r.totals || {};

/* 手算（人民币，利润 none）：
 *   EXW = 424,000
 *   FCA = 424,000 + 5,000 + 100            = 429,100
 *   FOB = 424,000 + 13,000(许可证) + 5,000 + 3,000(港杂) = 445,000
 *   保险 = 424,000 × 1.1 / 1000            = 466.40
 *   海运 = max(166 CBM, 50 T) = 166 × 220 USD = 36,520 USD = 259,292（×7.1）
 *   CIF = 445,000 + 466.40 + 259,292       = 704,758.40
 *   CFR = CIF − 保险（手写便条口径）        = 704,292.00
 *   DDP = CIF + 1,000 + 2,000 + 5,000 + 3,000 = 715,758.40
 */
check('EXW', eq(t.EXW, 424000), { got: t.EXW, expect: 424000 });
check('FCA', eq(t.FCA, 429100), { got: t.FCA, expect: 429100 });
check('FOB', eq(t.FOB, 445000), { got: t.FOB, expect: 445000 });
check('insurance-basis1100', eq(r.insurance.amount, 466.4), { got: r.insurance.amount, expect: 466.4 });
check('sea-freight-uses-max-volume', r.sea.basis === 'volume' && eq(r.sea.chargeable, 166), r.sea);
check('sea-freight-usd-then-convert', eq(t.CIF - 445000 - 466.4, 259292), { seaQuote: t.CIF - 445000 - 466.4, expect: 259292 });
check('CIF', eq(t.CIF, 704758.4), { got: t.CIF, expect: 704758.4 });
check('CFR-minus-insurance', eq(t.CFR, 704292), { got: t.CFR, expect: 704292 });
check('DDP', eq(t.DDP, 715758.4), { got: t.DDP, expect: 715758.4 });

/* 体积/重量取大：重量更大时按重量（50 CBM 但 80 吨） */
const heavy = TP.compute({ ...BASE, volumeCbm: 50, weightTon: 80 }, conv);
check(
  'sea-freight-uses-max-weight',
  heavy.sea.basis === 'weight' && eq(heavy.sea.chargeable, 80) && eq(heavy.totals.CIF - 445000 - 466.4, 80 * 220 * 7.1),
  heavy.sea
);
/* 显式指定口径优先于取大 */
const forcedVol = TP.compute({ ...BASE, volumeCbm: 50, weightTon: 80, freightBasis: 'volume' }, conv);
check('sea-freight-forced-volume', eq(forcedVol.sea.chargeable, 50), forcedVol.sea);

/* 保险另一档：货值 × 千分之十 = 4240 */
const ins10 = TP.compute({ ...BASE, insuranceMode: 'perMille10' }, conv);
check('insurance-permille10', eq(ins10.insurance.amount, 4240), {
  got: ins10.insurance.amount,
  expect: 4240,
  base: ins10.insurance.baseCny,
});

/* 含证书：许可证费不计（FOB 少 13,000） */
const withCert = TP.compute({ ...BASE, priceIncludesCert: true }, conv);
check('cert-included-drops-license', eq(withCert.totals.FOB, 432000), {
  got: withCert.totals.FOB,
  expect: 432000,
  warn: withCert.warnings,
});

/* 采购价来源 = FOB 价：陆运/报关/许可证/港杂一律不再加，且 EXW/FCA 不可算 */
const fobSrc = TP.compute({ ...BASE, priceSource: 'fob', priceCny: 445000, licenseCny: 13000 }, conv);
check(
  'fob-source-no-double-count',
  eq(fobSrc.totals.FOB, 445000) && fobSrc.layers.find((l) => l.key === 'EXW').amount === null,
  { FOB: fobSrc.totals.FOB, parts: fobSrc.layers.find((l) => l.key === 'FOB').parts, warnings: fobSrc.warnings }
);
/* 若把四项重复加进去，FOB 会变成 445,000 + 13,000 + 5,000 + 3,000 = 466,000 —— 必须不是这个数 */
check('fob-source-not-466000', !eq(fobSrc.totals.FOB, 466000), { FOB: fobSrc.totals.FOB });

/* 利润：按金额（EXW 加 10,000） */
const profitAmt = TP.compute({ ...BASE, profitMode: 'amount', profitAmountCny: 10000 }, conv);
check('profit-amount-per-layer', eq(profitAmt.totals.EXW, 434000) && eq(profitAmt.totals.FOB, 455000), {
  EXW: profitAmt.totals.EXW,
  FOB: profitAmt.totals.FOB,
});
/* 利润：按率 5%（各层在自身基数上加 5%） */
const profitRate = TP.compute({ ...BASE, profitMode: 'rate', profitRatePct: 5 }, conv);
check(
  'profit-rate-per-layer',
  eq(profitRate.totals.EXW, 445200) && eq(profitRate.totals.FCA, 450555),
  { EXW: profitRate.totals.EXW, expectEXW: 445200, FCA: profitRate.totals.FCA, expectFCA: 450555 }
);

/* 港杂明细：30/RT + 550/BL + 100/票 = 30×100 + 550×2 + 100×1 = 4,200 */
const glue = TP.compute(
  { ...BASE, portGlueUseDetail: true, portGlueRt: 100, portGlueBl: 2, portGlueTicket: 1 },
  conv
);
check('port-glue-detail', eq(glue.portGlue.total, 4200) && eq(glue.totals.FOB, 424000 + 13000 + 5000 + 4200), {
  total: glue.portGlue.total,
  FOB: glue.totals.FOB,
  parts: glue.portGlue.parts,
});

/* 缺采购价：不许把 0 当真价算出一套数 */
const empty = TP.compute({ ...BASE, priceCny: 0 }, conv);
check('missing-price-guarded', empty.ok === false && empty.layers.length === 0, { ok: empty.ok, warnings: empty.warnings });

/* 改默认值不影响别人：DEFAULTS 不被输入污染 */
const defaultsBefore = JSON.stringify(TP.DEFAULTS);
TP.compute({ ...BASE, inlandFreightCny: 99999 }, conv);
check('defaults-not-mutated', JSON.stringify(TP.DEFAULTS) === defaultsBefore, {});

const failed = results.filter((x) => !x.ok);
console.log(JSON.stringify({ assertions: results.length, failed: failed.length, results }, null, 2));
process.exit(failed.length ? 1 : 0);
