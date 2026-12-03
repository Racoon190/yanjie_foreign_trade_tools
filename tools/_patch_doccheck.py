import io

p = 'src/doc-check.js'
s = io.open(p, encoding='utf-8').read()

# 1) quoteModel
old = """  function docModel(docId) {"""
new = """  function quoteModel() {
    const data = window.QuoteApp?.getData?.() || {};
    const computed = window.QuoteApp?.getComputed?.() || {};
    const items = Array.isArray(computed.items) ? computed.items : [];
    return {
      kind: 'quote',
      label: '报价单',
      buyer: data.customer || '',
      buyerAddress: '',
      buyerContact: data.contact || '',
      buyerPhone: '',
      buyerEmail: '',
      items,
      currency: data.currency || 'USD',
      subtotal: round2(computed.subtotal),
      freight: round2(computed.freightIncluded),
      insurance: round2(computed.insuranceIncluded),
      total: round2(computed.total),
      term: String(data.tradeTerm || 'FOB').toUpperCase(),
      portLoading: '',
      portDestination: data.destination || '',
      piNo: data.quoteNo || '',
      quoteNo: data.quoteNo || '',
      date: data.date || '',
      validityDays: num(data.validityDays),
      validUntil: computed.validUntil || '',
      rate: num(computed.rate),
      grossProfit: computed.grossProfit,
      grossMargin: computed.grossMargin,
      belowCostCount: num(computed.belowCostCount),
      tradeTermRule: computed.termRule || {},
      source: 'quote',
    };
  }

  function docModel(docId) {"""
assert old in s
s = s.replace(old, new, 1)

# 2) 明细：单位、HS
old = """      if (num(item.qty) <= 0) out.push(issue('error', `第 ${no} 行数量为 0`, '数量必须有值', ''));
      if (num(item.unitPrice) <= 0) out.push(issue('warn', `第 ${no} 行单价为 0`, '免费样品请在备注里说明，否则客户会认为漏报价', ''));"""
new = """      if (num(item.qty) <= 0) out.push(issue('error', `第 ${no} 行数量为 0`, '数量必须有值', ''));
      if (blank(item.unit)) out.push(issue('warn', `第 ${no} 行没有计量单位`, '客户按 PCS / SET / UNIT 下单，缺单位容易产生歧义', ''));
      if (num(item.unitPrice) <= 0) out.push(issue('warn', `第 ${no} 行单价为 0`, '免费样品请在备注里说明，否则客户会认为漏报价', ''));
      const hs = String(item.hsCode || '').replace(/\\s|\\./g, '');
      if (hs && !/^\\d{4,10}$/.test(hs)) {
        out.push(issue('warn', `第 ${no} 行 HS 编码位数可疑`, `"${item.hsCode}" 去掉点和空格后为 ${hs.length} 位，中国海关口径通常是 10 位`, ''));
      }
      const qty = num(item.qty);
      const price = num(item.unitPrice);
      if (qty > 0 && price > 0 && item.amount != null && Math.abs(round2(qty * price) - round2(item.amount)) > 0.02) {
        out.push(issue('error', `第 ${no} 行金额与数量×单价不符`, `${qty} × ${price} = ${round2(qty * price)}，行金额写的是 ${round2(item.amount)}`, ''));
      }"""
assert old in s
s = s.replace(old, new, 1)

# 3) 港口与术语口径
old = """    if (blank(model.portLoading)) out.push(issue('warn', '装运港未填', '提单与报关都要用', model.kind === 'pi' ? '#piPortLoading' : ''));"""
new = """    if (['FOB', 'FCA', 'EXW'].includes(model.term) && blank(model.portLoading) && !blank(model.portDestination)) {
      out.push(
        issue(
          'warn',
          `${model.term} 只到装运港，却只填了目的港`,
          `当前目的港「${model.portDestination}」。${model.term} 的价格在装运港交货即完成，客户看到会以为含到目的港运费；要么补启运港，要么改成 CIF/CFR`,
          model.kind === 'pi' ? '#piPortLoading' : ''
        )
      );
    }
    if (blank(model.portLoading)) out.push(issue('warn', '装运港未填', '提单与报关都要用', model.kind === 'pi' ? '#piPortLoading' : ''));"""
assert old in s
s = s.replace(old, new, 1)

# 4) 单号：新编号规则 + 报价单
old = """      if (blank(model.piNo)) out.push(issue('error', 'PI 单号未生成', '导出文件按单号命名，便于检索', '#piNo'));
      else if (!/^PI-\\d{8}-\\d{3}$/.test(model.piNo)) {
        out.push(issue('warn', 'PI 单号不是标准格式', '建议 PI-YYYYMMDD-NNN，客户回头查附件时好认', '#piNo'));
      }
      return;"""
new = """      if (blank(model.piNo)) out.push(issue('error', 'PI 单号未生成', '导出文件按单号命名，便于检索', '#piNo'));
      else if (!/^(WANCHI-?)?PI-?\\d{8}-?\\d{3}$/i.test(model.piNo)) {
        out.push(issue('warn', 'PI 单号不是标准格式', '建议 WANCHI-PI-YYYYMMDD-NNN，客户回头查附件时好认', '#piNo'));
      }
      return;
    }
    if (model.kind === 'quote') {
      const no = model.quoteNo || '';
      if (blank(no)) out.push(issue('error', '报价单号未生成', '导出与回查都靠这个号', '#quoteNo'));
      else if (!/^(WANCHI-?)?Q-?\\d{8}-?\\d{3}$/i.test(no)) {
        out.push(issue('warn', '报价单号不是标准格式', '建议 WANCHI-Q-YYYYMMDD-NNN', '#quoteNo'));
      }
      return;"""
