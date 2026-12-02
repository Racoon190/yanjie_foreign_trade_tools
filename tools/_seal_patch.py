import io

root = 'C:/Users/Administrator/AccioWork/2026-12-02-11-17-52-734-121b6da7/repo/'


def patch(path, pairs):
    p = root + path
    s = io.open(p, encoding='utf-8').read()
    for old, new, label in pairs:
        if old not in s:
            raise SystemExit('missing in %s: %s' % (path, label))
        s = s.replace(old, new, 1)
    io.open(p, 'w', encoding='utf-8', newline='').write(s)


# 1) PI 签字处盖章
patch('src/pi.js', [
    ("""        <div class="paper-sign">
          <span>${escapeHtml(L.forCompany)} ${escapeHtml(seller.company)}</span>
          <i></i>""",
     """        <div class="paper-sign">
          <span>${escapeHtml(L.forCompany)} ${escapeHtml(seller.company)}</span>
          ${window.YanJieSeals ? window.YanJieSeals.html() : ''}
          <i></i>""",
     'pi sign'),
])

# 2) 报价单卖方签字处盖章
patch('src/quote.js', [
    ("""      <footer class="paper-footer">
        <div>
          <span>${escapeHtml(L.sellerSign)}</span>
          <i></i>
        </div>""",
     """      <footer class="paper-footer">
        <div class="paper-sign">
          <span>${escapeHtml(L.sellerSign)}</span>
          ${window.YanJieSeals ? window.YanJieSeals.html() : ''}
          <i></i>
        </div>""",
     'quote sign'),
])

# 3) 出口单据签章处盖章
patch('src/docs.js', [
    ("""  function sign(left, right) {
    return `<footer class="paper-footer">
      <div class="paper-sign"><span>${esc(left)}</span><i></i></div>
      <div class="paper-sign"><span>${esc(right)}</span><i></i></div>
    </footer>`;
  }""",
     """  function sign(left, right) {
    const seal = window.YanJieSeals ? window.YanJieSeals.html() : '';
    return `<footer class="paper-footer">
      <div class="paper-sign"><span>${esc(left)}</span>${seal}<i></i></div>
      <div class="paper-sign"><span>${esc(right)}</span><i></i></div>
    </footer>`;
  }""",
     'docs sign'),
    # 单据 PDF 样式里补印章
    ("""@media print{body{margin:0;background:#fff}}
`;""",
     """@media print{body{margin:0;background:#fff}}
.paper-seal{position:absolute;right:.4em;top:-2.4em;width:8.6em;mix-blend-mode:multiply;opacity:.9;pointer-events:none;}
.paper-sign{position:relative;}
`;""",
     'docs pdf seal css'),
    # 屏幕样式
    (""".doc-paper .paper-sign{flex:1;min-width:0;}""",
     """.doc-paper .paper-sign{flex:1;min-width:0;position:relative;}
.doc-paper .paper-seal{position:absolute;right:.4em;top:-1.8em;width:8.6em;mix-blend-mode:multiply;opacity:.9;pointer-events:none;}""",
     'docs screen seal css'),
])

print('ok')
