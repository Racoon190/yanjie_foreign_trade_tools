/* plugin-loader.js —— 渲染侧插件加载器（#179）
 *
 * 契约来源：#177（板上逐条定稿）。本文件只做**渲染侧**这一半：
 *   把插件 ui.js 挂进 `[data-plugin-slot="<id>"]`、热替换、卸载清理、故障隔离。
 *   主进程宿主（发现/校验/启停/安装/卸载）在 #178，本文件不实现、不假设其内部结构。
 *
 * ── 契约缺两处，实现前必须先说清（已报 TL） ─────────────────────────
 * #177 的八条通道里**没有**「取 ui.js 源码」和「插件私有存储」这两条，
 * 而渲染侧两样都必须有：
 *
 *   ① `plugin:uiSource`  {id} → {ok, source}
 *      没有它，渲染侧拿不到 ui.js 的文本，任何面板都挂不上。
 *   ② `plugin:storage`   {id, op:'get'|'set'|'remove', key, value} → {ok, value}
 *      没有它，`api.storage` 承诺的「只读写自己的 data/」无处落地。
 *
 * 这两条我**不自己发明字段**（那会和 #178 的宿主对不上），而是收在一个可注入的
 * `bridge` 接缝里：
 *   - 默认走 `window.desktop.plugin.invoke(channel, payload)`（#178 接线后的形态）；
 *   - 宿主没就绪时返回 `{ok:false, reason:'no-host'}`，加载器进入 idle，
 *     只记一条 console.info，不刷 console.error、不影响主功能；
 *   - 探针用 `setBridge()` 注入假宿主，因此**本卡的真实逻辑照样被完整测到**，
 *     不需要等 #178。
 *
 * ── 与 #176 的关系 ─────────────────────────────────────────────
 * 复用 #176 的隔离思路，但代码是独立的：插件抛错一律 `[plugin:<id>]` 前缀进
 * `console.error`（#177 契约原文如此），不中断宿主、不影响别的插件。
 * 这里**不引用** quote.js 内部的 guard —— 那个函数是闭包，取不到；
 * 而且插件边界比渲染边界更严：插件是第三方代码，边界必须在自己手里。
 *
 * ── CSP 实测结论：`new Function` 这条路在生产环境是死的 ──────────────
 * index.html:6-8 的 CSP 是 `script-src 'self'`，没有 'unsafe-eval'。
 * 实测（audit/diag179-eval.js，让一个受 CSP 管辖的真实 file:// 脚本自己调）：
 *   new Function(...)  → EvalError
 *   eval(...)          → EvalError
 *   <script src="blob:">  → 被拒
 *   <script src="file://..."> → 可以加载并执行
 * 注意一个坑：用 CDP Runtime.evaluate 测 `new Function` 会**假绿**（返回 42），
 * 因为 DevTools 求值语境有自己的豁免路径。以后别再拿 CDP 求值当 CSP 证据。
 *
 * 同一轮实测（audit/diag179-module.js）证明 **ES module 动态 import 可行**：
 *   import('file:///.../ui.js?v=N') → 拿到 { mount }，可调用、可返回 dispose、
 *   不同 ?v= 是独立实例、换内容换 specifier 能拿到新代码。
 * 所以加载路线改成：**宿主给 URL → 渲染侧 import()**。
 * 好处是不用给 CSP 加 'unsafe-eval'，且插件作者的写法原样就是契约里的
 * `export function mount(el, api)`，不必改成写全局注册函数。
 *
 * ── 插件 ui.js 支持的写法 ─────────────────────────────────────────
 * 首选（module 路线，生产）：真 ESM，`export function mount(el, api) { ... return dispose }`
 * 兜底（仅当宿主明确允许 eval 时）：把行首 `export ` 改写成 `exports.xxx =`，再 new Function 求值。
 *   —— 这条只在 `canEval()` 为真时才会走；CSP 禁 eval 时**直接报明确错误**，
 *   不去尝试、也不静默降级。错误文案会写明「CSP 禁 eval 且宿主没给 uiUrl」。
 */