assert old in s
s = s.replace(old, new, 1)

# 5) 定金比例与定金金额
old = """    if (Math.abs(round2(deposit + balance) - total) > 0.02) {"""
new = """    const expectedDeposit = round2((total * depositPct) / 100);
    if (depositPct > 0 && depositPct < 100 && Math.abs(expectedDeposit - deposit) > 0.02) {
      out.push(
        issue(
          'error',
          '定金比例与定金金额不一致',
          `${depositPct}% × ${money(total, model.currency)} = ${money(expectedDeposit, model.currency)}，单据上写的是 ${money(deposit, model.currency)}`,
          '#piDepositPct'
        )
      );
    }
    if (Math.abs(round2(deposit + balance) - total) > 0.02) {"""
assert old in s
s = s.replace(old, new, 1)

# 6) 报价单专属：汇率 / 毛利 / 有效期
old = """  function rulesFor(model) {"""
new = """  function checkQuoteExtras(model, out) {
    if (model.kind !== 'quote') return;
    if (!(model.rate > 0) && model.currency !== 'CNY') {
      out.push(issue('error', '汇率为 0', '没有汇率就没法把人民币成本换成外币报价', '#quoteRate'));
    }
    if (num(model.belowCostCount) > 0) {
      out.push(issue('warn', '有低于成本的报价行', `${model.belowCostCount} 行的报价低于成本价，确认是有意让价还是漏算费用`, ''));
    }
    if (model.grossProfit != null && num(model.grossProfit) < 0) {
      out.push(issue('error', '整单毛利为负', `当前毛利 ${money(model.grossProfit, model.currency)}，发出去就是亏`, '#quoteMetricProfit'));
    }
    if (model.validityDays <= 0) {
      out.push(issue('warn', '有效期天数为 0', '报价当天就失效，客户来不及决策；建议 15–30 天', '#quoteValidity'));
    }
    if (blank(model.buyerContact)) {
      out.push(issue('warn', '客户联系人未填', '报价单抬头只有公司名，客户内部流转时对不上人', '#quoteContact'));
    }
  }

  function rulesFor(model) {"""
assert old in s
s = s.replace(old, new, 1)

old = """    checkConsistency(model, out);
"""
new = """    checkConsistency(model, out);
    checkQuoteExtras(model, out);
"""
assert old in s
s = s.replace(old, new, 1)

# 7) run / bind 支持 quote
old = """  async function run(kind, options = {}) {
    const model = kind === 'pi' ? piModel() : docModel(options.docId || window.DocApp?.getDocId?.());
    const container = document.getElementById(kind === 'pi' ? 'piCheckResult' : 'docCheckResult');
    const button = document.getElementById(kind === 'pi' ? 'piCheckDoc' : 'docCheck');"""
new = """  const RESULT_ID = { quote: 'quoteCheckResult', pi: 'piCheckResult', doc: 'docCheckResult' };
  const BUTTON_ID = { quote: 'quoteCheckDoc', pi: 'piCheckDoc', doc: 'docCheck' };

  async function run(kind, options = {}) {
    const model =
      kind === 'pi' ? piModel() : kind === 'quote' ? quoteModel() : docModel(options.docId || window.DocApp?.getDocId?.());
    const container = document.getElementById(RESULT_ID[kind] || RESULT_ID.doc);
    const button = document.getElementById(BUTTON_ID[kind] || BUTTON_ID.doc);"""
assert old in s
s = s.replace(old, new, 1)

old = """  function bind() {
    const piBtn = document.getElementById('piCheckDoc');
    const docBtn = document.getElementById('docCheck');
    if (piBtn && piBtn.dataset.bound !== '1') {
      piBtn.dataset.bound = '1';
      piBtn.addEventListener('click', () => run('pi'));
    }"""
new = """  function bind() {
    const quoteBtn = document.getElementById('quoteCheckDoc');
    const piBtn = document.getElementById('piCheckDoc');
    const docBtn = document.getElementById('docCheck');
    if (quoteBtn && quoteBtn.dataset.bound !== '1') {
      quoteBtn.dataset.bound = '1';
      quoteBtn.addEventListener('click', () => run('quote'));
    }
    if (piBtn && piBtn.dataset.bound !== '1') {
      piBtn.dataset.bound = '1';
      piBtn.addEventListener('click', () => run('pi'));
    }"""
assert old in s
s = s.replace(old, new, 1)

# 8) 导出 quoteModel
old = """  window.DocCheck = { run, bind, rulesFor, piModel, docModel, compact };"""
new = """  window.DocCheck = { run, bind, rulesFor, piModel, quoteModel, docModel, compact };"""
assert old in s
s = s.replace(old, new, 1)

io.open(p, 'w', encoding='utf-8', newline='\n').write(s)
print('doc-check.js patched')
