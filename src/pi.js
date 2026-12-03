'use strict';

/*
 * PI（Proforma Invoice，形式发票）制作。
 *
 * 与报价单的区别，也是这里的业务规则：
 *   1. 只用成交单价，不出现成本、费用、毛利 —— PI 是给买方付款 / 开证用的商业文件；
 *   2. 必须能算出定金与余款（按定金比例拆总额），并写清"定金到账后安排生产"；
 *   3. 必须列出收款账户（受益人 / 开户行 / 账号 / SWIFT），否则买方无从付款；
 *   4. 必须有大写金额（SAY ... ONLY）、随货单据、装运港 + 目的港、唛头与包装数据；
 *   5. 贸易术语决定单据清单（CIF/DDP 自动带保险单）。
 */
(() => {
  const STORAGE_KEY = 'yanjie:pi:current:v1';
  const LIBRARY_KEY = 'yanjie:pi:library:v1';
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
      balance: '余款',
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
      declItems: [
        '兹证明本发票所列货物之价格与品名均真实无误，卖方对上述内容的正确性与真实性负责。',
        '本发票以英文填制，计价币种为 {currency}；货物描述以英文为准。',
        '兹证明上述货物已按第 {ref} 号订单要求供应。',
        '兹证明上述货物原产于中国。',
      ],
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
      balance: 'Balance',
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
      declItems: [
        'We certify that this invoice is in all respects true and correct as regards to the price and description of the goods referred herein.',
        'The invoice is made out in English and priced in {currency}.',
        'We certify that the goods named above have been supplied in conformity with Order No. {ref}.',
        'We hereby certify that the above mentioned goods are of China origin.',
      ],
      toBeAdvised: 'To be advised',
    },
  };

  let piState = null;
  let elementCache = null;
  let previewLanguage = 'en';
  let itemCounter = 0;
  let saveTimer = null;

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

  function formatMoney(value, currency = piState?.currency || 'USD') {
    const symbol = CURRENCIES[currency]?.symbol || '';
    const n = numberOr(value, 0);
    return `${n < 0 ? '-' : ''}${symbol}${formatNumber(Math.abs(n))}`;
  }

  function tr(value, language = previewLanguage) {
    if (language !== 'en') return typeof value === 'string' ? value : String(value ?? '');
    const text = typeof value === 'string' ? value : String(value ?? '');
    return window.QuoteI18n ? window.QuoteI18n.translate(text) : text;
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
      piNo: '',
      date: today(),
      validityDays: 15,
      currency: 'USD',
      tradeTerm: 'FOB',
      portLoading: 'Qingdao, China',
      portDestination: '',
      countryOrigin: 'China (CN)',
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
      payment: '30% T/T 定金，余款发货前付清',
      delivery: '收到定金后 30 天内',
      bankCharge: 'All bank charges outside the seller’s bank are for the buyer’s account.',
      freight: 0,
      insurance: 0,
      // 保险费默认按「货值 × 110% × 0.1%」自动算，也可以切成手工填写
      insuranceMode: 'auto',
      showPacking: true,
      showMarks: true,
      showPayment: true,
      showDocs: true,
      showWarranty: true,
      showRemarks: true,
      documents: defaultDocuments('FOB'),
      warranty: '12 个月或 20,000 公里，以先到为准',
      remarks: '',
    };
  }

  function loadState() {
    const base = defaultState();
    try {
      const raw = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || 'null');
      if (!raw || typeof raw !== 'object') return base;
      const merged = { ...base, ...raw };
      merged.items = Array.isArray(raw.items) && raw.items.length
        ? raw.items.map((item) => newItem(item))
        : base.items;
      return merged;
    } catch {
      return base;
    }
  }

  function saveNow() {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(piState));
      window.desktop?.syncDraft?.('pi', piState);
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
      const key = `yanjie:pi:seq:${stamp}`;
      seq = Number(window.localStorage.getItem(key) || '0') + 1;
      window.localStorage.setItem(key, String(seq));
    } catch {
      seq = Math.floor(Math.random() * 900) + 100;
    }
    if (window.YanJieDocNo && window.YanJieDocNo.build) return window.YanJieDocNo.build('PI');
    const dash = '-';
    return ['WANCHI', 'PI', stamp, String(seq).padStart(3, '0')].join(dash);
  }

  function ensurePiNo() {
    if (!piState.piNo) piState.piNo = createPiNo();
    return piState.piNo;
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
    const insuranceAuto = () => round2((subtotal * 1.1) / 1000);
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
          <label class="quote-mini-field quote-hs-field">
            <span>HS 编码</span>
            <input data-item-field="hsCode" value="${escapeHtml(item.hsCode)}" placeholder="如 7208.51 / 9406.00，可留空" />
          </label>
          <label class="quote-field quote-item-price">
            <span>单价 <small>${escapeHtml(piState.currency)}</small></span>
            <input data-item-field="unitPrice" type="number" min="0" step="10" inputmode="decimal" value="${escapeHtml(item.unitPrice)}" />
          </label>
          <span class="quote-item-line">
            <span>金额</span>
            <strong data-item-amount>${formatMoney(item.qty * item.unitPrice, piState.currency)}</strong>
          </span>
        </div>
      </div>
    `;
  }

  function renderItems() {
    if (!elementCache) return;
    elementCache.items.innerHTML = piState.items.map(itemMarkup).join('');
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
    const company = language === 'en'
      ? (seller.companyEn || tr(seller.company, 'en'))
      : seller.company;
    const address = language === 'en'
      ? (seller.addressEn || tr(seller.address, 'en'))
      : seller.address;
    return {
      company: company || (language === 'en' ? 'Your Company Name' : '你的公司名称'),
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
    const L = LABELS[language] || LABELS.en;
    const model = computePi();
    const seller = sellerDisplay(language);
    const bank = seller.bank || {};
    const currency = piState.currency;
    const buyerName = tr(piState.buyer, language) || (language === 'en' ? 'Buyer Name' : '买方名称');
    const buyerLine = [tr(piState.buyerAddress, language), piState.buyerPhone, piState.buyerEmail]
      .filter(Boolean)
      .join('  ·  ');
    const docs = String(piState.documents || '')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    const shipping = [
      piState.shipmentMode === 'Sea' ? (language === 'en' ? 'By sea' : '海运') : piState.shipmentMode,
      piState.partialAllowed
        ? (language === 'en' ? 'partial shipment allowed' : '允许分批')
        : (language === 'en' ? 'partial shipment not allowed' : '不允许分批'),
      piState.transshipment
        ? (language === 'en' ? 'transshipment allowed' : '允许转运')
        : (language === 'en' ? 'transshipment not allowed' : '不允许转运'),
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
      piState.showRemarks && piState.remarks
        ? `<p><b>${escapeHtml(L.remarks)}</b>${escapeHtml(tr(piState.remarks, language))}</p>`
        : '',
    ]
      .filter(Boolean)
      .join('');

    const geo = window.YanJieGeo;
    const originText = piState.countryOrigin || 'China (CN)';
    const destHit = geo && piState.countryDestination ? geo.findCountry(piState.countryDestination) : null;
    const destText =
      (destHit && geo.countryLabel(destHit, language === 'zh' ? 'zh' : 'en')) ||
      piState.countryDestination ||
      '';

    const piNoHtml = escapeHtml(piState.piNo || '—');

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
      piState.showMarks !== false && piState.marks ? `${L.marks}: ${tr(piState.marks, language)}` : '',
    ]
      .filter(Boolean)
      .join('  ·  ');

    const paymentBlock = [
      escapeHtml(tr(piState.payment, language) || '—'),
      escapeHtml(`${L.deposit}: ${L.depositLine(model.depositPct, formatMoney(model.deposit, currency))}`),
      escapeHtml(`${L.balance}: ${L.balanceLine(round2(100 - model.depositPct), formatMoney(model.balance, currency))}`),
    ]
      .filter(Boolean)
      .join('<br>');

    const sections =
      window.YanJieSections && window.YanJieSections.grid
        ? window.YanJieSections.grid([
            { left: { label: L.theSeller, html: sellerBlock }, right: { label: L.piNoLabel, html: piNoHtml } },
            {
              left: { label: L.theBuyer, html: buyerBlock },
              right: {
                label: L.piDateLabel,
                html: `${escapeHtml(piState.date || '—')}<br><small>${escapeHtml(L.validityLabel)}: ${escapeHtml(model.validityUntil || '—')}</small>`,
              },
            },
            {
              left: { label: L.portLoading, html: escapeHtml(tr(piState.portLoading, language) || '—') },
              right: { label: L.countryOriginLabel, html: escapeHtml(originText) },
            },
            {
              left: { label: L.portDestination, html: escapeHtml(tr(piState.portDestination, language) || '—') },
              right: { label: L.countryDestLabel, html: escapeHtml(destText || '—') },
            },
            {
              left: { label: L.shipmentPackingLabel, html: escapeHtml(shipmentPacking || '—') },
              right: {
                label: L.deliveryTimeLabel,
                html:
                  escapeHtml(tr(piState.delivery, language) || '—') +
                  `<br><small>${escapeHtml(L.termsOfDeliveryLabel)}: ${escapeHtml(model.tradeTerm)}${piState.portDestination ? ' ' + escapeHtml(tr(piState.portDestination, language)) : ''}</small>`,
              },
            },
            {
              left: { label: L.bankDetailsLabel, html: bank.show === false ? '—' : bankRows || escapeHtml(L.toBeAdvised) },
              right: { label: L.paymentTermsLabel, html: paymentBlock },
            },
          ])
        : '';

    const declItems = (L.declItems || []).map((line) =>
      line.replace('{currency}', currency).replace('{ref}', piState.piNo || 'N/A')
    );
    const declaration =
      window.YanJieSections && window.YanJieSections.declaration
        ? window.YanJieSections.declaration({
            title: L.declarationLabel,
            items: declItems,
            signTitle: L.signatureLabel,
            company: seller.company,
            sealerLabel: language === 'en' ? 'SELLER' : '卖方',
            sealHtml: window.YanJieSeals ? window.YanJieSeals.html() : '',
          })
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

      ${sections}

      <table class="paper-table">
        <thead>
          <tr>
            <th class="paper-index">${escapeHtml(L.no)}</th>
            <th>${escapeHtml(L.description)}</th>
            <th class="paper-qty">${escapeHtml(L.qty)}</th>
            <th class="paper-money">${escapeHtml(L.unitPrice)}</th>
            <th class="paper-money">${escapeHtml(L.amount)}</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>

      <div class="paper-total-box">
        <div class="paper-total-row"><span>${escapeHtml(L.subtotal)}</span><strong>${formatMoney(model.subtotal, currency)}</strong></div>
        ${model.freight > 0 ? `<div class="paper-total-row"><span>${escapeHtml(L.freight)}</span><strong>${formatMoney(model.freight, currency)}</strong></div>` : ''}
        ${model.insurance > 0 ? `<div class="paper-total-row"><span>${escapeHtml(L.insurance)}</span><strong>${formatMoney(model.insurance, currency)}</strong></div>` : ''}
        <div class="paper-total-row is-grand"><span>${escapeHtml(L.total)}</span><strong>${formatMoney(model.total, currency)}</strong></div>
        <small>${escapeHtml(currency)} · ${escapeHtml(model.tradeTerm)} ${escapeHtml(tr(piState.portDestination, language) || '')}${model.includes.insurance && model.insurance > 0 ? ' · ' + escapeHtml(L.cifNote) : ''}</small>
      </div>

      <div class="paper-words">
        <b>${escapeHtml(L.inWords)}</b>
        <span>${escapeHtml(model.inWords)}</span>
      </div>

      <section class="paper-notes">${notes}</section>

      ${bank.show === false || bankRows ? '' : `<section class="paper-bank">
        <b>${escapeHtml(L.bank)}</b>
        <p>${escapeHtml(L.toBeAdvised)}</p>
      </section>`}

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
    const probe = [
      piState.buyer,
      piState.buyerAddress,
      piState.portLoading,
      piState.portDestination,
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
            ? '货值 × 110% × 0.1% = ' + formatMoney(model.insurance, piState.currency)
            : '按保单实际金额填写';
        els.insuranceHint.classList.toggle('is-auto', auto && inc.insurance);
      }
    }
    els.libraryCount.textContent = String(readLibrary().length);
    window.QuoteI18n?.prefetch?.(
      [
        piState.buyer,
        piState.buyerAddress,
        piState.portLoading,
        piState.portDestination,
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
        amountNode.textContent = formatMoney(numberOr(item.qty, 0) * numberOr(item.unitPrice, 0), piState.currency);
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
        const amount = `${CURRENCIES[entry.currency]?.symbol || ''}${formatNumber(entry.total || 0)}`;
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
    piState = { ...defaultState(), ...JSON.parse(JSON.stringify(entry.snapshot)) };
    piState.items = (entry.snapshot.items || []).map((item) => newItem(item));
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
      lines.push(`· ${item.description || '未命名产品'}${item.spec ? `（${item.spec}）` : ''} ${item.qty}${item.unit} × ${formatMoney(item.unitPrice, piState.currency)} = ${formatMoney(item.amount, piState.currency)}`);
    }
    lines.push(`合计：${formatMoney(model.total, piState.currency)}（${model.inWords}）`);
    lines.push(`定金 ${model.depositPct}%：${formatMoney(model.deposit, piState.currency)}；余款 ${round2(100 - model.depositPct)}%：${formatMoney(model.balance, piState.currency)}`);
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
    const L = LABELS[language] || LABELS.en;
    return `<!DOCTYPE html>
<html lang="${language === 'en' ? 'en' : 'zh-CN'}">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(piState.piNo || 'PI')} · ${escapeHtml(L.title)}</title>
<style>${pdfStyles()}${window.YANJIE_PAPER_CSS || ''}
      </style>
