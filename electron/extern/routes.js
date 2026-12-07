'use strict';

/*
 * 外部数据层：航线折线。
 *
 * 数据源：https://map.huodaitianyan.com/api/routes        → {routes:[...], total, pages, per_page, current_page}
 *        https://map.huodaitianyan.com/api/routes/geojson → FeatureCollection（线 + 点）
 *
 * 实测实情（很关键，决定了 ETA 的做法）：
 *   total = 3，且三条都是**用户自建的示范航线**（"测试路线1" / "中国-美西航线" / "cosco越南直航"），
 *   点位是手工标的（'起始点'、'厦门港'），不是航运公司的班期网络。
 *   geojson 里线的坐标点只有 11~16 个，跨洋段是几段大直线。
 *   所以：**这个接口只能用来"如果已有同名航线，就沿它的折线量距离"**，
 *   不能当作"任意两港之间的航路"。任意两港的船期只能按大圆距离估算，并在 basis 里说明。
 */

const geo = require('./geo');

const URL_ROUTES = 'https://map.huodaitianyan.com/api/routes';
const TTL_ROUTES = 7 * 24 * 60 * 60 * 1000;

function pointsOf(route) {
  const pts = Array.isArray(route && route.points) ? route.points.slice() : [];
  pts.sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));
  return pts
    .map((p) => ({
      lat: Number(p.latitude != null ? p.latitude : p.lat),
      lng: Number(p.longitude != null ? p.longitude : p.lng),
      name: String(p.name || '').trim(),
      description: String(p.description || '').trim(),
      order: Number(p.order) || 0,
    }))
    .filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
}

function createRoutes(options = {}) {
  const cache = options.cache;
  const http = options.http;
  const now = typeof options.now === 'function' ? options.now : () => Date.now();

  let loaded = null;
  let loading = null;

  async function load(force) {
    if (loaded && !force) return loaded;
    if (loading) return loading;
    loading = (async () => {
      const cached = cache && !force ? cache.read(URL_ROUTES, TTL_ROUTES) : null;
      if (cached && cached.hit && Array.isArray(cached.data)) {
        loaded = { ok: true, list: cached.data, fetchedAt: cached.fetchedAt, stale: false, cached: true };
        return loaded;
      }
      const res = await http.getJson(URL_ROUTES, { timeoutMs: 8000 });
      const body = res.ok && res.json ? (Array.isArray(res.json) ? { routes: res.json } : res.json) : null;
      const raw = body && Array.isArray(body.routes) ? body.routes : [];
      if (!raw.length) {
        if (cached && Array.isArray(cached.data)) {
          loaded = { ok: true, list: cached.data, fetchedAt: cached.fetchedAt, stale: true, cached: true, reason: res.reason };
          return loaded;
        }
        loaded = { ok: false, reason: res.reason || 'NO_DATA', list: [], fetchedAt: 0, stale: false };
        return loaded;
      }
      const list = raw
        .filter((r) => r && r.is_active !== false)
        .map((r) => ({
          id: r.id,
          name: String(r.name || '').trim(),
          description: String(r.description || '').trim(),
          type: String(r.route_type || '').trim(),
          points: pointsOf(r),
        }))
        .filter((r) => r.points.length >= 2);
      const fetchedAt = now();
      if (cache) cache.write(URL_ROUTES, list, { kind: 'routes', count: list.length });
      loaded = { ok: true, list, fetchedAt, stale: false, cached: false };
      return loaded;
    })();
    try {
      return await loading;
    } finally {
      loading = null;
    }
  }

  /**
   * 找一条"起讫点名字都对得上"的航线。
   * 只做双向包含比对，不做模糊打分 —— 航线只有 3 条且是手标的，猜错比没有更坏。
   */
  function matchIn(list, a, b) {
    const ca = geo.compactName(a);
    const cb = geo.compactName(b);
    if (!ca || !cb) return null;
    // 中文两字即为有效地名（厦门/青岛），拉丁文至少 3 个字符才算，否则 "los" 会撞上一切
    const lenOk = (x, y) => {
      const m = Math.min(x.length, y.length);
      return geo.hasCjk(x) || geo.hasCjk(y) ? m >= 2 : m >= 3;
    };
    for (const route of list) {
      const names = route.points.map((p) => geo.compactName(p.name)).filter(Boolean);
      const hasA = names.some((n) => n && (n.includes(ca) || ca.includes(n)) && lenOk(n, ca));
      const hasB = names.some((n) => n && (n.includes(cb) || cb.includes(n)) && lenOk(n, cb));
      if (hasA && hasB) return route;
    }
    return null;
  }

  async function match(a, b) {
    const res = await load();
    if (!res.ok) return { ok: false, reason: res.reason };
    const route = matchIn(res.list, a, b);
    if (!route) return { ok: false, reason: 'NO_ROUTE', count: res.list.length };
    return {
      ok: true,
      id: route.id,
      name: route.name,
      points: route.points,
      distanceNm: Math.round(geo.polylineNm(route.points)),
    };
  }

  async function list() {
    const res = await load();
    return { ok: res.ok, data: res.list, fetchedAt: res.fetchedAt, stale: res.stale, reason: res.reason };
  }

  return { load, list, match, matchIn, URL_ROUTES, TTL_ROUTES };
}

module.exports = { createRoutes, URL_ROUTES, TTL_ROUTES };
