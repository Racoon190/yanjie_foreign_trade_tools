'use strict';

/*
 * 外部数据层：HTTP 取数（只在主进程里跑，渲染层不直连）。
 *
 * 三条纪律：
 *   1. 永不 throw —— 一律返回 {ok:false, reason}，UI 不能因为取数失败而挡住出单；
 *   2. 8s 超时 + 体积上限 —— /api/ports 有 2.8MB，异常放大时不能让主进程吃满内存；
 *   3. offline 时可整体关断 —— 冒烟断言与环境变量都能一键断网，避免测试烧网络。
 */

const DEFAULT_TIMEOUT_MS = 8000;
const DEFAULT_MAX_BYTES = 6 * 1024 * 1024;
const UA = 'YanJieDesk/1.12.21 (+https://www.accico.com; extern-data)';

function pickFetch(explicit) {
  if (typeof explicit === 'function') return explicit;
  try {
    // 主进程里用 electron 的 net.fetch：走系统代理与证书链，和用户浏览器一致
    // eslint-disable-next-line global-require
    const { net } = require('electron');
    if (net && typeof net.fetch === 'function') return (url, init) => net.fetch(url, init);
  } catch {
    /* 非 electron 环境（Node 探针）继续往下走 */
  }
  if (typeof globalThis.fetch === 'function') return (url, init) => globalThis.fetch(url, init);
  return null;
}

function createHttp(options = {}) {
  const state = {
    offline: Boolean(options.offline),
    timeoutMs: Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : DEFAULT_TIMEOUT_MS,
    maxBytes: Number(options.maxBytes) > 0 ? Number(options.maxBytes) : DEFAULT_MAX_BYTES,
    fetchImpl: pickFetch(options.fetchImpl),
    calls: 0,
  };

  function setOffline(flag) {
    state.offline = Boolean(flag);
  }

  /**
   * @returns {Promise<{ok:boolean,status:number,bytes:number,ms:number,text:string,reason?:string}>}
   */
  async function getText(url, opts = {}) {
    const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : state.timeoutMs;
    const maxBytes = Number(opts.maxBytes) > 0 ? Number(opts.maxBytes) : state.maxBytes;
    const started = Date.now();

    if (state.offline) return { ok: false, status: 0, bytes: 0, ms: 0, text: '', reason: 'OFFLINE_MODE' };
    if (!state.fetchImpl) return { ok: false, status: 0, bytes: 0, ms: 0, text: '', reason: 'NO_FETCH' };
    if (!/^https?:\/\//i.test(String(url || ''))) {
      return { ok: false, status: 0, bytes: 0, ms: 0, text: '', reason: 'BAD_URL' };
    }

    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    let timer = null;
    state.calls += 1;
    try {
      if (controller) timer = setTimeout(() => controller.abort(), timeoutMs);
      const init = {
        method: opts.method || 'GET',
        headers: Object.assign({ 'User-Agent': UA, Accept: opts.accept || '*/*' }, opts.headers || {}),
        redirect: 'follow',
      };
      if (controller) init.signal = controller.signal;

      const res = await state.fetchImpl(url, init);
      const status = Number(res && res.status) || 0;
      const buf = Buffer.from(await res.arrayBuffer());
      const ms = Date.now() - started;
      if (buf.length > maxBytes) {
        return { ok: false, status, bytes: buf.length, ms, text: '', reason: 'TOO_LARGE' };
      }
      const text = buf.toString('utf8');
      if (!res.ok) {
        return { ok: false, status, bytes: buf.length, ms, text, reason: `HTTP_${status}` };
      }
      return { ok: true, status, bytes: buf.length, ms, text };
    } catch (error) {
      const ms = Date.now() - started;
      const aborted =
        (error && (error.name === 'AbortError' || /abort/i.test(String(error.message || '')))) ||
        ms >= timeoutMs;
      const reason = aborted ? 'TIMEOUT' : error && error.code ? String(error.code) : 'NETWORK';
      return { ok: false, status: 0, bytes: 0, ms, text: '', reason };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function getJson(url, opts = {}) {
    const res = await getText(url, Object.assign({ accept: 'application/json' }, opts));
    if (!res.ok) return Object.assign({}, res, { json: null });
    try {
      return Object.assign({}, res, { json: JSON.parse(res.text) });
    } catch {
      return Object.assign({}, res, { ok: false, reason: 'BAD_JSON', json: null });
    }
  }

  return {
    getText,
    getJson,
    setOffline,
    isOffline: () => state.offline,
    stats: () => ({ calls: state.calls, offline: state.offline, timeoutMs: state.timeoutMs }),
  };
}

module.exports = { createHttp, DEFAULT_TIMEOUT_MS };