(function () {
  'use strict';

  const API_VERSION = 1;
  /* #177：v1 权限白名单。插件 json 里出现白名单之外的项 → 直接拒绝加载并标 error。 */
  const PERMISSION_WHITELIST = ['storage', 'ui.panel', 'notify'];
  const SLOT_SELECTOR = (id) => '[data-plugin-slot="' + cssEscape(id) + '"]';
  const BOX_ATTR = 'data-plugin-host';

  const state = {
    registry: new Map(), // id → { entry, box, dispose, listeners, uiState, error, mountedAt }
    entries: [],         // 最近一次 plugin:list 的结果
    hostReady: null,     // null=未探测 / true / false
    noHostLogged: false,
    errors: [],          // 有界，最多 50
    seq: 0,
  };

  let bridgeOverride = null;
  let sourceOverride = null;
  let urlProvider = null;
  /* eval 能力只探一次。null=还没探。探法就是 try{new Function('')}catch —---
   * 这本身就是"能不能 eval"的定义，且**不执行任何插件代码**。 */
  let evalAllowed = null;
  /* module specifier 序列号：热更新必须用**从未用过**的 specifier，
   * 否则命中模块表拿到旧代码（实测过，见 audit/diag179-module.js 的 M3 首版假红）。 */
  let moduleSeq = 0;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /**
   * eval 能力探测。
   * ⚠ 必须由**本文件自己的脚本**在启动时调用一次（见 start()）。
   * 从 DevTools/CDP 求值里调用会返回假 true —— CDP 求值语境自带 eval 豁免，
   * 实测过：同一份 CSP 下，CDP 里 new Function 返回 42，而真实页面脚本抛 EvalError。
   * 所以这个值只信"启动时算出来的那一次"，之后一律读缓存。
   */
  function canEval() {
    if (evalAllowed !== null) return evalAllowed;
    try {
      // eslint-disable-next-line no-new-func
      const probe = new Function('return 1;');
      evalAllowed = probe() === 1;
    } catch (_) {
      evalAllowed = false;
    }
    return evalAllowed;
  }

  /** 只读已探测结果，**不触发探测**（避免从 CDP 求值里把它算成假 true）。 */
  function evalCapability() {
    return evalAllowed;
  }

  /** 给 URL 挂一个"从未用过"的缓存破坏串。已有 query 用 & 接，没有用 ? 接。 */
  function specifierOf(url) {
    const base = String(url);
    moduleSeq += 1;
    const sep = base.indexOf('?') >= 0 ? '&' : '?';
    return base + sep + '__yj=' + moduleSeq + '_' + Date.now();
  }

  /* ---------------- 小工具 ---------------- */

  function cssEscape(value) {
    const s = String(value == null ? '' : value);
    if (typeof CSS !== 'undefined' && CSS && typeof CSS.escape === 'function') return CSS.escape(s);
    return s.replace(/["\\]/g, '\\$&');
  }

  function recordError(id, where, error) {
    const message = String((error && error.message) || error || '');
    state.errors.push({ id: String(id || ''), where, message, at: Date.now() });
    while (state.errors.length > 50) state.errors.shift();
    try {
      console.error('[plugin:' + id + '] ' + where + ' 失败：' + message, error);
    } catch (_) {
      /* console 不可用时不许再抛一次 */
    }
  }

  /** 插件代码一律经此调用：抛错只进 console.error，不中断宿主。 */
  function guardPlugin(id, where, fn) {
    return function guarded() {
      try {
        return fn.apply(this, arguments);
      } catch (error) {
        recordError(id, where, error);
        return undefined;
      }
    };
  }

  /* ---------------- 宿主桥（唯一接缝） ---------------- */

  /** 注入桥：探针用，或者 #178 想换实现时用。传 null 恢复默认。 */
  function setBridge(fn) {
    bridgeOverride = typeof fn === 'function' ? fn : null;
    state.hostReady = null;
    state.noHostLogged = false;
    return true;
  }

  /** 注入 ui.js 源码提供者：参数 (entry)，返回 Promise<string|null>。
   *  **只在 eval 可用时才有意义**（兜底路线）。CSP 下这条腿是断的，别指望它。 */
  function setSourceProvider(fn) {
    sourceOverride = typeof fn === 'function' ? fn : null;
    return true;
  }

  /**
   * 注入 ui.js 的**可加载 URL**提供者：参数 (entry)，返回 Promise<string|null>，
   * 形如 `file:///C:/Users/.../plugins/<id>/ui.js`。这是生产路线。
   *
   * 为什么单独要 URL 而不是源码：CSP 禁 eval，渲染侧只能靠 import() 执行，
   * 而 import() 要的是 URL，不是文本。这条通道 #177 的八条里没有，
   * 需要 #178 补（建议名 `plugin:uiUrl`：{id} → {ok, url}）。
   * 不给也能跑：会明确报 'no-executable-route'，而不是装作挂上了。
   */
  function setUrlProvider(fn) {
    urlProvider = typeof fn === 'function' ? fn : null;
    return true;
  }

  /** 取插件 ui.js 的可加载 URL。override → plugin:uiUrl。取不到返回 null（不抛）。 */
  async function resolveUrl(entry) {
    if (urlProvider) {
      try {
        const direct = await urlProvider(entry);
        if (typeof direct === 'string' && direct.trim()) return direct;
        return null;
      } catch (error) {
        recordError(entry && entry.id, '取 uiUrl', error);
        return null;
      }
    }
    const res = await hostInvoke('plugin:uiUrl', { id: entry.id, ui: entry.ui || '' });
    noteHost(res);
    if (!res || res.ok !== true) {
      if (res && res.reason !== 'no-host') {
        recordError(entry.id, '取 uiUrl', new Error((res && (res.message || res.reason)) || 'unknown'));
      }
      return null;
    }
    const url = res.url;
    if (typeof url !== 'string' || !url.trim()) {
      recordError(entry.id, '取 uiUrl', new Error('uiUrl 返回空内容'));
      return null;
    }
    return url;
  }

  function hostInvoke(channel, payload) {
    if (bridgeOverride) {
      try {
        return Promise.resolve(bridgeOverride(channel, payload));
      } catch (error) {
        return Promise.resolve({ ok: false, reason: 'bridge-threw', message: String(error && error.message) });
      }
    }
    const desktop = window.desktop || {};
    const plugin = desktop.plugin || {};
    /* #186：唯一形态 desktop.plugin.invoke（`plugin[短名]` 那条退路已删，见 preload.js 注释）。 */
    if (typeof plugin.invoke !== 'function') {
      return Promise.resolve({ ok: false, reason: 'no-host', message: '插件宿主未就绪（preload 未暴露 desktop.plugin.invoke）' });
    }
    try {
      return Promise.resolve(plugin.invoke(channel, payload));
    } catch (error) {
      return Promise.resolve({ ok: false, reason: 'bridge-threw', message: String(error && error.message) });
    }
  }

  function noteHost(result) {
    if (!result || result.ok) {
      if (state.hostReady !== true) state.hostReady = true;
      return;
    }
    if (result.reason === 'no-host') {
      state.hostReady = false;
      if (!state.noHostLogged) {
        state.noHostLogged = true;
        /* 这不是故障，是"宿主还没接上"。用 info，不用 error —— 否则每次启动都报红。 */
        try {
          console.info('[plugin] 插件宿主未就绪：' + (result.message || ''));
        } catch (_) { /* ignore */ }
      }
      return;
    }
    state.hostReady = true;
  }

  /** 取插件 ui.js 源码。override → plugin:uiSource。取不到返回 null（不抛）。 */
  async function resolveSource(entry) {
    if (sourceOverride) {
      try {
        const direct = await sourceOverride(entry);
        if (typeof direct === 'string' && direct.trim()) return direct;
        return null;
      } catch (error) {
        recordError(entry && entry.id, '读取源码', error);
        return null;
      }
    }
    const res = await hostInvoke('plugin:uiSource', { id: entry.id, ui: entry.ui || '' });
    noteHost(res);
    if (!res || res.ok !== true) {
      if (res && res.reason !== 'no-host') {
        recordError(entry.id, '读取源码', new Error((res && (res.message || res.reason)) || 'unknown'));
      }
      return null;
    }
    const source = res.source;
    if (typeof source !== 'string' || !source.trim()) {
      recordError(entry.id, '读取源码', new Error('uiSource 返回空内容'));
      return null;
    }
    return source;
  }

  /* ---------------- 编译 ui.js ---------------- */

  function compileUi(source, id) {
    /* 关键：不能只把 `export ` 删掉。
     * `export function mount(){}` 删成 `function mount(){}` 只是把 mount 变成**局部函数**，
     * 它永远挂不到 module.exports 上 —— 随后必然报「未导出 mount」，
     * 而报错信息指向的是"作者没写 mount"，跟真实原因（我的改写错了）完全两回事。
     * 实测踩过：probe179 第一版挂载全红、插槽全空，根因就是这一行。
     * 正确做法是**改写成赋值**：`exports.mount = function mount(...)`。 */
    const rewritten = String(source)
      .replace(/^[ \t]*export\s+(async\s+)?function\s+([A-Za-z_$][\w$]*)/gm,
        (m, asyncKw, name) => `exports.${name} = ${asyncKw || ''}function ${name}`)
      .replace(/^[ \t]*export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/gm,
        (m, name) => `exports.${name} =`)
      .replace(/^[ \t]*export\s+class\s+([A-Za-z_$][\w$]*)/gm,
        (m, name) => `exports.${name} = class ${name}`)
      .replace(/^[ \t]*export\s*\{[^}]*\}\s*;?[ \t]*$/gm, '');
    /* 还不认识的写法直接拒绝，并说清是哪种 —— 不做"静默降级"，
     * 否则插件作者会以为自己的 import 生效了。 */
    const leftover = rewritten.match(/^[ \t]*(import|export\s+default)\s/m);
    if (leftover) {
      throw new Error('ui.js 用了 v1 不支持的写法：`' + leftover[1] + '`。只支持 export function mount / export const mount');
    }
    const stripped = rewritten;
    const module = { exports: {} };
    // eslint-disable-next-line no-new-func
    const factory = new Function('module', 'exports', '"use strict";\n' + stripped + '\n;return module.exports;');
    const exported = factory(module, module.exports) || {};
    const mount = exported.mount || (module.exports && module.exports.mount);
    if (typeof mount !== 'function') {
      const names = Object.keys(exported || {}).join(',');
      throw new Error('ui.js 未导出 mount(el, api)（当前导出：' + (names || '空') + '）');
    }
    return { mount };
  }

  /* ---------------- 每个插件实例的监听登记 ---------------- */

  /** 插件内所有监听必须走这里。卸载时逐个摘掉 —— 插件不许裸 addEventListener。 */
  function makeListenerRegistry(id) {
    const live = new Set();
    function on(target, type, handler, options) {
      if (!target || typeof target.addEventListener !== 'function') return () => {};
      const wrapped = guardPlugin(id, '监听 ' + type, handler);
      target.addEventListener(type, wrapped, options);
      const handle = { target, type, wrapped, options };
      live.add(handle);
      return () => {
        if (!live.has(handle)) return;
        live.delete(handle);
        try {
          target.removeEventListener(type, wrapped, options);
        } catch (error) {
          recordError(id, '摘除监听 ' + type, error);
        }
      };
    }
    function clear() {
      for (const handle of Array.from(live)) {
        live.delete(handle);
        try {
          handle.target.removeEventListener(handle.type, handle.wrapped, handle.options);
        } catch (error) {
          recordError(id, '摘除监听 ' + handle.type, error);
        }
      }
    }
    return { on, clear, count: () => live.size };
  }

  /* ---------------- api 面（只有 storage / notify / log） ---------------- */

  function makeApi(entry, listeners, mountBox) {
    const id = entry.id;
    const perms = Array.isArray(entry.permissions) ? entry.permissions : [];
    const tag = '[plugin:' + id + ']';

    /* 未授权的调用**不静默忽略**：给出明确原因。静默会让插件作者以为写进去了。 */
    const deny = (name) => function () {
      const error = new Error('插件 ' + id + ' 没有声明 `' + name + '` 权限（plugin.json permissions）');
      recordError(id, '权限', error);
      throw error;
    };

    const api = {
      /* 身份信息：只读，且只有自己的。 */
      id,
      version: String(entry.version || ''),
      on: (target, type, handler, options) => listeners.on(target, type, handler, options),
      log: function () {
        try {
          console.log.apply(console, [tag].concat(Array.prototype.slice.call(arguments)));
        } catch (_) { /* ignore */ }
      },
    };

    if (perms.indexOf('storage') >= 0) {
      /* 契约（CALIBER §3.1）：`get` 回 `Promise<string|null>`，`set`/`remove` 成功即 resolve、失败 reject。
       * 宿主通道的原始回包是信封 `{ok, value}` / `{ok, code, reason}`，**必须在这里解包**：
       * 不解包时插件拿到的是对象，`parseInt(raw)` 一律 NaN —— 面板重开一次计数就退回 1，
       * 而宿主侧看起来一切正常。这条是 #186 实测出来的，不是推演。 */
      const unwrap = (res, what) => {
        if (res && res.ok === true) return res;
        const error = new Error('storage.' + what + ' 失败：' + String((res && (res.message || res.reason)) || 'unknown'));
        error.code = (res && res.code) || 'IO_ERROR';
        throw error;
      };
      api.storage = {
        get: (key) => hostInvoke('plugin:storage', { id, op: 'get', key: String(key) }).then((res) => {
          unwrap(res, 'get');
          return res.value == null ? null : String(res.value);
        }),
        set: (key, value) => hostInvoke('plugin:storage', { id, op: 'set', key: String(key), value: String(value) }).then((res) => {
          unwrap(res, 'set');
          return true;
        }),
        remove: (key) => hostInvoke('plugin:storage', { id, op: 'remove', key: String(key) }).then((res) => {
          unwrap(res, 'remove');
          return true;
        }),
      };
    } else {
      api.storage = { get: deny('storage'), set: deny('storage'), remove: deny('storage') };
    }

    if (perms.indexOf('notify') >= 0) {
      /* 自带气泡，不依赖 quote.js 的 notify()（那是闭包，且插件不该借主功能的 UI）。 */
      api.notify = (text) => {
        try {
          const toast = document.createElement('div');
          toast.className = 'plugin-toast';
          toast.setAttribute('data-plugin-toast', '');
          toast.textContent = String(text == null ? '' : text);
          toast.style.cssText = [
            'position:absolute', 'left:12px', 'bottom:12px', 'z-index:5',
            'padding:6px 10px', 'border-radius:6px', 'font-size:12px',
            'background:rgba(20,24,28,.88)', 'color:#fff', 'pointer-events:none',
            'max-width:calc(100% - 24px)', 'word-break:break-word',
          ].join(';');
          (mountBox || document.body).appendChild(toast);
          setTimeout(() => {
            try { toast.remove(); } catch (_) { /* ignore */ }
          }, 2600);
        } catch (error) {
          recordError(id, 'notify', error);
        }
      };
    } else {
      api.notify = deny('notify');
    }

    return api;
  }

  /* ---------------- 挂载 / 卸载 / 热替换 ---------------- */

  function slotOf(id) {
    try {
      return document.querySelector(SLOT_SELECTOR(id));
    } catch (error) {
      recordError(id, '查插槽', error);
      return null;
    }
  }

  function newBox(id, kind) {
    const box = document.createElement('div');
    box.setAttribute(BOX_ATTR, id);
    if (kind) box.setAttribute('data-plugin-stage', kind);
    box.setAttribute('data-plugin-id', id);
    return box;
  }

  function currentEntry(entry) {
    const perms = Array.isArray(entry && entry.permissions) ? entry.permissions : [];
    const bad = perms.filter((p) => PERMISSION_WHITELIST.indexOf(p) < 0);
    if (bad.length) return { ok: false, reason: 'permission', detail: bad };
    if (Number(entry.apiVersion) !== API_VERSION) {
      return { ok: false, reason: 'apiVersion', detail: entry.apiVersion };
    }
    if (!entry.ui) return { ok: false, reason: 'no-ui' };
    return { ok: true };
  }

  /**
   * 取到可以调的 mount。两条路线，按可靠性排序：
   *   A. module 路线：宿主给 URL → import()。**生产唯一可用的一条**（CSP 禁 eval）。
   *   B. eval 路线：只有源码、且 canEval() 为真时才走。给测试/特殊宿主用。
   * 两条都不通 → 抛错并写明到底缺什么，绝不做"当作挂上了"。
   */
  async function loadMount(entry) {
    const url = await resolveUrl(entry);
    /* 只有 URL 拿不到时才去要源码。反过来做的话，生产环境每次挂载都会因为
     * `plugin:uiSource` 不存在而记一条 error —— 明明 uiUrl 路线已经成了，
     * 却天天刷红，这种"假告警"比没告警更坏。 */
    const source = url ? null : await resolveSource(entry);
    if (url) {
      const spec = specifierOf(url);
      let mod = null;
      try {
        mod = await import(spec);
      } catch (error) {
        throw new Error('import 插件模块失败（' + spec + '）：' + ((error && error.message) || error));
      }
      if (!mod || typeof mod.mount !== 'function') {
        const names = mod ? Object.keys(mod).join(',') : '';
        throw new Error('ui.js 未导出 mount(el, api)（当前导出：' + (names || '空') + '）');
      }
      return { mount: mod.mount, route: 'module', specifier: spec };
    }
    if (!source) {
      throw new Error('没有可执行路线：宿主没给 uiUrl，也没有 ui.js 源码（CSP 下必须给 uiUrl）');
    }
    if (!canEval()) {
      throw new Error('没有可执行路线：CSP 禁 eval，且宿主没给 uiUrl —— 只有源码无法执行');
    }
    const ui = compileUi(source, entry.id);
    return { mount: ui.mount, route: 'eval', specifier: '' };
  }

  /**
   * 挂一个实例到指定 box。成功返回 { dispose, listeners, route }，失败抛错（调用方决定留不留旧的）。
   * 注意：这里**先不动 registry**，全部成功后才由调用方提交 —— 这是热替换能回滚的前提。
   */
  async function buildInstance(entry, box) {
    const id = entry.id;
    const listeners = makeListenerRegistry(id);
    const api = makeApi(entry, listeners, box);
    const ui = await loadMount(entry);
    const returned = ui.mount(box, api);
    /* 契约：返回 dispose。也接受 {dispose} 对象（少数插件会这么写），两种都认。 */
    let dispose = null;
    if (typeof returned === 'function') dispose = returned;
    else if (returned && typeof returned.dispose === 'function') dispose = () => returned.dispose();
    return {
      dispose: dispose ? guardPlugin(id, 'dispose', dispose) : null,
      hasDispose: Boolean(dispose),
      listeners,
      route: ui.route,
    };
  }

  /** 全新挂载（不涉及旧版）。 */
  async function mount(id) {
    const entry = findEntry(id);
    if (!entry) return { ok: false, reason: 'no-entry' };
    const check = currentEntry(entry);
    if (!check.ok) {
      setUiState(id, entry, 'skipped', 'manifest 不合格：' + check.reason);
      return { ok: false, reason: check.reason, detail: check.detail };
    }
    const slot = slotOf(id);
    if (!slot) {
      setUiState(id, entry, 'no-slot', '页面没有 ' + SLOT_SELECTOR(id) + ' 插槽');
      return { ok: false, reason: 'no-slot' };
    }
    const existing = state.registry.get(id);
    if (existing && existing.box && slot.contains(existing.box)) return { ok: true, already: true };

    const box = newBox(id, 'mount');
    let built = null;
    try {
      built = await buildInstance(entry, box);
    } catch (error) {
      recordError(id, 'mount', error);
      try { box.remove(); } catch (_) { /* ignore */ }
      setUiState(id, entry, 'error', String((error && error.message) || error));
      return { ok: false, reason: 'mount-failed', message: String((error && error.message) || error) };
    }
    slot.appendChild(box);
    state.registry.set(id, {
      entry,
      box,
      dispose: built.dispose,
      hasDispose: built.hasDispose,
      listeners: built.listeners,
      route: built.route,
      uiState: 'mounted',
      error: '',
      mountedAt: Date.now(),
      seq: ++state.seq,
    });
    return { ok: true, mounted: true, route: built.route };
  }

  /** 卸载：先摘监听 → 再 dispose → 再拆 DOM。顺序不能反（dispose 里可能还要用到自己的 DOM）。 */
  function unmount(id) {
    const cur = state.registry.get(id);
    if (!cur) return { ok: true, already: true };
    const listenersBefore = cur.listeners ? cur.listeners.count() : 0;
    if (cur.listeners) cur.listeners.clear();
    if (cur.dispose) {
      try {
        cur.dispose();
      } catch (error) {
        recordError(id, 'dispose', error);
      }
    }
    if (cur.box) {
      try { cur.box.remove(); } catch (error) { recordError(id, '拆 DOM', error); }
    }
    state.registry.delete(id);
    return { ok: true, listenersBefore, listenersAfter: 0, hadDispose: Boolean(cur.hasDispose) };
  }

  /**
   * 热替换：**新版挂成功之后**才拆旧版。
   * 新版挂不上（编译失败 / mount 抛错 / 取不到源码）→ 旧版原封不动留在页面上。
   */
  async function reload(id) {
    const cur = state.registry.get(id);
    const entry = (cur && cur.entry) || findEntry(id);
    if (!entry) return { ok: false, reason: 'no-entry' };
    const check = currentEntry(entry);
    if (!check.ok) return { ok: false, reason: check.reason, detail: check.detail };
    const slot = slotOf(id);
    if (!slot) return { ok: false, reason: 'no-slot' };

    const nextBox = newBox(id, 'swap');
    let built = null;
    try {
      built = await buildInstance(entry, nextBox);
    } catch (error) {
      recordError(id, '热替换 mount', error);
      try { nextBox.remove(); } catch (_) { /* ignore */ }
      if (cur) {
        cur.error = String((error && error.message) || error);
        cur.uiState = 'mounted'; // 旧版仍然在用，状态照实写 mounted
      }
      return { ok: false, reason: 'mount-failed', kept: Boolean(cur), message: String((error && error.message) || error) };
    }

    /* ---- 到这里新版已经证明自己活着，开始原子替换 ---- */
    if (cur && cur.box && cur.box.parentNode) cur.box.parentNode.insertBefore(nextBox, cur.box);
    else slot.appendChild(nextBox);

    const oldListeners = cur && cur.listeners ? cur.listeners.count() : 0;
    if (cur && cur.listeners) cur.listeners.clear();
    if (cur && cur.dispose) {
      try {
        cur.dispose();
      } catch (error) {
        recordError(id, '旧版 dispose', error);
      }
    }
    if (cur && cur.box) {
      try { cur.box.remove(); } catch (error) { recordError(id, '拆旧 DOM', error); }
    }

    state.registry.set(id, {
      entry,
      box: nextBox,
      dispose: built.dispose,
      hasDispose: built.hasDispose,
      listeners: built.listeners,
      route: built.route,
      uiState: 'mounted',
      error: '',
      mountedAt: Date.now(),
      seq: ++state.seq,
    });
    return {
      ok: true,
      swapped: Boolean(cur),
      oldListenersCleared: oldListeners,
      oldDisposeCalled: Boolean(cur && cur.hasDispose),
      route: built.route,
    };
  }

  function setUiState(id, entry, uiState, error) {
    const cur = state.registry.get(id);
    if (cur) {
      cur.uiState = uiState;
      cur.error = String(error || '');
      return;
    }
    state.registry.set(id, {
      entry,
      box: null,
      dispose: null,
      listeners: null,
      uiState,
      error: String(error || ''),
      mountedAt: 0,
      seq: 0,
    });
  }

  function findEntry(id) {
    return state.entries.find((entry) => entry && entry.id === id) || null;
  }

  /* ---------------- 列表 / 批量 ---------------- */

  async function refresh() {
    const res = await hostInvoke('plugin:list', {});
    noteHost(res);
    if (!res || res.ok !== true) {
      state.entries = [];
      return { ok: Boolean(res && res.ok), plugins: [], reason: (res && res.reason) || 'unknown' };
    }
    state.entries = Array.isArray(res.plugins) ? res.plugins : [];
    return { ok: true, plugins: state.entries };
  }

  /** 把所有「启用且有 UI」的插件挂上；已挂的保持不动，禁用/卸载的摘掉。 */
  async function mountAll() {
    const listed = await refresh();
    if (!listed.ok) return { ok: false, reason: listed.reason, mounted: 0 };
    const mounted = [];
    const failed = [];
    for (const entry of state.entries) {
      if (!entry || !entry.id) continue;
      const enabled = entry.enabled !== false && entry.status !== 'disabled';
      if (!enabled) {
        if (state.registry.has(entry.id)) unmount(entry.id);
        continue;
      }
      if (entry.status === 'error') {
        setUiState(entry.id, entry, 'error', entry.error || '宿主标记为 error');
        continue;
      }
      const result = await mount(entry.id);
      if (result.ok) mounted.push(entry.id);
      else failed.push({ id: entry.id, reason: result.reason });
    }
    /* 宿主列表里已经没有的插件 → 摘掉（卸载后残留的最后一道） */
    for (const id of Array.from(state.registry.keys())) {
      if (!state.entries.some((entry) => entry && entry.id === id)) unmount(id);
    }
    return { ok: true, mounted, failed };
  }

  /* ---------------- 对外口 ---------------- */

  window.YanJiePluginLoader = {
    apiVersion: API_VERSION,
    permissionWhitelist: PERMISSION_WHITELIST.slice(),
    refresh,
    mountAll,
    mount,
    unmount,
    reload,
    setBridge,
    setSourceProvider,
    setUrlProvider,
    /* eval 能力：evalCapability() 只读启动时那一次的结果（推荐）；
     * canEval() 会按需触发探测，从 CDP 求值里调会假绿，只给人工诊断用。 */
    canEval,
    evalCapability,
    /* 只读快照：断言与设置页都用它，不外泄内部 Map */
    getState() {
      const plugins = [];
      for (const [id, cur] of state.registry) {
        plugins.push({
          id,
          version: (cur.entry && cur.entry.version) || '',
          uiState: cur.uiState,
          error: cur.error || '',
          listeners: cur.listeners ? cur.listeners.count() : 0,
          hasDispose: Boolean(cur.hasDispose),
          mountedAt: cur.mountedAt,
          hasBox: Boolean(cur.box && cur.box.isConnected),
          /* 'module' = 走 import()；'eval' = 走了 new Function 兜底（CSP 下不该出现） */
          route: cur.route || '',
        });
      }
      return {
        hostReady: state.hostReady,
        /* 启动时在本文件脚本语境里测出的 eval 能力。false = CSP 禁 eval，只有 module 路线可用。 */
        evalAllowed: evalCapability(),
        slots: Array.from(document.querySelectorAll('[data-plugin-slot]')).map((el) => el.getAttribute('data-plugin-slot')),
        plugins,
        errors: state.errors.map((entry) => ({ ...entry })),
      };
    },
    getListenerCount(id) {
      const cur = state.registry.get(id);
      return cur && cur.listeners ? cur.listeners.count() : 0;
    },
    clearErrors() {
      state.errors.length = 0;
      return true;
    },
  };

  /* 启动：宿主没接上就什么都不做（不报错、不改 DOM）。 */
  function start() {
    /* 在这里（本文件自己的脚本语境，受 CSP 管辖）把 eval 能力定下来。
     * 放在 start 里而不是首次用到时算，是为了让断言与设置页读到的是**真值**：
     * 首次用到很可能是从 CDP 求值链上进来的，那一路会假绿。 */
    canEval();
    hostInvoke('plugin:list', {}).then((res) => {
      noteHost(res);
      if (res && res.ok === true) {
        /* 有宿主：把已启用的挂上；设置页插槽若还没渲染，会走 no-slot 并留痕，等 #180 打开设置页时再调 mountAll。 */
        mountAll().catch((error) => recordError('loader', 'mountAll', error));
      }
      /* 宿主会推 plugin:changed；本文件只暴露 refresh/mountAll，订阅交给 #178/#180 在 preload 侧接。 */
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
