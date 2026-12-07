/* #94 卡车机械部分层价格引擎：离线断言（纯函数，不启应用）
 *
 * #113 变更（Racyn 2026-12-07 拍板）：
 *   - 港杂默认由明细自动算（30×RT + 550×BL + 100×票），不再默认吃 3000 覆盖值；
 *   - CFR 只保留「CIF − 保险费」一种口径，plus-freight 分支已删除。
 *   因此下列基准值比 #94 首次交付时整体上移（港杂 3,000 → 4,200，FOB +1,200，CIF +1,200）。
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
  // #113：港杂由明细算 → 30×100 + 550×2 + 100×1 = 4,200
  portGlueUseDetail: true,
  portGlueRt: 100,
  portGlueBl: 2,
  portGlueTicket: 1,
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
 *   FCA = 424,000 + 5,000 + 100                    = 429,100
 *   FOB = 424,000 + 13,000(许可证) + 5,000 + 4,200(港杂明细) = 446,200
 *   保险 = 424,000 × 1.1 / 1000                    = 466.40
 *   海运 = max(166 CBM, 50 T) = 166 × 220 USD = 36,520 USD = 259,292（×7.1）
 *   CIF = 446,200 + 466.40 + 259,292               = 705,958.40
 *   CFR = CIF − 保险（Racyn 拍板口径）              = 705,492.00
 *   DDP = CIF + 1,000 + 2,000 + 5,000 + 3,000      = 716,958.40
 */
check('EXW', eq(t.EXW, 424000), { got: t.EXW, expect: 424000 });
check('FCA', eq(t.FCA, 429100), { got: t.FCA, expect: 429100 });
check('FOB', eq(t.FOB, 446200), { got: t.FOB, expect: 446200, portGlue: r.portGlue.total });
check('insurance-basis1100', eq(r.insurance.amount, 466.4), { got: r.insurance.amount, expect: 466.4 });
check('sea-freight-uses-max-volume', r.sea.basis === 'volume' && eq(r.sea.chargeable, 166), r.sea);
check('sea-freight-usd-then-convert', eq(t.CIF - 446200 - 466.4, 259292), {
  seaQuote: t.CIF - 446200 - 466.4,
  expect: 259292,
});
check('CIF', eq(t.CIF, 705958.4), { got: t.CIF, expect: 705958.4 });
check('CFR-minus-insurance', eq(t.CFR, 705492), { got: t.CFR, expect: 705492 });
check('DDP', eq(t.DDP, 716958.4), { got: t.DDP, expect: 716958.4 });

/* #113 港杂：默认按明细算，4,200 可复现 */
check(
  'port-glue-defaults-to-detail',
  TP.DEFAULTS.portGlueUseDetail === true &&
    r.portGlue.useDetail === true &&
    eq(r.portGlue.total, 4200) &&
    r.portGlue.parts.length === 3,
  { defaults: TP.DEFAULTS.portGlueUseDetail, total: r.portGlue.total, parts: r.portGlue.parts }
);

/* #113 关键反例：RT 为空时绝不能只算 550+100=650 静默少收 */
const rtZero = TP.compute({ ...BASE, portGlueRt: 0 }, conv);
check(
  'port-glue-rt-zero-not-650',
  rtZero.portGlue.incomplete === true &&
    eq(rtZero.portGlue.total, 0) &&
    !eq(rtZero.portGlue.total, 650) &&
    rtZero.totals.FOB === 442000,
  {
    incomplete: rtZero.portGlue.incomplete,
    total: rtZero.portGlue.total,
    forbids: 650,
    reason: rtZero.portGlue.reason,
    FOB: rtZero.totals.FOB,
    expectFOB: 442000,
  }
);