</head>
<body>
${buildPaperHtml(language)}
</body>
</html>`;
  }

  function exportBaseName(language) {
    const buyer = (tr(piState.buyer, language) || (language === 'en' ? 'Buyer' : '买方'))
      .replace(/[\\/:*?"<>|]/g, ' ')
      .trim();
    const suffix = language === 'en' ? 'EN' : 'CN';
    return `${piState.piNo || 'PI'}-${buyer}-${suffix}.pdf`;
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
    const scope = elementCache.exportScope.value;
    const languages = scope === 'both' ? ['zh', 'en'] : [scope];
    const documents = languages.map((language) => ({
      html: buildPdfHtml(language),
      fileName: exportBaseName(language),
    }));
    try {
      const result = await window.desktop.exportQuotePdf({ documents });
      if (result?.canceled) return result;
      const folder = String(result.files?.[0]?.path || '').replace(/[\\/][^\\/]+$/, '');
      const folderName = folder ? folder.split(/[\\/]/).filter(Boolean).pop() : '';
      notify(`已导出 PI PDF（${result.files?.length || 0} 个文件${folderName ? ' → ' + folderName : ''}）`, {
        duration: 4600,
      });
      return result;
    } catch (error) {
      notify(error.message || '导出失败');
      return { ok: false, error: String(error && error.message) };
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
    if (!geo || !Combo) return;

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
        renderComputed();
        scheduleSave();
      });
    }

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

    attachGeoCombos();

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
        previewLanguage = button.dataset.piLang === 'en' ? 'en' : 'zh';
        renderPreview();
      });
    }

    els.exportScope?.addEventListener('change', () => {
      const scope = els.exportScope.value;
      const note = document.getElementById('piExportNote');
      if (note) {
        note.textContent =
          scope === 'both' ? '一次生成中文版 + English 版' : scope === 'en' ? '只导出 English 版' : '只导出中文版';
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
      piState.piNo = createPiNo();
      previewLanguage = 'en';
      fillForm();
      renderItems();
      renderComputed();
      saveNow();
      renderLibraryList();
      notify(`已清空，新单号 ${piState.piNo}${keepNo ? '' : ''}`);
    });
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
          piState.buyer,
          piState.buyerAddress,
          piState.portLoading,
          piState.portDestination,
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
    elementCache = getElements();
    ensurePiNo();
    fillForm();
    renderItems();
    renderComputed();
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
      previewLanguage = language === 'en' ? 'en' : 'zh';
      renderPreview();
      return previewLanguage;
    },
    getPreviewText: () => elementCache?.paper?.innerText || '',
    amountInWords,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
