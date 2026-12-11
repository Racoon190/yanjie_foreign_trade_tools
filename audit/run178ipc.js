'use strict';

/**
 * #178 端到端：真 Electron + 真 preload + 真 IPC + 真宿主
 *
 * 目的只有一个：证明「热插拔」不是宿主单元测试里的自我感觉良好 ——
 * 渲染侧调 `desktop.plugin.invoke("plugin:install")`，**同一个进程、不重启**，`plugin:list`
 * 立刻能看到它，并且 `plugin:changed` 事件真的送到了页面。
 *
 * 用独立 YANJIE_USER_DATA，绝不碰真实草稿；退出时整目录删掉。
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const REPO = path.resolve(__dirname, '..');
const ROOT = path.join(os.tmpdir(), 'yj-178ipc-' + Date.now());
const USER_DATA = path.join(ROOT, 'userdata');
const EXPORT_DIR = path.join(ROOT, 'export');
const PORT = 9812;
const FIXTURE = path.join(REPO, 'fixtures', 'plugins', 'com.example.sample');

const results = [];
function check(name, ok, actual) {
  results.push({ name, ok: Boolean(ok), actual });
  console.log((ok ? '  PASS  ' : '  FAIL  ') + name + (ok ? '' : '   actual=' + JSON.stringify(actual)));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    /* 必须挂 onmessage：不挂的话每条 evaluate 要等满 30 秒超时，再被 waitReady 的 catch 吞掉，
     * 表现为「页面没起来」——这个坑 #171 已经踩过一次。 */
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
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.text + ' :: ' + expression.slice(0, 100));
    return res.result ? res.result.value : undefined;
  }
  close() { try { this.ws.close(); } catch { /* ignore */ } }
}

function boot() {
  fs.mkdirSync(USER_DATA, { recursive: true });
  fs.mkdirSync(EXPORT_DIR, { recursive: true });
  const env = {
    ...process.env,
    YANJIE_USER_DATA: USER_DATA,
    YANJIE_TEST_EXPORT_DIR: EXPORT_DIR,
    ELECTRON_ENABLE_LOGGING: '0',
  };
  return spawn(
    path.join(REPO, 'node_modules', 'electron', 'dist', 'electron.exe'),
    ['.', '--remote-debugging-port=' + PORT],
    { cwd: REPO, env, stdio: 'ignore' }
  );
}

async function waitBridge(cdp, ms = 60000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const ok = await cdp.evaluate(
        "document.readyState === 'complete' && !!window.desktop && !!window.desktop.plugin && typeof window.desktop.plugin.invoke === 'function'"
      );
      if (ok) return true;
    } catch { /* 上下文还没挂上 */ }
    await sleep(300);
  }
  return false;
}

const PLUGINS_DIR = () => path.join(USER_DATA, 'plugins');