/* #113 CFR 只有一种口径：传 plus-freight 必须被归一，CFR 仍 = CIF − 保险 */
const legacyCfr = TP.compute({ ...BASE, cfrMode: 'plus-freight' }, conv);
check(
  'cfr-only-minus-insurance',
  legacyCfr.config.cfrMode === 'minus-insurance' &&
    eq(legacyCfr.totals.CFR, 705492) &&
    !eq(legacyCfr.totals.CFR, 705958.4 + 259292),
  { normalized: legacyCfr.config.cfrMode, CFR: legacyCfr.totals.CFR, CIF: legacyCfr.totals.CIF }
);

/* 体积/重量取大：重量更大时按重量（50 CBM 但 80 吨 → 80×220×7.1 = 124,960） */
const heavy = TP.compute({ ...BASE, volumeCbm: 50, weightTon: 80 }, conv);
check(
  'sea-freight-uses-max-weight',
  heavy.sea.basis === 'weight' &&
    eq(heavy.sea.chargeable, 80) &&
    eq(heavy.totals.CIF - 446200 - 466.4, 124960),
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
});

/* 含证书：许可证费不计（FOB = 424,000 + 5,000 + 4,200 = 433,200） */
const withCert = TP.compute({ ...BASE, priceIncludesCert: true }, conv);
check('cert-included-drops-license', eq(withCert.totals.FOB, 433200), {
  got: withCert.totals.FOB,
  expect: 433200,
});

/* 采购价来源 = FOB 价：陆运/报关/许可证/港杂一律不再加，且 EXW/FCA 不可算 */
const fobSrc = TP.compute({ ...BASE, priceSource: 'fob', priceCny: 445000 }, conv);
check(
  'fob-source-no-double-count',
  eq(fobSrc.totals.FOB, 445000) && fobSrc.layers.find((l) => l.key === 'EXW').amount === null,
  { FOB: fobSrc.totals.FOB, parts: fobSrc.layers.find((l) => l.key === 'FOB').parts }
);
check('fob-source-not-466000', !eq(fobSrc.totals.FOB, 466000), { FOB: fobSrc.totals.FOB });

/* 利润：按金额（EXW 424,000+10,000；FOB 446,200+10,000） */
const profitAmt = TP.compute({ ...BASE, profitMode: 'amount', profitAmountCny: 10000 }, conv);
check('profit-amount-per-layer', eq(profitAmt.totals.EXW, 434000) && eq(profitAmt.totals.FOB, 456200), {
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

/* 港杂明细换一组：rt=50, bl=1, ticket=1 → 1,500+550+100 = 2,150；FOB = 424,000+13,000+5,000+2,150 = 444,150 */
const glue = TP.compute({ ...BASE, portGlueRt: 50, portGlueBl: 1 }, conv);
check('port-glue-detail-recompute', eq(glue.portGlue.total, 2150) && eq(glue.totals.FOB, 444150), {
  total: glue.portGlue.total,
  FOB: glue.totals.FOB,
  parts: glue.portGlue.parts,
});

/* 手工覆盖入口仍然可用：useDetail=false 时才吃 3000 */
const manualGlue = TP.compute({ ...BASE, portGlueUseDetail: false }, conv);
check('port-glue-manual-override', eq(manualGlue.portGlue.total, 3000) && eq(manualGlue.totals.FOB, 445000), {
  total: manualGlue.portGlue.total,
  FOB: manualGlue.totals.FOB,
});

/* 缺采购价：不许把 0 当真价算出一套数 */
const empty = TP.compute({ ...BASE, priceCny: 0 }, conv);
check('missing-price-guarded', empty.ok === false && empty.layers.length === 0, { ok: empty.ok });

/* 改默认值不影响别人：DEFAULTS 不被输入污染 */
const defaultsBefore = JSON.stringify(TP.DEFAULTS);
TP.compute({ ...BASE, inlandFreightCny: 99999 }, conv);
check('defaults-not-mutated', JSON.stringify(TP.DEFAULTS) === defaultsBefore, {});

const failed = results.filter((x) => !x.ok);
console.log(JSON.stringify({ assertions: results.length, failed: failed.length, results }, null, 2));
process.exit(failed.length ? 1 : 0);
