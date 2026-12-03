import io

p = 'electron/main.js'
s = io.open(p, encoding='utf-8').read()

anchor = """  // LOGO 必须出现在报价单 / PI / 出口单据抬头"""

block = """  // 图生模板：一张单据照片 → 版式块 + 字段绑定 → 能真的铺到纸面上
  {
    const sample = path.join(__dirname, '..', 'tools', 'sample-quotation.png');
    try {
      const parsed = await parseImageTemplate(sample);
      assertions.push({
        name: 'tpl-parse-image',
        ok: Boolean(parsed && parsed.ok && (parsed.blocks || []).length >= 15),
        value: {
          blocks: parsed && parsed.blocks ? parsed.blocks.length : 0,
          recognised: parsed && parsed.recognised,
          ocrWords: parsed && parsed.ocr,
          size: parsed && parsed.width ? `${parsed.width}x${parsed.height}` : '',
        },
      });
      console.log(
        '[smoke] check tpl-parse-image: ' +
          JSON.stringify({ ok: parsed && parsed.ok, blocks: parsed && parsed.blocks && parsed.blocks.length })
      );

      if (parsed && parsed.ok) {
        const smallBlocks = (parsed.blocks || [])
          .filter((block) => block.label || block.field)
          .slice(0, 6)
          .map((block, index) => ({ ...block, field: index === 0 ? 'docNo' : '' }));
        const payload = {
          name: '图片样张',
          layout: {
            image: 'data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACwAAAAAAQABAAACAkQBADs=',
            width: parsed.width,
            height: parsed.height,
            accent: parsed.accent || '#ffffff',
            blocks: smallBlocks,
            hash: 'smoke-image-sample',
          },
        };
        const check = await win.webContents.executeJavaScript(
          `(function () {
            const lib = window.YanJieTemplates;
            const payload = ${JSON.stringify(payload)};
            const before = lib.activeFor('quote');
            const id = lib.addImageTemplate(payload);
            lib.setActive('quote', id);
            window.YanJieImageTpl.paint('quote');
            const paper = document.getElementById('quotePaper');
            const stage = paper.querySelector('.imgtpl-stage');
            const bound = paper.querySelector('.imgtpl-block');
            const text = bound ? bound.textContent.trim() : '';
            const quoteNo = (document.getElementById('quoteNo') || {}).value || '';
            lib.removeTemplate(id);
            lib.setActive('quote', before);
            window.YanJieImageTpl.paint('quote');
            const cleared = !document.querySelector('.quote-paper .imgtpl-stage');
            return {
              ok: Boolean(stage && bound && text && text === quoteNo && cleared),
              blocks: document.querySelectorAll('.imgtpl-block').length,
              boundText: text,
              quoteNo: quoteNo,
              cleared: cleared,
            };
          })()`
        );
        assertions.push({ name: 'imgtpl-render', ok: Boolean(check && check.ok), value: check });
        console.log('[smoke] check imgtpl-render: ' + JSON.stringify(check));
      }
    } catch (error) {
      assertions.push({ name: 'tpl-parse-image', ok: false, error: String(error && error.message) });
      console.error('[smoke] tpl-parse-image failed:', error.message);
    }
  }

  // LOGO 必须出现在报价单 / PI / 出口单据抬头"""

assert anchor in s
s = s.replace(anchor, block, 1)

io.open(p, 'w', encoding='utf-8', newline='\n').write(s)
print('smoke assertions added')
