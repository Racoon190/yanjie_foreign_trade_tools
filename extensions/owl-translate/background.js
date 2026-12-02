/* 猫头鹰实时翻译 · 后台
 * 引擎一：Google 翻译（免费 gtx 接口，无需 Key，实测可用）
 * 引擎二：本地桥接（言界 / Accio 通道宿主），走 POST /v1/translate
 * 缓存：chrome.storage.local，键 owl:c:<engine>:<target>:<hash>
 */

const DEFAULTS = {
  enabled: true,
  autoIncoming: true,
  incomingTarget: 'zh-CN',
  outgoingTarget: 'en',
  engine: 'google',
  bridgeUrl: 'http://127.0.0.1:47821',
  showOriginal: true,
  showLocalTime: true,
  outgoingAuto: false
};

const CACHE_PREFIX = 'owl:c:';
const CACHE_LIMIT = 900;
const mem = new Map();

let remoteCache = { at: 0, data: null };

/* 言界设置页写的配置挂在本地桥接上，这里定时拉一次覆盖本地，避免再开弹窗 */
async function remoteSettings(baseUrl) {
  if (Date.now() - remoteCache.at < 8000) return remoteCache.data;
  try {
    const res = await fetch((baseUrl || DEFAULTS.bridgeUrl).replace(/\/+$/, '') + '/v1/owl/settings');
    if (!res.ok) throw new Error('remote_' + res.status);
    const body = await res.json();
    const data = (body && body.settings) || null;
    remoteCache = { at: Date.now(), data };
    if (data && data.clearAt) {
      const stored = await chrome.storage.local.get('owl:clearAt');
      if ((stored['owl:clearAt'] || 0) < data.clearAt) {
        await cacheClear();
        await chrome.storage.local.set({ 'owl:clearAt': data.clearAt });
      }
    }
    return data;
  } catch {
    remoteCache = { at: Date.now(), data: null };
    return null;
  }
}

async function getSettings() {
  const got = await chrome.storage.local.get('owl:settings');
  const local = Object.assign({}, DEFAULTS, got['owl:settings'] || {});
  const remote = await remoteSettings(local.bridgeUrl);
  if (!remote) return local;
  const merged = Object.assign({}, local);
  for (const key of ['enabled', 'autoIncoming', 'incomingTarget', 'outgoingTarget', 'engine', 'showOriginal', 'showLocalTime', 'outgoingAuto']) {
    if (remote[key] !== undefined && remote[key] !== null) merged[key] = remote[key];
  }
  return merged;
}

async function setSettings(patch) {
  const next = Object.assign(await getSettings(), patch || {});
  await chrome.storage.local.set({ 'owl:settings': next });
  return next;
}

function hash(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i += 1) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36) + '_' + str.length.toString(36);
}

async function cacheGet(key) {
  if (mem.has(key)) return mem.get(key);
  const got = await chrome.storage.local.get(CACHE_PREFIX + key);
  const val = got[CACHE_PREFIX + key];
  if (typeof val === 'string') {
    mem.set(key, val);
    if (mem.size > 2000) mem.clear();
    return val;
  }
  return null;
}

async function cacheSet(key, value) {
  mem.set(key, value);
  const store = {};
  store[CACHE_PREFIX + key] = value;
  await chrome.storage.local.set(store);
}

async function cacheSize() {
  const all = await chrome.storage.local.get(null);
  return Object.keys(all).filter((k) => k.startsWith(CACHE_PREFIX)).length;
}

