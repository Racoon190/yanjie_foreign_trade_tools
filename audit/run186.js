'use strict';

/**
 * #186 真 Electron 五步端到端：装 → 列表出现 → ui.js 真被 import() 挂进插槽 → 关开关清空 → 重开恢复
 *
 * 这套断言只认**页面上的实际值**，不看设计意图：
 *   - 全部调用只走唯一桥 `window.desktop.plugin.invoke(channel, payload)`；
 *   - `window.pluginApi` 必须不存在（旧形态已删，grep 另有证明）；
 *   - 越权通道必须回 `channel-not-allowed`；
 *   - 插件面板挂没挂上，看 DOM 里 `[data-probe="mounted"]` 与 loader 的 route/uiState，
 *     不看"我以为 import 成功了"。
 *
 * 隔离：独立 YANJIE_USER_DATA / YANJIE_TEST_EXPORT_DIR，跑完整目录删掉，绝不碰真实草稿。
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const REPO = path.resolve(__dirname, '..');
const ROOT = path.join(os.tmpdir(), 'yj-186-' + Date.now());
const USER_DATA = path.join(ROOT, 'userdata');
const EXPORT_DIR = path.join(ROOT, 'export');
const PORT = 9816;
const FIXTURE = path.join(REPO, 'fixtures', 'plugins', 'com.example.panel');

const results = [];
function check(name, ok, actual) {
  results.push({ name, ok: Boolean(ok), actual });
  console.log((ok ? '  PASS  ' : '  FAIL  ') + name);
  console.log('        actual = ' + JSON.stringify(actual));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.onmessage = (event) => {
      let msg = null;
      try { msg = JSON.parse(event.data); } catch { return; }
      const pending = this.pending.get(msg.id);
      if (!pending) return;
      this.pending.delete(msg.id);
      if (msg.error) pending.reject(new Error(msg.error.message || 'CDP error'));
      else pending.resolve(msg.result);
    };
  }
  static async attach(port) {
    for (let i = 0; i < 80; i += 1) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/json/list`);
        const list = await res.json();
        const page = list.find((t) => t.type === 'page' && /index\.html/.test(t.url));
        if (page) {
          const ws = new WebSocket(page.webSocketDebuggerUrl);
          await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
          return new Cdp(ws);
        }
      } catch { /* 还没起来 */ }
      await sleep(300);
    }
    throw new Error('CDP 连不上 :' + port);
  }
  send(method, params) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      setTimeout(() => reject(new Error('CDP 超时 ' + method)), 30000);
    });
  }
  async evaluate(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression, awaitPromise: true, returnByValue: true, allowUnsafeEvalBlockedByCSP: true,
    });
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.text + ' :: ' + expression.slice(0, 120));
    return res.result ? res.result.value : undefined;
  }
  close() { try { this.ws.close(); } catch { /* ignore */ } }
}

function boot() {
  fs.mkdirSync(USER_DATA, { recursive: true });
  fs.mkdirSync(EXPORT_DIR, { recursive: true });
  return spawn(
    path.join(REPO, 'node_modules', 'electron', 'dist', 'electron.exe'),
    ['.', '--remote-debugging-port=' + PORT],
    {
      cwd: REPO,
      env: { ...process.env, YANJIE_USER_DATA: USER_DATA, YANJIE_TEST_EXPORT_DIR: EXPORT_DIR, ELECTRON_ENABLE_LOGGING: '0' },
      stdio: 'ignore',
    }
  );
}

/* 统一桥调用（页面里执行）。返回 Promise<{ok,...}> */
const inv = (channel, payload) =>
  `window.desktop.plugin.invoke(${JSON.stringify(channel)}, ${JSON.stringify(payload || {})})`;

async function waitReady(cdp, ms = 60000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const state = await cdp.evaluate(
        "document.readyState === 'complete' && !!window.desktop && !!window.desktop.plugin && typeof window.desktop.plugin.invoke === 'function' && !!window.YanJiePluginLoader"
      );
      if (state) return true;
    } catch { /* 上下文还没挂上 */ }
    await sleep(300);
  }
  return false;
}

/** 打开设置弹窗（插件页在 settings-body 里，一打开就 refresh）。 */
async function openSettings(cdp) {
  await cdp.evaluate("document.getElementById('yanjieSettingsModal').hidden = false; true");
  await sleep(600);
}

