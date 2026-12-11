/* 设置里的「插件」页（#180）。
 *
 * 契约（#177，audit/caliber-plugin/CALIBER.md）：
 *   目录   <userData>/plugins/<id>/  = plugin.json + 可选 index.js / ui.js + data/
 *   通道   plugin:list / toggle / install / update / reload / uninstall / pickSource
 *          全部返回 { ok, ... }；失败带 reason。
 *   状态   status ∈ enabled / disabled / error；error 是给人看的原文。
 *
 * 这一页只做三件事：把列表照原样显示出来、把按钮接到通道上、把插槽留给加载器。
 * **不算钱、不碰报价/单号/公司档案、不碰纸面** —— 面板是宿主给的，不是插件自己画的。
 *
 * 桥形态不自己发明：跟 plugin-loader.js（#179）一致，
 *   ① window.desktop.plugin.invoke(channel, payload)   ← #178 接线后的标准形态
 *   ② window.desktop.plugin[<去掉前缀的通道名>](payload) ← 按通道逐个挂的形态
 *   ③ window.desktop.<camelCase>(payload)               ← preload 直挂（preload.js 既有习惯）
 * 三条都认，谁先接上就用谁；都没有就明说「宿主未就绪」，不假装成功。
 *
 * 与 #166 的关系：那条规定「费用与价格字段只用颜色、不许文字」。
 * 这里是管理界面，状态必须写字（已启用 / 已停用 / 加载失败 + error 原文），两者不冲突。
 */
