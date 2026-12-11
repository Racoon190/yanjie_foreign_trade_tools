/* 出口单据中心 —— 参照 POCIB（南京世格）实训单据的字段与版式，只做出口方自己出具/填报的单据。
 * 数据来源：PI 页签里已填的买方、货描、包装、装运、付款与收款行，加上本页的「单据补充信息」。
 * 全部单据共用一套数据，换单据只换版式，不改数据。
 */
(function () {
  'use strict';

  const STORAGE_KEY = 'yanjie:docx:v1';
  const SELLER_KEY = 'yanjie:seller:v1';

  const DOCS = [
    { id: 'ci', mark: 'CI', zh: '商业发票', en: 'COMMERCIAL INVOICE', file: 'CI' },
    { id: 'pl', mark: 'PL', zh: '装箱单', en: 'PACKING LIST', file: 'PL' },
    { id: 'sc', mark: 'SC', zh: '商业合同', en: 'SALES CONTRACT', file: 'SC' },
    { id: 'sa', mark: 'SA', zh: '装船通知', en: 'SHIPPING ADVICE', file: 'SA' },
    { id: 'draft', mark: 'DR', zh: '汇票', en: 'BILL OF EXCHANGE', file: 'DRAFT' },
  ];

  const FIELDS = [
    { group: '单据编号', hint: '不填时自动沿用 PI 单号', fields: [
      { key: 'invoiceNo', label: '发票号', ph: '默认取 PI 单号' },
      { key: 'invoiceDate', label: '发票日期', type: 'date' },
      { key: 'contractNo', label: '合同号', ph: 'SC-20261202-001' },
      { key: 'lcNo', label: '信用证号', ph: '无信用证可留空' },
      { key: 'blNo', label: '提单号', ph: '货代回填后可补' },
    ]},
    { group: '运输', hint: '提单由货代出具，这里只填交接数据', fields: [
      { key: 'vessel', label: '船名', ph: 'COSCO SHIPPING ...' },
      { key: 'voyage', label: '航次', ph: 'V.001E' },
      { key: 'etd', label: '开船日 ETD', type: 'date' },
      { key: 'eta', label: '到港日 ETA', type: 'date' },
      { key: 'consignee', label: '收货人', ph: 'TO ORDER / 买方名称' },
      { key: 'notifyParty', label: '通知人', ph: 'SAME AS CONSIGNEE' },
    ]},
    { group: '包装与重量', fields: [
      { key: 'packageType', label: '包装方式', ph: 'PALLET / CARTON / BULK / UNIT' },
      { key: 'packageCount', label: '件数', type: 'number', ph: '默认取 PI' },
      { key: 'grossWeight', label: '毛重 KGS', type: 'number', ph: '默认取 PI' },
      { key: 'netWeight', label: '净重 KGS', type: 'number', ph: '0' },
      { key: 'measurement', label: '体积 CBM', type: 'number', ph: '默认取 PI' },
    ]},
    { group: '汇票（L/C 或托收时用）', fields: [
      { key: 'draftNo', label: '汇票号', ph: 'DR-20261202-001' },
      { key: 'draftTenor', label: '付款期限', ph: 'AT SIGHT / 30 DAYS AFTER B/L DATE' },
      { key: 'draftPayee', label: '收款人', ph: '卖方或议付行' },
    ]},
  ];

  /* 单据链：SC 取 PI，CI 取 SC，PL / SA / 汇票取 CI。
     后面的单据默认继承前面已填的字段，只有手工改过的才单独存，
     所以「先做 PI，再出后面的单据」时不用从头再填一遍。 */
  const CHAIN = {
    sc: ['pi'],
    ci: ['sc', 'pi'],
    pl: ['ci', 'sc', 'pi'],
    sa: ['ci', 'sc', 'pi'],
    draft: ['ci', 'sc', 'pi'],
  };
  const FIELD_KEYS = FIELDS.reduce((list, group) => list.concat(group.fields.map((f) => f.key)), []);
  const CHAIN_LABEL = { pi: 'PI', sc: '商业合同', ci: '商业发票', pl: '装箱单', sa: '装船通知' };

  const state = {
    docId: 'ci',
    language: 'en',
    base: {},
    docs: {},
    ready: false,
  };

  let els = null;

  /* ---------------- 小工具 ---------------- */

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /* #199 纸面地名：与报价单 / PI 同一份规则，**不在这里另写正则**。
   * 后缀 `(transit)` / `(rail)` / `(river)` / `ICD` 是数据层的内部标记（data-geo 靠它判过境港），
   * 界面留着让用户分辨，纸面必须印裸地名 —— 提单、保险单写的是裸名，多一个括号就是银行挑不符点的入口
   * （CALIBER §3）。规则本体在 doc-sections.js 的 paperPlace()，#191 建的，三张单共用。
   *
   * 只剥显示、不回写：d.portLoading / d.portDestination 原样保留。 */
   /* #240：英文单据走英文地名（`拉各斯` → `Lagos`），中文单据原样。
    * 语种取本模块的 state.language（出口单据只有 zh / en 两档），不额外传参。 */
   function placeText(value, language = state.language) {
     const shared = window.YanJieSections;
     if (shared && typeof shared.paperPlace === 'function') return shared.paperPlace(value, language);
     return String(value == null ? '' : value);
   }

  function num(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
  }

  /* #111 金额只印数字，币种由表头 / 合计行标签里的 ISO 代码承担（避免 C$ 被读成美元）。 */
  function money(value) {
    return num(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function qtyText(value) {
    const n = num(value);
    return Number.isInteger(n) ? String(n) : String(n);
  }

  function dateText(value) {
    const raw = String(value || '').trim();
    if (!raw) return '';
    const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return raw;
    const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
    return `${m[3]} ${months[Number(m[2]) - 1]} ${m[1]}`;
  }

  function today() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  const UNIT_EN = { 台: 'UNIT', 辆: 'UNIT', 套: 'SET', 件: 'PCS', 个: 'PCS', 只: 'PCS', 组: 'SET', 吨: 'TON', 米: 'M', 平方米: 'SQM', 立方米: 'CBM', 张: 'SHEET', 根: 'PCS', 卷: 'ROLL', 箱: 'CASE', 托: 'PALLET', 批: 'LOT' };

  function unitText(unit) {
    const raw = String(unit || '').trim();
    return UNIT_EN[raw] || raw.toUpperCase() || 'PCS';
  }

  function readSeller() {
    try {
      const stored = JSON.parse(window.localStorage.getItem(SELLER_KEY) || 'null');
      if (stored && typeof stored === 'object') return stored;
    } catch {
      /* 用默认值 */
    }
    return window.QuoteApp?.getSellerProfile?.() || {};
  }

  function loadState() {
    let saved = {};
    try {
      const raw = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || 'null');
      if (raw && typeof raw === 'object') saved = raw;
    } catch {
      saved = {};
    }
    // 兼容旧版：扁平字段并进 base，之后的覆盖值放 docs[单据id]
    const flat = {};
    for (const key of Object.keys(saved)) {
      if (key === 'base' || key === 'docs' || key.startsWith('_')) continue;
      flat[key] = saved[key];
    }
    state.base = { ...flat, ...(saved.base && typeof saved.base === 'object' ? saved.base : {}) };
    state.docs = saved.docs && typeof saved.docs === 'object' ? saved.docs : {};
    state.docId = DOCS.some((d) => d.id === saved._docId) ? saved._docId : 'ci';
    state.language = saved._lang === 'zh' ? 'zh' : 'en';
  }

  function saveState() {
    try {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ base: state.base, docs: state.docs, _docId: state.docId, _lang: state.language })
      );
    } catch {
      /* 存不下只丢草稿 */
    }
  }

  function piSnap() {
    try {
      return (window.PIApp && window.PIApp.getData && window.PIApp.getData()) || {};
    } catch {
      return {};
    }
  }

  /* 没填过时按 PI 推出来的值 */
  function fallback(key) {
    const pi = piSnap();
    switch (key) {
      case 'invoiceNo':
        return pi.piNo || '';
      case 'invoiceDate':
        return pi.date || today();
      case 'contractNo':
        return pi.piNo ? String(pi.piNo).replace(/^PI/i, 'SC') : '';
      case 'packageCount':
        return pi.packages ? String(pi.packages) : '';
      case 'grossWeight':
        return pi.grossWeight ? String(pi.grossWeight) : '';
      case 'measurement':
        return pi.volume ? String(pi.volume) : '';
      case 'draftTenor':
        return 'AT SIGHT';
      case 'originCountry':
        // 不再默认中国：出口车有日本原产的，写死就是虚假申报
        return '';
      case 'insuranceRate':
        return '110';
      default:
        return '';
    }
  }

  function ownValue(docId, key) {
    const bag = state.docs[docId];
    if (!bag) return '';
    const value = bag[key];
    return value == null ? '' : String(value);
  }

  /* 当前单据某字段的生效值：本单改过 → 上游改过 → 全局补录 → PI 推导 */
  function effective(docId, key) {
    const own = ownValue(docId, key);
    if (own.trim() !== '') return own;
    for (const up of CHAIN[docId] || []) {
      const upstream = ownValue(up, key);
      if (upstream.trim() !== '') return upstream;
    }
    const base = state.base[key];
    if (base != null && String(base).trim() !== '') return String(base);
    return fallback(key);
  }

  /* 该字段是从哪来的：manual / 上游单据名 / 全局 / PI */
  function sourceOf(docId, key) {
    if (ownValue(docId, key).trim() !== '') return 'manual';
    for (const up of CHAIN[docId] || []) {
      if (ownValue(up, key).trim() !== '') return CHAIN_LABEL[up] || up;
    }
    const base = state.base[key];
    if (base != null && String(base).trim() !== '') return '补录';
    return 'PI';
  }

  function setField(docId, key, value) {
    const inherited = (function () {
      const own = ownValue(docId, key);
      if (own !== '') {
        const keep = own;
        delete state.docs[docId][key];
        const restored = effectiveLocal(docId, key);
        state.docs[docId][key] = keep;
        return restored;
      }
      return effectiveLocal(docId, key);
    })();
    if (String(value) === inherited) {
      if (state.docs[docId]) delete state.docs[docId][key];
      return;
    }
    if (!state.docs[docId]) state.docs[docId] = {};
    state.docs[docId][key] = value;
  }

  function effectiveLocal(docId, key) {
    for (const up of CHAIN[docId] || []) {
      const upstream = ownValue(up, key);
      if (upstream.trim() !== '') return upstream;
    }
    const base = state.base[key];
    if (base != null && String(base).trim() !== '') return String(base);
    return fallback(key);
  }

  function regenerate(docId) {
    if (state.docs[docId]) delete state.docs[docId];
    saveState();
    fillForm();
    renderPreview();
    renderMetrics();
  }

  /* ---------------- 数据装配 ---------------- */

  function deal(docId) {
    const id = docId || state.docId;
    const pi = (window.PIApp && window.PIApp.getData && window.PIApp.getData()) || {};
    const computed = (window.PIApp && window.PIApp.getComputed && window.PIApp.getComputed()) || {};
    const seller = readSeller();
    const currency = pi.currency || 'USD';
    const items = (pi.items || []).map((item, index) => ({
      no: String(index + 1).padStart(2, '0'),
      description: item.description || '',
      spec: item.spec || '',
      hsCode: item.hsCode || '',
      qty: num(item.qty),
      unit: unitText(item.unit),
      unitPrice: num(item.unitPrice),
      amount: num(item.qty) * num(item.unitPrice),
    }));
    const subtotal = computed.subtotal != null ? computed.subtotal : items.reduce((s, i) => s + i.amount, 0);
    // 保险费在 PI 里可能是自动算的，以计算结果为准，别再读回手填的旧值
    const freight = computed.freight != null ? num(computed.freight) : num(pi.freight);
    const insurance = computed.insurance != null ? num(computed.insurance) : num(pi.insurance);
    const total = computed.total != null ? computed.total : subtotal + freight + insurance;
    const x = {};
    for (const key of FIELD_KEYS) x[key] = effective(id, key);
    return {
      pi,
      seller,
      items,
      currency,
      subtotal,
      freight,
      insurance,
      total,
      invoiceNo: x.invoiceNo || pi.piNo || '',
      invoiceDate: x.invoiceDate || pi.date || today(),
      contractNo: x.contractNo || (pi.piNo ? String(pi.piNo).replace(/^PI/, 'SC') : ''),
      lcNo: x.lcNo || '',
      blNo: x.blNo || '',
      customsNo: x.customsNo || '',
      vessel: x.vessel || '',
      voyage: x.voyage || '',
      etd: x.etd || '',
      consignee: x.consignee || '',
      notifyParty: x.notifyParty || '',
      packageType: x.packageType || '',
      packageCount: x.packageCount != null && x.packageCount !== '' ? num(x.packageCount) : num(pi.packages),
      grossWeight: x.grossWeight != null && x.grossWeight !== '' ? num(x.grossWeight) : num(pi.grossWeight),
      netWeight: num(x.netWeight),
      measurement: x.measurement != null && x.measurement !== '' ? num(x.measurement) : num(pi.volume),
      insurer: x.insurer || '',
      insuranceNo: x.insuranceNo || '',
      coverage: x.coverage || (pi.tradeTerm === 'CIF' || pi.tradeTerm === 'CIP' ? 'ICC(A) + WAR RISK' : ''),
      eta: x.eta || '',
      insuranceRate: x.insuranceRate != null && x.insuranceRate !== '' ? num(x.insuranceRate) : 110,
      coNo: x.coNo || '',
      coIssuer: x.coIssuer || '',
      originCountry: x.originCountry || '',
      draftNo: x.draftNo || '',
      draftTenor: x.draftTenor || (String(pi.lcNo || '').trim() ? 'AT SIGHT' : 'AT SIGHT'),
      draftPayee: x.draftPayee || '',
      term: String(pi.tradeTerm || 'FOB').toUpperCase(),
      portLoading: pi.portLoading || '',
      portDestination: pi.portDestination || '',
      payment: pi.payment || '',
      delivery: pi.delivery || '',
      marks: pi.showMarks === false ? '' : pi.marks || 'N/M',
      documents: pi.documents || '',
      warranty: pi.warranty || '',
      bank: seller.bank || {},
      buyer: {
        name: pi.buyer || '',
        address: pi.buyerAddress || '',
        contact: pi.buyerContact || '',
        phone: pi.buyerPhone || '',
        email: pi.buyerEmail || '',
      },
    };
  }

  function sellerBlock(seller) {
    const name = seller.companyEn || seller.company || 'SELLER';
    const bits = [seller.addressEn || seller.address || '', seller.phone || '', seller.email || '', seller.website || ''].filter(Boolean);
    const mark = window.YanJieLogos ? window.YanJieLogos.html('YJ') : '<div class="paper-mark">YJ</div>';
    return `<div class="paper-brand">${mark}<div><strong>${esc(name)}</strong><span>${esc(bits.join(' · '))}</span></div></div>`;
  }

  function head(seller, mark, title, subtitle) {
    return `<header class="paper-header">${sellerBlock(seller)}<div class="paper-title"><h2>${esc(title)}</h2><p>${esc(subtitle)}</p></div></header>`;
  }

  function metaRow(label, value) {
    return `<div class="doc-meta-row"><span>${esc(label)}</span><b>${esc(value || '—')}</b></div>`;
  }

  function parties(d) {
    const buyer = d.buyer;
    return `<div class="paper-meta">
      <div class="paper-meta-left">
        <div class="paper-meta-label">TO / BUYER</div>
        <strong>${esc(buyer.name || '—')}</strong>
        <span>${esc(buyer.address || '')}</span>
        <span>${esc([buyer.contact, buyer.phone, buyer.email].filter(Boolean).join(' · '))}</span>
      </div>
      <div class="paper-meta-right">
        ${metaRow('Invoice No.', d.invoiceNo)}
        ${metaRow('Date', dateText(d.invoiceDate))}
        ${d.contractNo ? metaRow('Contract No.', d.contractNo) : ''}
        ${d.lcNo ? metaRow('L/C No.', d.lcNo) : ''}
      </div>
    </div>`;
  }

  function termsLine(d) {
    const rows = [
      ['Trade Term', d.term],
      ['Payment', d.payment],
      ['Port of loading', placeText(d.portLoading)],
      ['Port of destination', placeText(d.portDestination)],
      ['Vessel / Voyage', [d.vessel, d.voyage].filter(Boolean).join(' / ')],
      ['ETD', dateText(d.etd)],
    ].filter((row) => row[1]);
    return `<div class="doc-terms">${rows
      .map(([k, v]) => `<span><i>${esc(k)}</i>${esc(v)}</span>`)
      .join('')}</div>`;
  }

  function itemsTable(d, withHs) {
    const head = `<thead><tr><th>No.</th><th>Description / Specification</th>${withHs ? '<th>HS Code</th>' : ''}<th>Qty</th><th>Unit</th><th>Unit Price (${esc(d.currency || '')})</th><th>Amount (${esc(d.currency || '')})</th></tr></thead>`;
    const rows = d.items
      .map(
        (item) => `<tr>
          <td>${esc(item.no)}</td>
          <td><b>${esc(item.description || '—')}</b>${item.spec ? `<span class="doc-sub">${esc(item.spec)}</span>` : ''}</td>
          ${withHs ? `<td>${esc(item.hsCode || '—')}</td>` : ''}
          <td class="paper-qty">${esc(qtyText(item.qty))}</td>
          <td class="paper-qty">${esc(item.unit)}</td>
          <td class="paper-money">${esc(money(item.unitPrice, d.currency))}</td>
          <td class="paper-money">${esc(money(item.amount, d.currency))}</td>
        </tr>`
      )
      .join('');
    return `<table class="paper-table">${head}<tbody>${rows}</tbody></table>`;
  }


  function totals(d, rows) {
    return `<div class="paper-total-box">${rows
      .map(
        (row) =>
          `<div class="paper-total-row${row.grand ? ' is-grand' : ''}"><span>${esc(row.label)}</span><strong>${esc(row.value)}</strong></div>`
      )
      .join('')}</div>`;
  }

  function notes(rows) {
    const list = rows.filter((row) => row && row[1] !== undefined && row[1] !== '');
    if (!list.length) return '';
    return `<section class="paper-notes">${list
      .map(([label, value]) => `<p><b>${esc(label)}</b>${esc(value)}</p>`)
      .join('')}</section>`;
  }

  function sign(left, right) {
    const seal = window.YanJieSeals ? window.YanJieSeals.html() : '';
    return `<footer class="paper-footer">
      <div class="paper-sign" style="position:relative"><span>${esc(left)}</span>${seal}<i></i></div>
      <div class="paper-sign" style="position:relative"><span>${esc(right)}</span><i></i></div>
    </footer>`;
  }

  function words(amount, currency) {
    try {
      if (window.PIApp?.amountInWords) {
        const text = String(window.PIApp.amountInWords(amount, currency) || '').trim();
        return text.replace(/^SAY\s+/i, '');
      }
    } catch {
      /* 退回数字 */
    }
    return `${currency} ${money(amount, currency)}`;
  }

  function wrap(id, inner) {
    const active = window.YanJieTemplates?.activeFor?.('doc') || 'classic';
    return `<div class="paper doc-paper" id="docPaper" data-doc="${esc(id)}" data-tpl="${esc(active)}">${inner}</div>`;
  }

  /* ---------------- 各单据 ---------------- */

  function buildCI(d) {
    return wrap('ci', `
      ${head(d.seller, 'CI', 'COMMERCIAL INVOICE', '商业发票')}
      ${parties(d)}
      ${termsLine(d)}
      ${itemsTable(d, true)}
      ${totals(d, [
        { label: `Goods value (${d.currency || ''})`, value: money(d.subtotal) },
        { label: `Freight (${d.currency || ''})`, value: money(d.freight) },
        { label: `Insurance (${d.currency || ''})`, value: money(d.insurance) },
        { label: `TOTAL (${d.currency || ''})`, value: money(d.total), grand: true },
      ])}
      <div class="paper-words"><span>SAY</span><b>${esc(words(d.total, d.currency))}</b></div>
      ${notes([
        ['Shipping marks', d.marks],
        ['Packing', [d.packageCount ? d.packageCount + ' ' + (d.packageType || 'PACKAGES') : '', d.grossWeight ? 'G.W. ' + d.grossWeight + ' KGS' : '', d.measurement ? 'MEAS. ' + d.measurement + ' CBM' : ''].filter(Boolean).join(' · ')],
        ['Payment', d.payment],
        ['Documents', d.documents],
        d.bank.show === false ? null : ['Bank', [d.bank.beneficiary, d.bank.bankName, d.bank.accountNo, d.bank.swift].filter(Boolean).join(' · ')],
      ])}
      ${sign('For and on behalf of the seller', 'Authorized signature')}
    `);
  }

  function buildPL(d) {
    const rows = d.items
      .map(
        (item) => `<tr>
          <td>${esc(item.no)}</td>
          <td><b>${esc(item.description || '—')}</b>${item.spec ? `<span class="doc-sub">${esc(item.spec)}</span>` : ''}</td>
          <td class="paper-qty">${esc(qtyText(item.qty))}</td>
          <td class="paper-qty">${esc(item.unit)}</td>
          <td class="paper-qty">${esc(d.packageType || '—')}</td>
          <td class="paper-qty">${esc(d.netWeight ? String(d.netWeight) : '—')}</td>
          <td class="paper-qty">${esc(d.grossWeight ? String(d.grossWeight) : '—')}</td>
          <td class="paper-qty">${esc(d.measurement ? String(d.measurement) : '—')}</td>
        </tr>`
      )
      .join('');
    return wrap('pl', `
      ${head(d.seller, 'PL', 'PACKING LIST', '装箱单')}
      ${parties(d)}
      ${termsLine(d)}
      <table class="paper-table">
        <thead><tr><th>No.</th><th>Description / Specification</th><th>Qty</th><th>Unit</th><th>Package</th><th>N.W. (KGS)</th><th>G.W. (KGS)</th><th>Meas. (CBM)</th></tr></thead>
        <tbody>${rows}</tbody>
        <tfoot><tr><td colspan="2">TOTAL</td><td class="paper-qty">${esc(qtyText(d.items.reduce((s, i) => s + i.qty, 0)))}</td><td></td><td class="paper-qty">${esc(d.packageCount || '—')}</td><td class="paper-qty">${esc(d.netWeight || '—')}</td><td class="paper-qty">${esc(d.grossWeight || '—')}</td><td class="paper-qty">${esc(d.measurement || '—')}</td></tr></tfoot>
      </table>
      ${notes([
        ['Shipping marks', d.marks],
        ['Packing', d.packageCount ? d.packageCount + ' ' + (d.packageType || 'PACKAGES') : ''],
        ['Remarks', 'All goods are packed in export standard packing.'],
      ])}
      ${sign('For and on behalf of the seller', 'Authorized signature')}
    `);
  }

  function buildSC(d) {
    const clauses = [
      ['Commodity', 'As per the description and specification listed above.'],
      ['Packing', d.packageCount ? `${d.packageCount} ${d.packageType || 'PACKAGES'}, export standard packing.` : 'Export standard packing.'],
      ['Shipment', [d.portLoading ? 'From ' + placeText(d.portLoading) : '', d.portDestination ? 'to ' + placeText(d.portDestination) : '', d.delivery].filter(Boolean).join(', ')],
      ['Payment', d.payment],
      ['Insurance', d.term === 'CIF' || d.term === 'CIP' ? `Covered by the seller for ${d.insuranceRate}% of invoice value, ${d.coverage || 'ICC(A) + WAR RISK'}.` : 'Covered by the buyer.'],
      ['Documents', d.documents],
      ['Inspection', 'The certificate of quality issued by the manufacturer is to be taken as final.'],
      ['Force Majeure', 'The seller shall not be held responsible for delay or non-delivery due to force majeure.'],
      ['Arbitration', 'Disputes shall be settled by arbitration in China.'],
    ];
    return wrap('sc', `
      ${head(d.seller, 'SC', 'SALES CONTRACT', '销售合同')}
      ${parties(d)}
      ${salesClauseBlock(d, clauses)}
      ${itemsTable(d, true)}
      ${totals(d, [
        { label: `Goods value (${d.currency || ''})`, value: money(d.subtotal) },
        { label: `Freight (${d.currency || ''})`, value: money(d.freight) },
        { label: `Insurance (${d.currency || ''})`, value: money(d.insurance) },
        { label: `TOTAL (${d.currency || ''})`, value: money(d.total), grand: true },
      ])}
      <div class="paper-words"><span>SAY</span><b>${esc(words(d.total, d.currency))}</b></div>
      ${notes([['Shipping marks', d.marks]])}
      ${sign('THE SELLER', 'THE BUYER')}
    `);
  }

  function salesClauseBlock(d, clauses) {
    return `<div class="doc-parties">
      <div><i>THE SELLER</i><b>${esc(d.seller.companyEn || d.seller.company || '—')}</b><span>${esc(d.seller.addressEn || d.seller.address || '')}</span></div>
      <div><i>THE BUYER</i><b>${esc(d.buyer.name || '—')}</b><span>${esc(d.buyer.address || '')}</span></div>
    </div>
    <div class="doc-clauses">${clauses
      .filter(([, value]) => value)
      .map(([label, value], index) => `<p><b>${index + 1}. ${esc(label)}</b>${esc(value)}</p>`)
      .join('')}</div>`;
  }

  function buildDraft(d) {
    const payee = d.draftPayee || (d.bank.show === false ? '' : d.bank.beneficiary) || d.seller.companyEn || d.seller.company || '—';
    const payer = d.buyer.name || '—';
    return wrap('draft', `
      ${head(d.seller, 'DR', 'BILL OF EXCHANGE', '汇票')}
      <div class="doc-draft-head">
        ${metaRow('No.', d.draftNo || '—')}
        ${metaRow('Date', dateText(d.invoiceDate))}
      </div>
      <div class="doc-draft-body">
        <p><b>EXCHANGE for ${esc(money(d.total, d.currency))}</b> ${esc(d.currency)}</p>
        <p>${esc(dateText(d.invoiceDate))}, ${esc(d.seller.addressEn || d.seller.address || 'CHINA')}</p>
        <p>At <b>${esc(d.draftTenor || 'AT SIGHT')}</b> sight of this FIRST of Exchange (Second of the same tenor and date being unpaid)
           pay to the order of <b>${esc(payee)}</b> the sum of <b>${esc(words(d.total, d.currency))}</b>.</p>
        <p>Drawn under <b>${esc(d.lcNo || '—')}</b> L/C No. dated ${esc(dateText(d.invoiceDate))}</p>
        <p>To: <b>${esc(payer)}</b><br /><span>${esc(d.buyer.address || '')}</span></p>
      </div>
      ${notes([
        ['Invoice No.', d.invoiceNo],
        ['Contract No.', d.contractNo],
        ['Shipment', [placeText(d.portLoading), placeText(d.portDestination), d.vessel].filter(Boolean).join(' / ')],
      ])}
      ${sign('For and on behalf of the drawer', 'Accepted / Drawee')}
    `);
  }

  function buildSA(d) {
    const eta = d.eta ? dateText(d.eta) : '';
    return wrap('sa', `
      ${head(d.seller, 'SA', 'SHIPPING ADVICE', '装船通知')}
      ${parties(d)}
      <div class="doc-grid">
        ${metaRow('Invoice No.', d.invoiceNo)}
        ${metaRow('Contract No.', d.contractNo)}
        ${metaRow('B/L No.', d.blNo || '—')}
        ${metaRow('Vessel / Voyage', [d.vessel, d.voyage].filter(Boolean).join(' / ') || '—')}
        ${metaRow('Port of loading', placeText(d.portLoading) || '—')}
        ${metaRow('Port of destination', placeText(d.portDestination) || '—')}
        ${metaRow('ETD', dateText(d.etd) || '—')}
        ${metaRow('ETA', eta || '—')}
        ${metaRow('Trade term', d.term)}
        ${metaRow('Invoice value', money(d.total, d.currency))}
      </div>
      ${itemsTable(d, false)}
      ${notes([
        ['Packing', d.packageCount ? `${d.packageCount} ${d.packageType || 'PACKAGES'}, G.W. ${d.grossWeight || '—'} KGS, MEAS. ${d.measurement || '—'} CBM` : ''],
        ['Shipping marks', d.marks],
        ['Insurance', d.term === 'CIF' || d.term === 'CIP' ? `Covered by the seller, ${d.coverage || 'ICC(A) + WAR RISK'}, ${d.insuranceRate}% of invoice value.` : 'Covered by the buyer.'],
        ['Notice', 'This is to advise that the above goods have been shipped. Please arrange insurance/import formalities accordingly.'],
      ])}
      ${sign('For and on behalf of the seller', 'Received by the buyer')}
    `);
  }

  const BUILDERS = {
    ci: buildCI,
    pl: buildPL,
    sc: buildSC,
    sa: buildSA,
    draft: buildDraft,
  };

  /* ---------------- 版式（屏幕与 PDF 共用一份） ---------------- */

  const DOC_CSS = `
/* 屏幕预览按 492px 的纸张宽度排，字号用 em 随基础字号缩放；
   PDF 里把 .doc-paper 的基础字号提到 13px 就是 A4 正常大小。 */
.doc-paper{--doc-ink:#14281f;--doc-line:#d8e2dc;--doc-soft:#f4f8f6;--doc-accent:#0f6b4f;
  background:#fff;color:var(--doc-ink);padding:2.6em 2.4em 2em;font-size:7.8px;line-height:1.55;
  font-family:"Helvetica Neue",Arial,"PingFang SC","Microsoft YaHei",sans-serif;width:100%;}
.doc-paper *{box-sizing:border-box;}
.doc-paper .paper-header{display:flex;justify-content:space-between;align-items:flex-start;gap:1.4em;padding-bottom:1em;border-bottom:2px solid var(--doc-ink);}
.doc-paper .paper-brand{display:flex;gap:.9em;align-items:center;max-width:60%;}
.doc-paper .paper-mark{width:3.2em;height:3.2em;border-radius:.7em;background:var(--doc-ink);color:#fff;display:grid;place-items:center;font-weight:700;font-size:1.25em;flex:0 0 auto;}
.doc-paper .paper-brand strong{display:block;font-size:1.35em;line-height:1.25;}
.doc-paper .paper-brand span{display:block;font-size:.92em;color:#5d7268;margin-top:.2em;}
.doc-paper .paper-title{text-align:right;min-width:0;}
.doc-paper .paper-title h2{margin:0;font-size:1.9em;line-height:1.15;letter-spacing:.08em;text-transform:uppercase;}
.doc-paper .paper-title p{margin:.25em 0 0;font-size:1em;color:#6d8378;letter-spacing:.1em;}
.doc-paper .paper-meta{display:flex;justify-content:space-between;gap:1.6em;margin-top:1.2em;}
.doc-paper .paper-meta-left{max-width:58%;min-width:0;font-size:1em;color:#3d554a;}
.doc-paper .paper-meta-left strong{display:block;font-size:1.15em;color:var(--doc-ink);white-space:normal;overflow:visible;text-overflow:clip;word-break:break-word;}
.doc-paper .paper-meta-left span{display:block;word-break:break-word;}
.doc-paper .paper-meta-label{font-size:.85em;letter-spacing:.12em;color:#8aa196;text-transform:uppercase;}
.doc-paper .paper-meta-right{min-width:34%;}
.doc-paper .doc-meta-row{display:flex;justify-content:space-between;gap:.9em;padding:.25em 0;border-bottom:1px dashed var(--doc-line);font-size:1em;}
.doc-paper .doc-meta-row span{color:#7d9287;white-space:nowrap;}
.doc-paper .doc-meta-row b{font-weight:600;text-align:right;word-break:break-word;}
.doc-paper .doc-terms{display:flex;flex-wrap:wrap;gap:.4em 1.4em;margin:1em 0 .8em;padding:.6em .8em;background:var(--doc-soft);border-radius:.5em;font-size:.98em;}
.doc-paper .doc-terms i{font-style:normal;color:#7d9287;margin-right:.5em;}
.doc-paper .paper-table{width:100%;border-collapse:collapse;margin-top:.9em;table-layout:auto;font-size:1em;}
.doc-paper .paper-table th{background:var(--doc-soft);text-align:left;padding:.55em .45em;border-bottom:1px solid var(--doc-line);font-size:.8em;letter-spacing:0;text-transform:uppercase;color:#4b6157;word-break:keep-all;overflow-wrap:normal;}
.doc-paper .paper-table td{padding:.5em .45em;border-bottom:1px solid var(--doc-line);vertical-align:top;word-break:normal;overflow-wrap:anywhere;}
.doc-paper .paper-table tfoot td{padding:.55em;border-top:1.5px solid var(--doc-ink);font-weight:600;}
.doc-paper .paper-qty{text-align:center;}
.doc-paper .paper-money{text-align:right;white-space:nowrap;}
.doc-paper .doc-sub{display:block;color:#6d8378;font-size:.92em;margin-top:.15em;font-weight:400;}
.doc-paper .paper-total-box{margin-left:auto;margin-top:.9em;width:46%;}
.doc-paper .paper-total-row{display:flex;justify-content:space-between;padding:.28em 0;font-size:1em;border-bottom:1px dashed var(--doc-line);}
.doc-paper .paper-total-row.is-grand{border-top:1.5px solid var(--doc-ink);border-bottom:0;margin-top:.3em;padding-top:.5em;font-size:1.35em;}
.doc-paper .paper-words{margin-top:.9em;padding:.6em .8em;background:var(--doc-soft);border-left:3px solid var(--doc-accent);font-size:.95em;}
.doc-paper .paper-words span{color:#7d9287;margin-right:.6em;letter-spacing:.06em;}
.doc-paper .paper-words b{font-weight:600;}
.doc-paper .paper-notes{margin-top:1em;font-size:.95em;color:#3d554a;}
.doc-paper .paper-notes p{margin:0 0 .3em;display:flex;gap:.6em;}
.doc-paper .paper-notes b{flex:0 0 auto;color:#1d3a2d;}
.doc-paper .paper-footer{display:flex;justify-content:space-between;gap:2em;margin-top:1.6em;padding-top:.8em;border-top:1px solid var(--doc-line);font-size:.92em;color:#5d7268;}
.doc-paper .paper-sign{flex:1;min-width:0;position:relative;}
.doc-paper .paper-seal{position:absolute;right:.4em;top:-1.8em;width:8.6em;mix-blend-mode:multiply;opacity:.9;pointer-events:none;}
.doc-paper .paper-sign i{display:block;margin-top:2em;border-top:1px solid #9fb3a8;}
.doc-paper .doc-parties{display:flex;gap:1.2em;margin-top:1em;font-size:1em;}
.doc-paper .doc-parties>div{flex:1;border:1px solid var(--doc-line);border-radius:.5em;padding:.6em .8em;min-width:0;}
.doc-paper .doc-parties i{display:block;font-style:normal;font-size:.85em;letter-spacing:.1em;color:#8aa196;margin-bottom:.25em;}
.doc-paper .doc-parties b{display:block;font-size:1.1em;word-break:break-word;}
.doc-paper .doc-parties span{display:block;color:#5d7268;word-break:break-word;}
.doc-paper .doc-clauses{margin-top:.9em;font-size:.95em;}
.doc-paper .doc-clauses p{margin:0 0 .25em;display:flex;gap:.5em;}
.doc-paper .doc-clauses b{flex:0 0 auto;}
.doc-paper .doc-grid{display:grid;grid-template-columns:1fr 1fr;gap:0 1.6em;margin-top:1em;}
.doc-paper .doc-draft-head{display:flex;justify-content:space-between;gap:1.6em;margin-top:1.2em;}
.doc-paper .doc-draft-head .doc-meta-row{flex:1;}
.doc-paper .doc-draft-body{margin-top:1.2em;font-size:1em;line-height:1.9;}
.doc-paper .doc-draft-body p{margin:0 0 .8em;}
.doc-paper[data-tpl="graphite"]{--doc-line:#e4e4e4;--doc-soft:#f6f6f6;--doc-accent:#333;--doc-ink:#1b1b1b;}
.doc-paper[data-tpl="graphite"] .paper-table th{background:#fff;border-bottom:1.5px solid #1b1b1b;}
.doc-paper[data-tpl="ocean"]{--doc-ink:#0d2d4a;--doc-line:#d5e2ee;--doc-soft:#f1f6fb;--doc-accent:#0d6efd;}
.doc-paper[data-tpl="ocean"] .paper-table th{background:#0d2d4a;color:#fff;}
.doc-paper[data-tpl="amber"]{--doc-ink:#3a2a12;--doc-line:#e8dcc5;--doc-soft:#fdf6e7;--doc-accent:#b57a12;}
.doc-paper[data-tpl="amber"] .paper-table th{background:#f5e6c8;color:#3a2a12;}
`;

  /* PDF：A4 幅面下把基础字号放大到正常阅读尺寸 */
  const DOC_PDF_CSS = `
@page{size:A4;margin:12mm}
body{margin:0;background:#fff;font-family:"Helvetica Neue",Arial,"PingFang SC","Microsoft YaHei",sans-serif}
.doc-paper{font-size:12.4px;padding:0;}
.doc-paper{box-shadow:none;border:0;border-radius:0;min-height:0;}
@media print{body{margin:0;background:#fff}}
.paper-seal{position:absolute;right:.4em;top:-2.4em;width:8.6em;mix-blend-mode:multiply;opacity:.9;pointer-events:none;}
.paper-sign{position:relative;}
`;

  function injectCss() {
    if (document.getElementById('docStyles')) return;
    const style = document.createElement('style');
    style.id = 'docStyles';
    style.textContent = DOC_CSS;
    document.head.appendChild(style);
  }

  function pdfPage() {
    const d = deal();
    const body = document.getElementById('docPaper')?.outerHTML || BUILDERS[state.docId](d);
    const doc = DOCS.find((item) => item.id === state.docId) || DOCS[0];
    return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8" /><title>${esc(doc.file)} ${esc(d.invoiceNo)}</title><style>
      @page{size:A4;margin:12mm}
      body{margin:0;background:#fff;font-family:"Helvetica Neue",Arial,sans-serif}
      ${DOC_CSS}
      ${DOC_PDF_CSS}
    </style></head><body>${body}</body></html>`;
  }

  /* 把任意一张单据摊平成纯数据，供「检查单据」和聊天「带入单据」使用 */
  function snapshot(docId) {
    const id = BUILDERS[docId] ? docId : state.docId;
    const d = deal(id);
    const doc = DOCS.find((item) => item.id === id) || DOCS[0];
    return {
      docId: id,
      docLabel: doc.zh,
      docEn: doc.en,
      file: doc.file,
      invoiceNo: d.invoiceNo,
      invoiceDate: d.invoiceDate,
      contractNo: d.contractNo,
      lcNo: d.lcNo,
      blNo: d.blNo,
      vessel: d.vessel,
      voyage: d.voyage,
      etd: d.etd,
      eta: d.eta,
      consignee: d.consignee,
      notifyParty: d.notifyParty,
      packageType: d.packageType,
      packageCount: d.packageCount,
      grossWeight: d.grossWeight,
      netWeight: d.netWeight,
      measurement: d.measurement,
      draftNo: d.draftNo,
      draftTenor: d.draftTenor,
      draftPayee: d.draftPayee,
      currency: d.currency,
      subtotal: d.subtotal,
      freight: d.freight,
      insurance: d.insurance,
      total: d.total,
      items: d.items,
      buyer: d.buyer.name,
      buyerAddress: d.buyer.address,
      buyerContact: d.buyer.contact,
      buyerPhone: d.buyer.phone,
      buyerEmail: d.buyer.email,
      buyerContactText: [d.buyer.contact, d.buyer.phone, d.buyer.email].filter(Boolean).join(' · '),
      term: d.term,
      portLoading: d.portLoading,
      portDestination: d.portDestination,
      payment: d.payment,
      delivery: d.delivery,
      marks: d.marks,
      bank: d.bank,
    };
  }

  function fileName() {
    const d = deal();
    const doc = DOCS.find((item) => item.id === state.docId) || DOCS[0];
    const buyer = String(d.buyer.name || 'Buyer').replace(/[\\/:*?"<>|]/g, ' ').trim().slice(0, 40);
    const no = String(d.invoiceNo || doc.file).replace(/[\\/:*?"<>|]/g, ' ').trim();
    return `${doc.file}_${no}_${buyer}_${state.language.toUpperCase()}.pdf`;
  }


  // 提单 / 报关 / 投保 / 产地证这些不由我们排版，但要一次把数据交清楚。
  function briefText() {
    const d = deal();
    const goods = d.items
      .map((item, index) => `${index + 1}. ${item.description || '-'}${item.spec ? ' / ' + item.spec : ''} | HS ${item.hsCode || '-'} | ${qtyText(item.qty)} ${item.unit} | ${money(item.unitPrice, d.currency)} | ${money(item.amount, d.currency)}`)
      .join('\n');
    return [
      'SHIPPER: ' + (d.seller.companyEn || d.seller.company || '-'),
      'ADDRESS: ' + (d.seller.addressEn || d.seller.address || '-'),
      'CONSIGNEE: ' + (d.consignee || d.buyer.name || '-'),
      'NOTIFY PARTY: ' + (d.notifyParty || d.consignee || d.buyer.name || '-'),
      'BUYER: ' + (d.buyer.name || '-') + (d.buyer.address ? ' / ' + d.buyer.address : ''),
      '',
      'INVOICE NO.: ' + (d.invoiceNo || '-') + '   DATE: ' + dateText(d.invoiceDate),
      'CONTRACT NO.: ' + (d.contractNo || '-') + (d.lcNo ? '   L/C NO.: ' + d.lcNo : ''),
      'TERMS: ' + d.term + '   PAYMENT: ' + (d.payment || '-'),
      'PORT OF LOADING: ' + (placeText(d.portLoading) || '-') + '   PORT OF DESTINATION: ' + (placeText(d.portDestination) || '-'),
      'VESSEL / VOYAGE: ' + ([d.vessel, d.voyage].filter(Boolean).join(' / ') || '-'),
      'ETD: ' + (dateText(d.etd) || '-') + '   ETA: ' + (dateText(d.eta) || '-'),
      'B/L NO.: ' + (d.blNo || '-'),
      '',
      'GOODS:',
      goods,
      '',
      'TOTAL: ' + money(d.total, d.currency) + ' ' + d.currency + '  (goods ' + money(d.subtotal, d.currency)
        + (d.freight ? ' + freight ' + money(d.freight, d.currency) : '')
        + (d.insurance ? ' + insurance ' + money(d.insurance, d.currency) : '') + ')',
      'PACKAGES: ' + (d.packageCount || '-') + ' ' + (d.packageType || 'PACKAGES')
        + '   G.W.: ' + (d.grossWeight || '-') + ' KGS   N.W.: ' + (d.netWeight || '-') + ' KGS   MEAS.: ' + (d.measurement || '-') + ' CBM',
      'SHIPPING MARKS: ' + (d.marks || 'N/M'),
      'DOCUMENTS: ' + (d.documents || '-'),
      d.term === 'CIF' || d.term === 'CIP'
        ? 'INSURANCE: ' + (d.coverage || 'ICC(A) + WAR RISK') + ', ' + d.insuranceRate + '% of invoice value, insured by seller'
        : 'INSURANCE: to be covered by the buyer',
      // 原产国为空时不留「ORIGIN: 」这种半截行
      d.originCountry ? 'ORIGIN: ' + d.originCountry : '',
    ].filter(Boolean).join('\n');
  }

  async function copyBrief() {
    const text = briefText();
    try {
      await window.desktop?.copyText?.(text);
      notify('交接资料已复制（托运人 / 收货人 / 货描 / 件重尺 / 船期）', { duration: 3600 });
      return text;
    } catch (error) {
      notify('复制失败：' + ((error && error.message) || error), true);
      return '';
    }
  }

  /* ---------------- 界面 ---------------- */

  function renderChips() {
    if (!els?.chips) return;
    els.chips.innerHTML = DOCS.map(
      (doc) =>
        `<button type="button" class="doc-chip${doc.id === state.docId ? ' is-active' : ''}" data-doc-id="${doc.id}">
          <b>${esc(doc.mark)}</b><span>${esc(doc.zh)}</span>
        </button>`
    ).join('');
  }

  function renderForm() {
    if (!els?.form) return;
    els.form.innerHTML = FIELDS.map(
      (group) => `<section class="quote-section doc-form-group">
        <div class="quote-section-head"><span class="quote-section-index">·</span><div><h3>${esc(group.group)}</h3><p>${esc(group.hint || '按 POCIB 单据字段，留空时导出显示 —')}</p></div></div>
        <div class="quote-form-grid">${group.fields
          .map(
            (field) => `<label class="quote-field doc-field" data-doc-key="${field.key}">
              <span>${esc(field.label)}<em class="doc-flag" data-doc-flag="${field.key}"></em></span>
              <input type="${field.type || 'text'}" data-doc-field="${field.key}" placeholder="${esc(field.ph || '')}" autocomplete="off" />
              <button type="button" class="doc-reset" data-doc-reset="${field.key}" hidden>恢复继承</button>
            </label>`
          )
          .join('')}</div>
      </section>`
    ).join('');
  }

  function fillForm() {
    if (!els?.form) return;
    for (const input of els.form.querySelectorAll('[data-doc-field]')) {
      const key = input.dataset.docField;
      const value = effective(state.docId, key);
      input.value = value;
      paintFlag(key, value);
    }
  }

  /* 字段来源标记：手工改过的显示「已改」，其余显示来自哪张单据 */
  function paintFlag(key, value) {
    if (!els?.form) return;
    const flag = els.form.querySelector('[data-doc-flag="' + key + '"]');
    const reset = els.form.querySelector('[data-doc-reset="' + key + '"]');
    const source = sourceOf(state.docId, key);
    if (flag) {
      flag.textContent = source === 'manual' ? '已改' : '继承 ' + source;
      flag.className = 'doc-flag' + (source === 'manual' ? ' is-manual' : '');
      flag.title =
        source === 'manual'
          ? '这一项在本单据里手工改过，不随上游变化'
          : '这一项来自 ' + source + '，点输入框改成别的值就固定在本单据';
    }
    if (reset) {
      reset.hidden = source !== 'manual';
      if (value === '' && source === 'manual') reset.hidden = true;
    }
  }

  function renderPreview() {
    if (!els?.paper) return;
    const d = deal();
    const builder = BUILDERS[state.docId] || buildCI;
    els.paper.innerHTML = builder(d);
    const doc = DOCS.find((item) => item.id === state.docId) || DOCS[0];
    if (els.label) els.label.textContent = `${doc.zh} · ${doc.en}`;
  }

  function render() {
    renderChips();
    fillForm();
    renderPreview();
    renderMetrics();
  }

  function renderMetrics() {
    const d = deal();
    if (els?.metricTotal) els.metricTotal.textContent = money(d.total, d.currency);
    if (els?.metricItems) els.metricItems.textContent = `${d.items.length} 行货描`;
    if (els?.metricDocs) els.metricDocs.textContent = `${DOCS.length} 种出口单据`;
  }

  async function exportPdf() {
    const d = deal();
    if (!d.buyer.name) {
      notify('请先在 PI 页签填买方名称', true);
      return false;
    }
    if (!d.items.length) {
      notify('至少一行产品', true);
      return false;
    }
    const payload = { documents: [{ html: pdfPage(), fileName: fileName() }] };
    const result = await window.desktop?.exportQuotePdf?.(payload);
    if (!result || result.canceled) return false;
    if (!result.ok) {
      notify('导出失败：' + (result.message || '未知错误'), true);
      return false;
    }
    const folder = String(result.files?.[0]?.path || '').replace(/[\\/][^\\/]+$/, '');
    const name = folder.split(/[\\/]/).filter(Boolean).pop();
    notify(`已导出${(DOCS.find((x) => x.id === state.docId) || DOCS[0]).zh}（→ ${name || '导出目录'}）`, { duration: 4200 });
    return true;
  }

  function notify(message, isError) {
    if (window.YanJieToast) {
      window.YanJieToast(message, { error: Boolean(isError) });
      return;
    }
    const toast = document.getElementById('toast');
    const text = document.getElementById('toastText');
    if (!toast || !text) return;
    text.textContent = message;
    toast.classList.toggle('is-error', Boolean(isError));
    toast.hidden = false;
    window.clearTimeout(notify.timer);
    notify.timer = window.setTimeout(() => {
      toast.hidden = true;
    }, 3200);
  }

  function init() {
    injectCss();
    els = {
      chips: document.getElementById('docChips'),
      form: document.getElementById('docFormGrid'),
      paper: document.getElementById('docPaperHost'),
      label: document.getElementById('docPreviewLabel'),
      metricTotal: document.getElementById('docMetricTotal'),
      metricItems: document.getElementById('docMetricItems'),
      metricDocs: document.getElementById('docMetricDocs'),
      exportBtn: document.getElementById('docExport'),
      briefBtn: document.getElementById('docBrief'),
      regenBtn: document.getElementById('docRegen'),
      langZh: document.getElementById('docLangZh'),
      langEn: document.getElementById('docLangEn'),
    };
    if (!els.paper) return false;
    loadState();
    renderForm();
    render();

    els.chips?.addEventListener('click', (event) => {
      const chip = event.target.closest('[data-doc-id]');
      if (!chip) return;
      state.docId = chip.dataset.docId;
      saveState();
      render();
    });

    els.form?.addEventListener('input', (event) => {
      const input = event.target.closest('[data-doc-field]');
      if (!input) return;
      const key = input.dataset.docField;
      setField(state.docId, key, input.value);
      saveState();
      paintFlag(key, input.value);
      renderPreview();
      renderMetrics();
    });

    els.form?.addEventListener('click', (event) => {
      const reset = event.target.closest('[data-doc-reset]');
      if (!reset) return;
      event.preventDefault();
      const key = reset.dataset.docReset;
      if (state.docs[state.docId]) delete state.docs[state.docId][key];
      saveState();
      fillForm();
      renderPreview();
      notify('已恢复为继承值', { duration: 2000 });
    });

    els.exportBtn?.addEventListener('click', () => {
      exportPdf();
    });

    els.briefBtn?.addEventListener('click', () => {
      copyBrief();
    });

    els.regenBtn?.addEventListener('click', () => {
      const upstream = (CHAIN[state.docId] || []).map((id) => CHAIN_LABEL[id] || id).join(' / ') || 'PI';
      regenerate(state.docId);
      notify('已按 ' + upstream + ' 重新带出本单据，改动都清空了', { duration: 3600 });
    });

    els.langZh?.addEventListener('click', () => setLanguage('zh'));
    els.langEn?.addEventListener('click', () => setLanguage('en'));

    state.ready = true;
    return true;
  }

  function setLanguage(language) {
    state.language = language === 'zh' ? 'zh' : 'en';
    els?.langZh?.classList.toggle('is-active', state.language === 'zh');
    els?.langEn?.classList.toggle('is-active', state.language === 'en');
    saveState();
    renderPreview();
  }

  function setDoc(id) {
    if (!BUILDERS[id]) return false;
    state.docId = id;
    saveState();
    render();
    return true;
  }

  function onShow() {
    if (!state.ready) init();
    render();
  }

  window.DocApp = {
    init,
    onShow,
    setDoc,
    setLanguage,
    getDocId: () => state.docId,
    getState: () => JSON.parse(JSON.stringify(state.docs[state.docId] || {})),
    getEffective: () => {
      const out = {};
      for (const key of FIELD_KEYS) out[key] = effective(state.docId, key);
      return out;
    },
    getSource: (key) => sourceOf(state.docId, key),
    setState: (patch = {}) => {
      state.base = { ...state.base, ...patch };
      saveState();
      render();
      return state.base;
    },
    /* 给测试与「从上游生成」用 */
    setField: (docId, key, value) => {
      setField(docId, key, value);
      saveState();
      fillForm();
      renderPreview();
      return effective(docId, key);
    },
    regenerate,
    chain: CHAIN,
    render,
    build: (id) => (BUILDERS[id || state.docId] || buildCI)(deal(id)),
    snapshot,
    buildPdfHtml: pdfPage,
    exportPdf,
    copyBrief,
    briefText,
    docs: DOCS.map((doc) => ({ id: doc.id, zh: doc.zh, en: doc.en })),
  };
})();
