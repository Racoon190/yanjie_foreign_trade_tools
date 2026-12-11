'use strict';

/*
 * PI（Proforma Invoice，形式发票）制作。
 *
 * 与报价单的区别，也是这里的业务规则：
 *   1. 只用成交单价，不出现成本、费用、毛利 —— PI 是给买方付款 / 开证用的商业文件；
 *   2. 必须能算出定金与尾款（按定金比例拆总额），并写清"定金到账后安排生产"；
 *   3. 必须列出收款账户（受益人 / 开户行 / 账号 / SWIFT），否则买方无从付款；
 *   4. 必须有大写金额（SAY ... ONLY）、随货单据、装运港 + 目的港、唛头与包装数据；
 *   5. 贸易术语决定单据清单（CIF/DDP 自动带保险单）。
 */
(() => {
  // 同报价单：PI 草稿与报价库也按版本分键，卡车版的 PI 不会出现在通用版里
  const STORAGE_KEY = window.YanJieMode.key('pi:current');
  const LIBRARY_KEY = window.YanJieMode.key('pi:library');
  const LIBRARY_LIMIT = 20;
  const SELLER_PROFILE_KEY = 'yanjie:seller:v1';

  const CURRENCIES = {
    USD: { symbol: '$', words: 'US DOLLARS' },
    EUR: { symbol: '€', words: 'EURO' },
    GBP: { symbol: '£', words: 'POUNDS STERLING' },
    AED: { symbol: 'AED ', words: 'UAE DIRHAMS' },
    SAR: { symbol: 'SAR ', words: 'SAUDI RIYALS' },
    CNY: { symbol: '¥', words: 'CHINESE YUAN' },
  };

  // 产品行是通用的：重卡、随车吊、钢材、厢房、配件都走同一套字段。
  const UNITS = ['台', '辆', '套', '件', '个', '只', '组', '吨', '米', '平方米', '立方米', '张', '根', '卷', '箱', '托', '批'];
  const UNIT_EN = {
    台: 'unit', 辆: 'unit', 套: 'set', 件: 'pc', 个: 'pc', 只: 'pc', 组: 'set',
    吨: 'ton', 米: 'm', 平方米: 'sqm', 立方米: 'cbm', 张: 'sheet', 根: 'pc',
    卷: 'roll', 箱: 'case', 托: 'pallet', 批: 'lot',
  };

  const TERM_NOTES = {
    EXW: '工厂交货：PI 不含内陆运输、报关、海运与保险，由买方自理。',
    FCA: '货交承运人：含出口清关与运至指定地点，不含海运费与保险。',
    FOB: '装运港船上交货：含内陆运输与报关，不含海运费与保险。',
    CFR: '成本加运费：含海运费，不含保险。',
    CIF: '到岸价：含海运费与保险，保险单随货。',
    DDP: '完税后交货：含海运、保险、关税与目的港费用。',
  };

  // Incoterms 2020：卖方是否承担主运费 / 保险（决定 PI 上要不要分列这两行）
  const TERM_INCLUDES = {
    EXW: { freight: false, insurance: false },
    FCA: { freight: false, insurance: false },
    FAS: { freight: false, insurance: false },
    FOB: { freight: false, insurance: false },
    CFR: { freight: true, insurance: false },
    CPT: { freight: true, insurance: false },
    CIF: { freight: true, insurance: true },
    CIP: { freight: true, insurance: true },
    DAP: { freight: true, insurance: false },
    DPU: { freight: true, insurance: false },
    DDP: { freight: true, insurance: true },
  };

  function termIncludes(term) {
    const key = String(term || 'FOB').toUpperCase();
    return TERM_INCLUDES[key] || { freight: false, insurance: false };
  }

  /* #191 纸面地名与报价单同一份规则，共用 doc-sections.js 的 paperPlace()：
   *   · 剥后缀（`Djibouti (transit)` → `Djibouti`），只影响纸面，不回写 piState；
   *   · **直出**，不走 tr()：地名进机翻会回来另一个真实港口（实测「坦帕」→ `Tanga`），
   *     一张单两个港是单证不符点。共享件没加载上时印原文，退化成「多印个括号」而不是印错。 */
  /* #240：language 缺省 = 中文档行为；非中文语种由共享件查 PLACES 表出英文名（`拉各斯` → `Lagos`）。
   * 默认值挂 previewLanguage，buildPaperHtml(language) 里会显式传参，导出路径也覆盖到。 */
  function placeText(value, language = previewLanguage) {
    const shared = window.YanJieSections && window.YanJieSections.paperPlace;
    return typeof shared === 'function'
      ? shared(value, language)
      : String(value == null ? '' : value).trim();
  }

  /* #194（Racyn 裁定 D-6）：PI 纸面落点，与报价单走同一个共享件 paperDestination()。
   *   · 只对 CIF / CFR 生效——PI 里判「要不要接地点」用的是 model.includes.freight，
   *     那个口径比本卡宽（DDP 也是 true），所以这里显式只认 CIF/CFR，不跟着 includes 走。
   *   · **只读**：不回写 piState.portDestination，用户改回 FOB 必须还原原填的清关点。
   *   · 共享件没加载上 → 退回 placeText（少改一层，但不是印错地名）。 */
  function destPortText(language = previewLanguage) {
    const shared = window.YanJieSections && window.YanJieSections.paperDestination;
    const term = String(piState.tradeTerm || '').trim().toUpperCase();
    return typeof shared === 'function'
      ? shared(piState.portDestination, term, piState.countryDestination, language)
      : placeText(piState.portDestination, language);
  }

  const LABELS = {
    zh: {
      title: '形式发票',
      subtitle: 'PROFORMA INVOICE',
      piNo: 'PI 单号',
      date: '开立日期',
      validUntil: '有效期至',
      seller: '卖方 / 受益人',
      buyer: '买方 / 申请人',
      tradeTerm: '贸易术语',
      portLoading: '装运港',
      portDestination: '目的港',
      currency: '币种',
      no: '#',
      description: '品名 / 规格',
      hsCode: 'HS 编码',
      qty: '数量',
      unit: '单位',
      unitPrice: '单价',
      amount: '金额',
      subtotal: '货值小计',
      freight: '运费',
      insurance: '保险费',
      total: '合计',
      cifNote: 'CIF 价含海运费与保险费',
      inWords: '金额大写',
      payment: '付款方式',
      deposit: '定金',
      balance: '尾款',
      // 定金模式开关：true 时整套换成「订金」（预付款性质，按约返还），不许与罚则句混用
      booking: '订金',
      delivery: '交货期',
      shipment: '装运',
      packing: '包装',
      packages: '件数',
      grossWeight: '毛重',
      volume: '体积',
      marks: '唛头',
      documents: '随货单据',
      bankCharge: '银行费用',
      warranty: '质保',
      remarks: '备注',
      bank: '收款账户',
      beneficiary: '受益人',
      bankName: '开户行',
      accountNo: '账号',
      swift: 'SWIFT',
      bankAddress: '银行地址',
      signature: '授权签字',
      forCompany: '代表卖方',
      footer: '本形式发票仅用于付款与开立信用证，最终以正式合同为准。',
      itemTbd: '待填写品名',
      months: '个月',
      days: '天',
      depositLine: (pct, amount) => `${pct}% · ${amount}`,
      balanceLine: (pct, amount) => `${pct}% · ${amount}`,
      /* #193（Racyn D-3「停印，留白」）：纸面已不再使用本键，字段空值时标签后直接留白。
       * 键**保留**而不删：受控词表 terms.js 的「PI 字段」组按键对表，删键会引发缺键拦截。 */
      notFilled: '未填写',
      theSeller: '卖方',
      theBuyer: '买方',
      piNoLabel: '形式发票号',
      piDateLabel: '开立日期',
      validityLabel: '有效期至',
      countryOriginLabel: '原产国',
      countryDestLabel: '目的国',
      shipmentPackingLabel: '装运与包装',
      deliveryTimeLabel: '交货期',
      termsOfDeliveryLabel: '交货条款',
      bankDetailsLabel: '银行信息',
      paymentTermsLabel: '付款条款',
      declarationLabel: '声明',
      signatureLabel: '签字与日期',
      invoiceTo: '买方 INVOICE TO',
      contactLabel: '联系人',
      numberLabel: '电话 / WhatsApp',
      emailLabel: '邮箱',
      placeOfShipmentLabel: '装运地',
      destinationLabel: '目的地',
      piCommentLabel: 'PI 备注',
      /* #149 纸面修订行。中英两版原样印这两句，四语从 terms.json「PI 字段」取
       *（同键同值不另存一份，口径 §2.5）。 */
      revisionNoLabel: '修订号',
      revisionDateLabel: '修订日期',
      depositRow: '定金',
      balanceRow: '尾款',
      bookingRow: '订金',
      bookingNote: '{days} 个工作日内可全额返还；不适用定金罚则',
      bookingNoteNoDays: '可全额返还；不适用定金罚则',
      declItems: [
        '兹证明本发票所列货物之价格与品名均真实无误，卖方对上述内容的正确性与真实性负责。',
        '本发票以英文填制，计价币种为 {currency}；货物描述以英文为准。',
        '兹证明上述货物已按第 {ref} 号订单要求供应。',
        // 原产国改为占位：留空则整条不打印（见 declItems 构建处）
        '兹证明上述货物原产于{country}。',
      ],
      /* #193：收款账户空值时原先印「待通知」，按 D-3 一并停印（留白）。键同为词表对表保留。 */
      toBeAdvised: '待通知',
    },
    en: {
      title: 'PROFORMA INVOICE',
      subtitle: 'PROFORMA INVOICE',
      piNo: 'PI No.',
      date: 'Date',
      validUntil: 'Valid until',
      seller: 'Seller / Beneficiary',
      buyer: 'Buyer / Applicant',
      tradeTerm: 'Trade term',
      portLoading: 'Port of loading',
      portDestination: 'Port of destination',
      currency: 'Currency',
      no: 'No.',
      description: 'Description / Specification',
      hsCode: 'HS Code',
      qty: 'Qty',
      unit: 'Unit',
      unitPrice: 'Unit price',
      amount: 'Amount',
      subtotal: 'Goods value',
      freight: 'Freight',
      insurance: 'Insurance',
      total: 'TOTAL',
      cifNote: 'CIF includes freight and insurance',
      inWords: 'Amount in words',
      payment: 'Payment terms',
      deposit: 'Deposit',
      balance: 'Final payment',
      // 口径定稿：可退侧英文用 PREPAYMENT，不用 advance/booking money（与 deposit 太像，合计区扫不出差别）
      booking: 'Prepayment',
      delivery: 'Delivery time',
      shipment: 'Shipment',
      packing: 'Packing',
      packages: 'Packages',
      grossWeight: 'Gross weight',
      volume: 'Volume',
      marks: 'Shipping marks',
      documents: 'Documents',
      bankCharge: 'Bank charges',
      warranty: 'Warranty',
      remarks: 'Remarks',
      bank: 'Beneficiary bank details',
      beneficiary: 'Beneficiary',
      bankName: 'Bank name',
      accountNo: 'Account No.',
      swift: 'SWIFT code',
      bankAddress: 'Bank address',
      signature: 'Authorized signature',
      forCompany: 'For and on behalf of',
      footer: 'This Proforma Invoice is issued for payment and L/C purposes only, subject to the final contract.',
      itemTbd: 'Item to be specified',
      months: 'months',
      days: 'days',
      depositLine: (pct, amount) => `${pct}% · ${amount}`,
      balanceLine: (pct, amount) => `${pct}% · ${amount}`,
      /* #193：见 zh 段说明，纸面已不印，键为词表对表保留。 */
      notFilled: 'Not specified',
      theSeller: 'The Seller',
      theBuyer: 'The Buyer',
      piNoLabel: 'Proforma Invoice No.',
      piDateLabel: 'Proforma Invoice Date',
      validityLabel: 'Validity Date of PI',
      countryOriginLabel: 'Country of Origin',
      countryDestLabel: 'Country of Destination',
      shipmentPackingLabel: 'Shipment and Packing',
      deliveryTimeLabel: 'Delivery Time',
      termsOfDeliveryLabel: 'Terms of Delivery',
      bankDetailsLabel: 'Bank Details',
      paymentTermsLabel: 'Payment Terms',
      declarationLabel: 'Declaration',
      signatureLabel: 'SIGNATURE & DATE',
      invoiceTo: 'Invoice to',
      contactLabel: 'Contact',
      numberLabel: 'Tel.',
      emailLabel: 'Email address',
      placeOfShipmentLabel: 'Place of Shipment',
      destinationLabel: 'Destination',
      piCommentLabel: 'PI COMMENT',
      revisionNoLabel: 'Revision No.',
      revisionDateLabel: 'Revision Date',
      depositRow: 'DEPOSIT',
      balanceRow: 'FINAL PAYMENT',
      bookingRow: 'PREPAYMENT',
      // 可退侧必须「否定」罚则，只是不提等于没排除
      bookingNote: 'Refundable within {days} working days; not subject to any deposit forfeiture rule',
      bookingNoteNoDays: 'Refundable; not subject to any deposit forfeiture rule',
      declItems: [
        'We certify that this invoice is in all respects true and correct as regards to the price and description of the goods referred herein.',
        'The invoice is made out in English and priced in {currency}.',
        'We certify that the goods named above have been supplied in conformity with Order No. {ref}.',
        'We hereby certify that the above mentioned goods are of {country} origin.',
      ],
      /* #193：见 zh 段说明。 */
      toBeAdvised: 'To be advised',
    },
  };

  /* ---------------- 多语取词（渲染层统一走 i18n，不再用 language === 'en' 三元） ---------------- */
  const I18N = window.YanJieI18n;
  // 纸面里原先散落的二元短语，收成词表 key；zh/en 逐字保留原样
  const PHRASES = {
    zh: {
      buyerNameFallback: '买方名称',
      bySea: '海运',
      partialAllowed: '允许分批',
      partialNotAllowed: '不允许分批',
      transshipmentAllowed: '允许转运',
      transshipmentNotAllowed: '不允许转运',
      /* #203（Racyn 裁定 D-3）：停印**不能**靠把这个值置空。
       * 词表闸 I18N.gate 按键名核对 terms.js，值一空就判「缺键」，直接拦掉整个导出
       * （实测 I18N_INCOMPLETE，missing:["sellerFallback"]，zh/en 双语全拦）。
       * 所以词表值保持非空，停印在渲染点做：sellerDisplay() 不回退到这个占位，未配置就留白。 */
      sellerFallback: '你的公司名称',
      sellerShort: '卖方',
      buyerShort: '买方',
      htmlLang: 'zh-CN',
      fileSuffix: 'CN',
    },
    en: {
      buyerNameFallback: 'Buyer Name',
      bySea: 'By sea',
      partialAllowed: 'partial shipment allowed',
      partialNotAllowed: 'partial shipment not allowed',
      transshipmentAllowed: 'transshipment allowed',
      transshipmentNotAllowed: 'transshipment not allowed',
      /* #203（D-3）：同 zh 分支，词表值必须非空，停印在渲染点做 */
      sellerFallback: 'Your Company Name',
      sellerShort: 'SELLER',
      buyerShort: 'Buyer',
      htmlLang: 'en',
      fileSuffix: 'EN',
    },
    /* 口径 #39 定稿：es/fr/ar 两模式必须长式——这三种语言里 ANTICIPO / ACOMPTE /
     * دفعة مقدمة 在两种模式下同形，客户在合计区根本看不出性质变了。 */
    ru: {
      depositRow: 'ЗАДАТОК',
      bookingRow: 'АВАНС',
      deposit: 'Задаток',
      booking: 'Аванс',
      bookingNote: 'Возврат в течение {days} рабочих дней; правила о задатке не применяются',
      bookingNoteNoDays: 'Возврат по соглашению; правила о задатке не применяются',
      balanceRow: 'Окончательный платёж',
    },
    es: {
      depositRow: 'ANTICIPO NO REEMBOLSABLE',
      bookingRow: 'ANTICIPO REEMBOLSABLE',
      deposit: 'Anticipo no reembolsable',
      booking: 'Anticipo reembolsable',
      bookingNote: 'Reembolsable en {days} días hábiles; no sujeto a la regla de pérdida del anticipo',
      bookingNoteNoDays: 'Reembolsable; no sujeto a la regla de pérdida del anticipo',
      balanceRow: 'PAGO FINAL',
    },
    fr: {
      depositRow: 'ACOMPTE NON REMBOURSABLE',
      bookingRow: 'ACOMPTE REMBOURSABLE',
      deposit: 'Acompte non remboursable',
      booking: 'Acompte remboursable',
      bookingNote: 'Remboursable sous {days} jours ouvrés ; non soumis à la règle de perte de l’acompte',
      bookingNoteNoDays: 'Remboursable ; non soumis à la règle de perte de l’acompte',
      balanceRow: 'SOLDE',
    },
    ar: {
      depositRow: 'الدفعة المقدمة غير قابلة للاسترداد',
      bookingRow: 'دفعة مقدمة قابلة للاسترداد',
      deposit: 'دفعة مقدمة غير قابلة للاسترداد',
      booking: 'دفعة مقدمة قابلة للاسترداد',
      bookingNote: 'قابلة للاسترداد خلال {days} أيام عمل؛ لا تنطبق عليها قواعد مصادرة الدفعة المقدمة',
      bookingNoteNoDays: 'قابلة للاسترداد؛ لا تنطبق عليها قواعد مصادرة الدفعة المقدمة',
      balanceRow: 'الدفعة النهائية',
    },
  };
  if (I18N) {
    I18N.register('pi', 'zh', LABELS.zh);
    I18N.register('pi', 'en', LABELS.en);
    for (const code of Object.keys(PHRASES)) I18N.register('pi', code, PHRASES[code]);
  }

  /* 口径词表接线已提前到 src/terms-wire.js，并在 index.html 里排在 quote.js 之前。
     原因：语言下拉的 disabled 是「渲染那一刻」用 I18N.gate() 算的（quote.js:1233），
     而 pi.js 在 quote.js 之后加载——接在这里时报价单下拉已经渲染完，
     之后补注册不会重算，于是永远置灰。这里不再重复注册，避免两处各写一遍。 */

  /* 导出语种下拉：按 I18N.LANGS 生成，不再写死三项（#76）。
   * PI 侧词表六语齐全，所以四个小语种这里是可选的；缺词的语种会标明还缺几项并置灰，
   * 与报价单那边同一套规则——藏起来用户就以为没做。 */
  function renderExportScopeOptions() {
    const select = (elementCache && elementCache.exportScope) || document.getElementById('piExportScope');
    if (!select || !I18N) return;
    const current = select.value || 'both';
    const html = ['<option value="both">中文 + English</option>'];
    for (const code of Object.keys(I18N.LANGS)) {
      const meta = I18N.LANGS[code] || { label: code };
      if (code === 'zh') {
        html.push('<option value="zh">仅中文</option>');
        continue;
      }
      if (code === 'en') {
        html.push('<option value="en">仅 English</option>');
        continue;
      }
      const gate = I18N.gate('pi', code);
      const suffix = gate.ok ? '' : ` · 词表待补 ${gate.missing.length} 项`;
      html.push(
        `<option value="${code}"${gate.ok ? '' : ' disabled'}>${meta.label}（${code.toUpperCase()}）${suffix}</option>`
      );
    }
    select.innerHTML = html.join('');
    select.value = select.querySelector(`option[value="${current}"]`) ? current : 'both';
  }

  /** 未知/未翻译语言一律回退英文并记账，绝不让纸面出现空串 */
  function piLang(code) {
    return I18N ? I18N.resolveLang(code) : code === 'en' ? 'en' : 'zh';
  }

  function labelsFor(language) {
    if (!I18N) return LABELS[language] || LABELS.en;
    return I18N.labels('pi', piLang(language));
  }

  /** 定金/尾款行是否出现：100% 不打尾款行、0% 不打定金行 */
  function depositRowFlags(pct) {
    const value = Math.min(100, Math.max(0, numberOr(pct, 0)));
    return { showDeposit: value > 0, showBalance: value < 100 };
  }

  /**
   * 测试态自检：一张单上不许同时出现两种性质。
   * 「定金」配罚则、「订金」配按约返还，混写会被客户法务直接挑出来。
   */
  /* 可退模式为了排除罚则，必须「提到」罚则（no sujeto a… / не подпадает… / is not subject to…）。
   * 直接按「出现 задаток 即违规」判，会把完全正确的句子拦下来——先剥掉否定短语再查残余。 */
  const NEGATION_PATTERNS = [
    // 中文：「不适用定金罚则」是口径要求的否定式表述，本身含「定金」二字，先剥掉再查
    /不适用[^。；\n]*/g,
    /is not subject to[^.;\n]*/gi,
    /not subject to[^.;\n]*/gi,
    /no (?:est[aá]|queda) sujeto[^.;\n]*/gi,
    /non soumis[^.;\n]*/gi,
    /не подпадает[^.;\n]*/gi,
    /لا تنطبق[^.;\n]*/g,
  ];

  function stripNegations(text) {
    let out = String(text || '');
    for (const pattern of NEGATION_PATTERNS) out = out.replace(pattern, ' ');
    return out;
  }

  function depositModeAudit(rendered, refundable) {
    const raw = String(rendered || '');
    // 剥否定句后再查禁词；证据词仍从原文找（否定句里也可能带证据词）
    const body = stripNegations(raw);
    const issues = [];
    if (refundable) {
      // 证据词要含中文「预付款」：中文侧若从「订金」改成「预付款」，只认订金会误报
      if (!/订金|预付款|prepayment|аванс|anticipo reembolsable|acompte remboursable|قابلة للاسترداد/i.test(raw)) {
        issues.push('refundable_missing_booking_wording');
      }
      if (/双倍|twice the amount|double the deposit/i.test(body)) issues.push('refundable_with_penalty');
      if (/定金|задаток|\bdeposits?\b/i.test(body)) issues.push('refundable_with_deposit_word');
    } else {
      if (/订金|预付款/.test(body)) issues.push('deposit_with_booking_word');
      if (/prepayment|booking money/i.test(body)) issues.push('deposit_with_booking_phrase');
      // 阿语陷阱：「غير قابلة للاسترداد」里包含「قابلة للاسترداد」，
      // 不能直接查后者（会把正确文案判红），要反向判：有可退标记但没有「غير」才算违规
      if (/قابلة للاسترداد/.test(body) && !/غير\s+قابلة\s+للاسترداد/.test(raw)) {
        issues.push('deposit_with_refundable_arabic');
      }
    }
    return issues;
  }

  function tt(key, language) {
    if (!I18N) return (LABELS[piLang(language)] || LABELS.en)[key];
    return I18N.t('pi', key, piLang(language));
  }

  let piState = null;
  let elementCache = null;
  let previewLanguage = 'en';
  let itemCounter = 0;
  let saveTimer = null;
  /* #146 本次导出动作定下的修订号。
   * 只在 buildPdfHtml → paperPiNo / exportBaseName 期间有值，动作结束后立刻清空：
   * 放在 state 之外，是因为 bump 的写回必须等导出成功（失败或取消不能烧号），
   * 而纸面与文件名又必须提前拿到同一个号。 */
  let exportRevNo = null;
  /* #149 本次导出要印在修订行上的日期。与 exportRevNo 同寿命：
   * commitExport 要等导出成功才写 revisionDate，纸面不能等它，所以日期也在这里定一次。
   * keep（内容没变）沿用已有修订日；init / bump 就是今天——否则同一张单会印出
   * 「R2 + 上一版的日期」，客户按日期追溯就错一位。 */
  let exportRevDate = '';

  /* ---------------- 基础工具 ---------------- */

  const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
  const numberOr = (value, fallback = 0) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  };
  const today = () => new Date().toISOString().slice(0, 10);
  const addDays = (dateStr, days) => {
    const d = new Date(`${dateStr}T00:00:00`);
    if (Number.isNaN(d.getTime())) return dateStr;
    d.setDate(d.getDate() + Number(days || 0));
    return d.toISOString().slice(0, 10);
  };

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatNumber(value, digits = 2) {
    const n = numberOr(value, 0);
    return n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  }

  /* #111 纸面金额只印数字，币种由表头 (USD)/(CAD) 承担——符号在多语单据上有歧义。
   * 界面文案需要币种时用 formatMoneyCode()。数值与千分位不动。 */
  function formatMoney(value) {
    const n = numberOr(value, 0);
    return `${n < 0 ? '-' : ''}${formatNumber(Math.abs(n))}`;
  }

  /** 带币种代码的金额（界面/复制文案用） */
  function formatMoneyCode(value, currency = piState?.currency || 'USD') {
    const text = formatMoney(value);
    return text.startsWith('-') ? `${currency} -${text.slice(1)}` : `${currency} ${text}`;
  }

  /* #123 与 quote.js 同一把尺子：zh 直出；出厂默认文案按语种取 #116 定稿词；
   * en 走术语表且必须 `|| raw` 兜底；其余语种取机译缓存，没有就回退原文并计入残留。
   * 原来这里写 `if (language !== 'en') return raw;`——PI 的西/法/俄/阿纸面一律中文，
   * 和报价单是同一个根因。 */
  function piLangOf(code) {
    const I = window.YanJieI18n;
    if (I && typeof I.resolveLang === 'function') return I.resolveLang(code);
    return code === 'zh' ? 'zh' : 'en';
  }
  function presetTerm(key, lang) {
    const groups = window.YanJieTerms && window.YanJieTerms.groups;
    const entry = groups && groups['默认文案'] && groups['默认文案'][key];
    const value = entry && entry[lang];
    return typeof value === 'string' && value ? value : '';
  }
  const PI_PRESETS = [
    { key: 'payment30', zh: '30% T/T 定金，尾款发货前付清', en: '30% T/T deposit, balance before shipment' },
    { key: 'delivery30', zh: '收到定金后 30 天内', en: 'Within 30 days after receipt of deposit' },
  ];
  /* #192（D-2）：买方五项在 PI 纸面上**逐字照印**，不过 tr()。
   * 与 quote.js buyerText 同一口径、同一理由：标识类字段（公司名/地址/联系人/电话/邮箱）
   * 改一个字就是银行审单的不符点，tr() 的术语表与机译缓存都会改字。 */
  function buyerText(value) {
    return String(value == null ? '' : value).trim();
  }
  function tr(value, language = previewLanguage) {
    const raw = typeof value === 'string' ? value : String(value ?? '');
    const lang = piLangOf(language);
    if (lang === 'zh') return raw;
    if (!window.QuoteI18n) return raw;
    const text = raw.trim();
    for (const preset of PI_PRESETS) {
      if (text === preset.zh || text === preset.en) {
        const presetValue = presetTerm(preset.key, lang);
        if (presetValue) return presetValue;
      }
    }
    if (lang === 'en') return window.QuoteI18n.translate(raw, 'en') || raw;
    return (window.QuoteI18n.cached ? window.QuoteI18n.cached(raw, lang) : '') || raw;
  }

  /* ---------------- 金额大写 ---------------- */

  const ONES = ['', 'ONE', 'TWO', 'THREE', 'FOUR', 'FIVE', 'SIX', 'SEVEN', 'EIGHT', 'NINE', 'TEN',
    'ELEVEN', 'TWELVE', 'THIRTEEN', 'FOURTEEN', 'FIFTEEN', 'SIXTEEN', 'SEVENTEEN', 'EIGHTEEN', 'NINETEEN'];
  const TENS = ['', '', 'TWENTY', 'THIRTY', 'FORTY', 'FIFTY', 'SIXTY', 'SEVENTY', 'EIGHTY', 'NINETY'];

  function chunkToWords(n) {
    if (n < 20) return ONES[n];
    if (n < 100) return `${TENS[Math.floor(n / 10)]}${n % 10 ? `-${ONES[n % 10]}` : ''}`;
    const hundreds = `${ONES[Math.floor(n / 100)]} HUNDRED`;
    const rest = n % 100;
    return rest ? `${hundreds} AND ${chunkToWords(rest)}` : hundreds;
  }

  function integerToWords(value) {
    let n = Math.floor(Math.abs(value));
    if (n === 0) return 'ZERO';
    const parts = [];
    const scales = [
      [1_000_000_000, 'BILLION'],
      [1_000_000, 'MILLION'],
      [1_000, 'THOUSAND'],
    ];
    for (const [size, name] of scales) {
      if (n >= size) {
        parts.push(`${chunkToWords(Math.floor(n / size))} ${name}`);
        n %= size;
      }
    }
    if (n > 0) parts.push(chunkToWords(n));
    return parts.join(' ');
  }

  function amountInWords(value, currency) {
    const total = round2(numberOr(value, 0));
    const whole = Math.floor(total);
    const cents = Math.round((total - whole) * 100);
    const unit = CURRENCIES[currency]?.words || String(currency || '');
    let text = `${unit} ${integerToWords(whole)}`;
    if (cents > 0) text += ` AND ${chunkToWords(cents)} CENTS`;
    return `SAY ${text} ONLY`;
  }

  /* ---------------- 状态 ---------------- */

  function newItem(data = {}) {
    itemCounter += 1;
    return {
      id: `pi-item-${Date.now()}-${itemCounter}`,
      description: data.description || '',
      spec: data.spec || '',
      hsCode: data.hsCode || '',
      qty: data.qty ?? 1,
      unit: data.unit || '件',
      unitPrice: data.unitPrice ?? 0,
    };
  }

  function defaultDocuments(term) {
    const base = ['Commercial Invoice', 'Packing List', 'Bill of Lading', 'Certificate of Origin'];
    if (term === 'CIF' || term === 'DDP') base.push('Insurance Policy');
    return base.join('\n');
  }

  function defaultState() {
    return {
      // 纸面语言：六语受控集合之一；老草稿没有这个字段时按 zh 处理，不报错
      language: 'zh',
      piNo: '',
      // 单号规则指纹与流水号：设置里改前缀/位数/连字符后，未定稿的单号按新规则重排
      docNoSig: '',
      docNoSerial: 0,
      docNoIssued: '',
      docNoManual: false,
      date: today(),
      validityDays: 15,
      currency: 'USD',
      tradeTerm: 'FOB',
      portLoading: 'Qingdao, China',
      portDestination: '',
      // 原产国默认留空：出口车有日本原产的，纸面写死 China 就是虚假申报。
      // 留空则抬头不打印该行、声明第 4 条整条不打印。
      countryOrigin: '',
      countryDestination: '',
      buyer: '',
      buyerAddress: '',
      buyerContact: '',
      buyerPhone: '',
      buyerEmail: '',
      items: [newItem()],
      packages: 0,
      grossWeight: 0,
      volume: 0,
      marks: 'N/M',
      shipmentMode: 'Sea',
      partialAllowed: false,
      transshipment: false,
      depositPct: 30,
      // false = 定金（担保性质，违约罚则生效）；true = 订金（预付款，按约返还）
      depositRefundable: false,
      // 订金模式的返还期限（工作日）；0 表示未填，导出会被拦
      depositReturnDays: 0,
      payment: '30% T/T 定金，尾款发货前付清',
      paymentManual: false,
      delivery: '收到定金后 30 天内',
      bankCharge: 'All bank charges outside the seller’s bank are for the buyer’s account.',
      freight: 0,
      insurance: 0,
      // 保险费默认按「(货值 + 运费) × 110% × 0.1%」自动算（CIF 合同价款含运费），也可以切成手工填写
      insuranceMode: 'auto',
      // 保险基数口径版本：2 = 含运费（Incoterms 2020 CIF 第 A5 条要求保额 ≥ 合同价款 110%，
      // 而 CIF 价款含运费，运费少算会按比例少赔）；1 = 历史单据，只算货值，打开时不改数字。
      insuranceBaseVersion: 2,
      showPacking: true,
      showMarks: true,
      showPayment: true,
      showDocs: true,
      showWarranty: true,
      showRemarks: true,
      documents: defaultDocuments('FOB'),
      warranty: '12 个月或 20,000 公里，以先到为准',
      remarks: '',
      /* #146 修订态：基号 piNo 逐字不动，后缀由 YanJieRevision.displayNo() 派生。
       * 老草稿没有这五个键 → 取这里的默认值（false / 0 / '' / null / ''），
       * 打开不报错、不换号、不带后缀。 */
      revisionEnabled: false,
      revisionNo: 0,
      revisionDate: '',
      revisionIssued: null,
      revisionSourceNo: '',
    };
  }

  function loadState() {
    const base = defaultState();
    try {
      const raw = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || 'null');
      if (!raw || typeof raw !== 'object') return base;
      const merged = { ...base, ...raw };
      /* 老草稿没写 insuranceBaseVersion，{...base} 会把它悄悄补成 2（新口径），
         于是打开历史单保险费当场跳数。这里必须按「raw 里有没有这个键」判：
         没有就是 v1（历史），保持原值不动。 */
      merged.insuranceBaseVersion = raw.insuranceBaseVersion == null ? 1 : Number(raw.insuranceBaseVersion) >= 2 ? 2 : 1;
      merged.items = Array.isArray(raw.items) && raw.items.length
        ? raw.items.map((item) => newItem(item))
        : base.items;
      // #146 老草稿补齐修订字段：{...base} 已给出默认值，这里再做一次类型收口，
      // 防止历史草稿里躺着手改过的字符串/负数导致 R 号变 NaN。
      if (window.YanJieRevision) window.YanJieRevision.normalize(merged);
      return merged;
    } catch {
      return base;
    }
  }

  function saveNow() {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(piState));
      window.desktop?.syncDraft?.(window.YanJieMode.draftName('pi'), piState);
      if (elementCache?.saveState) {
        elementCache.saveState.innerHTML = `<span></span>已自动保存 ${new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`;
      }
    } catch {
      /* 本地存储不可用时只丢失草稿。 */
    }
  }

  function scheduleSave() {
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(saveNow, 400);
  }

  function createPiNo() {
    const d = new Date();
    const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    let seq = 1;
    try {
      const key = window.YanJieMode.key(`pi:seq:${stamp}`);
      seq = Number(window.localStorage.getItem(key) || '0') + 1;
      window.localStorage.setItem(key, String(seq));
    } catch {
      seq = Math.floor(Math.random() * 900) + 100;
    }
    if (window.YanJieDocNo && window.YanJieDocNo.build) return window.YanJieDocNo.build('PI');
    const dash = '-';
    return ['WANCHI', 'PI', stamp, String(seq).padStart(3, '0')].join(dash);
  }

  /* 单号按「设置 → 单据编号」的规则排。
   * 老草稿里存的是按旧规则生成的号（docNoSig 为空），规则一改就重排；
   * 用户手动改过号（docNoManual）则一律不动。 */
  function ensurePiNo(force) {
    const D = window.YanJieDocNo;
    if (!D) {
      if (!piState.piNo) piState.piNo = createPiNo();
      return piState.piNo;
    }
    if (piState.docNoManual && piState.piNo) return piState.piNo;
    /* #160（R-1b 选 C）：导出成功过一次就冻结 —— 号已开到客户手里，改日期、改规则
     * 都不许再动它。手改号仍优先（上一行）。老草稿无 docNoIssued → 空串 → 未导出。 */
    const issued = String(piState.docNoIssued || '').trim();
    if (issued) {
      if (piState.piNo !== issued) piState.piNo = issued;
      return piState.piNo;
    }
    const sig = D.signature();
    // 升级上来的老草稿只有号、没有指纹：先把当前规则认下来，打开时不能悄悄改名
    if (!force && piState.piNo && !piState.docNoSig) {
      piState.docNoSig = sig;
      return piState.piNo;
    }
    if (!force && piState.piNo && piState.docNoSig === sig) return piState.piNo;
    if (!piState.docNoSerial) {
      const day = D.dateKey(piState.date);
      piState.docNoSerial = D.nextSerial('PI', day);
    }
    piState.piNo = D.build('PI', piState.date, piState.docNoSerial);
    piState.docNoSig = sig;
    return piState.piNo;
  }

  /* #146 纸面用的显示号。
   * 只读 piState，不改它；且**只在本单据的 state 上派生**（#101 先例：三张单不共享 state）。
   * 注意不要写成 piState.piNo = displayNo(...)：基号一旦带后缀存回去，
   * ensurePiNo() 命中 docNoManual 分支就永远原样返回，而规则变更分支又会被 build() 覆盖，
   * 同一个字段两种行为会打架（CALIBER §1.5 第三条）。 */
  function paperPiNo() {
    const base = piState.piNo || '';
    if (exportRevNo != null) return `${base}-R${exportRevNo}`;
    const R = window.YanJieRevision;
    if (!R) return base;
    return R.displayNo(base, piState);
  }

  /* #149 纸面修订行要印的两项（口径 §2.1：只印修订号与修订日期）。
   * 未开启修订 → 返回 null，调用方整行不渲染（口径 §2.4 零痕迹）：
   * 不输出空 tr、不印「—」、不印「未修订」。 */
  function paperRevision() {
    const state = piState;
    if (!state || state.revisionEnabled !== true) return null;
    const R = window.YanJieRevision;
    const no = exportRevNo != null ? exportRevNo : R ? R.activeNo(state) : 0;
    if (!(no > 0)) return null;
    const stored = String(state.revisionDate || '').trim();
    const iso = R && typeof R.localDateISO === 'function' ? R.localDateISO() : '';
    const date = exportRevDate || stored || iso;
    return { no: Math.floor(no), date };
  }

  /* ---------------- 计算 ---------------- */

  function computePi() {
    const items = piState.items.map((item) => {
      const qty = Math.max(0, numberOr(item.qty, 0));
      const unitPrice = Math.max(0, numberOr(item.unitPrice, 0));
      return { ...item, qty, unitPrice, amount: round2(qty * unitPrice) };
    });
    const subtotal = round2(items.reduce((sum, item) => sum + item.amount, 0));
    const includes = termIncludes(piState.tradeTerm);
    const freight = includes.freight ? round2(Math.max(0, numberOr(piState.freight, 0))) : 0;
    /* 保险基数：v2 起把运费并入（PI 的 subtotal 不含运费、运费单列）。
       只按货值投保的后果不是「少收一点保费」，而是出险时按比例赔付赔不满：
       货值 2,000 + 运费 2,500，旧算法按 2,200 投保，应为 4,950，保额少 55%。
       用近似式 (C+F)×110%×0.1%；精确解 (C+F)×u×r÷(1−u×r) 只差约 0.11%，
       不做第二套公式，避免两处口径分叉。
       注意：报价单的 subtotal 已含运费（摊进单价），那边不要再加，否则算两遍。 */
    const insuranceBase =
      Number(piState.insuranceBaseVersion) >= 2 ? round2(subtotal + freight) : subtotal;
    const insuranceAuto = () => round2((insuranceBase * 1.1) / 1000);
    const insurance =
      includes.insurance && piState.insuranceMode === 'auto'
        ? insuranceAuto()
        : includes.insurance
          ? round2(Math.max(0, numberOr(piState.insurance, 0)))
          : 0;
    const total = round2(subtotal + freight + insurance);
    const depositPct = Math.min(100, Math.max(0, numberOr(piState.depositPct, 0)));
    const deposit = round2((total * depositPct) / 100);
    const balance = round2(total - deposit);
    return {
      items,
      subtotal,
      freight,
      insurance,
      includes,
      insuranceMode: piState.insuranceMode === 'manual' ? 'manual' : 'auto',
      total,
      depositPct,
      depositRefundable: piState.depositRefundable === true,
      deposit,
      balance,
      validityUntil: addDays(piState.date, piState.validityDays),
      inWords: amountInWords(total, piState.currency),
      tradeTerm: String(piState.tradeTerm || 'FOB').toUpperCase(),
    };
  }

  /* ---------------- 渲染：表单 ---------------- */

  function getElements() {
    const $ = (id) => document.getElementById(id);
    return {
      saveState: $('piSaveState'),
      metricTotal: $('piMetricTotal'),
      metricCount: $('piMetricCount'),
      metricDeposit: $('piMetricDeposit'),
      metricDepositPct: $('piMetricDepositPct'),
      metricBalance: $('piMetricBalance'),
      metricBalanceNote: $('piMetricBalanceNote'),
      buyer: $('piBuyer'),
      buyerAddress: $('piBuyerAddress'),
      buyerContact: $('piBuyerContact'),
      buyerPhone: $('piBuyerPhone'),
      buyerEmail: $('piBuyerEmail'),
      piNo: $('piNo'),
      date: $('piDate'),
      validity: $('piValidity'),
      currency: $('piCurrency'),
      tradeTerm: $('piTradeTerm'),
      termHint: $('piTermHint'),
      portLoading: $('piPortLoading'),
      portDestination: $('piPortDestination'),
      countryOrigin: $('piCountryOrigin'),
      countryDestination: $('piCountryDestination'),
      freight: $('piFreight'),
      insurance: $('piInsurance'),
      insuranceMode: $('piInsuranceMode'),
      insuranceHint: $('piInsuranceHint'),
      showFlags: Array.from(document.querySelectorAll('[data-pi-show]')),
      items: $('piItems'),
      addItem: $('piAddItem'),
      packages: $('piPackages'),
      grossWeight: $('piGrossWeight'),
      volume: $('piVolume'),
      shipmentMode: $('piShipmentMode'),
      marks: $('piMarks'),
      partial: $('piPartial'),
      transship: $('piTransship'),
      depositPct: $('piDepositPct'),
      payment: $('piPayment'),
      delivery: $('piDelivery'),
      bankCharge: $('piBankCharge'),
      documents: $('piDocuments'),
      warranty: $('piWarranty'),
      remarks: $('piRemarks'),
      bankSummary: $('piBankSummary'),
      exportScope: $('piExportScope'),
      exportPdf: $('piExportPdf'),
      copySummary: $('piCopySummary'),
      saveLibrary: $('piSaveLibrary'),
      clearDraft: $('piClearDraft'),
      libraryCount: $('piLibraryCount'),
      libraryModal: $('piLibraryModal'),
      libraryList: $('piLibraryList'),
      libraryClose: $('piLibraryClose'),
      openLibrary: $('piOpenLibrary'),
      paper: $('piPaper'),
      previewLabel: $('piPreviewLabel'),
      i18nHint: $('piI18nHint'),
      langButtons: Array.from(document.querySelectorAll('[data-pi-lang]')),
      tabs: Array.from(document.querySelectorAll('[data-quote-tab]')),
      panes: Array.from(document.querySelectorAll('[data-quote-pane]')),
    };
  }

  function fillForm() {
    const els = elementCache;
    if (!els) return;
    els.buyer.value = piState.buyer;
    els.buyerAddress.value = piState.buyerAddress;
    els.buyerContact.value = piState.buyerContact;
    els.buyerPhone.value = piState.buyerPhone;
    els.buyerEmail.value = piState.buyerEmail;
    els.piNo.value = ensurePiNo();
    els.date.value = piState.date;
    els.validity.value = piState.validityDays;
    els.currency.value = piState.currency;
    els.tradeTerm.value = piState.tradeTerm;
    els.portLoading.value = piState.portLoading;
    els.portDestination.value = piState.portDestination;
    if (els.countryOrigin) els.countryOrigin.value = piState.countryOrigin;
    if (els.countryDestination) els.countryDestination.value = piState.countryDestination;
    if (els.freight) els.freight.value = piState.freight || '';
    if (els.insurance) {
      const preview = computePi();
      els.insurance.value = piState.insuranceMode === 'manual' ? piState.insurance || '' : preview.insurance || '';
    }
    for (const input of els.showFlags || []) {
      input.checked = piState[input.dataset.piShow] !== false;
    }
    els.packages.value = piState.packages;
    els.grossWeight.value = piState.grossWeight;
    els.volume.value = piState.volume;
    els.shipmentMode.value = piState.shipmentMode;
    els.marks.value = piState.marks;
    els.partial.checked = Boolean(piState.partialAllowed);
    els.transship.checked = Boolean(piState.transshipment);
    els.depositPct.value = piState.depositPct;
    els.payment.value = piState.payment;
    els.delivery.value = piState.delivery;
    els.bankCharge.value = piState.bankCharge;
    els.documents.value = piState.documents;
    els.warranty.value = piState.warranty;
    els.remarks.value = piState.remarks;
  }

  // 与报价单完全同构：顶行 = 名称 + 数量 + 单位 + 删除，中间是规格，底行 = HS + 单价 + 金额。
  function itemMarkup(item) {
    return `
      <div class="quote-item" data-item-id="${item.id}">
        <div class="quote-item-top">
          <input class="quote-item-name" data-item-field="description" value="${escapeHtml(item.description)}" placeholder="产品名称 / 型号，例如 热轧钢板 Q235B、活动厢房 6×3m" autocomplete="off" />
          <label class="quote-mini-field">
            <span>数量</span>
            <input data-item-field="qty" type="number" min="0" step="1" inputmode="numeric" value="${escapeHtml(item.qty)}" />
          </label>
          <label class="quote-mini-field quote-unit-field">
            <span>单位</span>
            <input data-item-field="unit" value="${escapeHtml(item.unit)}" />
          </label>
          <button class="quote-remove-item" type="button" data-item-remove title="删除此产品" aria-label="删除此产品">
            <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" /></svg>
          </button>
        </div>
        <textarea class="quote-item-spec" data-item-field="spec" rows="2" placeholder="规格 / 材质 / 尺寸：如 Q235B、6000×1500×3mm；厢房 6×3m 彩钢板含门窗……">${escapeHtml(item.spec)}</textarea>
        <div class="quote-item-bottom">
          <div class="quote-hs-wrap">
            <label class="quote-mini-field quote-hs-field">
              <span>HS 编码<button class="hs-lookup-btn" type="button" data-hs-lookup title="按商品名反查 HS 编码" aria-label="按商品名反查 HS 编码">查码</button></span>
              <input data-item-field="hsCode" value="${escapeHtml(item.hsCode)}" placeholder="如 7208.51 / 9406.00，可留空" autocomplete="off" />
            </label>
            <div data-hs-slot>${hsPanelMarkup(item)}</div>
          </div>
          <label class="quote-field quote-item-price">
            <span>单价 <small>${escapeHtml(piState.currency)}</small></span>
            <input data-item-field="unitPrice" type="number" min="0" step="10" inputmode="decimal" value="${escapeHtml(item.unitPrice)}" />
          </label>
          <span class="quote-item-line">
            <span>金额</span>
            <strong data-item-amount>${formatMoneyCode(item.qty * item.unitPrice, piState.currency)}</strong>
          </span>
        </div>
      </div>
    `;
  }

  function renderItems() {
    if (!elementCache) return;
    elementCache.items.innerHTML = piState.items.map(itemMarkup).join('');
  }

  /* ---------------- HS 编码反查（任务 #55，数据层走 window.Extern.hs.lookup） ----------------
     三条硬规则，改之前先想清楚为什么：

     1) 不自动选第一条。搜 excavator 会同时出「挖掘机整机」和「挖掘机配件」两个码，
        自动选一个等于替客户决定了品名。纸面发出去就收不回来，所以只出候选、必须人点。
     2) 人工已填的码永不自动覆盖。字段非空时不直接写，只弹「是否替换」让人确认。
        HS 是报关要素，人工填的通常比反查结果更权威（比如客户指定了某个税号）。
     3) 取数失败静默降级。灰色提示，不拦导出、不动字段、不弹红——HS 本来就不是必显项，
        反查失败不该演变成「这张单开不出来」。

     请求本身由 #54 的 Extern 层负责，这里只消费契约，不写 fetch。 */

  const hsPanels = new Map(); // itemId -> { open, query, loading, result, pending }

  /* Extern.hs.lookup 的返回形状由 #54 定义（data / control / inspection），
     本文件自己的视图模型用 candidates / reg / ciq。中间必须有一层归一化：
     形状一变就直接读字段，界面会对任何查询都显示「无匹配」——静默空屏比报错更难查。 */
  const HS_REASON_TEXT = {
    EMPTY_NAME: '请先填写商品名称',
    NAME_TOO_LONG: '品名太长，请缩短后再查',
    NO_DATA: '取不到数据',
    OFFLINE_MODE: '已切到离线模式',
    NO_FETCH: '反查通道未就绪',
    BAD_URL: '查询地址异常',
    TOO_LARGE: '返回内容过大',
    TIMEOUT: '取数超时',
    BAD_JSON: '返回内容无法解析',
    bridge_missing: '反查不可用',
  };

  function hsReasonText(reason) {
    const key = String(reason || '');
    if (HS_REASON_TEXT[key]) return HS_REASON_TEXT[key];
    const http = key.match(/^HTTP_(\d+)$/i);
    if (http) return `取数失败（HTTP ${http[1]}）`;
    return key || '未知原因';
  }

  function normalizeHsResult(raw) {
    if (!raw || typeof raw !== 'object') {
      return { ok: false, count: 0, candidates: [], reasonText: '反查不可用' };
    }
    const list = Array.isArray(raw.candidates) ? raw.candidates : Array.isArray(raw.data) ? raw.data : [];
    const candidates = list
      .map((row) => ({
        code: String((row && row.code) || ''),
        name: (row && row.name) || '',
        samples: Array.isArray(row && row.samples) ? row.samples : [],
        unit: (row && row.unit) || '',
        rebate: (row && row.rebate) || '',
        reg: (row && (row.reg || row.control)) || '',
        ciq: (row && (row.ciq || row.inspection)) || '',
        expired: Boolean(row && row.expired),
        hits: Number(row && row.hits) || 0,
      }))
      .filter((row) => row.code);
    // 排序是显示策略，不是数据口径：过期码排到最后，同组内保持源站原序。
    // provider 返回顺序一律不动（将来换付费归类 API 也不会被打乱）。
    // 理由：候选面板是给人点的，首项是过期码只会抬高误点概率。
    // Array.prototype.sort 在现代 V8 是稳定排序，所以等值项的相对次序不会变。
    candidates.sort((a, b) => (a.expired === b.expired ? 0 : a.expired ? 1 : -1));
    return {
      ok: raw.ok !== false,
      cached: Boolean(raw.cached),
      stale: Boolean(raw.stale),
      count: candidates.length,
      candidates,
      reasonText: raw.ok === false ? hsReasonText(raw.reason || raw.message) : '',
    };
  }

  function hsState(itemId) {
    let state = hsPanels.get(itemId);
    if (!state) {
      state = { open: false, query: '', loading: false, result: null, pending: '' };
      hsPanels.set(itemId, state);
    }
    return state;
  }

  function hsRowEl(itemId) {
    const host = elementCache?.items;
    if (!host) return null;
    for (const row of host.querySelectorAll('.quote-item')) {
      if (row.dataset.itemId === String(itemId)) return row;
    }
    return null;
  }

  function hsRowMarkup(candidate, state) {
    const meta = [
      candidate.unit ? `单位 ${candidate.unit}` : '',
      candidate.rebate ? `退税 ${candidate.rebate}` : '',
      candidate.reg ? `监管 ${candidate.reg}` : '',
      candidate.ciq ? `检疫 ${candidate.ciq}` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    const extra = (candidate.samples || []).slice(1, 3).join(' / ');
    return `
      <button type="button" class="hs-row${candidate.expired ? ' is-expired' : ''}${
        state.pending === candidate.code ? ' is-pending' : ''
      }" data-hs-pick="${escapeHtml(candidate.code)}">
        <span class="hs-row-top">
          <b class="hs-row-code">${escapeHtml(candidate.code)}</b>
          ${candidate.expired ? '<i class="hs-row-badge">过期</i>' : ''}
          ${candidate.hits > 0 ? `<i class="hs-row-hits">${candidate.hits} 条匹配</i>` : ''}
        </span>
        <span class="hs-row-name">${escapeHtml(candidate.name || '（无品名）')}</span>
        ${extra ? `<span class="hs-row-sub">${escapeHtml(extra)}</span>` : ''}
        ${meta ? `<span class="hs-row-meta">${escapeHtml(meta)}</span>` : ''}
      </button>
    `;
  }

  function hsPanelBodyMarkup(item, state) {
    if (state.loading) return '<p class="hs-hint">查询中…</p>';
    const result = state.result;
    if (!result) {
      return '<p class="hs-hint hs-hint-soft">输入商品名后点「查询」。查不到也不影响开单，HS 可以留空或手填。</p>';
    }
    if (!result.ok) {
      // 静默降级：只说事实，不提「错误」，不给红色，不要求用户处理
      return `<p class="hs-hint hs-hint-soft">取不到数据（${escapeHtml(result.reasonText || '未知原因')}）· 可直接手填</p>`;
    }
    if (!result.count) {
      return '<p class="hs-hint hs-hint-soft">无匹配结果 · 可直接手填</p>';
    }

    const current = String(item.hsCode || '').trim();
    const confirm =
      state.pending && current
        ? `<div class="hs-confirm">
             <p>当前已填 <b>${escapeHtml(current)}</b>，替换为 <b>${escapeHtml(state.pending)}</b>？</p>
             <div class="hs-confirm-actions">
               <button type="button" class="hs-btn hs-btn-primary" data-hs-replace>替换</button>
               <button type="button" class="hs-btn" data-hs-keep>保留原值</button>
             </div>
           </div>`
        : '';

    return `
      ${confirm}
      <div class="hs-rows">${result.candidates.map((candidate) => hsRowMarkup(candidate, state)).join('')}</div>
      <p class="hs-foot">来源 hsbianma.com · 仅作参考，报关前请与报关行核对税号</p>
    `;
  }

  function hsPanelMarkup(item) {
    const state = hsState(item.id);
    if (!state.open) return '';
    return `
      <div class="hs-panel" data-hs-panel>
        <div class="hs-panel-head">
          <input class="hs-query" data-hs-query value="${escapeHtml(state.query)}" placeholder="商品名，如 excavator / 挖掘机 / dump truck" autocomplete="off" spellcheck="false" />
          <button type="button" class="hs-btn hs-btn-go" data-hs-search>查询</button>
          <button type="button" class="hs-btn hs-btn-x" data-hs-close aria-label="关闭">×</button>
        </div>
        <div class="hs-panel-body">${hsPanelBodyMarkup(item, state)}</div>
      </div>
    `;
  }

  function renderHsPanel(itemId) {
    const row = hsRowEl(itemId);
    if (!row) return;
    const slot = row.querySelector('[data-hs-slot]');
    const item = piState.items.find((entry) => entry.id === String(itemId));
    if (!slot || !item) return;
    slot.innerHTML = hsPanelMarkup(item);
  }

  function closeHsPanel(itemId) {
    const state = hsPanels.get(itemId);
    if (!state) return;
    state.open = false;
    state.pending = '';
    renderHsPanel(itemId);
  }

  async function runHsLookup(itemId) {
    const state = hsState(itemId);
    const row = hsRowEl(itemId);
    const input = row ? row.querySelector('[data-hs-query]') : null;
    const query = String(input ? input.value : state.query || '')
      .trim()
      .slice(0, 60);
    state.query = query;

    if (!query) {
      state.loading = false;
      state.result = { ok: false, reason: 'empty_query', message: '请先填写商品名称' };
      renderHsPanel(itemId);
      return;
    }

    state.loading = true;
    state.result = null;
    state.pending = '';
    renderHsPanel(itemId);

    let raw;
    try {
      // 唯一的数据入口：#54 的 window.Extern.hs.lookup。渲染层不发请求。
      const api = window.Extern && window.Extern.hs;
      raw =
        api && typeof api.lookup === 'function'
          ? await api.lookup(query)
          : { ok: false, reason: 'bridge_missing' };
    } catch (error) {
      raw = { ok: false, reason: 'internal', message: (error && error.message) || '取数失败' };
    }

    const latest = hsPanels.get(itemId);
    if (!latest || !latest.open) return; // 查询期间面板被关掉了
    latest.loading = false;
    latest.result = normalizeHsResult(raw);
    renderHsPanel(itemId);
  }

  function hsApply(itemId, code) {
    const item = piState.items.find((entry) => entry.id === String(itemId));
    if (!item) return;
    item.hsCode = code;
    const row = hsRowEl(itemId);
    const input = row ? row.querySelector('input[data-item-field="hsCode"]') : null;
    if (input) input.value = code;
    const state = hsState(itemId);
    state.open = false;
    state.pending = '';
    state.result = null;
    renderHsPanel(itemId);
    renderComputed();
    scheduleSave();
  }

  function openHsPanel(itemId) {
    const item = piState.items.find((entry) => entry.id === String(itemId));
    if (!item) return;
    const state = hsState(itemId);
    const wasOpen = state.open;
    state.open = true;
    if (!state.query) state.query = String(item.description || '').trim();
    renderHsPanel(itemId);

    const row = hsRowEl(itemId);
    const input = row ? row.querySelector('[data-hs-query]') : null;
    if (input) {
      input.focus();
      input.select();
    }
    // 首次打开且品名已填：直接查一次，省一次点击（仍然只出候选，不替人做决定）
    if (!wasOpen && state.query && !state.result && !state.loading) runHsLookup(itemId);
  }

  /** 点某个候选：空着就直接填；已有值只挂「是否替换」，绝不自动覆盖 */
  function pickHsCandidate(itemId, code) {
    if (!code) return;
    const item = piState.items.find((entry) => entry.id === String(itemId));
    if (!item) return;
    const current = String(item.hsCode || '').trim();
    const same = current && current.replace(/[\s.]/g, '') === code.replace(/[\s.]/g, '');
    if (!current || same) {
      hsApply(itemId, code);
      return;
    }
    hsState(itemId).pending = code;
    renderHsPanel(itemId);
  }

  function itemIdFromEvent(event) {
    const row = event.target.closest ? event.target.closest('.quote-item') : null;
    return row ? row.dataset.itemId : '';
  }

  function bindHsLookup() {
    if (!elementCache?.items) return;

    elementCache.items.addEventListener('click', (event) => {
      const target = event.target;
      if (!target || !target.closest) return;

      if (target.closest('[data-hs-lookup]')) {
        event.preventDefault();
        event.stopPropagation();
        openHsPanel(itemIdFromEvent(event));
        return;
      }
      if (target.closest('[data-hs-close]')) {
        event.preventDefault();
        closeHsPanel(itemIdFromEvent(event));
        return;
      }
      if (target.closest('[data-hs-search]')) {
        event.preventDefault();
        runHsLookup(itemIdFromEvent(event));
        return;
      }
      const pick = target.closest('[data-hs-pick]');
      if (pick) {
        event.preventDefault();
        pickHsCandidate(itemIdFromEvent(event), pick.dataset.hsPick);
        return;
      }
      if (target.closest('[data-hs-replace]')) {
        event.preventDefault();
        const itemId = itemIdFromEvent(event);
        const pending = hsState(itemId).pending;
        if (pending) hsApply(itemId, pending);
        return;
      }
      if (target.closest('[data-hs-keep]')) {
        event.preventDefault();
        const itemId = itemIdFromEvent(event);
        const state = hsState(itemId);
        state.pending = '';
        renderHsPanel(itemId);
        return;
      }

      // 点面板外面收起，但点面板内部不收起
      const panel = target.closest('[data-hs-panel]');
      if (!panel) {
        const row = target.closest('.quote-item');
        if (!row) return;
        for (const [itemId, state] of hsPanels) {
          if (!state.open) continue;
          if (row.dataset.itemId === itemId) continue;
          state.open = false;
          state.pending = '';
          renderHsPanel(itemId);
        }
      }
    });

    elementCache.items.addEventListener('keydown', (event) => {
      const target = event.target;
      if (!target || !target.closest) return;
      if (!target.closest('[data-hs-query]')) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        runHsLookup(itemIdFromEvent(event));
      } else if (event.key === 'Escape') {
        event.preventDefault();
        closeHsPanel(itemIdFromEvent(event));
      }
    });
  }

  function updateBankSummary() {
    if (!elementCache?.bankSummary) return;
    const seller = readSellerProfile();
    const bank = seller.bank || {};
    if (!bank.accountNo && !bank.beneficiary) {
      elementCache.bankSummary.textContent =
        '尚未填写收款银行信息 —— 到「设置 → 报价方信息」补受益人、开户行、账号与 SWIFT，PI 会自动带出。';
      elementCache.bankSummary.classList.add('is-missing');
      return;
    }
    elementCache.bankSummary.classList.remove('is-missing');
    elementCache.bankSummary.textContent = [
      bank.beneficiary || seller.companyEn || seller.company,
      bank.bankName,
      bank.accountNo ? `A/C ${bank.accountNo}` : '',
      bank.swift ? `SWIFT ${bank.swift}` : '',
    ]
      .filter(Boolean)
      .join(' · ');
  }

  /* ---------------- 渲染：单据 ---------------- */

  function sellerDisplay(language) {
    const seller = readSellerProfile();
    const lang = piLang(language);
    // 英西法俄阿都优先用英文公司名/地址（拉丁字母可读），中文档用中文档案
    const latin = lang !== 'zh';
    const company = latin
      ? (seller.companyEn || tr(seller.company, 'en'))
      : seller.company;
    const address = latin
      ? (seller.addressEn || tr(seller.address, 'en'))
      : seller.address;
    return {
      /* #203（D-3）：卖方未配置时**留白**，不印「你的公司名称」这类占位。
       * 停印在这里做而不是把词表值置空——置空会触发 I18N_INCOMPLETE 拦掉导出。 */
      company: company || '',
      address: address || '',
      contact: seller.contact || '',
      phone: seller.phone || '',
      email: seller.email || '',
      website: seller.website || '',
      bank: seller.bank || {},
    };
  }

  function unitDisplay(unit, language, qty) {
    if (language !== 'en') return unit;
    const raw = String(unit || '').trim();
    const en = UNIT_EN[raw] || tr(raw, 'en') || 'unit';
    if (numberOr(qty, 0) <= 1) return en;
    // 别直接加 s：UNIT → units，KGS / CBM / M / PCS 这些本来就不变
    const plural = {
      unit: 'units',
      set: 'sets',
      pc: 'pcs',
      pcs: 'pcs',
      pair: 'pairs',
      carton: 'cartons',
      pallet: 'pallets',
      case: 'cases',
      bag: 'bags',
      drum: 'drums',
      ton: 'tons',
      lot: 'lots',
      roll: 'rolls',
      sheet: 'sheets',
      piece: 'pieces',
      kgs: 'kgs',
      cbm: 'cbm',
      sqm: 'sqm',
      m: 'm',
    };
    const key = en.toLowerCase();
    return plural[key] || en;
  }

  function buildPaperHtml(language) {
    const L = labelsFor(language);
    const model = computePi();
    const seller = sellerDisplay(language);
    const bank = seller.bank || {};
    const currency = piState.currency;
    /* #192（D-2）：买方名与买方地址在纸面**逐字照印**，不过 tr()。
     * 与 quote.js 的 buyerText 同一口径：标识类字段只 trim，不查词表、不查机译缓存。 */
    const buyerName = buyerText(piState.buyer) || L.buyerNameFallback;
    const buyerLine = [buyerText(piState.buyerAddress), piState.buyerPhone, piState.buyerEmail]
      .filter(Boolean)
      .join('  ·  ');
    const docs = String(piState.documents || '')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    const shipping = [
      piState.shipmentMode === 'Sea' ? L.bySea : piState.shipmentMode,
      piState.partialAllowed ? L.partialAllowed : L.partialNotAllowed,
      piState.transshipment ? L.transshipmentAllowed : L.transshipmentNotAllowed,
    ].join(' · ');

    const rows = model.items
      .map(
        (item, index) => `
        <tr>
          <td class="paper-index">${String(index + 1).padStart(2, '0')}</td>
          <td class="paper-product">
            <strong>${escapeHtml(tr(item.description, language) || L.itemTbd)}</strong>
            ${item.spec ? `<span>${escapeHtml(tr(item.spec, language))}</span>` : ''}
            ${item.hsCode ? `<span>HS ${escapeHtml(item.hsCode)}</span>` : ''}
          </td>
          <td class="paper-qty">${formatNumber(item.qty, 0)} ${escapeHtml(unitDisplay(item.unit, language, item.qty))}</td>
          <td class="paper-money">${formatMoney(item.unitPrice, currency)}</td>
          <td class="paper-money">${formatMoney(item.amount, currency)}</td>
        </tr>`
      )
      .join('');

    const bankRows = [
      [L.beneficiary, bank.beneficiary || seller.company],
      [L.bankName, bank.bankName],
      [L.accountNo, bank.accountNo],
      [L.swift, bank.swift],
      [L.bankAddress, bank.bankAddress],
    ]
      .filter(([, value]) => Boolean(value))
      .map(([label, value]) => `<p><b>${escapeHtml(label)}:</b> ${escapeHtml(value)}</p>`)
      .join('');

    const packing = [
      piState.packages ? `${L.packages}: ${formatNumber(piState.packages, 0)}` : '',
      piState.grossWeight ? `${L.grossWeight}: ${formatNumber(piState.grossWeight, 0)} KGS` : '',
      piState.volume ? `${L.volume}: ${formatNumber(piState.volume, 2)} CBM` : '',
    ]
      .filter(Boolean)
      .join('  ·  ');

    const notes = [
      piState.showMarks !== false && piState.marks
        ? `<p class="paper-row-marks"><b>${escapeHtml(L.marks)}</b>${escapeHtml(tr(piState.marks, language))}</p>`
        : '',
      piState.showDocs && docs.length ? `<p><b>${escapeHtml(L.documents)}</b>${escapeHtml(docs.join(' / '))}</p>` : '',
      piState.showPayment && piState.bankCharge
        ? `<p><b>${escapeHtml(L.bankCharge)}</b>${escapeHtml(tr(piState.bankCharge, language))}</p>`
        : '',
      piState.showWarranty && piState.warranty
        ? `<p><b>${escapeHtml(L.warranty)}</b>${escapeHtml(tr(piState.warranty, language))}</p>`
        : '',
    ]
      .filter(Boolean)
      .join('');

    const geo = window.YanJieGeo;
    // 不再兜底成 China：没有值就是没有值，宁可这行不出现
    const originText = String(piState.countryOrigin || '').trim();
    // 声明句里只放纯国名：口径要求不带 ISO 代码、不带括号，
    // 否则会印出「原产于日本（JP）」这种半模板味的句子。抬头行仍显示下拉原值。
    const originNameOnly = originText.replace(/\s*[（(][A-Za-z]{2,3}[）)]\s*$/, '').trim();
    const destHit = geo && piState.countryDestination ? geo.findCountry(piState.countryDestination) : null;
    const destText =
      (destHit && geo.countryLabel(destHit, language === 'zh' ? 'zh' : 'en')) ||
      piState.countryDestination ||
      '';

    /* #146 纸面单号与导出文件名同源：都走 YanJieRevision.displayNo()。
     * 未开启修订时它原样返回基号，纸面逐字不变。 */
    const piNoHtml = escapeHtml(paperPiNo());

    const sellerBlock =
      `<b>${escapeHtml(seller.company)}</b>` +
      (seller.address ? `<br>${escapeHtml(seller.address)}` : '') +
      (seller.phone ? `<br>TEL: ${escapeHtml(seller.phone)}` : '') +
      (seller.email ? ` · E-mail: ${escapeHtml(seller.email)}` : '');

    const buyerBlock =
      `<b>${escapeHtml(buyerName)}</b>` + (buyerLine ? `<br>${escapeHtml(buyerLine)}` : '');

    const shipmentPacking = [
      piState.showPacking ? shipping : '',
      piState.showPacking ? packing : '',
      // 唛头在下方备注区单独一行，这里不再重复
    ]
      .filter(Boolean)
      .join('  ·  ');

    /* 定金模式：false = 定金（担保性质，买方违约不退、卖方违约双倍返还）；
     * true = 订金（预付款性质，按约返还）。整套换词，两种性质不许出现在同一张单上。 */
    const depositMode = piState.depositRefundable === true;
    const depositLabel = depositMode ? L.bookingRow : L.depositRow;
    const paymentText = depositMode
      // 用户手填的付款说明里若写着「定金」，可退模式下要跟着换，否则同单两种性质
      ? String(tr(piState.payment, language) || '').replace(/定金/g, L.booking).replace(/\bdeposits?\b/gi, L.bookingRow)
      : tr(piState.payment, language);
    /* 交期文案默认是「收到定金后 30 天内」，可退模式下要跟着换，
     * 否则同一张单付款块写「订金」、交期写「定金」，正是要治的混用。 */
    const deliveryText = depositMode
      ? String(tr(piState.delivery, language) || '').replace(/定金/g, L.booking).replace(/\bdeposits?\b/gi, L.bookingRow)
      : tr(piState.delivery, language);
    /* 订金模式的返还期限必须落到纸面上：导出闸只保证「填了」，条款得让客户真看到。
     * days <= 0 时整句渲染成不含期限的版本，纸面绝不出现 {days} 或「0 个工作日」。 */
    const depositDays = Math.max(0, numberOr(piState.depositReturnDays, 0));
    const bookingClause = depositMode
      ? depositDays > 0
        ? String(L.bookingNote || '').replace(/\{days\}/g, String(depositDays))
        : String(L.bookingNoteNoDays || '')
      : '';

    const paymentBlock = [
      escapeHtml(paymentText),
      depositRowFlags(model.depositPct).showDeposit
        ? escapeHtml(`${depositLabel}: ${L.depositLine(model.depositPct, formatMoney(model.deposit, currency))}`)
        : '',
      bookingClause && depositRowFlags(model.depositPct).showDeposit
        ? `<i class="paper-sub">${escapeHtml(bookingClause)}</i>`
        : '',
      depositRowFlags(model.depositPct).showBalance
        ? escapeHtml(`${L.balanceRow}: ${L.balanceLine(round2(100 - model.depositPct), formatMoney(model.balance, currency))}`)
        : '',
    ]
      .filter(Boolean)
      .join('<br>');

    /* 抬头的买方区按客户给的标准 PI 模板排：
     * 左边一列「Invoice to」，中间 Contact / Number / Email / Place of Shipment / Destination，
     * 右边 PI NO. / DATE / VALIDITY / TERMS / COUNTRY OF ORIGIN / COUNTRY OF DESTINATION。
     * 之前用的是「标签在上、值在下」的自由网格，标签会被挤成两行，看着不规范。
     * 原产国与目的国原先挤在右列同一格里用「→」串（审单读不出目的国）。
     * 现改为：右列只放原产国，目的国在左列 Destination 下方单独一行带标签，各自可读。 */
    /* #193（Racyn D-3「停印，留白」）：空值不再印「未填写 / Not specified」。
     * 标签是标签、空值是空值 —— 只把占位文案去掉，标签和冒号一个不动，
     * 也不删整行（删行会把 rowspan=6 的抬头条错位）。 */
    const idCell = (label, value, tag = 'b') =>
      `<${tag}>${escapeHtml(label)}:</${tag}> ${value ? escapeHtml(value) : ''}`;

    const buyerIdentity = `
      <table class="paper-idbox">
        <colgroup><col class="paper-idbox-tag-col" /><col /><col class="paper-idbox-side" /></colgroup>
        <tbody>
          <tr>
            <td class="paper-idbox-tag" rowspan="6">${escapeHtml(L.invoiceTo)}</td>
            <td class="paper-idbox-name" colspan="2">${escapeHtml(buyerName)}${piState.buyerAddress ? `<span>${escapeHtml(piState.buyerAddress)}</span>` : ''}</td>
          </tr>
          <tr>
            <td class="paper-idbox-line">${idCell(L.contactLabel, piState.buyerContact)}</td>
            <td class="paper-idbox-key"><span>${escapeHtml(L.piNoLabel)}</span><strong>${piNoHtml}</strong></td>
          </tr>
          <tr>
            <td class="paper-idbox-line">${idCell(L.numberLabel, piState.buyerPhone)}</td>
            <td class="paper-idbox-key"><span>${escapeHtml(L.piDateLabel)}</span><strong>${escapeHtml(piState.date)}</strong></td>
          </tr>
          <tr>
            <td class="paper-idbox-line">${idCell(L.emailLabel, piState.buyerEmail)}</td>
            <td class="paper-idbox-key"><span>${escapeHtml(L.validityLabel)}</span><strong>${escapeHtml(model.validityUntil)}</strong></td>
          </tr>
          <tr>
            <td class="paper-idbox-line">${idCell(L.placeOfShipmentLabel, placeText(piState.portLoading, language))}</td>
            <td class="paper-idbox-key"><span>${escapeHtml(L.termsOfDeliveryLabel)}</span><strong>${escapeHtml(model.tradeTerm)}${model.includes && model.includes.freight && piState.portDestination ? ' ' + escapeHtml(destPortText(language)) : ''}</strong></td>
          </tr>
           ${originText
             ? `<tr>
             <td class="paper-idbox-line">${idCell(L.destinationLabel, destPortText(language))}<br>${idCell(L.countryDestLabel, destText)}</td>
             <td class="paper-idbox-key"><span>${escapeHtml(L.countryOriginLabel)}</span><strong>${escapeHtml(originText)}</strong></td>
           </tr>`
             : `<tr>
             <td class="paper-idbox-line" colspan="2">${idCell(L.destinationLabel, destPortText(language))}<br>${idCell(L.countryDestLabel, destText)}</td>
           </tr>`}
         </tbody>
      </table>`;

    const sections =
      window.YanJieSections && window.YanJieSections.grid
        ? window.YanJieSections.grid([
            {
              left: { label: L.shipmentPackingLabel, html: escapeHtml(shipmentPacking) },
              right: { label: L.deliveryTimeLabel, html: escapeHtml(deliveryText) },
            },
            {
              left: { label: L.bankDetailsLabel, html: bank.show === false ? '' : bankRows || '' },
              right: { label: L.paymentTermsLabel, html: paymentBlock },
            },
          ])
        : '';

    const declItems = (L.declItems || [])
      // 原产国为空时，含 {country} 的声明条目整条不打印（不留空占位、不占行）
      .filter((line) => originText || !String(line).includes('{country}'))
      .map((line) =>
      line
        .replace(/\{country\}/g, originNameOnly)
        .replace('{currency}', currency).replace('{ref}', piState.piNo || 'N/A')
    );
    const declaration =
      window.YanJieSections && window.YanJieSections.declaration
        ? window.YanJieSections.declaration({
            title: L.declarationLabel,
            items: declItems,
            signTitle: L.signatureLabel,
            company: seller.company,
            sealerLabel: L.sellerShort,
            sealHtml: window.YanJieSeals ? window.YanJieSeals.html() : '',
          })
        : '';

    /* #149 修订行：口径 §2.3 定的位置是「paper-idbox 之后、sections.grid 之前，单独一行 grid」。
     * 不改 idbox 的 rowspan=6（右列 PI NO./DATE/VALIDITY 已占满 r2-r4，塞第 4 个 key 要重排整个
     * 身份箱），单独一行还有个附带好处：未修订时就是一个 null，整行连 tr 都不会生成。
     *
     * 值：修订号印 `R1`（与单号后缀 -R1 逐字一致），日期印 ISO（六语同形，不本地化——
     * 09/12 与 12/09 在英美客户之间必然读反）。 */
    const revision = paperRevision();
    const revisionGrid =
      revision && window.YanJieSections && window.YanJieSections.grid
        ? window.YanJieSections.grid([
            {
              left: { label: L.revisionNoLabel, html: escapeHtml(`R${revision.no}`) },
              right: { label: L.revisionDateLabel, html: escapeHtml(revision.date) },
            },
          ])
        : '';

    return `
      <header class="paper-header">
        <div class="paper-brand">
          ${window.YanJieLogos ? window.YanJieLogos.html('PI') : '<div class="paper-mark">PI</div>'}
          <div>
            <strong>${escapeHtml(seller.company)}</strong>
            <span>${escapeHtml([seller.contact, seller.phone, seller.email, seller.website].filter(Boolean).join('  ·  '))}</span>
          </div>
        </div>
        <div class="paper-title">
          <h4>${escapeHtml(L.title)}</h4>
          ${L.subtitle && L.subtitle !== L.title ? `<span>${escapeHtml(L.subtitle)}</span>` : ''}
        </div>
      </header>

      <p class="paper-seller-strip">
        <b>${escapeHtml(L.theSeller)}</b>
        <span>${escapeHtml(seller.company || '')}${seller.address ? ' · ' + escapeHtml(seller.address) : ''}${seller.phone ? ' · TEL ' + escapeHtml(seller.phone) : ''}${seller.email ? ' · ' + escapeHtml(seller.email) : ''}</span>
      </p>

      ${buyerIdentity}

      ${revisionGrid}

      ${piState.showRemarks !== false && piState.remarks
        ? `<p class="paper-band">${escapeHtml(L.piCommentLabel)}</p><p class="paper-band-body">${escapeHtml(tr(piState.remarks, language))}</p>`
        : ''}

      ${sections}

      <table class="paper-table">
        <thead>
          <tr>
            <th class="paper-index">${escapeHtml(L.no)}</th>
            <th>${escapeHtml(L.description)}</th>
            <th class="paper-qty">${escapeHtml(L.qty)}</th>
            <th class="paper-money">${escapeHtml(L.unitPrice)} (${escapeHtml(currency)})</th>
            <th class="paper-money">${escapeHtml(L.amount)} (${escapeHtml(currency)})</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>

      <div class="paper-total-box">
        <div class="paper-total-row"><span>${escapeHtml(L.subtotal)} (${escapeHtml(currency)})</span><strong>${formatMoney(model.subtotal, currency)}</strong></div>
        ${model.freight > 0 ? `<div class="paper-total-row"><span>${escapeHtml(L.freight)}</span><strong>${formatMoney(model.freight, currency)}</strong></div>` : ''}
        ${model.insurance > 0 ? `<div class="paper-total-row"><span>${escapeHtml(L.insurance)}</span><strong>${formatMoney(model.insurance, currency)}</strong></div>` : ''}
        <div class="paper-total-row is-grand"><span>${escapeHtml(L.total)} (${escapeHtml(currency)})</span><strong>${formatMoney(model.total, currency)}</strong></div>
        ${model.depositPct > 0 ? `<div class="paper-total-row is-sub"><span>${escapeHtml(round2(model.depositPct))}% ${escapeHtml(depositLabel)}</span><strong>${formatMoney(model.deposit, currency)}</strong></div>` : ''}
        ${model.depositPct < 100 ? `<div class="paper-total-row is-sub"><span>${escapeHtml(round2(100 - model.depositPct))}% ${escapeHtml(L.balanceRow)}</span><strong>${formatMoney(model.balance, currency)}</strong></div>` : ''}
         <small>${escapeHtml(currency)} · ${escapeHtml(model.tradeTerm)}${model.includes.freight ? ' ' + escapeHtml(destPortText(language)) : ''}${model.includes.insurance && model.insurance > 0 ? ' · ' + escapeHtml(L.cifNote) : ''}</small>
      </div>

      <div class="paper-words">
        <b>${escapeHtml(L.inWords)}</b>
        <span>${escapeHtml(model.inWords)}</span>
      </div>

      <section class="paper-notes">${notes}</section>

      ${'' /* #193（D-3）：收款账户为空时不再印「待通知 / To be advised」整段。
             标签仍由上面 sections 的「银行信息」格承担，值为空 —— 也就是 Racyn 要的留白。
             bank.show === false 与「有行但空」两种情况都落到这里，都是不印。 */}

      ${declaration}

      <footer class="paper-footer">
        <div class="paper-footer-note">
          <small>${escapeHtml(L.footer)}</small>
        </div>
      </footer>
    `;
  }

  function renderPreview() {
    // 每次都重新取节点：模板缩略图/重排后缓存的节点可能已脱离文档
    const paperNode = document.getElementById('piPaper') || (elementCache && elementCache.paper);
    if (!paperNode) return;
    if (elementCache && elementCache.paper !== paperNode) elementCache.paper = paperNode;
    paperNode.innerHTML = buildPaperHtml(previewLanguage);
    paperNode.setAttribute('data-hide-packing', piState.showPacking === false ? '1' : '0');
    for (const button of elementCache.langButtons) {
      button.classList.toggle('is-active', button.dataset.piLang === previewLanguage);
    }
    if (elementCache.previewLabel) {
      elementCache.previewLabel.textContent = previewLanguage === 'en' ? 'Live preview (EN)' : '实时预览';
    }
    updateI18nHint();
  }

  function updateI18nHint() {
    const hint = elementCache?.i18nHint;
    if (!hint) return;
    if (previewLanguage !== 'en' || !window.QuoteI18n) {
      hint.hidden = true;
      return;
    }
    /* #191 两个港不在这张探针单里：它们纸面直出、不进翻译通道，
     * 留在里面就会永远报「N 处未翻译」，而那条译文本来就不会来（假警报）。 */
    const probe = [
      /* #192：买方五项纸面直出、不进翻译通道，留在探针里会永久报「N 处未翻译」，
       * 而那条译文本来就不会来（假警报）。 */
      piState.payment,
      piState.delivery,
      piState.warranty,
      piState.remarks,
      ...piState.items.map((item) => item.description),
    ];
    const residue = new Set();
    for (const field of probe) {
      for (const run of window.QuoteI18n.untranslated(window.QuoteI18n.translate(field || ''))) residue.add(run);
    }
    if (!residue.size) {
      hint.hidden = true;
      hint.textContent = '';
      return;
    }
    hint.hidden = false;
    hint.textContent = `${residue.size} 处未翻译`;
    hint.title = `术语表未收录：${Array.from(residue).join('、')}`;
  }

  function renderComputed() {
    const model = computePi();
    const els = elementCache;
    if (!els) return;
    els.metricTotal.textContent = formatMoney(model.total, piState.currency);
    els.metricCount.textContent = `${model.items.length} 项产品`;
    els.metricDeposit.textContent = formatMoney(model.deposit, piState.currency);
    els.metricDepositPct.textContent = `${model.depositPct}%`;
    els.metricBalance.textContent = formatMoney(model.balance, piState.currency);
    els.metricBalanceNote.textContent = `${round2(100 - model.depositPct)}%`;
    if (els.termHint) els.termHint.textContent = TERM_NOTES[model.tradeTerm] || '';
    const inc = model.includes || { freight: false, insurance: false };
    if (els.freight) {
      els.freight.disabled = !inc.freight;
      els.freight.closest('.quote-field')?.classList.toggle('is-excluded', !inc.freight);
      els.freight.placeholder = inc.freight ? '0.00' : '该术语不含运费';
    }
    if (els.insurance) {
      const auto = piState.insuranceMode !== 'manual';
      els.insurance.disabled = !inc.insurance;
      els.insurance.classList.toggle('is-auto', auto && inc.insurance);
      els.insurance.closest('.quote-field')?.classList.toggle('is-excluded', !inc.insurance);
      els.insurance.placeholder = inc.insurance ? '0.00' : '该术语不含保险';
      if (inc.insurance && auto) els.insurance.value = model.insurance ? model.insurance : '';
      for (const btn of els.insuranceMode ? els.insuranceMode.querySelectorAll('[data-ins-mode]') : []) {
        const on = btn.dataset.insMode === (auto ? 'auto' : 'manual');
        btn.classList.toggle('is-active', on);
        btn.disabled = !inc.insurance;
      }
      if (els.insuranceHint) {
        els.insuranceHint.textContent = !inc.insurance
          ? '该术语由买方投保'
          : auto
            ? '(货值 + 运费) × 110% × 0.1% = ' + formatMoney(model.insurance, piState.currency)
            : '按保单实际金额填写';
        els.insuranceHint.classList.toggle('is-auto', auto && inc.insurance);
      }
    }
    els.libraryCount.textContent = String(readLibrary().length);
    /* #192（Racyn 裁定 D-2）：买方名与买方地址**不入翻译队列**，纸面逐字照印。
     * UCP600 下 PI 买方名要与合同/付款人一致；机翻过的买方名在银行审单里就是不符点
     * （真实事故：表单「坦帕」，英文纸面印 Tanga）。取词侧同步绕开 tr()，见 buyerText。 */
    window.QuoteI18n?.prefetch?.(
      [
        piState.payment,
        piState.delivery,
        piState.bankCharge,
        piState.warranty,
        piState.remarks,
        piState.marks,
        ...piState.items.map((item) => item.description),
        ...piState.items.map((item) => item.spec),
      ],
      () => renderComputed()
    );

    /* #230：改完表单侧必须把纸面刷一遍。
     * 原来这里直接收尾，于是 setData / onActivate / 设置保存 之后
     * 屏幕上的 PI 还是上一张的内容（导出 PDF 走 buildPaperHtml 从状态重建，所以
     * 「导出的单是对的、屏幕上的单是旧的」，对着屏幕核金额就会误判）。
     * 两条都在这里收口：updateBankSummary 只刷收款账户摘要条，
     * renderPreview 重建 paper 的 innerHTML（含 bankRows，见 buildPaperHtml 的 seller.bank）。 */
    updateBankSummary();
    renderPreview();
  }


  function refreshAmounts() {
    if (!elementCache) return;
    for (const node of elementCache.items.querySelectorAll('.quote-item')) {
      const id = node.dataset.itemId;
      const item = piState.items.find((entry) => entry.id === id);
      const amountNode = node.querySelector('[data-item-amount]');
      if (item && amountNode) {
        amountNode.textContent = formatMoneyCode(numberOr(item.qty, 0) * numberOr(item.unitPrice, 0), piState.currency);
      }
    }
  }

  /* ---------------- 设置里的报价方资料 ---------------- */

  function readSellerProfile() {
    try {
      const stored = JSON.parse(window.localStorage.getItem(SELLER_PROFILE_KEY) || 'null');
      if (stored && typeof stored === 'object') return stored;
    } catch {
      /* fall through to quote module */
    }
    return window.QuoteApp?.getSellerProfile?.() || {};
  }

  /* ---------------- 库与摘要 ---------------- */

  function readLibrary() {
    try {
      const list = JSON.parse(window.localStorage.getItem(LIBRARY_KEY) || '[]');
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }

  function saveToLibrary() {
    const model = computePi();
    const entry = {
      id: `pi-${Date.now()}`,
      piNo: ensurePiNo(),
      label: piState.buyer || ensurePiNo(),
      savedAt: Date.now(),
      buyer: piState.buyer,
      date: piState.date,
      currency: piState.currency,
      total: model.total,
      snapshot: JSON.parse(JSON.stringify(piState)),
    };
    const list = [entry, ...readLibrary()].slice(0, LIBRARY_LIMIT);
    try {
      window.localStorage.setItem(LIBRARY_KEY, JSON.stringify(list));
    } catch {
      notify('本地存储不可用，未能存入 PI 库');
      return;
    }
    elementCache.libraryCount.textContent = String(list.length);
    renderLibraryList();
    notify(`已存入 PI 库：${entry.piNo}`);
  }

  function renderLibraryList() {
    if (!elementCache?.libraryList) return;
    const list = readLibrary();
    if (elementCache.libraryCount) elementCache.libraryCount.textContent = String(list.length);
    if (!list.length) {
      elementCache.libraryList.innerHTML =
        '<p class="quote-library-empty">PI 库还是空的。填好单据后点「存入 PI 库」，就能在这里保留多个版本。</p>';
      return;
    }
    elementCache.libraryList.innerHTML = list
      .map((entry) => {
        const savedAt = new Date(entry.savedAt || Date.now());
        const time = `${savedAt.getMonth() + 1}月${savedAt.getDate()}日 ${String(savedAt.getHours()).padStart(2, '0')}:${String(savedAt.getMinutes()).padStart(2, '0')}`;
        /* #111：库列表也不再用符号，避免与纸面 (CAD) 口径不一致 */
        const amount = `${entry.currency || ''} ${formatNumber(entry.total || 0)}`.trim();
        return `
          <div class="quote-library-row" data-library-id="${escapeHtml(entry.id)}">
            <div class="quote-library-main">
              <strong>${escapeHtml(entry.label || entry.piNo || 'PI')}</strong>
              <span>${escapeHtml(entry.piNo || '—')} · ${escapeHtml(time)}</span>
            </div>
            <div class="quote-library-amount">
              <b>${escapeHtml(amount)}</b>
              <small>${escapeHtml(entry.currency || '')}</small>
            </div>
            <div class="quote-library-actions">
              <button class="quote-library-load" type="button" data-library-load="${escapeHtml(entry.id)}">载入</button>
              <button class="quote-library-delete" type="button" data-library-delete="${escapeHtml(entry.id)}">删除</button>
            </div>
          </div>`;
      })
      .join('');
  }

  function openLibrary() {
    renderLibraryList();
    if (elementCache?.libraryModal) elementCache.libraryModal.hidden = false;
  }

  function closeLibrary() {
    if (elementCache?.libraryModal) elementCache.libraryModal.hidden = true;
  }

  function loadLibraryEntry(id) {
    const entry = readLibrary().find((item) => item.id === id);
    if (!entry?.snapshot) return;
    const snapshot = JSON.parse(JSON.stringify(entry.snapshot));
    piState = { ...defaultState(), ...snapshot };
    // 库里的是已经开出去的 PI，保险基数按它当时的算法（无版本号 = v1），不跟着新口径跳数
    piState.insuranceBaseVersion = snapshot.insuranceBaseVersion == null ? 1 : Number(snapshot.insuranceBaseVersion) >= 2 ? 2 : 1;
    piState.items = (entry.snapshot.items || []).map((item) => newItem(item));
    // 库里存的是已经开出去的 PI，单号原样保留，别被当前规则改名
    piState.docNoManual = true;
    fillForm();
    renderItems();
    renderComputed();
    saveNow();
    closeLibrary();
    notify(`已载入 ${entry.piNo}`);
  }

  function deleteLibraryEntry(id) {
    const list = readLibrary().filter((item) => item.id !== id);
    try {
      window.localStorage.setItem(LIBRARY_KEY, JSON.stringify(list));
    } catch {
      return;
    }
    renderLibraryList();
    renderComputed();
  }

  function buildSummaryText() {
    const model = computePi();
    const lines = [];
    lines.push(`【PI 摘要 · 内部】${ensurePiNo()} · ${piState.date}`);
    lines.push(`买方：${piState.buyer || '未填写'}`);
    lines.push(`条款：${model.tradeTerm} · 装运港 ${piState.portLoading || '未填'} → 目的港 ${piState.portDestination || '未填'}`);
    for (const item of model.items) {
      lines.push(`· ${item.description || '未命名产品'}${item.spec ? `（${item.spec}）` : ''} ${item.qty}${item.unit} × ${formatMoneyCode(item.unitPrice, piState.currency)} = ${formatMoneyCode(item.amount, piState.currency)}`);
    }
    lines.push(`合计：${formatMoney(model.total, piState.currency)}（${model.inWords}）`);
    lines.push(`定金 ${model.depositPct}%：${formatMoney(model.deposit, piState.currency)}；尾款 ${round2(100 - model.depositPct)}%：${formatMoney(model.balance, piState.currency)}`);
    lines.push(`付款：${piState.payment}`);
    lines.push(`交期：${piState.delivery}`);
    return lines.join('\n');
  }

  function notify(message) {
    if (window.YanjieShell?.showToast) window.YanjieShell.showToast(message);
  }

  /* ---------------- 导出 ---------------- */

  function pdfStyles() {
    return `
      * { box-sizing: border-box; }
      body { margin: 0; padding: 28px 34px; font-family: "Microsoft YaHei", "PingFang SC", Arial, sans-serif; color: #1d2a26; font-size: 12px; }
      .paper-head { display: flex; align-items: flex-start; gap: 18px; border-bottom: 2px solid #1f4d3d; padding-bottom: 12px; }
      .paper-brand { display: flex; gap: 10px; align-items: center; flex: 1; }
      .paper-logo { width: 34px; height: 34px; border-radius: 9px; background: #1f4d3d; color: #fff; display: flex; align-items: center; justify-content: center; }
      .paper-logo svg { width: 22px; height: 22px; }
      .paper-brand strong { display: block; font-size: 16px; }
      .paper-brand small { color: #6b7a73; font-size: 10.5px; }
      .paper-title h1 { margin: 0; font-size: 21px; letter-spacing: 1.4px; }
      .paper-title span { font-size: 9.5px; color: #8b988f; letter-spacing: 2px; }
      .paper-meta div { display: flex; justify-content: space-between; gap: 14px; font-size: 10.5px; }
      .paper-meta span { color: #7d8b84; }
      .paper-parties { display: flex; gap: 22px; margin: 14px 0 10px; }
      .paper-parties > div { flex: 1; }
      .paper-parties small { color: #8b988f; font-size: 9.5px; letter-spacing: 1px; text-transform: uppercase; }
      .paper-parties strong { display: block; font-size: 13px; margin: 2px 0 3px; }
      .paper-parties p { margin: 0 0 2px; color: #4c5c55; font-size: 10.5px; }
      .paper-terms-line { display: flex; gap: 16px; padding: 7px 0; border-top: 1px solid #e2e5de; border-bottom: 1px solid #e2e5de; font-size: 10.5px; }
      .paper-terms-line b { color: #8b988f; margin-right: 5px; font-weight: 500; }
      .paper-table { width: 100%; border-collapse: collapse; margin-top: 12px; }
      .paper-table th { background: #f3f6f2; font-size: 9.5px; text-transform: uppercase; letter-spacing: .6px; color: #5c6b64; padding: 7px 8px; text-align: left; }
      .paper-table td { padding: 8px; border-bottom: 1px solid #eef1ec; font-size: 11px; vertical-align: top; }
      .paper-table .paper-index { width: 26px; color: #8b988f; }
      .paper-table .paper-qty, .paper-table .paper-price, .paper-table .paper-amount { text-align: right; white-space: nowrap; }
      .paper-product strong { display: block; }
      .paper-product span { color: #8b988f; font-size: 9.5px; }
      .paper-total-box { margin: 12px 0 0 auto; width: 46%; }
      .paper-total-row { display: flex; justify-content: space-between; padding: 4px 0; font-size: 11px; }
      .paper-total-row.is-grand { border-top: 1.5px solid #1f4d3d; font-size: 13px; font-weight: 700; }
      .paper-words { margin-top: 6px; font-size: 9.8px; color: #4c5c55; line-height: 1.5; }
      .paper-words b { display: block; color: #8b988f; font-weight: 500; letter-spacing: .5px; }
      .paper-note-grid { display: flex; gap: 18px; margin-top: 14px; }
      .paper-note-grid > div { flex: 1; }
      .paper-note-grid p { margin: 0 0 4px; font-size: 10.3px; line-height: 1.5; color: #3d4d46; }
      .paper-note-grid b { color: #8b988f; font-weight: 500; margin-right: 4px; }
      .paper-bank { margin-top: 14px; border: 1px solid #e2e5de; border-radius: 8px; padding: 10px 12px; }
      .paper-bank h3 { margin: 0 0 6px; font-size: 10px; letter-spacing: 1px; color: #8b988f; text-transform: uppercase; }
      .paper-bank div { display: flex; gap: 10px; font-size: 10.5px; margin-bottom: 3px; }
      .paper-bank b { width: 88px; color: #7d8b84; font-weight: 500; }
      .paper-foot { display: flex; justify-content: space-between; align-items: flex-end; margin-top: 20px; }
      .paper-sign { min-width: 220px; }
      .paper-sign span { font-size: 10px; color: #5c6b64; }
      .paper-sign i { display: block; height: 34px; border-bottom: 1px solid #b9c3bc; margin: 4px 0 3px; }
      .paper-sign small { font-size: 9.5px; color: #8b988f; }
      .paper-foot-note { max-width: 46%; }
      .paper-foot-note small { font-size: 9px; color: #97a39c; line-height: 1.5; }
    `;
  }

  function buildPdfHtml(language) {
    const L = labelsFor(language);
    return `<!DOCTYPE html>
  <html lang="${L.htmlLang}" dir="${I18N ? I18N.dirOf(language) : 'ltr'}">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(paperPiNo() || 'PI')} · ${escapeHtml(L.title)}</title>
<style>${pdfStyles()}${window.YANJIE_PAPER_CSS || ''}
      </style>
</head>
<body>
${buildPaperHtml(language)}
</body>
</html>`;
  }

  /* 文件名里的单号段用「本次导出动作定下的显示号」。
   * 不直接读 piState 派生：bump 要等到导出**成功后**才写回 state，
   * 若这里读 state，文件名会拿到旧号而纸面拿到新号。 */
  function exportBaseName(language, displayNo) {
    const buyer = (tr(piState.buyer, language) || L.buyerShort)
      .replace(/[\\/:*?"<>|]/g, ' ')
      .trim();
    const suffix = labelsFor(language).fileSuffix;
    // 定金/订金两种性质的 PI 必须能区分文件名：否则先后导出会互相覆盖，
    // 客户拿到的可能是另一套法律条款的那一版。
    const modeTag = piState.depositRefundable === true ? 'PRE' : 'DEP';
    // -R{n} 紧跟身份段（单号段）之后，买方才在其后（CALIBER §1.3）
    const noSegment = displayNo || paperPiNo();
    return `${noSegment || 'PI'}-${buyer}-${suffix}-${modeTag}.pdf`;
  }

  function validateForExport() {
    const problems = [];
    if (!String(piState.buyer || '').trim()) problems.push('买方公司名称');
    if (!String(piState.portDestination || '').trim()) problems.push('目的港');
    const validItems = piState.items.filter(
      (item) => String(item.description || '').trim() && numberOr(item.qty, 0) > 0 && numberOr(item.unitPrice, 0) > 0
    );
    if (!validItems.length) problems.push('至少一行产品（品名、数量、单价）');
    if (!String(piState.payment || '').trim()) problems.push('付款方式');
    const includes = termIncludes(piState.tradeTerm);
    if (includes.freight && numberOr(piState.freight, 0) <= 0) {
      problems.push(`${String(piState.tradeTerm).toUpperCase()} 的运费（FREIGHT）`);
    }
    if (includes.insurance && numberOr(piState.insurance, 0) <= 0) {
      problems.push(`${String(piState.tradeTerm).toUpperCase()} 的保险费（INSURANCE）`);
    }
    return problems;
  }

  async function exportPdf() {
    const problems = validateForExport();
    if (problems.length) {
      notify(`导出前请补全：${problems.join('、')}`);
      return { canceled: true, problems };
    }
    // 可退模式必须写清返还期限：纸面留一个「{days} 个工作日」的占位，
    // 客户可以主张期限未约定、义务无到期日。宁可拦住导出，也不留空占位。
    if (piState.depositRefundable === true && Math.max(0, numberOr(piState.depositReturnDays, 0)) <= 0) {
      notify('订金模式必须填写返还期限（工作日），否则不导出');
      return { ok: false, reason: 'DEPOSIT_DAYS_REQUIRED' };
    }
    const scope = elementCache.exportScope.value;
    const languages = scope === 'both' ? ['zh', 'en'] : [scope];
    // 词表不全的语种一律不许出单：半中半西的 PI 比导不出来更糟（宁可拦住，不静默混排）
    const blocked = languages
      .map((lang) => ({ lang, check: I18N ? I18N.gate('pi', lang) : { ok: true, missing: [] } }))
      .filter((entry) => !entry.check.ok);
    if (blocked.length) {
      const detail = blocked.map((entry) => `${entry.lang} 缺 ${entry.check.missing.length} 项`).join('、');
      notify(`该语言词表未完成（${detail}），已阻止导出以免中英混排`);
      return { ok: false, reason: 'I18N_INCOMPLETE', blocked };
    }
    /* #146 定版只算一次：prepareExport 在**动作开始时**取样内容指纹，
     * 本次动作内所有语种复用同一个号（中英同号，CALIBER §1.4 第 2 条）。
     * 写回放在导出成功之后：取消或失败不烧号。 */
    const Revision = window.YanJieRevision;
    const prepared = Revision ? Revision.prepareExport(piState) : null;
    exportRevNo = prepared && prepared.enabled ? prepared.no : null;
    /* 纸面修订日期与号同源同寿命：keep 沿用已有修订日，init / bump 是今天。
     * 不能等 commitExport——它在导出成功之后才写，纸面先生成。 */
    exportRevDate =
      prepared && prepared.enabled
        ? prepared.mode === 'keep'
          ? String(piState.revisionDate || '') || (Revision.localDateISO ? Revision.localDateISO() : '')
          : Revision.localDateISO
            ? Revision.localDateISO()
            : ''
        : '';
    try {
      const documents = languages.map((language) => ({
        html: buildPdfHtml(language),
        fileName: exportBaseName(language, paperPiNo()),
      }));
      const result = await window.desktop.exportQuotePdf({ documents });
      if (result?.canceled) return result;
      if (prepared && result && result.canceled !== true && result.ok !== false) {
        Revision.commitExport(piState, prepared);
        saveNow();
      }
      /* #160：PI 导出成功提交 = 号已发出，写快照冻结（取消/失败进不到这里）。 */
      if (result && result.canceled !== true && result.ok !== false && piState.piNo) {
        if (piState.docNoIssued !== piState.piNo) {
          piState.docNoIssued = piState.piNo;
          saveNow();
        }
      }
      const folder = String(result.files?.[0]?.path || '').replace(/[\\/][^\\/]+$/, '');
      const folderName = folder ? folder.split(/[\\/]/).filter(Boolean).pop() : '';
      notify(`已导出 PI PDF（${result.files?.length || 0} 个文件${folderName ? ' → ' + folderName : ''}）`, {
        duration: 4600,
      });
      return result;
    } catch (error) {
      notify(error.message || '导出失败');
      return { ok: false, error: String(error && error.message) };
    } finally {
      // 动作结束必须清空：否则屏幕上的纸面会一直停在「本次导出的号」上
      exportRevNo = null;
      exportRevDate = '';
    }
  }

  async function copySummary() {
    const text = buildSummaryText();
    try {
      await navigator.clipboard.writeText(text);
      notify('PI 摘要已复制');
      return text;
    } catch {
      window.desktop.copyText?.(text);
      notify('PI 摘要已复制');
      return text;
    }
  }

  /* ---------------- 事件 ---------------- */

  // 国家 / 港口 / 货币都做成可搜索下拉：输入「尼」或「n」都能筛，选不到可以直接手填
  function attachGeoCombos() {
    const geo = window.YanJieGeo;
    const Combo = window.YanJieCombo;
    // 之前这里直接用了 els，但 els 只是 bindEvents 里的局部变量，
    // 于是整个 bindEvents 在这里抛 ReferenceError，后面的 PI 库、保险切换、定金同步全都没绑上。
    const els = elementCache;
    if (!geo || !Combo || !els) return;

    const countryItems = () =>
      geo.countries.map((item) => ({
        value: geo.countryLabel(item, 'en'),
        label: geo.countryLabel(item, 'zh'),
        hint: item.en,
      }));

    const portsFor = (keyword) => {
      const list = geo.portsOf(keyword);
      return list.map((port) => ({ value: port, label: port }));
    };

    Combo.attach(els.countryOrigin, { items: countryItems });
    Combo.attach(els.countryDestination, {
      items: countryItems,
      onChange: () => {
        // 换国家就把目的港候选换成该国常用港
        geoComboPorts && geoComboPorts.refresh();
        renderComputed();
      },
    });
    const geoComboPorts = Combo.attach(els.portDestination, {
      items: () => {
        const own = portsFor(piState.countryDestination);
        if (own.length) return own;
        // 没选国家时给中国常用港打底，避免空列表
        return portsFor('China');
      },
    });
    Combo.attach(els.portLoading, { items: () => portsFor('China') });
    Combo.attach(els.currency, {
      items: () =>
        geo.currencies.map(([code, zh]) => ({ value: code, label: `${code} · ${zh}`, hint: code })),
    });
  }

  /* 定金比例 → 付款方式文字。
   * 只改开头的那个百分比，保留客户惯用的措辞；用户手写过付款方式就不再自动覆盖。 */
  function syncPaymentPct() {
    if (piState.paymentManual) return;
    const pct = round2(Math.min(100, Math.max(0, numberOr(piState.depositPct, 0))));
    const text = String(piState.payment || '');
    if (!/^\s*\d+(?:\.\d+)?\s*%/.test(text)) return;
    const next = text.replace(/^\s*\d+(?:\.\d+)?\s*%/, `${pct}%`);
    if (next === text) return;
    piState.payment = next;
    if (elementCache?.payment && document.activeElement !== elementCache.payment) {
      elementCache.payment.value = next;
    }
  }

  function bindEvents() {
    const els = elementCache;
    const textBindings = [
      [els.buyer, 'buyer'],
      [els.buyerAddress, 'buyerAddress'],
      [els.buyerContact, 'buyerContact'],
      [els.buyerPhone, 'buyerPhone'],
      [els.buyerEmail, 'buyerEmail'],
      [els.piNo, 'piNo'],
      [els.date, 'date'],
      [els.portLoading, 'portLoading'],
      [els.portDestination, 'portDestination'],
      [els.countryOrigin, 'countryOrigin'],
      [els.countryDestination, 'countryDestination'],
      [els.marks, 'marks'],
      [els.payment, 'payment'],
      [els.delivery, 'delivery'],
      [els.bankCharge, 'bankCharge'],
      [els.documents, 'documents'],
      [els.warranty, 'warranty'],
      [els.remarks, 'remarks'],
    ];
    for (const [node, key] of textBindings) {
      if (!node) continue;
      node.addEventListener('input', () => {
        piState[key] = node.value;
        // 手动改过单号就别再自动重排；改付款方式说明也不再跟着定金比例走
        if (key === 'piNo') piState.docNoManual = true;
        if (key === 'payment') piState.paymentManual = true;
        // 改了开立日期，单号里的日期段跟着换
        /* #160（R-1b 选 C）：改开立日期不再烧号。
         *   已导出 → 号冻死，只换日期；未导出且有流水 → 沿用同一流水只换日期段
         *   并占位（防同日新单撞号）；未导出且无流水（老草稿）→ 维持原行为。 */
        if (key === 'date' && !piState.docNoManual) {
          const D0 = window.YanJieDocNo;
          const frozen = String(piState.docNoIssued || '').trim();
          if (frozen) {
            piState.piNo = frozen;
            if (els.piNo) els.piNo.value = frozen;
          } else if (D0 && piState.docNoSerial) {
            /* 同报价单：目标日已经占到这个流水号就不能借，改领新号（防同日撞号）。
             * `already` 是同一件事的另一面：日期控件一次选择会同时抛 input 与 change，
             * 第二遍必须认出「这个占位是我自己刚写的」，否则会白烧一个流水。 */
            const day = D0.dateKey(piState.date);
            const want = Number(piState.docNoSerial) || 0;
            const cand = want > 0 ? D0.build('PI', piState.date, want) : '';
            const already = Boolean(cand) && String(piState.piNo || '') === cand;
            const taken = typeof D0.peekSerial === 'function' ? D0.peekSerial('PI', day) : 0;
            const serial = want > 0 && (already || taken < want) ? want : D0.nextSerial('PI', day);
            piState.docNoSerial = serial;
            D0.reserveSerial('PI', day, serial);
            piState.piNo = D0.build('PI', piState.date, serial);
            piState.docNoSig = D0.signature();
            if (els.piNo) els.piNo.value = piState.piNo;
          } else {
            piState.docNoSerial = 0;
            const next = ensurePiNo(true);
            if (els.piNo) els.piNo.value = next;
          }
        }
        renderComputed();
        scheduleSave();
      });
    }

    // 设置里改了单号规则 → 未定稿的单号立刻按新规则重排
    document.addEventListener('yanjie:docno-changed', () => {
      const next = ensurePiNo(true);
      if (els.piNo) els.piNo.value = next;
      renderComputed();
      scheduleSave();
    });

    // 直接改保险费数字就当作手填，避免和自动公式互相覆盖
    els.insurance?.addEventListener('input', () => {
      if (piState.insuranceMode !== 'manual') piState.insuranceMode = 'manual';
    });

    const numberBindings = [
      [els.validity, 'validityDays', 15, 1, 180],
      [els.packages, 'packages', 0, 0, 99999],
      [els.grossWeight, 'grossWeight', 0, 0, 999999],
      [els.volume, 'volume', 0, 0, 9999],
      [els.depositPct, 'depositPct', 30, 0, 100],
      [els.freight, 'freight', 0, 0, 9999999],
      [els.insurance, 'insurance', 0, 0, 9999999],
    ];
    for (const [node, key, _default, min, max] of numberBindings) {
      if (!node) continue;
      node.addEventListener('input', () => {
        const value = Math.min(max, Math.max(min, numberOr(node.value, min)));
        piState[key] = value;
        // 定金比例一改，付款方式里的百分比同步跟着改（手写过的付款方式不动）
        if (key === 'depositPct') syncPaymentPct();
        renderComputed();
        scheduleSave();
      });
    }

    for (const [node, key] of [[els.currency, 'currency'], [els.tradeTerm, 'tradeTerm'], [els.shipmentMode, 'shipmentMode']]) {
      if (!node) continue;
      node.addEventListener('change', () => {
        piState[key] = node.value;
        if (key === 'currency') renderItems();
        if (key === 'tradeTerm' && !piState.documents) piState.documents = defaultDocuments(node.value);
        renderComputed();
        scheduleSave();
      });
    }

    // owl-free-pi-show-delegate：直接委托到 document，避免元素重建后监听丢失
    document.addEventListener('change', (event) => {
      const input = event.target && event.target.closest ? event.target.closest('[data-pi-show]') : null;
      if (!input) return;
      piState[input.dataset.piShow] = input.checked;
      renderComputed();
      scheduleSave();
    });
    for (const input of els.showFlags || []) {
      input.addEventListener('change', () => {
        piState[input.dataset.piShow] = input.checked;
        renderComputed();
        scheduleSave();
      });
    }

    for (const [node, key] of [[els.partial, 'partialAllowed'], [els.transship, 'transshipment']]) {
      if (!node) continue;
      node.addEventListener('change', () => {
        piState[key] = node.checked;
        renderComputed();
        scheduleSave();
      });
    }

    document.addEventListener('click', (event) => {
      const btn = event.target && event.target.closest ? event.target.closest('[data-ins-mode]') : null;
      if (!btn || btn.disabled) return;
      event.preventDefault();
      event.stopPropagation();
      const mode = btn.dataset.insMode === 'manual' ? 'manual' : 'auto';
      if (mode === 'manual' && !numberOr(piState.insurance, 0)) {
        // 切到手工时用当前自动值做起点，避免输入框突然清空
        piState.insurance = computePi().insurance;
      }
      piState.insuranceMode = mode;
      renderComputed();
      scheduleSave();
    });

    els.addItem?.addEventListener('click', () => {
      piState.items.push(newItem());
      renderItems();
      renderComputed();
      scheduleSave();
    });

    els.items?.addEventListener('input', (event) => {
      const field = event.target.closest('[data-item-field]');
      if (!field) return;
      const row = field.closest('.quote-item');
      const item = piState.items.find((entry) => entry.id === row?.dataset.itemId);
      if (!item) return;
      const name = field.dataset.itemField;
      item[name] = name === 'qty' || name === 'unitPrice' ? numberOr(field.value, 0) : field.value;
      refreshAmounts();
      renderComputed();
      scheduleSave();
    });

    els.items?.addEventListener('click', (event) => {
      const remove = event.target.closest('[data-item-remove]');
      if (!remove) return;
      const row = remove.closest('.quote-item');
      if (!row) return;
      if (piState.items.length <= 1) {
        notify('至少保留一行产品');
        return;
      }
      piState.items = piState.items.filter((entry) => entry.id !== row.dataset.itemId);
      renderItems();
      renderComputed();
      scheduleSave();
    });

    for (const button of els.langButtons) {
      button.addEventListener('click', () => {
        previewLanguage = piLang(button.dataset.piLang);
        piState.language = previewLanguage;
        scheduleSave();
        renderPreview();
      });
    }

    els.exportScope?.addEventListener('change', () => {
      const scope = els.exportScope.value;
      const note = document.getElementById('piExportNote');
      if (note) {
        const label =
          scope === 'both'
            ? '中英'
            : scope === 'zh'
              ? '中文'
              : scope === 'en'
                ? 'English'
                : I18N && I18N.LANGS[scope]
                  ? I18N.LANGS[scope].label
                  : scope;
        note.textContent =
          scope === 'both' ? '一次生成中文版 + English 版' : `只导出${label}版`;
      }
    });

    els.exportPdf?.addEventListener('click', exportPdf);
    els.copySummary?.addEventListener('click', copySummary);
    els.saveLibrary?.addEventListener('click', saveToLibrary);
    els.openLibrary?.addEventListener('click', openLibrary);
    els.libraryClose?.addEventListener('click', closeLibrary);
    els.libraryModal?.addEventListener('click', (event) => {
      if (event.target === els.libraryModal) closeLibrary();
    });
    els.libraryList?.addEventListener('click', (event) => {
      const load = event.target.closest('[data-library-load]');
      if (load) {
        loadLibraryEntry(load.dataset.libraryLoad);
        return;
      }
      const remove = event.target.closest('[data-library-delete]');
      if (remove) deleteLibraryEntry(remove.dataset.libraryDelete);
    });
    els.clearDraft?.addEventListener('click', () => {
      const keepNo = piState.piNo;
      piState = defaultState();
      ensurePiNo(true);
      previewLanguage = 'en';
      fillForm();
      renderItems();
      renderComputed();
      saveNow();
      renderLibraryList();
      notify(`已清空，新单号 ${piState.piNo}${keepNo ? '' : ''}`);
    });

    // HS 反查是可选便利功能，接线失败不能影响开单
    try {
      bindHsLookup();
    } catch (error) {
      console.warn('HS 反查接线失败', error);
    }

    // 可搜索下拉放到最后：即使下拉初始化失败，也不该把上面这些监听一起带走
    try {
      attachGeoCombos();
    } catch (error) {
      console.warn('PI 国家/港口下拉初始化失败', error);
    }
  }

  /* ---------------- 外观与激活 ---------------- */

  function setTab(tab) {
    const next = tab === 'pi' || tab === 'doc' ? tab : 'quote';
    if (!elementCache) return next;
    for (const button of elementCache.tabs) {
      const on = button.dataset.quoteTab === next;
      button.classList.toggle('is-active', on);
      button.setAttribute('aria-selected', on ? 'true' : 'false');
    }
    for (const pane of elementCache.panes) {
      pane.hidden = pane.dataset.quotePane !== next;
    }
    if (next === 'pi') renderComputed();
    if (next === 'doc') window.DocApp?.onShow?.();
    return next;
  }

  // 与报价单一致：定时补扫，保证英文单据不留中文。
  let piSweepTimer = null;
  function startPiSweep() {
    if (piSweepTimer) return;
    piSweepTimer = window.setInterval(() => {
      if (document.hidden) return;
      window.QuoteI18n?.prefetch?.(
        [
          /* #192：定时补扫同样不许把买方名与买方地址排进队 */
          piState.payment,
          piState.delivery,
          piState.bankCharge,
          piState.warranty,
          piState.remarks,
          piState.marks,
          ...piState.items.map((item) => item.description),
          ...piState.items.map((item) => item.spec),
        ],
        () => renderComputed()
      );
    }, 2000);
  }

  function init() {
    piState = loadState();
    // 语种跟随单据状态；老草稿无该字段时 defaultState 已给 zh
    previewLanguage = piLang(piState.language);
    elementCache = getElements();
    ensurePiNo();
    fillForm();
    renderItems();
    renderComputed();
    renderExportScopeOptions();
    bindEvents();
    startPiSweep();
    renderLibraryList();
    setTab('quote');
    saveNow();
  }

  function onActivate() {
    if (!elementCache) init();
    updateBankSummary();
    renderComputed();
  }

  /* ---------------- 对外接口 ---------------- */

  window.__YJ_PI__ = { state: () => piState, render: () => renderPreview() };

  window.PIApp = {
    init,
    onActivate,
    setTab,
    getTab: () => (elementCache?.panes.find((pane) => !pane.hidden)?.dataset.quotePane || 'quote'),
    getData: () => JSON.parse(JSON.stringify(piState)),
    getComputed: () => computePi(),
    /* #146 修订态的业务入口（#148 的开关最终调这里，不自己改 state）：
     * patch = { enabled: true|false, sourceNo?: string, reset?: true }
     * 返回 { enabled, no, date, display }，display 是当前纸面该印的单号。 */
    getRevision: () => ({
      enabled: piState.revisionEnabled === true,
      no: piState.revisionNo || 0,
      date: piState.revisionDate || '',
      display: paperPiNo(),
    }),
    setRevision: (patch = {}) => {
      const R = window.YanJieRevision;
      if (!R) return null;
      if (patch.reset === true) R.reset(piState);
      if (patch.enabled === true) R.enable(piState, { sourceNo: patch.sourceNo });
      else if (patch.enabled === false) R.disable(piState);
      R.normalize(piState);
      renderComputed();
      renderPreview();
      saveNow();
      return {
        enabled: piState.revisionEnabled === true,
        no: piState.revisionNo || 0,
        date: piState.revisionDate || '',
        display: paperPiNo(),
      };
    },
    setData: (patch = {}) => {
      piState = { ...piState, ...patch };
      if (Array.isArray(patch.items)) piState.items = patch.items.map((item) => newItem(item));
      fillForm();
      renderItems();
      renderComputed();
      saveNow();
      return piState;
    },
    applySellerProfile: () => {
      updateBankSummary();
      renderComputed();
    },
    exportPdf,
    buildPdfHtml,
    buildSummaryText,
    getPreviewLanguage: () => previewLanguage,
    setPreviewLanguage: (language) => {
      previewLanguage = piLang(language);
      if (piState) {
        piState.language = previewLanguage;
        scheduleSave();
      }
      renderPreview();
      return previewLanguage;
    },
    getPreviewText: () => elementCache?.paper?.innerText || '',
    /** #41 开关调用：false=定金（罚则）、true=订金（按约返还） */
    setDepositRefundable: (flag) => {
      piState.depositRefundable = flag === true;
      renderComputed();
      renderPreview();
      scheduleSave();
      return piState.depositRefundable;
    },
    getDepositRefundable: () => piState.depositRefundable === true,
    /** 返还期限（工作日），可退模式导出前必填 */
    getDepositReturnDays: () => Math.max(0, numberOr(piState.depositReturnDays, 0)),
    setDepositReturnDays: (days) => {
      piState.depositReturnDays = Math.max(0, numberOr(days, 0));
      // 内部自己刷一次纸面，调用方不必再借 setDepositRefundable 触发重绘
      renderComputed();
      renderPreview();
      scheduleSave();
      return piState.depositReturnDays;
    },
    /**
     * 《民法典》586 条的 20% 上限只约束「定金」；订金是预付款，不受该条约束。
     * 可退模式下必须返回空串，否则会让人误以为客户只能付 20%。
     */
    getDepositCapWarn: () => {
      if (piState.depositRefundable === true) return '';
      const pct = numberOr(piState.depositPct, 0);
      if (pct <= 20) return '';
      const over = round2(pct - 20);
      return `定金比例 ${pct}% 超过 20% 上限，超出 ${over}% 不产生定金效力（可作预付款）`;
    },
    /** 测试态自检入口：返回空数组表示这张单的定金性质一致 */
    auditDepositMode: () =>
      depositModeAudit(elementCache?.paper?.innerText || '', piState.depositRefundable === true),
    amountInWords,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();


