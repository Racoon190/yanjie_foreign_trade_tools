'use strict';

/**
 * port-ui.js —— 港口红绿灯 / 特殊情况告警 / 预估船期（任务 #56）
 *
 * 数据只来自 window.Extern（#54 契约，见 EXTERN-CONTRACT.md），本文件不发任何请求、不写 fetch。
 *
 * 三条硬约束（写在代码里，不靠自觉）：
 *   1. 取不到 / 来源没收录 → 灰灯「无数据」。**灰不是绿**，绝不用绿灯兜底
 *      （EXTERN-CONTRACT 2.1：unknown 不是绿色）。
 *   2. 悬停详情只引用来源原文（detail / desc / note），不写「持续中」「已解除」
 *      「预计 X 日恢复」——来源没有结束时间，这句话会进客户沟通。
 *   3. 船期必须整句带 basis（含「本机估算，非船公司班期」），取不到写「无法估算」，不猜不留空。
 *
 * 第三方数据只进面板：本文件只操作面板 DOM，不碰 piState、不碰 buildPaperHtml。
 * 导出 PDF 里出现「拥堵 / 军事演习 / 实弹射击」由 #57 的 extern-not-on-paper 断言守。
 */

(function initPortUi(global) {
  if (!global || !global.document) return;

  const doc = global.document;

  const LEVEL_LABEL = { green: '无拥堵', yellow: '拥堵一般', red: '拥堵严重', unknown: '无数据' };

  const FIELDS = [
    { id: 'piPortLoading', role: 'loading', label: '装运港' },
    { id: 'piPortDestination', role: 'destination', label: '目的港' },
  ];

  /* 取数失败的原因必须说人话，且不能说得像「畅通」 */
  const REASON_TEXT = {
    NOT_FOUND: '数据源未收录该港口',
    EMPTY: '数据源无可用港口目录',
    AMBIGUOUS: '匹配到多个不同港口，无法确定',
    EMPTY_KEY: '港口名为空',
    NO_DATA: '数据源无拥堵记录',
    OFFLINE_MODE: '离线模式，未取数',
    TIMEOUT: '取数超时',
    PORT_NOT_FOUND: '端点港口缺坐标记录',
    NO_GEOMETRY: '无可用航线几何',
    EMPTY_ENDPOINT: '起讫港未填齐',
  };

  const state = {
    fields: {},          // id -> { input, wrap, chip, key, status, events }
    routeKey: '',
    routeEvents: [],
    tipTarget: null,
    tipTimer: null,
    debounce: null,
    lastPair: '',
    booted: false,
  };

  let tipEl = null;
  let alertEl = null;
  let etaEl = null;

  /* ---------------------------------------------------------------- 工具 */

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function externApi() {
    return global.Extern && typeof global.Extern === 'object' ? global.Extern : null;
  }

  function reasonText(reason) {
    return REASON_TEXT[reason] || '取数失败';
  }

  function fmtInt(n) {
    return Number.isFinite(Number(n)) ? Number(n).toLocaleString('en-US') : '—';
  }

  function fmtStamp(value) {
    const s = String(value || '');
    return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 16).replace('T', ' ') : s;
  }

  function valueOf(id) {
    const el = doc.getElementById(id);
    return el ? String(el.value || '').trim() : '';
  }

  /* 永不 reject：Extern 契约说它不抛，但渲染层不能拿「不抛」当保证 */
  async function safeCall(fn) {
    try {
      const result = await fn();
      return result && typeof result === 'object' ? result : { ok: false, reason: 'BAD_RESULT' };
    } catch (error) {
      return { ok: false, reason: 'CALL_FAILED' };
    }
  }

  /* ---------------------------------------------------------------- 灯 */

  function ensureChip(field) {
    if (field.chip) return field.chip;
    const input = field.input;
    const wrap = input.closest('.quote-field') || input.parentNode;
    if (!wrap) return null;

    let chip = null;
    for (const child of Array.from(wrap.children)) {
      if (child.classList && child.classList.contains('port-st')) { chip = child; break; }
    }
    if (!chip) {
      chip = doc.createElement('em');
      chip.className = 'port-st';
      chip.dataset.level = 'unknown';
      chip.dataset.portFor = field.id;
      chip.innerHTML = '<i class="port-dot" data-level="unknown"></i><b>未查询</b>';
      wrap.appendChild(chip);
    }

    wrap.addEventListener('mouseenter', () => scheduleTip(field));
    wrap.addEventListener('mouseleave', () => hideTip());
    wrap.addEventListener('focusout', () => hideTip());

    field.wrap = wrap;
    field.chip = chip;
    return chip;
  }

  function setChip(field, level, text) {
    const chip = ensureChip(field);
    if (!chip) return;
    const safeLevel = LEVEL_LABEL[level] ? level : 'unknown';
    chip.dataset.level = safeLevel;
    const dot = chip.querySelector('.port-dot');
    if (dot) dot.dataset.level = safeLevel;
    const label = chip.querySelector('b');
    if (label) label.textContent = text || LEVEL_LABEL[safeLevel];
    chip.title = '';
  }

  /* ---------------------------------------------------------------- 浮层 */

  function ensureTip() {
    if (!tipEl) {
      tipEl = doc.createElement('div');
      tipEl.className = 'port-tip';
      tipEl.hidden = true;
      tipEl.setAttribute('role', 'tooltip');
      doc.body.appendChild(tipEl);
    }
    return tipEl;
  }

  function eventHtml(ev) {
    const severity = ev.severity === 'high' ? '紧急' : '常规';
    const cls = ev.danger ? 'is-danger' : ev.pending ? 'is-pending' : '';
    const flag = ev.pending ? '（生效日未到）' : '';
    let html = `<div class="port-tip-ev">`;
    html += `<b class="${cls}">${esc(severity)} · ${esc(ev.title || '来源未命名事件')}${esc(flag)}</b>`;
    if (ev.region) html += `<span>区域：${esc(ev.region)}${ev.distanceNm != null ? ` · 距港口 ${Math.round(ev.distanceNm)} 海里` : ''}</span>`;
    else if (ev.distanceNm != null) html += `<span>距港口 ${Math.round(ev.distanceNm)} 海里</span>`;
    if (ev.desc) html += `<span class="port-tip-desc">${esc(ev.desc)}</span>`;
    if (ev.effectiveFrom) html += `<span class="is-note">来源生效日 ${esc(fmtStamp(ev.effectiveFrom))}</span>`;
    if (ev.note) html += `<span class="is-note">${esc(ev.note)}</span>`;
    html += `</div>`;
    return html;
  }

  function tipHtml(field) {
    const st = field.status || null;
    const events = Array.isArray(field.events) ? field.events : [];
    const level = (st && st.level) || 'unknown';

    let html = `<div class="port-tip-head"><i class="port-dot" data-level="${esc(level)}"></i>`;
    html += `<b>${esc((st && (st.nameCn || st.nameEn)) || field.key)}</b>`;
    if (st && st.code) html += `<span>${esc(st.code)}</span>`;
    html += `</div>`;

    if (!st) {
      html += `<div class="port-tip-level" data-level="unknown">尚未查询</div>`;
      return html;
    }

    if (st.ok) {
      html += `<div class="port-tip-level" data-level="${esc(level)}">${esc(LEVEL_LABEL[level] || '无数据')}</div>`;
      if (st.detail) html += `<div class="port-tip-detail">${esc(st.detail)}</div>`;
      if (Number(st.terminals) > 1) {
        html += `<div class="port-tip-meta">${Number(st.terminals)} 个码头，最重：${esc(LEVEL_LABEL[level])}</div>`;
      }
      if (st.updatedAt) html += `<div class="port-tip-meta">来源更新 ${esc(fmtStamp(st.updatedAt))}</div>`;
      if (st.stale) html += `<div class="port-tip-meta is-warn">使用了过期的本地缓存</div>`;
    } else {
      html += `<div class="port-tip-level" data-level="unknown">无数据</div>`;
      html += `<div class="port-tip-meta is-warn">${esc(reasonText(st.reason))}；不能据此判断该港是否畅通</div>`;
      if (Array.isArray(st.candidates) && st.candidates.length) {
        html += `<div class="port-tip-cand">候选：`;
        html += st.candidates.slice(0, 6).map((c) => esc(`${c.nameCn || c.nameEn || ''}${c.code ? ` (${c.code})` : ''}`)).join('、');
        html += `</div>`;
      }
    }

    if (events.length) {
      html += `<div class="port-tip-sec">港口附近特殊情况</div>`;
      html += events.slice(0, 6).map(eventHtml).join('');
    }

    return html;
  }

  function positionTip(anchor) {
    const rect = anchor.getBoundingClientRect();
    const width = tipEl.offsetWidth;
    const height = tipEl.offsetHeight;
    const margin = 10;
    let left = Math.min(rect.left, global.innerWidth - width - margin);
    let top = rect.bottom + 8;
    if (top + height > global.innerHeight - margin) top = Math.max(margin, rect.top - height - 8);
    tipEl.style.left = `${Math.max(margin, left)}px`;
    tipEl.style.top = `${top}px`;
  }

  function scheduleTip(field) {
    if (!field || !field.chip) return;
    if (!field.status && !(field.events && field.events.length)) return;
    clearTimeout(state.tipTimer);
    state.tipTimer = setTimeout(() => {
      const el = ensureTip();
      el.innerHTML = tipHtml(field);
      el.hidden = false;
      positionTip(field.chip);
      state.tipTarget = field.id;
    }, 220);
  }

  function hideTip() {
    clearTimeout(state.tipTimer);
    if (tipEl) tipEl.hidden = true;
    state.tipTarget = null;
  }

  /* ---------------------------------------------------------------- 告警条 */

  function collectDanger() {
    const seen = new Map();
    const push = (ev, from) => {
      if (!ev || !ev.danger) return;
      const key = ev.id || `${ev.title}|${ev.effectiveFrom || ''}`;
      if (seen.has(key)) return;
      seen.set(key, { ev, from });
    };
    FIELDS.forEach((meta) => {
      const field = state.fields[meta.id];
      if (!field || !Array.isArray(field.events)) return;
      field.events.forEach((ev) => push(ev, meta.label));
    });
    /* 航线走廊是起讫港大圆直线，会横穿陆地：实测青岛→拉各斯把「吉隆口岸严重险情」
       匹配了进来。契约里这类纯邻近命中标 matchConfidence:'low'，一律不进告警条——
       一条假警报会让人开始忽略真警报。改成在下方用一行说明它们被排除了。 */
    state.routeEvents.forEach((ev) => {
      if (ev.matchConfidence === 'low') return;
      push(ev, '航线');
    });
    return Array.from(seen.values());
  }

  function lowConfidenceRouteCount() {
    return state.routeEvents.filter((ev) => ev.matchConfidence === 'low').length;
  }

  function renderAlert() {
    if (!alertEl) return;
    const dangers = collectDanger();
    const lowRoute = lowConfidenceRouteCount();
    if (!dangers.length) {
      if (!lowRoute) {
        alertEl.hidden = true;
        alertEl.innerHTML = '';
        return;
      }
      alertEl.innerHTML =
        `<b>航行提示</b>` +
        `<em class="port-alert-note">另有 ${lowRoute} 项来源记录落在航线直线走廊内（可能跨陆地或跨内河误配），未计入提示。</em>`;
      alertEl.hidden = false;
      return;
    }
    const items = dangers
      .slice(0, 6)
      .map(({ ev, from }) => {
        const where = [from, ev.region].filter(Boolean).join(' · ');
        const when = ev.effectiveFrom ? `来源生效日 ${fmtStamp(ev.effectiveFrom)}` : '来源未提供生效日';
        return `<li>${esc(ev.title || '来源未命名事件')} — ${esc(where)} · ${esc(when)}</li>`;
      })
      .join('');
    alertEl.innerHTML =
      `<b>航行提示 · ${dangers.length} 项特殊情况可能影响订舱与航程</b>` +
      `<ul>${items}</ul>` +
      `<em class="port-alert-note">以上为外部数据源原文，来源未提供结束时间；订舱前请向船公司或代理核实。` +
      (lowRoute ? `另有 ${lowRoute} 项落在航线直线走廊内（可能跨陆地误配），未计入。` : '') +
      `</em>`;
    alertEl.hidden = false;
  }

  /* ---------------------------------------------------------------- 船期 */

  function renderEta(result) {
    if (!etaEl) return;
    if (!result) {
      etaEl.hidden = true;
      etaEl.innerHTML = '';
      return;
    }
    etaEl.hidden = false;
    if (!result.ok) {
      etaEl.classList.add('is-fail');
      etaEl.innerHTML =
        `<div class="port-eta-head"><b>无法估算</b><span>${esc(reasonText(result.reason) || '缺少端点')}</span></div>`;
      return;
    }
    etaEl.classList.remove('is-fail');
    const conf = result.confidence === 'medium' ? '精度中' : '精度低';
    const parts = [
      `${fmtInt(result.nm)} 海里`,
      `航行 ${result.seaDays} 天`,
      `全程 ${result.totalDays} 天`,
    ];
    if (result.etaDate) parts.push(`预计到港 ${result.etaDate}`);
    etaEl.innerHTML =
      `<div class="port-eta-head"><b>预估船期</b><span>${esc(parts.join(' · '))}</span>` +
      `<em class="port-eta-badge" data-confidence="${esc(result.confidence || 'low')}">${esc(conf)}</em></div>` +
      `<em class="port-eta-basis">${esc(result.basis || '本机估算，非船公司班期')}</em>`;
  }

  /* ---------------------------------------------------------------- 取数 */

  async function refreshField(meta, force) {
    const field = state.fields[meta.id];
    if (!field) return;
    const key = valueOf(meta.id);

    if (!key) {
      /* 没填港口就不显示灯，不占一行 */
      field.key = '';
      field.status = null;
      field.events = [];
      setChip(field, 'unknown', '');
      if (field.chip) field.chip.style.display = 'none';
      return;
    }

    if (field.chip) field.chip.style.display = '';

    if (!force && field.key === key && field.status) return;
    field.key = key;
    setChip(field, 'unknown', '查询中…');

    const api = externApi();
    if (!api || !api.ports || typeof api.ports.status !== 'function') {
      field.status = { ok: false, reason: 'OFFLINE_MODE' };
      field.events = [];
      setChip(field, 'unknown', '数据层不可用');
      return;
    }

    const status = await safeCall(() => api.ports.status(key));
    field.status = status;

    let events = [];
    if (api.incidents && typeof api.incidents.forPort === 'function') {
      const res = await safeCall(() => api.incidents.forPort(key));
      if (res.ok && Array.isArray(res.data)) events = res.data;
    }
    field.events = events;

    if (status.ok && LEVEL_LABEL[status.level] && status.level !== 'unknown') {
      const tail = Number(status.terminals) > 1 ? ` · ${Number(status.terminals)} 码头` : '';
      setChip(field, status.level, `${LEVEL_LABEL[status.level]}${tail}`);
    } else {
      /* 灯只写「无数据」，具体原因（未收录/离线/超时）留给悬停浮层说清楚 */
      setChip(field, 'unknown', '无数据');
    }
  }

  async function refreshRoute(loading, destination, force) {
    const key = `${loading}|${destination}`;
    const api = externApi();
    if (!loading || !destination || !api || !api.incidents || typeof api.incidents.forRoute !== 'function') {
      state.routeKey = key;
      state.routeEvents = [];
      return;
    }
    if (!force && state.routeKey === key) return;
    state.routeKey = key;
    const res = await safeCall(() => api.incidents.forRoute(loading, destination));
    state.routeEvents = res.ok && Array.isArray(res.data) ? res.data : [];
  }

  async function refreshEta(loading, destination, force) {
    const key = `${loading}|${destination}`;
    const api = externApi();
    if (!loading || !destination) {
      state.etaKey = '';
      renderEta(null);
      return;
    }
    if (!api || !api.eta || typeof api.eta.estimate !== 'function') {
      state.etaKey = key;
      renderEta({ ok: false, reason: 'OFFLINE_MODE' });
      return;
    }
    if (!force && state.etaKey === key) return;
    state.etaKey = key;
    if (etaEl) {
      etaEl.hidden = false;
      etaEl.classList.remove('is-fail');
      etaEl.innerHTML = `<div class="port-eta-head"><b>预估船期</b><span>估算中…</span></div>`;
    }
    const res = await safeCall(() => api.eta.estimate(loading, destination));
    /* 结果回来时端点可能已被改掉，丢弃过期结果 */
    if (`${valueOf('piPortLoading')}|${valueOf('piPortDestination')}` !== key) return;
    renderEta(res);
  }

  async function refreshAll(force) {
    if (!booted()) return;
    await Promise.all(FIELDS.map((meta) => refreshField(meta, force)));
    const loading = valueOf('piPortLoading');
    const destination = valueOf('piPortDestination');
    await refreshRoute(loading, destination, force);
    await refreshEta(loading, destination, force);
    renderAlert();
  }

  function scheduleRefresh() {
    clearTimeout(state.debounce);
    state.debounce = setTimeout(() => { refreshAll(false); }, 450);
  }

  /* ---------------------------------------------------------------- 启动 */

  function booted() {
    return Boolean(doc.getElementById('piPortLoading') && doc.getElementById('piPortDestination'));
  }

  function boot() {
    if (state.booted) return;
    if (!booted()) return;
    state.booted = true;

    alertEl = doc.getElementById('piPortAlert');
    etaEl = doc.getElementById('piPortEta');
    ensureTip();

    FIELDS.forEach((meta) => {
      const input = doc.getElementById(meta.id);
      if (!input) return;
      state.fields[meta.id] = { id: meta.id, role: meta.role, label: meta.label, input, chip: null, wrap: null, key: '', status: null, events: [] };
      ensureChip(state.fields[meta.id]);
      const chip = state.fields[meta.id].chip;
      if (chip) chip.style.display = 'none';
      input.addEventListener('input', scheduleRefresh);
      input.addEventListener('change', scheduleRefresh);
      input.addEventListener('blur', scheduleRefresh);
    });

    /* 草稿还原/切换单据走的是 programmatic .value=，不触发 input 事件；
       这里只比对字符串，命中变化才真正取数，代价可忽略。 */
    state.lastPair = `${valueOf('piPortLoading')}|${valueOf('piPortDestination')}`;
    setInterval(() => {
      const pair = `${valueOf('piPortLoading')}|${valueOf('piPortDestination')}`;
      if (pair === state.lastPair) return;
      state.lastPair = pair;
      scheduleRefresh();
    }, 1200);

    refreshAll(true);
  }

  if (doc.readyState === 'loading') {
    doc.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }

  /* ---------------------------------------------------------------- 对外 */

  function snapshot(meta) {
    const field = state.fields[meta.id];
    const st = (field && field.status) || null;
    let tooltip = '';
    if (field && (field.status || (field.events && field.events.length))) {
      const holder = doc.createElement('div');
      holder.innerHTML = tipHtml(field);
      tooltip = holder.textContent.replace(/\s+/g, ' ').trim();
    }
    return {
      field: meta.label,
      key: valueOf(meta.id),
      level: st ? st.level || 'unknown' : 'unknown',
      ok: Boolean(st && st.ok),
      reason: (st && st.reason) || '',
      nameCn: (st && st.nameCn) || '',
      code: (st && st.code) || '',
      terminals: (st && st.terminals) || 0,
      detail: (st && st.detail) || '',
      chipText: field && field.chip ? field.chip.textContent.trim() : '',
      events: field && Array.isArray(field.events) ? field.events.map((ev) => ({ title: ev.title, severity: ev.severity, danger: ev.danger, pending: ev.pending, note: ev.note })) : [],
      tooltip,
    };
  }

  global.PortUI = {
    refresh: () => refreshAll(true),
    showTip: (id) => {
      const field = state.fields[id];
      if (!field) return false;
      scheduleTip(field);
      return true;
    },
    hideTip,
    getState: () => ({
      loading: snapshot(FIELDS[0]),
      destination: snapshot(FIELDS[1]),
      routeEvents: state.routeEvents.map((ev) => ({ title: ev.title, severity: ev.severity, danger: ev.danger, pending: ev.pending, matchConfidence: ev.matchConfidence || '' })),
      alertText: alertEl && !alertEl.hidden ? alertEl.textContent.replace(/\s+/g, ' ').trim() : '',
      alertVisible: Boolean(alertEl && !alertEl.hidden),
      etaText: etaEl && !etaEl.hidden ? etaEl.textContent.replace(/\s+/g, ' ').trim() : '',
      etaVisible: Boolean(etaEl && !etaEl.hidden),
      tipText: tipEl && !tipEl.hidden ? tipEl.textContent.replace(/\s+/g, ' ').trim() : '',
      tipVisible: Boolean(tipEl && !tipEl.hidden),
    }),
  };
})(typeof window !== 'undefined' ? window : null);

