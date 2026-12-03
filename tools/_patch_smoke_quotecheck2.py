import io

p = 'electron/main.js'
s = io.open(p, encoding='utf-8').read()

start = s.index("  // 报价单也能自检：")
end = s.index("  // 真实缺陷回归：Electron 45 没有 File.path")

block = """  // 报价单也能自检：走 UI 路径跑一遍，并直接验两条规则（有效期 / 单号格式），
  // 同时确认报价单不会误报只有出口单据才有的 ETD、收货人这类条目
  await runCheck(
    'doc-check-quote',
    `(async function () {
      if (window.PIApp && window.PIApp.setTab) window.PIApp.setTab('quote');
      const btn = document.getElementById('quoteCheckDoc');
      const bound = Boolean(btn && btn.dataset.bound === '1');
      const res = await window.DocCheck.run('quote');
      const box = document.getElementById('quoteCheckResult');
      const titles = (res.issues || []).map(function (row) { return row.title; });
      const rendered = Boolean(box && !box.hidden && box.innerHTML.length > 40);
      const docOnly = titles.some(function (title) {
        return title.indexOf('ETD') >= 0 || title.indexOf('收货人') >= 0 || title.indexOf('毛重') >= 0;
      });
      const model = window.DocCheck.quoteModel();
      const zeroValidity = window.DocCheck.rulesFor(Object.assign({}, model, { validityDays: 0 })).some(
        function (row) { return row.title.indexOf('有效期天数为 0') >= 0; }
      );
      const badNo = window.DocCheck.rulesFor(Object.assign({}, model, { quoteNo: 'YJ-001' })).some(
        function (row) { return row.title.indexOf('报价单号不是标准格式') >= 0; }
      );
      return {
        ok: bound && rendered && !docOnly && zeroValidity && badNo,
        bound: bound,
        rendered: rendered,
        docOnly: docOnly,
        zeroValidity: zeroValidity,
        badNo: badNo,
        count: titles.length,
        titles: titles.slice(0, 5),
        label: res && res.issues ? 'quote' : '',
      };
    })()`
  );

"""

s = s[:start] + block + s[end:]
io.open(p, 'w', encoding='utf-8', newline='\n').write(s)
print('quote check assertion rewritten')