/** 轮询等一个页面条件成立，返回最后一次的实际值。 */
async function until(cdp, expression, ms = 12000) {
  const end = Date.now() + ms;
  let last = null;
  while (Date.now() < end) {
    try {
      last = await cdp.evaluate(expression);
      if (last && last.ok === true) return last;
    } catch (error) {
      last = { ok: false, error: String(error && error.message) };
    }
    await sleep(250);
  }
  return last;
}

/* 面板实况：插槽里到底有没有东西、是不是真跑过 ui.js */
const PANEL_STATE = `(function(){
  var slot = document.querySelector('[data-plugin-slot="com.example.panel"]');
  if (!slot) return { ok:false, reason:'no-slot-in-dom' };
  var box = slot.querySelector('[data-plugin-host="com.example.panel"]');
  var probe = slot.querySelector('[data-probe="mounted"]');
  var mounts = slot.querySelector('[data-probe="mounts"]');
  var st = window.YanJiePluginLoader.getState();
  var p = (st.plugins || []).filter(function(x){ return x.id === 'com.example.panel'; })[0] || null;
  return {
    ok: true,
    hasSlot: true,
    boxChildren: box ? box.children.length : -1,
    boxTextLen: box ? String(box.textContent || '').length : -1,
    probeText: probe ? String(probe.textContent || '') : '',
    mountsText: mounts ? String(mounts.textContent || '') : '',
    uiState: p ? p.uiState : '',
    route: p ? p.route : '',
    hasBox: p ? p.hasBox : null,
    error: p ? p.error : '',
    evalAllowed: st.evalAllowed,
    loaderErrors: (st.errors || []).map(function(e){ return e.stage + ':' + e.message; })
  };
})()`;

/** 设置页列表实况：从真实 DOM 读卡片，不看 IPC 回包。 */
const LIST_STATE = `(function(){
  var box = document.getElementById('pluginList');
  if (!box) return { ok:false, reason:'no-pluginList' };
  var card = box.querySelector('[data-plugin-id="com.example.panel"]');
  var modal = document.getElementById('yanjieSettingsModal');
  return {
    ok: true,
    settingsOpen: modal ? !modal.hidden : null,
    cards: box.querySelectorAll('[data-plugin-id]').length,
    hasCard: !!card,
    name: card ? String((card.querySelector('[data-plugin-name]') || {}).textContent || '') : '',
    version: card ? String((card.querySelector('[data-plugin-version]') || {}).textContent || '') : '',
    badge: card ? String((card.querySelector('.plugin-badge') || {}).textContent || '') : '',
    desc: card ? String((card.querySelector('[data-plugin-desc]') || {}).textContent || '') : '',
    checked: card ? !!(card.querySelector('input[data-plugin-act="toggle"]') || {}).checked : null,
    slotInsideCard: card ? !!card.querySelector('[data-plugin-slot="com.example.panel"]') : false
  };
})()`;