async function cacheClear() {
  const all = await chrome.storage.local.get(null);
  const keys = Object.keys(all).filter((k) => k.startsWith(CACHE_PREFIX));
  if (keys.length) await chrome.storage.local.remove(keys);
  mem.clear();
  return keys.length;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------- Google 翻译 ---------------- */

function parseGtx(payload) {
  if (!Array.isArray(payload) || !Array.isArray(payload[0])) return '';
  return payload[0]
    .map((seg) => (Array.isArray(seg) ? seg[0] || '' : ''))
    .join('')
    .trim();
}

async function googleOne(text, source, target) {
  const url =
    'https://translate.googleapis.com/translate_a/single?client=gtx&dt=t' +
    `&sl=${encodeURIComponent(source || 'auto')}&tl=${encodeURIComponent(target)}` +
    `&q=${encodeURIComponent(text)}`;
  const res = await fetch(url, { method: 'GET', headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`google_${res.status}`);
  const data = await res.json();
  const out = parseGtx(data);
  if (!out) throw new Error('google_empty');
  return out;
}

async function myMemoryOne(text, source, target) {
  const langpair = `${source && source !== 'auto' ? source : 'en'}|${target}`;
  const url =
    'https://api.mymemory.translated.net/get?q=' +
    encodeURIComponent(text.slice(0, 480)) +
    `&langpair=${encodeURIComponent(langpair)}`;
  const res = await fetch(url, { method: 'GET' });
  if (!res.ok) throw new Error(`mymemory_${res.status}`);
  const data = await res.json();
  const out = data && data.responseData && data.responseData.translatedText;
  if (!out || /MYMEMORY WARNING/i.test(out)) throw new Error('mymemory_empty');
  return out;
}

/* ---------------- 本地桥接（言界 Accio 通道宿主） ---------------- */

async function bridgeHealth(bridgeUrl) {
  const base = (bridgeUrl || DEFAULTS.bridgeUrl).replace(/\/+$/, '');
  const res = await fetch(`${base}/health`, { method: 'GET' });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

async function accioOne(text, source, target, bridgeUrl) {
  const base = (bridgeUrl || DEFAULTS.bridgeUrl).replace(/\/+$/, '');
  const res = await fetch(`${base}/v1/translate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ texts: [text], source, target })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.reason || data.error || `bridge_${res.status}`);
    err.reason = data.reason || null;
    throw err;
  }
  const out = Array.isArray(data.results) ? data.results[0] : data.text;
  if (!out) throw new Error('bridge_empty');
  return out;
}

/* ---------------- 调度 ---------------- */

let gate = Promise.resolve();
function throttle(task, gap = 120) {
  const run = gate.then(async () => {
    const value = await task();
    await sleep(gap);
    return value;
  });
  gate = run.catch(() => {});
  return run;
}

async function translateOne(text, ctx) {
  const key = `${ctx.engine}:${ctx.target}:${hash(text)}`;
  const hit = await cacheGet(key);
  if (hit) return { text: hit, cached: true };

  let out = null;
  let engine = ctx.engine;

  if (ctx.engine === 'accio') {
    try {
      out = await throttle(() => accioOne(text, ctx.source, ctx.target, ctx.bridgeUrl));
    } catch (err) {
      // 桥接没有可用的翻译模型时明确降级，并把它报给界面
      ctx.note = err.reason || err.message;
      engine = 'google';
    }
  }

  if (!out) {
    try {
      out = await throttle(() => googleOne(text, ctx.source, ctx.target));
    } catch (err) {
      ctx.note = ctx.note || err.message;
      try {
        out = await throttle(() => myMemoryOne(text, ctx.source, ctx.target));
        engine = 'mymemory';
      } catch (err2) {
        throw new Error(ctx.note || err2.message || 'translate_failed');
      }
    }
  }

  await cacheSet(key, out);
  return { text: out, cached: false, engine };
}

async function translateBatch(texts, opts) {
  const settings = await getSettings();
  const ctx = {
    engine: opts.engine || settings.engine || 'google',
    target: opts.target || settings.target || 'zh-CN',
    source: opts.source || 'auto',
    bridgeUrl: opts.bridgeUrl || settings.bridgeUrl,
    note: null
  };
  const results = [];
  for (const text of texts) {
    const clean = String(text || '').trim();
    if (!clean) {
      results.push('');
      continue;
    }
    const r = await translateOne(clean, ctx);
    results.push(r.text);
  }
  return { ok: true, results, engine: ctx.engine, note: ctx.note };
}

/* ---------------- 消息入口 ---------------- */

chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  (async () => {
    try {
      switch (msg && msg.type) {
        case 'owl:translate': {
          const out = await translateBatch(msg.texts || [], msg);
          respond(out);
          break;
        }
        case 'owl:getSettings':
          respond({ ok: true, settings: await getSettings() });
          break;
        case 'owl:setSettings': {
          const settings = await setSettings(msg.patch);
          updateBadge(settings);
          respond({ ok: true, settings });
          break;
        }
        case 'owl:stats':
          respond({ ok: true, size: await cacheSize() });
          break;
        case 'owl:clearCache':
          respond({ ok: true, removed: await cacheClear() });
          break;
        case 'owl:bridgeHealth': {
          try {
            const h = await bridgeHealth(msg.bridgeUrl);
            respond({ ok: true, ...h });
          } catch (error) {
            respond({ ok: false, error: String((error && error.message) || error) });
          }
          break;
        }
        default:
          respond({ ok: false, error: 'unknown_message' });
      }
    } catch (err) {
      respond({ ok: false, error: String((err && err.message) || err) });
    }
  })();
  return true; // 异步回应
});

function updateBadge(settings) {
  const on = !!settings.enabled;
  chrome.action.setBadgeText({ text: on ? '' : 'OFF' }).catch(() => {});
  chrome.action.setBadgeBackgroundColor({ color: '#b42318' }).catch(() => {});
}

chrome.runtime.onInstalled.addListener(async () => {
  updateBadge(await getSettings());
});

/* 供测试与调试：内容脚本可直接读取 */
globalThis.__OWL_BG__ = { translateBatch, getSettings, bridgeHealth };
