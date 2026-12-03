import io

p = 'electron/main.js'
s = io.open(p, encoding='utf-8').read()

old = """        const payload = {
          name: '图片样张',
          layout: {
            image: 'data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACwAAAAAAQABAAACAkQBADs=',
            width: parsed.width,
            height: parsed.height,
            accent: parsed.accent || '#ffffff',
            blocks: smallBlocks,
            hash: 'smoke-image-sample',
          },
        };"""

new = """        const imageDataUrl = `data:image/png;base64,${fs.readFileSync(sample).toString('base64')}`;
        const payload = {
          name: '图片样张',
          layout: {
            image: imageDataUrl,
            width: parsed.width,
            height: parsed.height,
            accent: parsed.accent || '#ffffff',
            blocks: smallBlocks,
            hash: 'smoke-image-sample',
          },
        };"""

assert old in s
s = s.replace(old, new, 1)

old = """            const quoteNo = (document.getElementById('quoteNo') || {}).value || '';
            lib.removeTemplate(id);"""
new = """            const quoteNo = (document.getElementById('quoteNo') || {}).value || '';
            window.__YJ_IMGTPL_ID__ = id;
            lib.removeTemplate(id);
            delete window.__YJ_IMGTPL_ID__;"""
assert old in s
s = s.replace(old, new, 1)

# 截图留证：在移除之前单独截一张
old = """        assertions.push({ name: 'imgtpl-render', ok: Boolean(check && check.ok), value: check });
        console.log('[smoke] check imgtpl-render: ' + JSON.stringify(check));"""
new = """        assertions.push({ name: 'imgtpl-render', ok: Boolean(check && check.ok), value: check });
        console.log('[smoke] check imgtpl-render: ' + JSON.stringify(check));

        // 把图片模板真正铺到纸面上截一张图，作为验收证据
        try {
          await win.webContents.executeJavaScript(
            `(function () {
              const lib = window.YanJieTemplates;
              const id = lib.addImageTemplate(${JSON.stringify(payload)});
              lib.setActive('quote', id);
              window.YanJieImageTpl.paint('quote');
              return true;
            })()`
          );
          await delay(400);
          const shot = await win.webContents.capturePage();
          fs.writeFileSync(path.join(SMOKE_DIR, 'imgtpl-quote.png'), shot.toPNG());
          await win.webContents.executeJavaScript(
            `(function () {
              const lib = window.YanJieTemplates;
              lib.removeTemplate(lib.activeFor('quote'));
              lib.setActive('quote', 'classic');
              window.YanJieImageTpl.paint('quote');
              return true;
            })()`
          );
          console.log('[smoke] imgtpl screenshot written');
        } catch (error) {
          console.error('[smoke] imgtpl screenshot failed:', error.message);
        }"""
assert old in s
s = s.replace(old, new, 1)

io.open(p, 'w', encoding='utf-8', newline='\n').write(s)
print('smoke screenshot patch applied')
