import io

p = 'electron/main.js'
s = io.open(p, encoding='utf-8').read()

anchor = """  // 真实缺陷回归：Electron 45 没有 File.path，模板选择必须经 webUtils 才能拿到路径"""

block = """  // 报价单也能自检：把有效期改成 0 应当被本地规则抓到，且结果面板真的渲染出来
  await runCheck(
    'doc-check-quote',
    `(async function () {
      if (window.PIApp && window.PIApp.setTab) window.PIApp.setTab('quote');
      const input = document.getElementById('quoteValidity');
      const before = input ? input.value : '';
      if (input) {
        input.value = '0';
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      const res = await window.DocCheck.run('quote');
      const box = document.getElementById('quoteCheckResult');
      const titles = (res.issues || []).map(function (row) { return row.title; });
      const hit = titles.some(function (title) { return title.indexOf('有效期天数为 0') >= 0; });
      const rendered = Boolean(box && !box.hidden && box.innerHTML.length > 40);
      const badPiRule = titles.some(function (title) { return title.indexOf('PI 单号') >= 0; });
      if (input) {
        input.value = before;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      return {
        ok: hit && rendered && !badPiRule,
        hit: hit,
        rendered: rendered,
        count: titles.length,
        titles: titles.slice(0, 6),
      };
    })()`
  );

  // 真实缺陷回归：Electron 45 没有 File.path，模板选择必须经 webUtils 才能拿到路径"""

assert anchor in s
s = s.replace(anchor, block, 1)
io.open(p, 'w', encoding='utf-8', newline='\n').write(s)
print('quote check assertion added')
