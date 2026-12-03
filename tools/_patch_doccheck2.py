import io

p = 'src/doc-check.js'
s = io.open(p, encoding='utf-8').read()

# 金额：报价单总额含折扣，勾稽口径与 PI 不同，不做那条等式
old = """    const expected = round2(model.subtotal + model.freight + model.insurance);
    if (Math.abs(expected - model.total) > 0.02) {"""
new = """    if (model.kind === 'quote') return;
    const expected = round2(model.subtotal + model.freight + model.insurance);
    if (Math.abs(expected - model.total) > 0.02) {"""
assert old in s
s = s.replace(old, new, 1)

# 买卖双方：报价单没有买方地址/电话/邮箱，也没有启运港
old = """  function checkParties(model, out) {
    if (blank(model.buyer)) out.push(issue('error', '买方名称未填', 'PI 与发票都必须有买方抬头', model.kind === 'pi' ? '#piBuyer' : ''));
    else if (blank(model.buyerAddress)) out.push(issue('warn', '买方地址未填', '合同与信用证通常要求完整地址', model.kind === 'pi' ? '#piBuyerAddress' : ''));"""
new = """  function checkParties(model, out) {
    if (blank(model.buyer)) out.push(issue('error', '买方名称未填', 'PI 与发票都必须有买方抬头', model.kind === 'pi' ? '#piBuyer' : ''));
    else if (model.kind !== 'quote' && blank(model.buyerAddress)) {
      out.push(issue('warn', '买方地址未填', '合同与信用证通常要求完整地址', model.kind === 'pi' ? '#piBuyerAddress' : ''));
    }
    if (model.kind === 'quote') {
      if (blank(model.portDestination)) {
        out.push(issue('warn', '目的港未填', 'CIF/CFR 的价格构成依赖目的港', '#quoteDestination'));
      }
      return;
    }"""
assert old in s
s = s.replace(old, new, 1)

# 日期：报价单看报价日期与有效期
old = """  function checkDates(model, out) {
    if (model.kind === 'pi') {"""
new = """  function checkDates(model, out) {
    if (model.kind === 'quote') {
      if (blank(model.date)) out.push(issue('error', '报价日期未填', '有效期从这一天起算', '#quoteDate'));
      if (model.validityDays <= 0) out.push(issue('warn', '有效期天数为 0', '报价当天就失效，客户来不及决策；建议 15–30 天', '#quoteValidity'));
      return;
    }
    if (model.kind === 'pi') {"""
assert old in s
s = s.replace(old, new, 1)

# 包装：只有出口单据才有
old = """  function checkPacking(model, out) {
    if (model.kind === 'pi') return;"""
new = """  function checkPacking(model, out) {
    if (model.kind !== 'doc') return;"""
assert old in s
s = s.replace(old, new, 1)

io.open(p, 'w', encoding='utf-8', newline='\n').write(s)
print('doc-check.js guards patched')
