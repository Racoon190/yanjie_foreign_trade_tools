import io

p = 'src/docs.js'
s = io.open(p, encoding='utf-8').read()


def drop(start, end, label):
    global s
    a = s.find(start)
    if a < 0:
        raise SystemExit('missing start: ' + label)
    b = s.find(end, a)
    if b < 0:
        raise SystemExit('missing end: ' + label)
    s = s[:a] + s[b:]


# 1) 单据清单收成「5 + 1」：报价单与 PI 在各自页签，这里放 SC / CI / PL / 装船通知 / 汇票
old_docs = s[s.find('  const DOCS = ['):s.find('  ];', s.find('  const DOCS = [')) + 4]
new_docs = """  const DOCS = [
    { id: 'ci', mark: 'CI', zh: '商业发票', en: 'COMMERCIAL INVOICE', file: 'CI' },
    { id: 'pl', mark: 'PL', zh: '装箱单', en: 'PACKING LIST', file: 'PL' },
    { id: 'sc', mark: 'SC', zh: '商业合同', en: 'SALES CONTRACT', file: 'SC' },
    { id: 'sa', mark: 'SA', zh: '装船通知', en: 'SHIPPING ADVICE', file: 'SA' },
    { id: 'draft', mark: 'DR', zh: '汇票', en: 'BILL OF EXCHANGE', file: 'DRAFT' },
  ];"""
s = s.replace(old_docs, new_docs, 1)

# 2) 去掉由货代 / 报关行 / 保险公司 / 贸促会出具的单据
drop('  function buildBooking(d) {', '  function buildDraft(d) {', 'booking/customs/insurance/co')

# 3) 登记表跟着改
old_builders = s[s.find('  const BUILDERS = {'):s.find('  };', s.find('  const BUILDERS = {')) + 4]
new_builders = """  function buildSA(d) {
    const eta = state.x.eta ? dateText(state.x.eta) : '';
    return wrap('sa', `
      ${head(d.seller, 'SA', 'SHIPPING ADVICE', '装船通知')}
      ${parties(d)}
      <div class="doc-grid">
        ${metaRow('Invoice No.', d.invoiceNo)}
        ${metaRow('Contract No.', d.contractNo)}
        ${metaRow('B/L No.', d.blNo || '—')}
        ${metaRow('Vessel / Voyage', [d.vessel, d.voyage].filter(Boolean).join(' / ') || '—')}
        ${metaRow('Port of loading', d.portLoading || '—')}
        ${metaRow('Port of destination', d.portDestination || '—')}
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
  };"""
s = s.replace(old_builders, new_builders, 1)

# 4) 字段分组：去掉保险 / 产地证，补 ETA 与提单号说明
old_fields = s[s.find('  const FIELDS = ['):s.find('  ];', s.find('  const FIELDS = [')) + 4]
new_fields = """  const FIELDS = [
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
  ];"""
s = s.replace(old_fields, new_fields, 1)

# 5) 汇票不带保险/产地证字段
s = s.replace("      coverage: x.coverage || (pi.tradeTerm === 'CIF' || pi.tradeTerm === 'CIP' ? 'ICC(A) + WAR RISK' : ''),\n",
              "      coverage: x.coverage || (pi.tradeTerm === 'CIF' || pi.tradeTerm === 'CIP' ? 'ICC(A) + WAR RISK' : ''),\n      eta: x.eta || '',\n")

io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('ok')
