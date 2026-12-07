/* #104 保险基数断言：纯固定单价必须有基数 / 运费不重复计入 / 成本加成逐字不变。
 *
 * 数据源：audit/run104/before-*.json（git stash 掉 src/quote.js 的改动后跑出来的「改前」）
 *         audit/run104/after-*.json （带改动跑出来的「改后」）
 * 都是真机真 computeQuote（CNY，rate 恒 1，排除主进程实时汇率刷新的干扰）。
 *
 * 跑法：node audit/t104.test.js
 */
'use strict';

const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, 'run104');
const read = (name) => JSON.parse(fs.readFileSync(path.join(DIR, name), 'utf8')).data;

const before = {
  price: read('before-price.json'),
  cost: read('before-cost.json'),
  costfreight: read('before-costfreight.json'),
  mixed: read('before-mixed.json'),
};
const after = {
  price: read('after-price.json'),
  cost: read('after-cost.json'),
  costfreight: read('after-costfreight.json'),
  mixed: read('after-mixed.json'),
};

const results = [];
const check = (name, ok, detail) => results.push({ name, ok: Boolean(ok), detail });
const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;

/* ① 先证「改前确实是坏的」：纯固定单价 CIF，基数为 0、保险费为 0 */
check('fixed-price-base-was-zero', before.price.base === 0 && before.price.insuranceIncluded === 0, {
  base: before.price.base,
  insurance: before.price.insuranceIncluded,
});

/* ② insurance-base-includes-fixed-price-lines
 *    纯固定单价 CIF：基数 = 合同价款（本单无费用，所以等于 subtotal），保险费 = 基数 × 110% × 1‰ */
check(
  'insurance-base-includes-fixed-price-lines',
  after.price.base > 0 &&
    after.price.base === after.price.subtotal &&
    after.price.insuranceIncluded === r2((after.price.base * 110 * 1) / 100000),
  {
    base: after.price.base,
    subtotal: after.price.subtotal,
    insurance: after.price.insuranceIncluded,
    expectInsurance: r2((after.price.base * 110 * 1) / 100000),
    recomputed: after.price.recomputed,
  }
);

/* ③ insurance-base-no-double-count
 *    成本加成 + 海运费 13,500：运费已摊进单价，基数只能比无运费时多 13,500 一次；
 *    若重复计入会变成「多 27,000」或「subtotal + 运费」。 */
check(
  'insurance-base-no-double-count',
  after.costfreight.base === r2(after.cost.base + 13500) &&
    after.costfreight.base !== r2(after.costfreight.subtotal + 13500),
  {
    baseNoFreight: after.cost.base,
    baseWithFreight: after.costfreight.base,
    delta: r2(after.costfreight.base - after.cost.base),
    forbidValue: r2(after.costfreight.subtotal + 13500),
  }
);

/* ④ insurance-base-cost-mode-unchanged：成本加成单据四项逐字不变 */
check(
  'insurance-base-cost-mode-unchanged',
  after.cost.base === before.cost.base &&
    after.cost.insuranceIncluded === before.cost.insuranceIncluded &&
    after.cost.subtotal === before.cost.subtotal &&
    after.cost.total === before.cost.total,
  {
    before: {
      base: before.cost.base,
      insurance: before.cost.insuranceIncluded,
      subtotal: before.cost.subtotal,
      total: before.cost.total,
    },
    after: {
      base: after.cost.base,
      insurance: after.cost.insuranceIncluded,
      subtotal: after.cost.subtotal,
      total: after.cost.total,
    },
  }
);

/* ⑤ 混合单据：只加固定单价行的合同价款，不加它的成本 */
check(
  'mixed-adds-contract-price-only',
  after.mixed.base === r2(after.cost.base + 20000) && before.mixed.base === before.cost.base,
  {
    beforeMixed: before.mixed.base,
    beforeCost: before.cost.base,
    afterMixed: after.mixed.base,
    afterCost: after.cost.base,
    addedContractPrice: 20000,
  }
);

/* ⑥ 不动 #91 的恒等式：total = subtotal + feeNotInSubtotal − 折扣 */
check(
  'total-identity-intact',
  Math.abs(after.price.total - (after.price.subtotal + after.price.feeNotInSubtotal)) < 0.02 &&
    after.price.feeNotInSubtotal === after.price.insuranceIncluded,
  {
    total: after.price.total,
    subtotal: after.price.subtotal,
    feeNotInSubtotal: after.price.feeNotInSubtotal,
  }
);

/* ⑦ 纸面：打开「费用单独列行」后保险费有行有名有金额；成本加成不应有独立行 */
check(
  'paper-shows-insurance-row',
  after.price.paper &&
    after.price.paper.hasInsuranceRow &&
    after.price.paper.hasInsAmount &&
    after.cost.paper &&
    after.cost.paper.hasInsuranceRow === false,
  { price: after.price.paper, cost: after.cost.paper }
);

const failed = results.filter((r) => !r.ok);
console.log(JSON.stringify({ assertions: results.length, failed: failed.length, results }, null, 2));
process.exit(failed.length ? 1 : 0);
