/* 模板弹窗真实鼠标探针：用 sendInputEvent 在真实坐标上点击，
   而不是 element.click()（后者会绕过命中测试，掩盖遮罩层拦截问题）。 */
const { app, BrowserWindow } = require('electron');
const path = require('path');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    show: true,
    frame: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'electron', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true,
      backgroundThrottling: false,
    },
  });
  const errors = [];
  win.webContents.on('console-message', (event) => {
    const msg = typeof event === 'object' && event.message ? event.message : '';
    if (/error|failed|unavailable/i.test(msg)) errors.push(msg.slice(0, 240));
  });

  await win.loadFile(path.join(__dirname, '..', 'src', 'index.html'));
  for (let i = 0; i < 40; i += 1) {
    const ready = await win.webContents.executeJavaScript(
      'Boolean(window.__YJ_TEST__ && window.__YJ_TEST__.isReady())'
    );
    if (ready) break;
    await sleep(500);
  }
  await win.webContents.executeJavaScript(`window.__YJ_TEST__.activate('quote')`);
  await sleep(800);
  await win.webContents.executeJavaScript(`
    (function () {
      const tab = document.querySelector('[data-quote-tab="pi"]');
      if (tab) tab.click();
    })()
  `);
  await sleep(800);

  const rectOf = (sel) =>
    win.webContents.executeJavaScript(`
      (function () {
        const el = document.querySelector(${JSON.stringify(sel)});
        if (!el) return null;
        const r = el.getBoundingClientRect();
        const cx = Math.round(r.x + r.width / 2);
        const cy = Math.round(r.y + r.height / 2);
        const top = document.elementFromPoint(cx, cy);
        return {
          x: cx, y: cy, w: Math.round(r.width), h: Math.round(r.height),
          visible: r.width > 0 && r.height > 0,
          topTag: top ? top.tagName : null,
          topId: top ? top.id : '',
          topClass: top ? String(top.className).slice(0, 60) : '',
          isSelfOrChild: Boolean(el.contains(top) || el === top),
          pointerEvents: getComputedStyle(el).pointerEvents,
          disabled: Boolean(el.disabled),
        };
      })()
    `);

  async function realClick(sel, label) {
    const r = await rectOf(sel);
    if (!r) {
      console.log(`CLICK ${label}: MISSING ${sel}`);
      return null;
    }
    console.log(`CLICK ${label}: ` + JSON.stringify(r));
    win.webContents.sendInputEvent({ type: 'mouseMove', x: r.x, y: r.y });
    win.webContents.sendInputEvent({ type: 'mouseDown', x: r.x, y: r.y, button: 'left', clickCount: 1 });
    win.webContents.sendInputEvent({ type: 'mouseUp', x: r.x, y: r.y, button: 'left', clickCount: 1 });
    await sleep(700);
    return r;
  }

  const state = () =>
    win.webContents.executeJavaScript(`
      (function () {
        const m = document.getElementById('tplModal');
        const a = document.getElementById('tplAddModal');
        return {
          changeOpen: m ? !m.hidden : null,
          addOpen: a ? !a.hidden : null,
          cards: document.querySelectorAll('#tplGrid .tpl-card').length,
        };
      })()
    `);

  console.log('STATE0 ' + JSON.stringify(await state()));
  await realClick('#piTplChange', 'open-change');
  console.log('STATE1 ' + JSON.stringify(await state()));
  await realClick('#tplClose', 'close-change');
  console.log('STATE2 ' + JSON.stringify(await state()));
  await realClick('#piTplAdd', 'open-add');
  console.log('STATE3 ' + JSON.stringify(await state()));
  await realClick('#tplAddClose', 'close-add');
  console.log('STATE4 ' + JSON.stringify(await state()));
  await realClick('#piTplChange', 'open-change-again');
  await realClick('#tplGrid .tpl-card:nth-child(2)', 'pick-card');
  console.log('STATE5 ' + JSON.stringify(await state()));

  // 弹窗内「＋ 添加模板」
  await realClick('#piTplChange', 'open-change-for-inline');
  await realClick('#tplAddInline', 'inline-add');
  console.log('STATE6 ' + JSON.stringify(await state()));

  // 投喂一个内存文件，确认走完解析 → 表单 → 保存并应用
  const fed = await win.webContents.executeJavaScript(`
    (function () {
      const input = document.getElementById('tplFile');
      const file = new File(['PROFORMA INVOICE\\nBuyer: TEST LLC\\nTotal: USD 1000'], 'sample-pi.csv', { type: 'text/csv' });
      const dt = new DataTransfer();
      dt.items.add(file);
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return { files: input.files.length };
    })()
  `);
  console.log('FED ' + JSON.stringify(fed));
  await sleep(1200);
  console.log('FORM ' + JSON.stringify(await win.webContents.executeJavaScript(`
    (function () {
      const form = document.getElementById('tplForm');
      return {
        formOpen: form ? !form.hidden : null,
        name: document.getElementById('tplName').value,
        note: document.getElementById('tplParseNote').textContent.slice(0, 60),
      };
    })()
  `)));

  // 模板切换不能丢已填数据
  await win.webContents.executeJavaScript(`
    (function () {
      document.getElementById('tplCancel').click();
    })()
  `);
  const fill = await win.webContents.executeJavaScript(`
    (function () {
      const buyer = document.getElementById('piBuyer') || document.getElementById('piCustomer');
      if (buyer) { buyer.value = 'PROBE BUYER LLC'; buyer.dispatchEvent(new Event('input', { bubbles: true })); }
      return { field: buyer ? buyer.id : null };
    })()
  `);
  console.log('FILL ' + JSON.stringify(fill));
  await realClick('#piTplChange', 'open-change-third');
  await realClick('#tplGrid .tpl-card:nth-child(3)', 'pick-third');
  await sleep(600);
  console.log('KEEP ' + JSON.stringify(await win.webContents.executeJavaScript(`
    (function () {
      const buyer = document.getElementById('piBuyer') || document.getElementById('piCustomer');
      const paper = document.getElementById('piPaper');
      return {
        buyerValue: buyer ? buyer.value : null,
        paperHasBuyer: paper ? paper.innerHTML.indexOf('PROBE BUYER LLC') >= 0 : null,
        paperTpl: paper ? paper.getAttribute('data-tpl') : null,
      };
    })()
  `)));

  const shot = await win.webContents.capturePage();
  require('fs').writeFileSync(path.join(__dirname, '..', 'probe-tpl.png'), shot.toPNG());
  console.log('CONSOLE_ERRORS ' + JSON.stringify(errors.slice(0, 8)));
  app.quit();
}

app.whenReady().then(main).catch((error) => {
  console.error('PROBE FAILED', error);
  app.exit(1);
});
