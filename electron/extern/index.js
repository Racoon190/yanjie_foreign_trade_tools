'use strict';

/*
 * 外部数据层入口。
 *
 * 主进程只加两行：
 *   const extern = require('./extern');
 *   extern.register(ipcMain);
 *
 * 渲染层通过 preload 暴露的 window.Extern 调用（见 electron/preload.js），
 * 契约见 EXTERN-CONTRACT.md —— #55 / #56 都按那份写，别各自发明形状。
 *
 * 断网/冒烟纪律：`--smoke-test` 或 YANJIE_EXTERN_OFF=1 时整体 offline，
 * 所有方法返回 {ok:false, reason:'OFFLINE_MODE'} 或读缓存，绝不发网络请求。
 */

const path = require('node:path');
const { createCache } = require('./cache');
const { createHttp } = require('./http');
const { createPorts } = require('./ports');
const { createRoutes } = require('./routes');
const { createIncidents } = require('./incidents');
const { createEta } = require('./eta');
const { createRoad } = require('./road');
const { createHs } = require('./hs');
const geo = require('./geo');

const CACHE_DIR_NAME = 'extern-cache';
const CACHE_MAX_FILES = 80;

function createExtern(options = {}) {
  const cache = createCache({ dir: options.cacheDir });
  const http = createHttp({ offline: Boolean(options.offline), fetchImpl: options.fetchImpl, timeoutMs: options.timeoutMs });
  const ports = createPorts({ cache, http });
  const routes = createRoutes({ cache, http });
  const incidents = createIncidents({ cache, http });
  const eta = createEta({ ports, routes, defaults: options.etaDefaults });
  const road = createRoad({ ports, defaults: options.roadDefaults });
  const hs = createHs({ cache, http });

  return {
    cache,
    http,
    ports,
    routes,
    incidents,
    eta,
    road,
    hs,
    geo,
    setOffline: (flag) => http.setOffline(flag),
    isOffline: () => http.isOffline(),
    health: () => ({
      ok: true,
      offline: http.isOffline(),
      cacheDir: cache.dir() || '',
      http: http.stats(),
      providers: {
        ports: 'map.huodaitianyan.com/api/ports',
        congestion: 'map.huodaitianyan.com/api/congestion-points',
        incidents: 'map.huodaitianyan.com/api/incidents',
        routes: 'map.huodaitianyan.com/api/routes',
        hs: 'www.hsbianma.com/search',
        road: '本机估算（未接入 Mapbox，无需 token）',
      },
      eta: eta.defaults(),
      road: road.defaults(),
    }),
  };
}

function resolveCacheDir() {
  try {
    // eslint-disable-next-line global-require
    const { app } = require('electron');
    return path.join(app.getPath('userData'), CACHE_DIR_NAME);
  } catch {
    return '';
  }
}

function shouldBeOffline() {
  if (String(process.env.YANJIE_EXTERN_OFF || '') === '1') return true;
  return process.argv.includes('--smoke-test');
}

/**
 * 统一信封：任何 provider 结果都包成 {ok:boolean, ...}，且永不 throw。
 * 注意入参可以是 Promise 也可以是 thunk —— 只写 `then(promise)` 会把 promise 当"非函数"忽略，
 * 结果恒为 undefined（这个坑踩过一次：所有通道都返回 BAD_RESULT）。
 */
function envelope(input) {
  return Promise.resolve()
    .then(() => (typeof input === 'function' ? input() : input))
    .then((res) => (res && typeof res === 'object' ? res : { ok: false, reason: 'BAD_RESULT' }))
    .catch((error) => ({ ok: false, reason: 'INTERNAL', message: String((error && error.message) || error) }));
}

function register(ipcMain, options = {}) {
  if (!ipcMain || typeof ipcMain.handle !== 'function') return null;
  const extern =
    options.extern ||
    createExtern({
      cacheDir: options.cacheDir || resolveCacheDir(),
      offline: options.offline != null ? options.offline : shouldBeOffline(),
    });

  const channels = {
    'extern:health': () => envelope(extern.health()),
    // —— 港口红绿灯
    'extern:ports-status': (_e, key) => envelope(extern.ports.status(key)),
    'extern:ports-bulk': (_e, keys) => envelope(extern.ports.bulk(keys)),
    'extern:ports-meta': () => envelope(extern.ports.meta()),
    // —— 特殊事件
    'extern:incidents-list': () => envelope(extern.incidents.list()),
    'extern:incidents-port': (_e, key, opts) =>
      envelope(extern.incidents.forPort(key, Object.assign({ ports: extern.ports }, opts || {}))),
    'extern:incidents-route': (_e, a, b, opts) =>
      envelope(extern.incidents.forRoute(a, b, Object.assign({ ports: extern.ports }, opts || {}))),
    // —— HS 编码
    'extern:hs-lookup': (_e, name) => envelope(extern.hs.lookup(name)),
    // —— 船期估算
    'extern:eta': (_e, a, b, opts) => envelope(extern.eta.estimate(a, b, opts || {})),
    // —— 陆运驾车估算（本地，不发网络请求）
    'extern:road-estimate': (_e, a, b, opts) => envelope(extern.road.estimate(a, b, opts || {})),
    // —— 维护
    'extern:routes-list': () => envelope(extern.routes.list()),
    'extern:refresh': (_e, scope) => {
      const target = String(scope || 'all');
      const jobs = [];
      if (target === 'all' || target === 'ports') {
        jobs.push(extern.ports.load(true).then((r) => ({ ports: Boolean(r && r.ok), reason: r && r.reason })));
      }
      if (target === 'all' || target === 'incidents') {
        jobs.push(extern.incidents.load(true).then((r) => ({ incidents: Boolean(r && r.ok), reason: r && r.reason })));
      }
      if (target === 'all' || target === 'routes') {
        jobs.push(extern.routes.load(true).then((r) => ({ routes: Boolean(r && r.ok), reason: r && r.reason })));
      }
      if (target === 'cache') jobs.push(Promise.resolve({ pruned: extern.cache.prune(CACHE_MAX_FILES) }));
      return envelope(
        Promise.all(jobs).then((rows) => ({ ok: true, scope: target, results: Object.assign({}, ...rows), health: extern.health() }))
      );
    },
  };

  for (const [channel, handler] of Object.entries(channels)) {
    ipcMain.handle(channel, handler);
  }

  return { extern, channels: Object.keys(channels) };
}

module.exports = { createExtern, register, CACHE_DIR_NAME, shouldBeOffline };
