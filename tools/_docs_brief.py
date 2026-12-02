import io

# --- index.html: 交接资料按钮 + 提示 ---
p = 'src/index.html'
s = io.open(p, encoding='utf-8').read()

old_btn = '<button class="quote-tpl-btn is-primary" id="docExport" type="button">导出 PDF</button>'
new_btn = ('<button class="quote-tpl-btn" id="docBrief" type="button">复制交接资料</button>\n'
           '                         ' + old_btn)
assert old_btn in s
s = s.replace(old_btn, new_btn, 1)

old_chips = '<div class="doc-chips" id="docChips"></div>'
new_chips = ('<div class="doc-chips" id="docChips"></div>\n'
             '                        <p class="doc-handoff-hint">提单、报关单、保险单、产地证由货代、报关行、保险公司、贸促会出具，我们不自己排版；'
             '点「复制交接资料」把托运人、收货人、通知人、货描、件重尺、船期一次复制给对应机构。</p>')
assert old_chips in s
s = s.replace(old_chips, new_chips, 1)

s = s.replace('按 POCIB 实训单据口径整理出口方自己出具的单证：商业发票、装箱单、销售合同、订舱委托书、报关单、投保单、产地证、汇票。买家、货描、金额直接取 PI，只补单号与运输信息。',
              '按纯出口商的最小闭环整理：商业发票、装箱单、商业合同，装船通知与汇票按需出。买家、货描、金额直接取 PI，只补单号与船期。')
io.open(p, 'w', encoding='utf-8', newline='').write(s)

# --- docs.js: 交接资料 ---
p = 'src/docs.js'
s = io.open(p, encoding='utf-8').read()

old_els = "      exportBtn: document.getElementById('docExport'),"
new_els = "      exportBtn: document.getElementById('docExport'),\n      briefBtn: document.getElementById('docBrief'),"
assert old_els in s
s = s.replace(old_els, new_els, 1)

old_bind = "    els.exportBtn?.addEventListener('click', () => {\n      exportPdf();\n    });"
new_bind = ("    els.exportBtn?.addEventListener('click', () => {\n      exportPdf();\n    });\n\n"
            "    els.briefBtn?.addEventListener('click', () => {\n      copyBrief();\n    });")
assert old_bind in s
s = s.replace(old_bind, new_bind, 1)

brief_fn = """
  // 提单 / 报关 / 投保 / 产地证这些不由我们排版，但要一次把数据交清楚。
  function briefText() {
    const d = deal();
    const goods = d.items
      .map((item, index) => `${index + 1}. ${item.description || '-'}${item.spec ? ' / ' + item.spec : ''} | HS ${item.hsCode || '-'} | ${qtyText(item.qty)} ${item.unit} | ${money(item.unitPrice, d.currency)} | ${money(item.amount, d.currency)}`)
      .join('\\n');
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
      'PORT OF LOADING: ' + (d.portLoading || '-') + '   PORT OF DESTINATION: ' + (d.portDestination || '-'),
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
      'ORIGIN: ' + d.originCountry,
    ].join('\\n');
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
"""

anchor = "  /* ---------------- 界面 ---------------- */"
assert anchor in s
s = s.replace(anchor, brief_fn + "\n" + anchor, 1)

s = s.replace("    exportPdf,\n    docs:", "    exportPdf,\n    copyBrief,\n    briefText,\n    docs:", 1)

io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('ok')
