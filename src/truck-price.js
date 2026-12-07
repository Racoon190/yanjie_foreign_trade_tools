/*
 * 卡车/工程机械部专用分层价格引擎（#94）
 *
 * 口径来源：Racyn 2026-12-07 原文，逐字见 HANDOVER-1.12.23-DUAL-MODE.md 4.2。
 * 本文件只算钱、不碰 DOM、不碰状态；外币换算由调用方注入 conv，避免第二套汇率。
 *
 * 单位约定：
 *   - 国内项（陆运/报关/许可证/港杂）以人民币录入；
 *   - 海运费以美元计价（单位运费 USD/RT，与运费计算器一致）；
 *   - 输出金额全部换成报价币种，另附人民币构成供人工复核。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.YanJieTruckPrice = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  /* 默认值全部集中在这里：可改、改后由调用方持久化。
   * 每一个都来自 Racyn 原文，没有一处是我自己定的。 */
  const DEFAULTS = {
    priceSource: 'factory', // 'factory' 工厂价/出厂价（默认） | 'fob' FOB 价（已含陆运报关许可证港杂）
    priceCny: 0, // 采购价（人民币）：工厂价/出厂价，或 FOB 价，取决于 priceSource
    priceIncludesTax: true, // 是否含税（默认含）—— 税率未给，暂不参与金额，只作标注
    priceIncludesCert: true, // 是否含证书（默认含）→ 含证书不加许可证费
    inlandFreightCny: 5000, // 国内陆地运输费用
    exportCustomsCny: 100, // 出口报关费
    licenseCny: 13000, // 许可证费
    portGlueManualCny: 3000, // 港杂默认值（可改；展开明细后以明细为准）
    portGlueRateRt: 30, // 港杂 30 RMB / RT
    portGlueRateBl: 550, // 递载费 550 RMB / BL
    portGlueRateTicket: 100, // 报关费 100 RMB / 票
    portGlueRt: 0,
    portGlueBl: 1,
    portGlueTicket: 1,
    /* Racyn 2026-12-07 拍板：港杂由明细自动算（30×RT + 550×BL + 100×票）。
     * portGlueManualCny 降级为「手工覆盖」入口，只有 useDetail=false 时才吃它。 */
    portGlueUseDetail: true,
    insuranceMode: 'basis1100', // 'basis1100' 货值×1.1/1000（默认） | 'perMille10' 货值×千分之十
    freightBasis: 'max', // 'max' 体积/重量取大（默认） | 'volume' | 'weight'
    volumeCbm: 0,
    weightTon: 0,
    unitFreightUsd: 0, // 单位海运费 USD / RT
    freightQty: 1, // 数量（默认 1，可改）
    profitMode: 'none', // 'none' | 'amount' | 'rate'
    profitAmountCny: 0,
    profitRatePct: 0,
    // DDP 四项（报价币种录入，不做二次换算）
    destPortCharges: 0,
    importClearance: 0,
    destTax: 0,
    destTrucking: 0,
    /* Racyn 2026-12-07 拍板：CFR = CIF − 保险费（与手写便条、Incoterms 一致）。
     * 另留 cfrMode 字段只为兼容存量草稿，一律归一到 minus-insurance；
     * 曾经备选的「CIF + 海运费」会把运费收两遍（CFR 反而比 CIF 贵），已删除。 */
    cfrMode: 'minus-insurance',
  };

  const num = (value) => {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
  };
  const round2 = (value) => Math.round(num(value) * 100) / 100;
  const clampMin0 = (value) => Math.max(0, num(value));

  function normalize(input) {
    const src = input && typeof input === 'object' ? input : {};
    const out = { ...DEFAULTS };
    Object.keys(DEFAULTS).forEach((key) => {
      if (src[key] === undefined || src[key] === null) return;
      if (key === 'priceSource') out[key] = src[key] === 'fob' ? 'fob' : 'factory';
      else if (key === 'insuranceMode') out[key] = src[key] === 'perMille10' ? 'perMille10' : 'basis1100';
      else if (key === 'freightBasis')
        out[key] = ['volume', 'weight'].includes(src[key]) ? src[key] : 'max';
      else if (key === 'profitMode') out[key] = ['amount', 'rate'].includes(src[key]) ? src[key] : 'none';
      else if (key === 'cfrMode') out[key] = 'minus-insurance';
      else if (key === 'priceIncludesTax' || key === 'priceIncludesCert' || key === 'portGlueUseDetail')
        out[key] = src[key] !== false;
      else out[key] = num(src[key]);
    });
    return out;
  }

  /* 港杂 = 30/RT + 550/BL + 100/票（Racyn 2026-12-07 拍板：由明细自动算）。
   *
   * RT 为空时**绝不能只算 550+100**：那样港杂从 4,200 掉到 650，
   * 静默少收 3,550，而界面上一切正常。所以 RT<=0 且 BL/票有值时，
   * 港杂整项判为「未完成」，总额取 0 并给出原因，由面板标红提示补 RT。
   * 宁可不给数，也不给错的数。 */
  function portGlueOf(cfg) {
    if (!cfg.portGlueUseDetail) {
      const manual = round2(clampMin0(cfg.portGlueManualCny));
      return {
        useDetail: false,
        incomplete: false,
        total: manual,
        parts: [{ key: 'manual', label: '港杂（手工总额）', amount: manual }],
      };
    }
    const rt = clampMin0(cfg.portGlueRt);
    const bl = clampMin0(cfg.portGlueBl);
    const ticket = clampMin0(cfg.portGlueTicket);
    const a = round2(rt * clampMin0(cfg.portGlueRateRt));
    const b = round2(bl * clampMin0(cfg.portGlueRateBl));
    const c = round2(ticket * clampMin0(cfg.portGlueRateTicket));
    const parts = [
      { key: 'rt', label: `${cfg.portGlueRateRt} RMB/RT × ${rt}`, amount: a },
      { key: 'bl', label: `${cfg.portGlueRateBl} RMB/BL × ${bl}`, amount: b },
      { key: 'ticket', label: `${cfg.portGlueRateTicket} RMB/票 × ${ticket}`, amount: c },
    ];
    if (!(rt > 0) && (b > 0 || c > 0)) {
      return {
        useDetail: true,
        incomplete: true,
        reason: 'RT 未填：港杂未计入（按明细只算出递载费与报关费，会静默少收）',
        total: 0,
        parts,
      };
    }
    return { useDetail: true, incomplete: false, total: round2(a + b + c), parts };
  }

  /* 海运费 = max(体积, 重量) × 单位运费(USD) × 数量 */
  function seaFreightOf(cfg) {
    const vol = clampMin0(cfg.volumeCbm);
    const wt = clampMin0(cfg.weightTon);
    let chargeable = 0;
    let basis = cfg.freightBasis;
    if (basis === 'volume') chargeable = vol;
    else if (basis === 'weight') chargeable = wt;
    else {
      chargeable = Math.max(vol, wt);
      basis = vol >= wt ? 'volume' : 'weight';
    }
    const qty = clampMin0(cfg.freightQty);
    const usd = round2(chargeable * clampMin0(cfg.unitFreightUsd) * qty);
    return { basis, chargeable: round2(chargeable), volumeCbm: round2(vol), weightTon: round2(wt), qty, unitFreightUsd: round2(cfg.unitFreightUsd), usd };
  }

  /**
   * 算六个分层价。
   * @param {object} input 同上 DEFAULTS 的字段 + priceCny（采购价，人民币）
   * @param {object} conv  { cnyToQuote(cny), usdToQuote(usd) }
   */
  function compute(input, conv) {
    const cfg = normalize(input);
    const toQuote = (cny) => (conv && typeof conv.cnyToQuote === 'function' ? round2(conv.cnyToQuote(cny)) : round2(cny));
    const usdToQuote = (usd) => (conv && typeof conv.usdToQuote === 'function' ? round2(conv.usdToQuote(usd)) : round2(usd));

    const warnings = [];
    const priceCny = round2(clampMin0(input && input.priceCny));
    const portGlue = portGlueOf(cfg);
    const sea = seaFreightOf(cfg);

    // 采购价缺失时不能算出任何一档，直接给空壳，避免把 0 当成真价
    if (!(priceCny > 0)) {
      warnings.push('缺少采购价（工厂价/出厂价或 FOB 价），无法计算分层价');
      return { ok: false, warnings, config: cfg, portGlue, sea, layers: [], profitApplied: 0 };
    }

    // 利润：按金额或按率，各层各自加一次（口径原文就是每层「+利润」）
    const profitOf = (baseQuote) => {
      if (cfg.profitMode === 'amount') return toQuote(clampMin0(cfg.profitAmountCny));
      if (cfg.profitMode === 'rate') return round2((baseQuote * clampMin0(cfg.profitRatePct)) / 100);
      return 0;
    };

    const inland = toQuote(clampMin0(cfg.inlandFreightCny));
    const customs = toQuote(clampMin0(cfg.exportCustomsCny));
    const license = toQuote(clampMin0(cfg.licenseCny));
    const glue = toQuote(portGlue.total);
    const priceQuote = toQuote(priceCny);

    // 保险费基数 = 货值（出厂价/工厂价），不含运费
    const insuranceBaseCny = priceCny;
    const insRate = cfg.insuranceMode === 'perMille10' ? 10 : 1.1; // 千分之十 = 10‰；货值×1.1/1000 = 1.1‰
    const insuranceCny = round2((insuranceBaseCny * insRate) / 1000);
    const insurance = toQuote(insuranceCny);
    const seaQuote = usdToQuote(sea.usd);

    const layers = [];
    const push = (key, label, base, parts, opts) => {
      const profit = profitOf(base);
      const amount = round2(base + profit);
      layers.push({
        key,
        label,
        amount,
        profit,
        parts: (parts || []).concat(profit ? [{ key: 'profit', label: '利润', amount: profit }] : []),
        computed: true,
        note: (opts && opts.note) || '',
      });
      return amount;
    };

    // 选了 FOB 价：陆运/报关/许可证/港杂已含在价里，一律不再加（重复计费是有断言的）
    const fobOnly = cfg.priceSource === 'fob';

    if (fobOnly) {
      layers.push({ key: 'EXW', label: 'EXW 出厂价', amount: null, computed: false, note: '采购价来源为 FOB 价，无法倒推出厂价', parts: [] });
      layers.push({ key: 'FCA', label: 'FCA', amount: null, computed: false, note: '同上，需改回「工厂价/出厂价」才能算', parts: [] });
    } else {
      push('EXW', 'EXW 出厂价', priceQuote, [{ key: 'price', label: '工厂价/出厂价', amount: priceQuote }], {
        note: cfg.priceIncludesTax ? '含税价' : '未含税价（税率待审定，未计入金额）',
      });
      push(
        'FCA',
        'FCA',
        round2(priceQuote + inland + customs),
        [
          { key: 'price', label: '工厂价/出厂价', amount: priceQuote },
          { key: 'inland', label: '国内陆地运输', amount: inland },
          { key: 'customs', label: '出口报关费', amount: customs },
        ]
      );
    }

    const fobBaseParts = fobOnly
      ? [{ key: 'price', label: 'FOB 价（已含陆运/报关/许可证/港杂）', amount: priceQuote }]
      : [
          { key: 'price', label: '工厂价/出厂价', amount: priceQuote },
          ...(cfg.priceIncludesCert ? [] : [{ key: 'license', label: '许可证费', amount: license }]),
          { key: 'inland', label: '国内陆地运输', amount: inland },
          { key: 'portGlue', label: '港杂', amount: glue },
        ];
    if (!fobOnly && cfg.priceIncludesCert) {
      warnings.push('价格含证书：许可证费未计入（口径：含证书的价格不用加这个）');
    }
    const fobBase = round2(fobBaseParts.reduce((sum, part) => sum + num(part.amount), 0));
    const FOB = push('FOB', 'FOB', fobBase, fobBaseParts, { note: fobOnly ? '采购价即为 FOB 价' : '' });

    const cifBase = round2(FOB + insurance + seaQuote);
    const CIF = push(
      'CIF',
      'CIF',
      cifBase,
      [
        { key: 'fob', label: 'FOB', amount: FOB },
        { key: 'insurance', label: cfg.insuranceMode === 'perMille10' ? '保险费（货值×千分之十）' : '保险费（货值×1.1/1000）', amount: insurance },
        { key: 'seaFreight', label: `海运费（${sea.basis === 'volume' ? '体积' : '重量'}取大 ${sea.chargeable} × ${sea.unitFreightUsd} USD × ${sea.qty}）`, amount: seaQuote },
      ]
    );

    // Racyn 2026-12-07 拍板：CFR = CIF − 保险费（只有这一种口径）
    const cfrBase = round2(CIF - insurance);
    const CFR = push(
      'CFR',
      'CFR',
      cfrBase,
      [
        { key: 'cif', label: 'CIF', amount: CIF },
        { key: 'insurance', label: '减：保险费', amount: -insurance },
      ],
      { note: 'CFR = CIF − 保险费（Racyn 2026-12-07 拍板）' }
    );

    const destPort = round2(clampMin0(cfg.destPortCharges));
    const destClear = round2(clampMin0(cfg.importClearance));
    const destTax = round2(clampMin0(cfg.destTax));
    const destTruck = round2(clampMin0(cfg.destTrucking));
    const ddpBase = round2(CIF + destPort + destClear + destTax + destTruck);
    push(
      'DDP',
      'DDP',
      ddpBase,
      [
        { key: 'cif', label: 'CIF', amount: CIF },
        { key: 'destPortCharges', label: '目的港杂费', amount: destPort },
        { key: 'importClearance', label: '进口清关费', amount: destClear },
        { key: 'destTax', label: '目的国关税及税费', amount: destTax },
        { key: 'destTrucking', label: '目的国内陆运费', amount: destTruck },
      ]
    );

    if (!cfg.priceIncludesTax) {
      warnings.push('价格未含税：税率未提供，金额未加税（待 Racyn 审定）');
    }
    if (sea.usd > 0 && sea.chargeable === 0) {
      warnings.push('海运费计费方数为 0');
    }
    if (cfg.priceSource === 'fob') {
      warnings.push('采购价为 FOB 价：陆运/报关/许可证/港杂已含，未重复计入');
    }
    if (!(sea.chargeable > 0) && !(cfg.unitFreightUsd > 0)) {
      warnings.push('海运费未填（体积/重量或单位运价为 0），需确认港口后带入或手填');
    }

    const map = {};
    layers.forEach((layer) => {
      if (layer.amount != null) map[layer.key] = layer.amount;
    });

    return {
      ok: true,
      warnings,
      config: cfg,
      layers,
      totals: map,
      portGlue,
      sea,
      insurance: {
        mode: cfg.insuranceMode,
        baseCny: round2(insuranceBaseCny),
        amountCny: insuranceCny,
        amount: insurance,
      },
      profitApplied: cfg.profitMode,
    };
  }

  return { DEFAULTS, normalize, compute, portGlueOf, seaFreightOf };
});