(function () {
  'use strict';

  const CH = {
    list: 'plugin:list',
    toggle: 'plugin:toggle',
    install: 'plugin:install',
    update: 'plugin:update',
    reload: 'plugin:reload',
    uninstall: 'plugin:uninstall',
    pick: 'plugin:pickSource',
    ui: 'plugin:uiSource',
    changed: 'plugin:changed',
  };

  /* 通道 → preload 直挂方法名（preload.js 的既有命名：camelCase，invoke 到同名通道） */
  const DIRECT = {
    'plugin:list': ['pluginList'],
    'plugin:toggle': ['pluginToggle'],
    'plugin:install': ['pluginInstall'],
    'plugin:update': ['pluginUpdate'],
    'plugin:reload': ['pluginReload'],
    'plugin:uninstall': ['pluginUninstall'],
    'plugin:pickSource': ['pluginPickSource'],
  };

  const BADGE = { enabled: '已启用', disabled: '已停用', error: '加载失败' };

  const NOOP = () => {};
  let seq = 0;              // 列表请求序号：过期回包丢弃
  let pendingUninstall = null;
  let booted = false;

  function $(id) {
    return document.getElementById(id);
  }

  function str(v) {
    return typeof v === 'string' ? v : v == null ? '' : String(v);
  }

  function esc(v) {
    return str(v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function hostBridge() {
    const desktop = window.desktop || {};
    return desktop.plugin || {};
  }

  /* 统一调用口。返回 Promise<{ok, ...}>，永不 throw —— 面板不许因为一个按钮抛出就整页失效（#176 的教训）。 */
  function call(channel, payload) {
    const args = payload == null ? {} : payload;
    const desktop = window.desktop || {};
    const plugin = hostBridge();
    if (typeof plugin.invoke === 'function') {
      try {
        return Promise.resolve(plugin.invoke(channel, args)).catch((error) => ({
          ok: false,
          reason: 'bridge-threw',
          message: str(error && error.message),
        }));
      } catch (error) {
        return Promise.resolve({ ok: false, reason: 'bridge-threw', message: str(error && error.message) });
      }
    }
    const short = str(channel).replace(/^plugin:/, '');
    if (typeof plugin[short] === 'function') {
      try {
        return Promise.resolve(plugin[short](args));
      } catch (error) {
        return Promise.resolve({ ok: false, reason: 'bridge-threw', message: str(error && error.message) });
      }
    }
    for (const name of DIRECT[channel] || []) {
      if (typeof desktop[name] === 'function') {
        try {
          return Promise.resolve(desktop[name](args));
        } catch (error) {
          return Promise.resolve({ ok: false, reason: 'bridge-threw', message: str(error && error.message) });
        }
      }
    }
    return Promise.resolve({ ok: false, reason: 'no-host', message: '插件宿主未就绪（preload 未暴露 plugin 桥）' });
  }

  function subscribeChanged(cb) {
    const desktop = window.desktop || {};
    const plugin = hostBridge();
    try {
      if (typeof desktop.onPluginChanged === 'function') return desktop.onPluginChanged(cb) || NOOP;
      if (typeof plugin.onChanged === 'function') return plugin.onChanged(cb) || NOOP;
      if (typeof plugin.on === 'function') return plugin.on('plugin:changed', cb) || NOOP;
      if (typeof desktop.on === 'function') return desktop.on(CH.changed, cb) || NOOP;
    } catch (error) {
      console.error('[plugin-ui] 订阅 plugin:changed 失败：' + str(error && error.message), error);
    }
    return NOOP;
  }

  /* ---------------- 归一化 ---------------- */

  /* status 三态只认契约里的三个值；缺字段按 enabled 算，error 优先。
   * 宿主写错（比如把 enabled 写成字符串 'false'）也不许把它显示成"已启用"。 */
  function statusOf(p) {
    const item = p || {};
    const raw = str(item.status).toLowerCase();
    if (raw === 'error') return 'error';
    if (raw === 'disabled') return 'disabled';
    if (item.enabled === false) return 'disabled';
    return 'enabled';
  }

  function normalise(p) {
    const item = p || {};
    const id = str(item.id);
    const apiVersion = Number(item.apiVersion);
    return {
      id,
      name: str(item.name) || id || '未命名插件',
      version: str(item.version),
      description: str(item.description),
      author: str(item.author),
      apiVersion: Number.isFinite(apiVersion) ? apiVersion : null,
      enabled: statusOf(item) !== 'disabled',
      status: statusOf(item),
      error: str(item.error),
      updatedAt: str(item.updatedAt),
      installedAt: str(item.installedAt),
      permissions: Array.isArray(item.permissions) ? item.permissions.map(str) : [],
    };
  }

  /* ---------------- 渲染 ---------------- */

  function badgeHtml(status) {
    const kind = BADGE[status] ? status : 'enabled';
    return `<span class="plugin-badge is-${kind}">${BADGE[kind]}</span>`;
  }

  function cardHtml(p) {
    const id = esc(p.id);
    const status = p.status;
    const version = p.version ? `v${esc(p.version)}` : '版本未填';
    const api = p.apiVersion == null ? '' : p.apiVersion === 1 ? '接口 v1' : `接口 v${esc(p.apiVersion)}（不兼容）`;
    const author = p.author ? `作者 ${esc(p.author)}` : '作者未填';
    const descClass = p.description ? 'plugin-desc' : 'plugin-desc is-missing';
    const descText = p.description ? esc(p.description) : '未填功能描述';
    const updated = p.updatedAt && p.updatedAt !== p.installedAt ? `更新于 ${esc(p.updatedAt)}` : '';
    const errorHtml = p.error
      ? `<p class="plugin-error" data-plugin-error="${id}">${esc(p.error)}</p>`
      : '';
    const off = status === 'disabled';
    return (
      `<article class="plugin-card is-${status}" data-plugin-id="${id}">` +
        '<div class="plugin-main">' +
          '<div class="plugin-head">' +
            `<b class="plugin-name" data-plugin-name="${id}">${esc(p.name)}</b>` +
            `<span class="plugin-version" data-plugin-version="${id}">${version}</span>` +
            badgeHtml(status) +
          '</div>' +
          `<p class="${descClass}" data-plugin-desc="${id}">${descText}</p>` +
          '<div class="plugin-meta">' +
            `<span class="plugin-id" title="插件 id">${id || '（缺 id）'}</span>` +
            `<span data-plugin-author="${id}">${author}</span>` +
            (api ? `<span>${api}</span>` : '') +
            (updated ? `<span>${updated}</span>` : '') +
          '</div>' +
          errorHtml +
          `<div class="plugin-slot" data-plugin-slot="${id}"></div>` +
        '</div>' +
        '<div class="plugin-actions">' +
          `<label class="plugin-switch" title="${off ? '点一下启用' : '点一下停用'}">` +
            `<input type="checkbox" data-plugin-act="toggle" data-plugin-id="${id}"` +
            `${off ? '' : ' checked'} aria-label="启用 ${esc(p.name)}" />` +
          '</label>' +
          '<div class="plugin-actions-row">' +
            `<button class="ghost-btn" type="button" data-plugin-act="update" data-plugin-id="${id}" title="选一个 zip 覆盖成更高版本">更新</button>` +
            `<button class="ghost-btn" type="button" data-plugin-act="reload" data-plugin-id="${id}" title="热重载这个插件">重载</button>` +
            `<button class="ghost-btn is-danger" type="button" data-plugin-act="uninstall" data-plugin-id="${id}" title="删掉这个插件">卸载</button>` +
          '</div>' +
        '</div>' +
      '</article>'
    );
  }

  function emptyHtml(message) {
    return (
      '<div class="plugin-empty" data-plugin-empty="1">' +
        '<b>还没有安装插件</b>' +
        `<span>${esc(message || '插件是本机的一个小目录，装完立刻生效，停用不影响报价与单据。')}</span>` +
        '<button class="ghost-btn" type="button" data-plugin-act="install-zip">安装插件（zip）</button>' +
      '</div>'
    );
  }

  function setStatus(text, kind) {
    const node = $('pluginStatus');
    if (!node) return;
    node.classList.toggle('is-ok', kind === 'ok');
    node.classList.toggle('is-error', kind === 'error');
    node.textContent = text || '';
  }

  /* 只重画列表容器，不整页重绘 —— 保住滚动位置与键盘焦点（设置页很长，跳回顶部等于把用户踢走）。 */
  function render(list, note) {
    const box = $('pluginList');
    if (!box) return;
    const body = box.closest('.settings-body');
    const scrollTop = body ? body.scrollTop : 0;
    const active = document.activeElement;
    const focusId = active && active.getAttribute ? active.getAttribute('data-plugin-id') : '';
    const focusAct = active && active.getAttribute ? active.getAttribute('data-plugin-act') : '';

    const items = (Array.isArray(list) ? list : []).map(normalise).filter((p) => p.id);
    box.innerHTML = items.length ? items.map(cardHtml).join('') : emptyHtml(note);

    if (body) body.scrollTop = scrollTop;
    if (focusId && focusAct) {
      const again = box.querySelector(`[data-plugin-act="${focusAct}"][data-plugin-id="${focusId}"]`);
      if (again && typeof again.focus === 'function') again.focus({ preventScroll: true });
    }
    /* 装完立刻生效 = 让加载器把这些插槽挂上，不重启 */
    if (items.some((p) => p.enabled && p.status !== 'error')) {
      try {
        window.YanJiePluginLoader?.mountAll?.();
      } catch (error) {
        console.error('[plugin-ui] mountAll 失败：' + str(error && error.message), error);
      }
    }
    return items;
  }

  /* ---------------- 取列表 ---------------- */

  async function refresh(opts) {
    const mine = ++seq;
    const res = await call(CH.list, {});
    if (mine !== seq) return null; // 有更新的请求在飞，这份回包作废
    if (!res || res.ok !== true) {
      const reason = str(res && (res.message || res.reason)) || '未知原因';
      render([], '');
      const box = $('pluginList');
      if (box) box.innerHTML = emptyHtml('读不到插件列表。');
      setStatus(`读不到插件列表：${reason}`, 'error');
      return null;
    }
    const list = Array.isArray(res.plugins) ? res.plugins : [];
    const items = render(list, '');
    if (opts && opts.quiet) return items;
    const bad = items.filter((p) => p.status === 'error');
    if (!items.length) setStatus('还没有安装插件。点下面的「安装插件（zip）」或「安装插件（目录）」。', '');
    else if (bad.length) setStatus(`${items.length} 个插件，其中 ${bad.length} 个加载失败（错误原文见卡片内）。`, 'error');
    else setStatus(`${items.length} 个插件，全部正常。`, 'ok');
    return items;
  }

  function cardOf(id) {
    const box = $('pluginList');
    if (!box) return null;
    for (const card of box.querySelectorAll('.plugin-card')) {
      if (card.getAttribute('data-plugin-id') === String(id)) return card;
    }
    return null;
  }

  /* 操作期间把这张卡上的控件全禁掉，防连点造成两个请求同时在飞；
   * 只禁这一张卡，别的卡不受影响（失败的插件也不该拖累邻居）。 */
  function busy(card, on) {
    if (!card) return;
    card.classList.toggle('is-busy', Boolean(on));
    for (const node of card.querySelectorAll('button, input')) node.disabled = Boolean(on);
  }

  /* ---------------- 交互 ---------------- */

  async function togglePlugin(id, enabled, input) {
    const card = cardOf(id);
    busy(card, true);
    const res = await call(CH.toggle, { id, enabled });
    busy(card, false);
    if (!res || res.ok !== true) {
      if (input) input.checked = !enabled;
      setStatus(`「${id}」${enabled ? '启用' : '停用'}失败：${str(res && (res.message || res.reason)) || '未知原因'}`, 'error');
      return;
    }
    await refresh();
    setStatus(`「${id}」已${enabled ? '启用' : '停用'}。${enabled ? '' : '文件保留，随时可以再打开。'}`, 'ok');
  }

  async function reloadPlugin(id) {
    const card = cardOf(id);
    busy(card, true);
    const res = await call(CH.reload, { id });
    busy(card, false);
    if (!res || res.ok !== true) {
      setStatus(`「${id}」重载失败：${str(res && (res.message || res.reason)) || '未知原因'}`, 'error');
      return;
    }
    await refresh();
    setStatus(`「${id}」已重新加载。`, 'ok');
  }

  async function pickSource(mode) {
    const picked = await call(CH.pick, { mode });
    if (!picked || picked.ok !== true) {
      const reason = str(picked && picked.reason);
      if (reason === 'cancelled' || reason === 'canceled') {
        setStatus('已取消，没有改动。', '');
        return '';
      }
      setStatus(`选择失败：${str(picked && (picked.message || picked.reason)) || '未知原因'}`, 'error');
      return '';
    }
    return str(picked.path || picked.sourcePath);
  }

  async function installPlugin(mode) {
    setStatus(mode === 'dir' ? '正在选择插件目录…' : '正在选择 zip…', '');
    const path = await pickSource(mode);
    if (!path) return;
    setStatus('正在安装，装完立刻生效…', '');
    const res = await call(CH.install, { sourcePath: path });
    if (!res || res.ok !== true) {
      setStatus(`安装失败：${str(res && (res.message || res.reason)) || '未知原因'}`, 'error');
      return;
    }
    const items = await refresh({ quiet: true });
    const one = res.plugin ? normalise(res.plugin) : null;
    const id = one ? one.id : '';
    setStatus(`已安装${one ? `「${one.name}」` : ''}${id ? ` (${id})` : ''}，已在列表里，不用重启。`, 'ok');
    return items;
  }

  async function updatePlugin(id) {
    setStatus(`正在选择「${id}」的新版本 zip…`, '');
    const path = await pickSource('zip');
    if (!path) return;
    const card = cardOf(id);
    busy(card, true);
    const res = await call(CH.update, { sourcePath: path });
    busy(card, false);
    if (!res || res.ok !== true) {
      const reason = str(res && res.reason);
      if (reason === 'not-newer') {
        setStatus(`「${id}」没有更新：这不是更高的版本号（v1 不支持降级）。`, 'error');
      } else {
        setStatus(`「${id}」更新失败：${str(res && (res.message || res.reason)) || '未知原因'}`, 'error');
      }
      return;
    }
    await refresh();
    setStatus(`「${id}」已更新${res.plugin && res.plugin.version ? ` 到 v${str(res.plugin.version)}` : ''}，不用重启。`, 'ok');
  }

  /* ---------------- 卸载确认 ---------------- */

  function openConfirm(id) {
    const modal = $('pluginConfirmModal');
    if (!modal) return;
    const card = cardOf(id);
    const name = card ? str(card.querySelector('.plugin-name')?.textContent) : id;
    pendingUninstall = id;
    const text = $('pluginConfirmText');
    if (text) text.textContent = `要卸载「${name || id}」吗？卸载后它挂在设置里的面板会立刻消失。`;
    const del = $('pluginDeleteData');
    if (del) del.checked = true; // 默认勾＝keepData:false
    modal.hidden = false;
    $('pluginConfirmCancel')?.focus();
  }

  function closeConfirm() {
    const modal = $('pluginConfirmModal');
    if (modal) modal.hidden = true;
    pendingUninstall = null;
  }

  async function confirmUninstall() {
    const id = pendingUninstall;
    if (!id) return;
    const del = $('pluginDeleteData');
    const keepData = !(del && del.checked);
    const ok = $('pluginConfirmOk');
    if (ok) ok.disabled = true;
    const res = await call(CH.uninstall, { id, keepData });
    if (ok) ok.disabled = false;
    closeConfirm();
    if (!res || res.ok !== true) {
      setStatus(`卸载「${id}」失败：${str(res && (res.message || res.reason)) || '未知原因'}`, 'error');
      return;
    }
    await refresh();
    setStatus(`已卸载「${id}」${keepData ? '，数据保留（重装同一 id 可接回）' : '，插件数据一并删除'}。`, 'ok');
  }

  /* ---------------- 事件 ---------------- */

  function bindList() {
    const box = $('pluginList');
    if (!box) return;

    box.addEventListener('change', (event) => {
      const input = event.target.closest('input[data-plugin-act="toggle"]');
      if (!input) return;
      togglePlugin(input.getAttribute('data-plugin-id'), Boolean(input.checked), input);
    });

    box.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-plugin-act]');
      if (!btn || btn.tagName === 'INPUT') return;
      const act = btn.getAttribute('data-plugin-act');
      const id = btn.getAttribute('data-plugin-id') || '';
      if (act === 'install-zip') installPlugin('zip');
      else if (act === 'update') updatePlugin(id);
      else if (act === 'reload') reloadPlugin(id);
      else if (act === 'uninstall') openConfirm(id);
    });
  }

  function bindToolbar() {
    $('pluginInstallZip')?.addEventListener('click', () => installPlugin('zip'));
    $('pluginInstallDir')?.addEventListener('click', () => installPlugin('dir'));
    $('pluginRefresh')?.addEventListener('click', () => {
      setStatus('正在刷新…', '');
      refresh().catch((error) => setStatus('刷新失败：' + str(error && error.message), 'error'));
    });
    $('pluginConfirmCancel')?.addEventListener('click', closeConfirm);
    $('pluginConfirmOk')?.addEventListener('click', () => {
      confirmUninstall().catch((error) => setStatus('卸载失败：' + str(error && error.message), 'error'));
    });
    const modal = $('pluginConfirmModal');
    modal?.addEventListener('click', (event) => {
      if (event.target === modal) closeConfirm();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      const m = $('pluginConfirmModal');
      if (m && !m.hidden) closeConfirm();
    });
  }

  /* 设置面板一打开就刷一次。用 MutationObserver 盯 hidden 属性，
   * 不管是点侧栏按钮还是 Ctrl+, 打开的都能覆盖到，也不用去改 app.js。 */
  function watchSettingsOpen() {
    const modal = $('yanjieSettingsModal');
    if (!modal) return;
    let wasOpen = !modal.hidden;
    const onChange = () => {
      const open = !modal.hidden;
      if (open && !wasOpen) {
        refresh().catch((error) => setStatus('读取插件失败：' + str(error && error.message), 'error'));
      }
      wasOpen = open;
    };
    new MutationObserver(onChange).observe(modal, { attributes: true, attributeFilter: ['hidden'] });
    if (wasOpen) onChange();
  }

  function boot() {
    if (booted) return;
    booted = true;
    bindList();
    bindToolbar();
    watchSettingsOpen();
    subscribeChanged((payload) => {
      /* 宿主推变化 → 只刷列表，不整页重绘，不打断正在做的事 */
      const id = str(payload && (payload.id || payload.pluginId));
      refresh({ quiet: true })
        .then((items) => {
          if (!items) return;
          const target = id ? items.find((p) => p.id === id) : null;
          if (target && target.status === 'error') setStatus(`「${target.id}」加载失败：${target.error || '未知原因'}`, 'error');
        })
        .catch((error) => console.error('[plugin-ui] plugin:changed 刷新失败：' + str(error && error.message), error));
    });
    refresh().catch((error) => setStatus('读取插件失败：' + str(error && error.message), 'error'));
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

  window.YanJiePluginUI = {
    channels: { ...CH },
    /* 断言用：归一化与状态判据是纯函数，可脱离 DOM 直接测 */
    normalise,
    statusOf,
    badgeOf: (p) => BADGE[statusOf(p)] || BADGE.enabled,
    refresh,
    render,
    installPlugin,
    updatePlugin,
    togglePlugin,
    openConfirm,
    closeConfirm,
    confirmUninstall,
    pendingUninstall: () => pendingUninstall,
  };
})();