(async () => {
  fs.rmSync(ROOT, { recursive: true, force: true });
  console.log('ROOT = ' + ROOT);
  const child = boot();
  let cdp = null;
  try {
    cdp = await Cdp.attach(PORT);
    if (!await waitBridge(cdp)) {
      console.error('desktop.plugin.invoke 没挂上（preload 或 IPC 没接好）');
      process.exit(3);
    }
    check('0.1 页面里只有唯一桥 desktop.plugin.invoke（#186 收口后）', await cdp.evaluate(
      "typeof window.pluginApi === 'undefined' && typeof window.desktop.plugin.invoke === 'function'"
    ) === true, await cdp.evaluate("Object.keys(window.desktop.plugin)"));

    const empty = await cdp.evaluate("window.desktop.plugin.invoke('plugin:list', {})");
    check('0.2 初始 plugin:list = ok 且 0 个插件', empty.ok === true && empty.plugins.length === 0, empty);

    /* 订阅 plugin:changed，证明事件真的过 IPC 到页面 */
    await cdp.evaluate(`(function(){
      window.__PLUGIN_EVENTS__ = [];
      window.desktop.plugin.onChanged(function(p){ window.__PLUGIN_EVENTS__.push(p); });
      return true;
    })()`);

    /* ===== 热插拔：装完立刻在列表里，不重启 ===== */
    const installed = await cdp.evaluate(
      `window.desktop.plugin.invoke("plugin:install", ${JSON.stringify({ sourcePath: FIXTURE })})`
    );
    check('1.1 IPC install 示例插件 → ok:true / status=enabled', installed.ok === true && installed.plugin.status === 'enabled', installed);

    const listed = await cdp.evaluate("window.desktop.plugin.invoke('plugin:list', {})");
    const item = listed.plugins[0] || {};
    check(
      '1.2 同一进程内立刻出现在 plugin:list（热插拔成立，未重启）',
      listed.plugins.length === 1 && item.id === 'com.example.sample' && item.status === 'enabled',
      { count: listed.plugins.length, id: item.id, status: item.status }
    );
    check(
      '1.3 列表字段齐全（name/version/description/author/apiVersion/permissions）',
      item.name === '示例插件（计数器）' && item.version === '1.0.0' && item.author === 'YanJie' && item.apiVersion === 1
        && Array.isArray(item.permissions) && item.permissions.join(',') === 'storage,ui.panel,notify',
      item
    );

    /* ===== 热更新（走真通道） ===== */
    const sameDir = path.join(ROOT, 'src-same-ver');
    fs.mkdirSync(sameDir, { recursive: true });
    fs.writeFileSync(
      path.join(sameDir, 'plugin.json'),
      JSON.stringify({
        id: 'com.example.sample', name: '示例插件（计数器）', version: '1.0.0', apiVersion: 1,
        main: 'index.js', ui: 'ui.js', permissions: ['storage', 'ui.panel', 'notify'], enabled: true,
      }, null, 2),
      'utf8'
    );
    fs.writeFileSync(path.join(sameDir, 'index.js'), 'module.exports={ activate:function(){} };\n', 'utf8');
    fs.writeFileSync(path.join(sameDir, 'ui.js'), 'document.getElementById("root").textContent="x";\n', 'utf8');
    const notNewer = await cdp.evaluate(`window.desktop.plugin.invoke("plugin:update", ${JSON.stringify({ sourcePath: sameDir })})`);
    check(
      '1.4 版本相等走 IPC update → ok:false / VERSION_NOT_NEWER（契约 §4 的码，等价旧名 NOT_NEWER）',
      notNewer.ok === false && notNewer.code === 'VERSION_NOT_NEWER',
      notNewer
    );
    const newerDir = path.join(ROOT, 'src-101');
    fs.cpSync(sameDir, newerDir, { recursive: true });
    const newerManifest = JSON.parse(fs.readFileSync(path.join(newerDir, 'plugin.json'), 'utf8'));
    newerManifest.version = '1.0.1';
    fs.writeFileSync(path.join(newerDir, 'plugin.json'), JSON.stringify(newerManifest, null, 2), 'utf8');
    const updated = await cdp.evaluate(`window.desktop.plugin.invoke("plugin:update", ${JSON.stringify({ sourcePath: newerDir })})`);
    const afterUpdate = await cdp.evaluate("window.desktop.plugin.invoke('plugin:list', {})");
    check(
      '1.5 IPC update 到 1.0.1 → ok:true，list 版本立刻变 1.0.1（不重启）',
      updated.ok === true && afterUpdate.plugins[0].version === '1.0.1',
      { ok: updated.ok, version: afterUpdate.plugins[0] && afterUpdate.plugins[0].version }
    );
    check(
      '1.6 更新后 data/ 保留（旧目录进 .backup 也不丢用户存储）',
      fs.existsSync(path.join(PLUGINS_DIR(), 'com.example.sample', 'data', 'counter.main.starts')),
      fs.existsSync(path.join(PLUGINS_DIR(), 'com.example.sample', 'data'))
        ? fs.readdirSync(path.join(PLUGINS_DIR(), 'com.example.sample', 'data'))
        : 'MISSING'
    );

    /* ===== 禁用 / 启用 ===== */
    const off = await cdp.evaluate("window.desktop.plugin.invoke('plugin:toggle', {id:'com.example.sample', enabled:false})");
    check('2.1 禁用 → status=disabled', off.ok === true && off.plugin.status === 'disabled', off.plugin && off.plugin.status);
    check('2.2 禁用后文件仍在（只卸运行时）', fs.existsSync(path.join(PLUGINS_DIR(), 'com.example.sample', 'plugin.json')), 'files');
    const offList = await cdp.evaluate("window.desktop.plugin.invoke('plugin:list', {})");
    check('2.3 禁用后 list 里该插件仍在（可查可再开）', offList.plugins.some((p) => p.id === 'com.example.sample' && p.status === 'disabled'), offList.plugins.map((p) => p.status));

    const on = await cdp.evaluate("window.desktop.plugin.invoke('plugin:toggle', {id:'com.example.sample', enabled:true})");
    check('2.4 再启用 → status=enabled（热插拔第二个方向）', on.ok === true && on.plugin.status === 'enabled', on.plugin && on.plugin.status);

    const events = await cdp.evaluate('window.__PLUGIN_EVENTS__');
    check(
      '2.5 plugin:changed 事件真的到页面（含 enabled 与 disabled）',
      Array.isArray(events) && events.some((e) => e.status === 'enabled') && events.some((e) => e.status === 'disabled'),
      events
    );

    /* ===== 坏插件：permissions:["net"] ===== */
    const badDir = path.join(ROOT, 'src-bad-net');
    fs.mkdirSync(badDir, { recursive: true });
    fs.writeFileSync(
      path.join(badDir, 'plugin.json'),
      JSON.stringify({
        id: 'com.bad.netipc', name: '坏插件', version: '1.0.0', apiVersion: 1,
        main: 'index.js', permissions: ['storage', 'net'], enabled: true,
      }, null, 2),
      'utf8'
    );
    fs.writeFileSync(path.join(badDir, 'index.js'), 'module.exports={};\n', 'utf8');
    const netResult = await cdp.evaluate(`window.desktop.plugin.invoke("plugin:install", ${JSON.stringify({ sourcePath: badDir })})`);
    check(
      '3.1 permissions:["net"] → ok:false / UNKNOWN_PERMISSION 且指名 net',
      netResult.ok === false && netResult.code === 'UNKNOWN_PERMISSION' && /net/.test(netResult.reason),
      netResult
    );
    check('3.2 坏插件没有落盘', !fs.existsSync(path.join(PLUGINS_DIR(), 'com.bad.netipc')), fs.readdirSync(PLUGINS_DIR()));
    const stillOn = await cdp.evaluate("window.desktop.plugin.invoke('plugin:list', {})");
    check(
      '3.3 其余插件不受影响',
      stillOn.plugins.length === 1 && stillOn.plugins[0].status === 'enabled',
      stillOn.plugins.map((p) => ({ id: p.id, status: p.status }))
    );

    /* ===== 渲染侧拿不到 ui.js 源码以外的能力 / 默认 list 不读源码 ===== */
    const withSource = await cdp.evaluate("window.desktop.plugin.invoke('plugin:list', {withSource:true})");
    check(
      '4.1 list({withSource:true}) 回 ui.js 源码供渲染侧加载器塞 iframe',
      typeof withSource.plugins[0].uiSource === 'string' && withSource.plugins[0].uiSource.includes('getElementById'),
      (withSource.plugins[0].uiSource || '').slice(0, 40)
    );

    /* ===== storage 传输通道（iframe 桥用） ===== */
    const stSet = await cdp.evaluate(
      "window.desktop.plugin.invoke('plugin:storage', {id:'com.example.sample', op:'set', key:'ui.probe', value:'42'})"
    );
    check('4.2 plugin:storage set → ok', stSet.ok === true, stSet);
    const stGet = await cdp.evaluate(
      "window.desktop.plugin.invoke('plugin:storage', {id:'com.example.sample', op:'get', key:'ui.probe'})"
    );
    check('4.3 plugin:storage get 读回同一值', stGet.ok === true && stGet.value === '42', stGet);

    /* ===== 卸载 ===== */
    const drop = await cdp.evaluate("window.desktop.plugin.invoke('plugin:uninstall', {id:'com.example.sample', keepData:true})");
    check('5.1 卸载 keepData:true → ok', drop.ok === true, drop);
    check('5.2 插件目录已删', !fs.existsSync(path.join(PLUGINS_DIR(), 'com.example.sample')), fs.readdirSync(PLUGINS_DIR()));
    const orphan = path.join(PLUGINS_DIR(), '.orphan-data', 'com.example.sample', 'data', 'ui.probe');
    check('5.3 data/ 移到 .orphan-data/<id>/data（值还在）', fs.existsSync(orphan) && fs.readFileSync(orphan, 'utf8') === '42', fs.existsSync(orphan) ? fs.readFileSync(orphan, 'utf8') : 'MISSING');
    const afterDrop = await cdp.evaluate("window.desktop.plugin.invoke('plugin:list', {})");
    check('5.4 list 里不再有该 id', afterDrop.plugins.length === 0, afterDrop.plugins);

    /* ===== 参数护栏 ===== */
    const badArgs = await cdp.evaluate("window.desktop.plugin.invoke('plugin:toggle', {id:'', enabled:true})");
    check('6.1 缺 id → BAD_ARGS（不是静默成功）', badArgs.ok === false && badArgs.code === 'BAD_ARGS', badArgs);
    const noPlugin = await cdp.evaluate("window.desktop.plugin.invoke('plugin:reload', {id:'com.not.there'})");
    check('6.2 reload 不存在的 id → NOT_FOUND', noPlugin.ok === false && noPlugin.code === 'NOT_FOUND', noPlugin);
  } finally {
    if (cdp) cdp.close();
    try { child.kill(); } catch { /* ignore */ }
    await sleep(600);
  }

  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  console.log('\nTOTAL=' + results.length + ' PASSED=' + passed + ' FAILED=' + failed);
  fs.writeFileSync(path.join(ROOT, 'run178ipc.json'), JSON.stringify({ total: results.length, passed, failed, results }, null, 2), 'utf8');
  fs.rmSync(ROOT, { recursive: true, force: true });
  process.exit(failed === 0 ? 0 : 1);
})().catch((error) => {
  console.error('探针自身崩了：' + ((error && error.stack) || error));
  try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* ignore */ }
  process.exit(3);
});
