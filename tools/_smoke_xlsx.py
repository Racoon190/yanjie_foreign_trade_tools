import io

p = 'C:/Users/Administrator/AccioWork/2026-12-02-11-17-52-734-121b6da7/repo/electron/main.js'
s = io.open(p, encoding='utf-8').read()

anchor = "  // 导出目录必须默认就绪"
if anchor not in s:
    raise SystemExit('anchor missing')

block = '''  // 真实 PI 的 xlsx 能被当成模板投喂（字段识别 + 文本抽取）
  {
    const sample = path.join(__dirname, '..', 'assets', 'templates', 'sample-pi-isuzu.xlsx');
    try {
      const parsed = await win.webContents.executeJavaScript(
        `window.desktop.parseTemplateFile(${JSON.stringify(sample)})`
      );
      const fields = (parsed && parsed.fields) || {};
      assertions.push({
        name: 'tpl-parse-xlsx',
        ok: Boolean(parsed && parsed.ok && parsed.chars > 200),
        value: { chars: parsed && parsed.chars, fields: Object.keys(fields) },
      });
      console.log('[smoke] check tpl-parse-xlsx: ' + JSON.stringify({ ok: parsed && parsed.ok, chars: parsed && parsed.chars }));
    } catch (error) {
      assertions.push({ name: 'tpl-parse-xlsx', ok: false, error: String(error && error.message) });
    }
  }

  // LOGO 必须出现在报价单 / PI / 出口单据抬头
  await runCheck(
    'brand-logo',
    `(async function () {
      const wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
      const lib = window.YanJieLogos;
      if (!lib) return { ok: false, error: 'no logo module' };
      window.__YJ_TEST__.activate('quote');
      window.PIApp.setTab('quote');
      await wait(250);
      const quote = document.querySelector('#quotePaper .paper-logo');
      window.PIApp.setTab('pi');
      await wait(250);
      const pi = document.querySelector('#piPaper .paper-logo');
      window.PIApp.setTab('doc');
      await wait(250);
      const doc = document.querySelector('#docPaper .paper-logo');
      return { ok: Boolean(quote && pi && doc), quote: Boolean(quote), pi: Boolean(pi), doc: Boolean(doc), id: lib.activeId() };
    })()`
  );

  // 模板包必须能落盘（同事之间互传用）
  {
    const packName = 'smoke-template-pack.json';
    try {
      const res = await win.webContents.executeJavaScript(
        `window.desktop.savePack({ name: ${JSON.stringify(packName)}, text: JSON.stringify({ app: 'YanJieDesk', kind: 'template-pack', version: 1, templates: [] }) })`
      );
      let ok = false;
      let size = 0;
      if (res && res.ok && res.path) {
        ok = fs.existsSync(res.path);
        size = ok ? fs.statSync(res.path).size : 0;
        if (ok) fs.unlinkSync(res.path);
      }
      assertions.push({ name: 'tpl-pack-save', ok: Boolean(ok && size > 20), value: { path: res && res.path, size } });
      console.log('[smoke] check tpl-pack-save: ' + JSON.stringify({ ok, size }));
    } catch (error) {
      assertions.push({ name: 'tpl-pack-save', ok: false, error: String(error && error.message) });
    }
  }

'''

s = s.replace(anchor, block + anchor, 1)
io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('ok')