(async () => {
  fs.rmSync(ROOT, { recursive: true, force: true });
  console.log('#186 五步端到端    ROOT = ' + ROOT);
  const child = boot();
  let cdp = null;
  let code = 0;
  try {
    cdp = await Cdp.attach(PORT);
    if (!await waitReady(cdp)) {
      console.error('页面或桥没就绪（desktop.plugin.invoke / YanJiePluginLoader）');
      process.exit(3);
    }

    /* ---------- 0. 桥形态与白名单 ---------- */
    console.log('\n== 0. 唯一桥 + 通道白名单 ==');
    const shape = await cdp.evaluate(`({
      pluginApi: typeof window.pluginApi,
      desktopPluginKeys: Object.keys(window.desktop.plugin || {}),
      invoke: typeof (window.desktop.plugin || {}).invoke
    })`);
    check('0.1 window.pluginApi 已不存在（旧形态删干净）', shape.pluginApi === 'undefined', shape.pluginApi);
    check('0.2 desktop.plugin 只有 invoke / onChanged', JSON.stringify(shape.desktopPluginKeys.sort()) === '["invoke","onChanged"]', shape.desktopPluginKeys);

    const evil = await cdp.evaluate(inv('plugin:evil', {}));
    check('0.3 白名单外通道 → channel-not-allowed', evil && evil.ok === false && evil.reason === 'channel-not-allowed', evil);

    const overreach = await cdp.evaluate(inv('app:copy-text', { text: 'x' }));
    check('0.4 越权到主进程真通道（app:copy-text）同样被拦', overreach && overreach.ok === false && overreach.reason === 'channel-not-allowed', overreach);

    const empty = await cdp.evaluate(inv('plugin:list', {}));
    check('0.5 白名单内通道 plugin:list 正常回 ok', empty && empty.ok === true && Array.isArray(empty.plugins), { ok: empty && empty.ok, n: empty && empty.plugins && empty.plugins.length });

    /* ---------- 1. 装 ---------- */
    console.log('\n== 1. 安装示例插件 ==');
    const installed = await cdp.evaluate(`window.desktop.plugin.invoke('plugin:install', ${JSON.stringify({ sourcePath: FIXTURE })})`);
    check('1.1 plugin:install → ok:true / status=enabled', installed && installed.ok === true && installed.plugin && installed.plugin.status === 'enabled', {
      ok: installed && installed.ok,
      id: installed && installed.plugin && installed.plugin.id,
      status: installed && installed.plugin && installed.plugin.status,
      hasUi: installed && installed.plugin && installed.plugin.hasUi,
    });

    /* ---------- 2. 设置列表出现 ---------- */
    console.log('\n== 2. 设置页列表出现（读 DOM，不看回包） ==');
    await openSettings(cdp);
    const listed = await until(cdp, `(function(){ var s = ${LIST_STATE}; return (s.ok && s.hasCard) ? s : { ok:false, s: s }; })()`);
    check('2.1 设置打开后 pluginList 里出现卡片', listed && listed.ok === true && listed.hasCard === true, listed);
    check('2.2 卡片名称/版本/徽标来自 manifest', listed && listed.name === '示例面板（模块式）' && listed.version === 'v1.0.0' && listed.badge === '已启用', {
      name: listed && listed.name, version: listed && listed.version, badge: listed && listed.badge,
    });
    check('2.3 卡片里有本插件的 ui 插槽', listed && listed.slotInsideCard === true, listed && listed.slotInsideCard);

    /* ---------- 3. ui.js 真被 import() 挂进插槽 ---------- */
    console.log('\n== 3. ui.js 真被 import() 挂进插槽 ==');
    const mounted = await until(cdp, `(function(){ var s = ${PANEL_STATE}; return (s.ok && s.probeText) ? s : { ok:false, s: s }; })()`);
    if (process.env.YJ_DEBUG) {
      console.log('  [debug] PANEL_STATE = ' + JSON.stringify(mounted));
      console.log('  [debug] getState = ' + JSON.stringify(await cdp.evaluate('window.YanJiePluginLoader.getState()'), null, 1));
      console.log('  [debug] uiUrl = ' + JSON.stringify(await cdp.evaluate(inv('plugin:uiUrl', { id: 'com.example.panel' }))));
    }
    check('3.1 面板长出 [data-probe="mounted"]（ui.js 执行过）', mounted && mounted.ok === true && /v1\.0\.0/.test(mounted.probeText || ''), mounted && mounted.probeText);
    check('3.2 走的是 module 路线（import()），不是 eval 兜底', mounted && mounted.route === 'module' && mounted.evalAllowed === false, {
      route: mounted && mounted.route, evalAllowed: mounted && mounted.evalAllowed,
    });
    check('3.3 loader 记录 uiState=mounted / hasBox=true', mounted && mounted.uiState === 'mounted' && mounted.hasBox === true, {
      uiState: mounted && mounted.uiState, hasBox: mounted && mounted.hasBox, error: mounted && mounted.error,
    });
    check('3.4 插槽 DOM 里有内容（boxChildren>0 且文本非空）', mounted && mounted.boxChildren > 0 && mounted.boxTextLen > 0, {
      boxChildren: mounted && mounted.boxChildren, boxTextLen: mounted && mounted.boxTextLen,
    });
    check('3.5 插件经 storage 真写进了主进程 data/（挂载次数）', mounted && /挂载次数：\d+/.test(mountsText(mounted)), mountsText(mounted));

    const stored = await cdp.evaluate(`window.desktop.plugin.invoke('plugin:storage', { id: 'com.example.panel', op: 'get', key: 'panel.mounts' })`);
    check('3.6 主进程侧读回同一个键，值与面板一致', stored && stored.ok === true && String(stored.value) === String((mountsText(mounted).match(/\d+/) || [''])[0]), stored);

    /* ---------- 4. 关开关 → 清空 ---------- */
    console.log('\n== 4. 关开关 → 插槽清空 ==');
    const off = await cdp.evaluate(inv('plugin:toggle', { id: 'com.example.panel', enabled: false }));
    check('4.1 plugin:toggle(false) → ok:true / status=disabled', off && off.ok === true && off.plugin && off.plugin.status === 'disabled', {
      ok: off && off.ok, status: off && off.plugin && off.plugin.status,
    });
    const cleared = await until(cdp, `(function(){
      var slot = document.querySelector('[data-plugin-slot="com.example.panel"]');
      var st = window.YanJiePluginLoader.getState();
      var p = (st.plugins||[]).filter(function(x){return x.id==='com.example.panel';})[0];
      var empty = (!slot || !slot.querySelector('[data-probe="mounted"]')) && !p;
      return empty ? { ok:true, slotChildren: slot ? slot.children.length : -1, stillRegistered: false }
                   : { ok:false, slotChildren: slot ? slot.children.length : -1, stillRegistered: !!p };
    })()`);
    check('4.2 面板已从插槽移除，且 loader 的 registry 里也删干净（dispose 跑过）', cleared && cleared.ok === true, cleared);
    const offList = await cdp.evaluate(`(${LIST_STATE})`);
    check('4.3 列表卡片徽标变「已停用」且开关未勾', offList && offList.badge === '已停用' && offList.checked === false, { badge: offList && offList.badge, checked: offList && offList.checked });

    /* ---------- 5. 重开 → 恢复 ---------- */
    console.log('\n== 5. 重开开关 → 面板恢复 ==');
    const on = await cdp.evaluate(inv('plugin:toggle', { id: 'com.example.panel', enabled: true }));
    check('5.1 plugin:toggle(true) → ok:true / status=enabled', on && on.ok === true && on.plugin && on.plugin.status === 'enabled', {
      ok: on && on.ok, status: on && on.plugin && on.plugin.status,
    });
    const again = await until(cdp, `(function(){ var s = ${PANEL_STATE}; return (s.ok && s.probeText) ? s : { ok:false, s: s }; })()`);
    check('5.2 面板重新挂上且仍是 module 路线', again && again.ok === true && again.route === 'module', {
      probeText: again && again.probeText, route: again && again.route, uiState: again && again.uiState,
    });
    check('5.3 挂载次数递增（storage 跨挂载留住上次数）', again && /挂载次数：[2-9]/.test(mountsText(again)), mountsText(again));

    /* ---------- 6. 卸载收尾（不留残留，也不污染真实 userData） ---------- */
    console.log('\n== 6. 卸载收尾 ==');
    const dropped = await cdp.evaluate(inv('plugin:uninstall', { id: 'com.example.panel', keepData: false }));
    check('6.1 plugin:uninstall → ok:true', dropped && dropped.ok === true, dropped);
    const after = await until(cdp, `(function(){
      var slot = document.querySelector('[data-plugin-slot="com.example.panel"]');
      var st = window.YanJiePluginLoader.getState();
      var p = (st.plugins||[]).filter(function(x){return x.id==='com.example.panel';})[0];
      return (!slot && !p) ? { ok:true, slotGone: !slot, stillRegistered: !!p } : { ok:false, slotGone: !slot, stillRegistered: !!p };
    })()`);
    check('6.2 卸载后插槽与 loader 均无残留', after && after.ok === true, after);

    const summary = results.filter((r) => !r.ok);
    console.log('\n总断言 ' + results.length + ' 条，失败 ' + summary.length + ' 条');
    if (summary.length) {
      summary.forEach((r) => console.log('  FAIL  ' + r.name + '  actual=' + JSON.stringify(r.actual)));
      code = 1;
    }
  } catch (error) {
    console.error('\n异常终止：' + ((error && error.stack) || error));
    code = 2;
  } finally {
    if (cdp) cdp.close();
    try { child.kill(); } catch { /* ignore */ }
    await sleep(800);
    try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  process.exit(code);
})();

function mountsText(state) {
  return (state && state.mountsText) || '';
}
