'use strict';

/*
 * 外部数据层：特殊事件（军事演习 / 封海 / 红海风险等）。
 *
 * 数据源：https://map.huodaitianyan.com/api/incidents
 *   实测：{data:[...6], page:1, pages:1, per_page:20, total:6}
 *   字段：alert_title / alert_description / category(normal|emergency) / category_label(常规|紧急)
 *         region / effective_from / created_at / latitude / longitude / id
 *
 * 三条铁律（都是实测踩出来的）：
 *   1. **没有 effective_to** —— 来源不给结束时间，所以任何地方都不许写"持续中"，
 *      只能陈述"来源生效日"与原文。结束与否我们不知道。
 *   2. 实测存在 `effective_from: 2028-03-07` 这种未来值 —— 那是"预告/未生效"，
 *      用 pending 标出来，不能当"正在封海"去拦航线。
 *   3. `created_at` 超过 30 天的降权（stale），因为来源可能长期不更新。
 */

const geo = require('./geo');

const URL_INCIDENTS = 'https://map.huodaitianyan.com/api/incidents';
const TTL_INCIDENTS = 60 * 60 * 1000;
const STALE_CREATED_DAYS = 30;
const MAX_PAGES = 20;

function str(value) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
}

function parseDate(value) {
  if (!value) return null;
  const s = String(value).replace(/\.\d+$/, '');
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

function createIncidents(options = {}) {
  const cache = options.cache;
  const http = options.http;
  const now = typeof options.now === 'function' ? options.now : () => Date.now();

  let loaded = null;
  let loading = null;

  function normalize(raw) {
    const t = now();
    const eff = parseDate(raw && raw.effective_from);
    const created = parseDate(raw && raw.created_at);
    const category = String((raw && raw.category) || '').toLowerCase();
    const label = str(raw && raw.category_label);
    const severity = category === 'emergency' || category === 'urgent' || /紧急|severe|critical/i.test(label) ? 'high' : 'normal';
    const pending = Boolean(eff && eff.getTime() > t);
    const ageDays = created ? Math.floor((t - created.getTime()) / 86400000) : null;
    const stale = ageDays != null && ageDays > STALE_CREATED_DAYS;
    /*
     * 实测有 effective_from 落在 2028 的条目，而正文写"2026-11-07 起封闭至 2028-03"——
     * 那是把**结束日期**填进了生效日期。遇到"生效日晚于创建日一年以上"就标 dateSuspect，
     * 不许对用户断言"该事件 2028 年才生效"。
     */
    const dateSuspect = Boolean(
      eff && created && eff.getTime() > t && eff.getTime() - created.getTime() > 365 * 86400000
    );
    return {
      id: raw && raw.id != null ? raw.id : `${str(raw && raw.alert_title).slice(0, 24)}@${str(raw && raw.effective_from)}`,
      title: str(raw && raw.alert_title),
      desc: str(raw && raw.alert_description),
      categoryLabel: label,
      severity,
      region: str(raw && raw.region),
      effectiveFrom: eff ? eff.toISOString() : '',
      effectiveFromRaw: str(raw && raw.effective_from),
      createdDaysAgo: ageDays,
      pending,
      stale,
      dateSuspect,
      lat: Number(raw && raw.latitude),
      lng: Number(raw && raw.longitude),
      /*
       * 免责句必须**每条都在**，不许互斥。
       * 之前写成三选一，dateSuspect 那条把「未提供结束时间」顶掉了 ——
       * 而恰恰是那条事件正文写着「长达 16 个月」，最容易被读成"有明确结束时间"。
       * 现在固定：第一句永远在，日期可疑时追加第二句。
       */
      note: dateSuspect
        ? '来源未提供结束时间，仅按来源生效日陈述；另：来源「生效日」晚于创建日一年以上，疑把结束日期填进了生效日，请以原文描述为准'
        : '来源未提供结束时间，仅按来源生效日陈述',
      danger: severity === 'high' && !pending,
    };
  }

  async function load(force) {
    if (loaded && !force) return loaded;
    if (loading) return loading;
    loading = (async () => {
      // force 必须绕过缓存，否则 refresh('incidents') 只会把内存对象换掉、数据还是旧的
      const cached = cache && !force ? cache.read(URL_INCIDENTS, TTL_INCIDENTS) : null;
      if (cached && cached.hit && Array.isArray(cached.data)) {
        loaded = { ok: true, list: cached.data, fetchedAt: cached.fetchedAt, stale: false, cached: true };
        return loaded;
      }
      const collected = [];
      let first = null;
      let failed = null;
      for (let page = 1; page <= MAX_PAGES; page += 1) {
        const url = page === 1 ? URL_INCIDENTS : `${URL_INCIDENTS}?page=${page}`;
        const res = await http.getJson(url, { timeoutMs: 8000 });
        if (!res.ok || !res.json) {
          failed = res.reason || 'NO_DATA';
          break;
        }
        const body = Array.isArray(res.json) ? { data: res.json } : res.json;
        if (!first) first = body;
        const rows = Array.isArray(body.data) ? body.data : [];
        collected.push(...rows);
        const pages = Number(body.pages) || 1;
        if (page >= pages || !rows.length) break;
      }

      if (!collected.length) {
        if (cached && Array.isArray(cached.data)) {
          loaded = { ok: true, list: cached.data, fetchedAt: cached.fetchedAt, stale: true, cached: true, reason: failed };
          return loaded;
        }
        loaded = { ok: false, reason: failed || 'NO_DATA', list: [], fetchedAt: 0, stale: false };
        return loaded;
      }

      const list = collected
        .map(normalize)
        .filter((x) => x.title)
        .sort((a, b) => {
          if (a.pending !== b.pending) return a.pending ? 1 : -1;
          if (a.severity !== b.severity) return a.severity === 'high' ? -1 : 1;
          return String(b.effectiveFrom).localeCompare(String(a.effectiveFrom));
        });

      const fetchedAt = now();
      if (cache) cache.write(URL_INCIDENTS, list, { kind: 'incidents', count: list.length, total: first && first.total });
      loaded = { ok: true, list, fetchedAt, stale: false, cached: false, totalReported: first && first.total };
      return loaded;
    })();
    try {
      return await loading;
    } finally {
      loading = null;
    }
  }

  async function list() {
    const res = await load();
    return { ok: res.ok, data: res.list, fetchedAt: res.fetchedAt, stale: res.stale, reason: res.reason };
  }

  /**
   * 事件 region 文本匹配。
   * 只比对**港名**，绝不比对国名 —— 用国名匹配会把「中国西藏」这种内陆事件
   * 挂到任何一条中国出口航线上（实测过：上海→新加坡 会因此多出一条 1617nm 外的西藏事件）。
   */
  function textMatch(incident, needle) {
    const n = geo.compactName(needle);
    const region = geo.compactName(incident.region);
    if (!n || !region) return false;
    if (region === n) return true;
    if (n.length >= 3 && (region.includes(n) || n.includes(region))) return true;
    // 中文两字以内只认全等：「中国」这类国名/泛称一旦允许包含，"中国西藏"会挂到任何中国航线上
    if (geo.hasCjk(needle) && n.length >= 3 && incident.region.includes(String(needle).trim())) return true;
    return false;
  }

  /**
   * 港口相关事件。
   * 两种命中方式并用：region 文本（"黄海南部""美国洛杉矶港"）+ 坐标邻近（默认 120nm）。
   * 港口名本身对不上时（如青岛海港缺失），只要有坐标就仍能靠邻近命中。
   */
  async function forPort(key, opts = {}) {
    const ports = opts.ports;
    const radiusNm = Number(opts.radiusNm) > 0 ? Number(opts.radiusNm) : 120;
    const res = await load();
    if (!res.ok && !res.list.length) return { ok: false, reason: res.reason, data: [] };

    const loc = ports && ports.locate ? await ports.locate(key) : { ok: false };
    const names = [key];
    if (loc && loc.ok) {
      names.push(loc.nameCn, loc.nameEn, loc.code);
    }

    const out = [];
    for (const inc of res.list) {
      let matchedBy = '';
      let distanceNm = null;
      if (names.some((n) => textMatch(inc, n))) matchedBy = 'region';
      if (loc && loc.ok && Number.isFinite(inc.lat) && Number.isFinite(inc.lng)) {
        const d = geo.haversineNm({ lat: loc.lat, lng: loc.lng }, { lat: inc.lat, lng: inc.lng });
        if (Number.isFinite(d)) {
          distanceNm = Math.round(d);
          if (d <= radiusNm) matchedBy = matchedBy ? 'region+nearby' : 'nearby';
        }
      }
      if (!matchedBy) continue;
      out.push(Object.assign({}, inc, { matchedBy, distanceNm, query: String(key) }));
    }
    out.sort((a, b) => {
      if (a.pending !== b.pending) return a.pending ? 1 : -1;
      if (a.severity !== b.severity) return a.severity === 'high' ? -1 : 1;
      return (a.distanceNm == null ? 1e9 : a.distanceNm) - (b.distanceNm == null ? 1e9 : b.distanceNm);
    });
    return { ok: true, data: out, port: loc && loc.ok ? { code: loc.code, nameCn: loc.nameCn, coordSource: loc.coordSource } : null, radiusNm };
  }

  function sampleGreatCircle(a, b, steps) {
    const pts = [];
    const n = Math.max(2, Math.min(120, steps));
    for (let i = 0; i <= n; i += 1) {
      const t = i / n;
      pts.push({ lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t });
    }
    return pts;
  }

  /**
   * 航线相关事件：以起讫港大圆线为走廊，点到"航线折线"的最近距离 ≤ radiusNm 即命中。
   * 注意：这里用的是大圆直线，不是真实航路（数据源没有通用航路），返回里带 basis 说明。
   */
  async function forRoute(a, b, opts = {}) {
    const ports = opts.ports;
    const radiusNm = Number(opts.radiusNm) > 0 ? Number(opts.radiusNm) : 150;
    const res = await load();
    if (!res.ok && !res.list.length) return { ok: false, reason: res.reason, data: [] };

    const la = ports && ports.locate ? await ports.locate(a) : { ok: false };
    const lb = ports && ports.locate ? await ports.locate(b) : { ok: false };
    const corridor = la.ok && lb.ok ? sampleGreatCircle(la, lb, 60) : [];

    const out = [];
    for (const inc of res.list) {
      let matchedBy = '';
      let distanceNm = null;
      if ([a, b, la.nameCn, lb.nameCn, la.code, lb.code].some((n) => n && textMatch(inc, n))) matchedBy = 'region';
      if (corridor.length && Number.isFinite(inc.lat) && Number.isFinite(inc.lng)) {
        const d = geo.pointToPolylineNm({ lat: inc.lat, lng: inc.lng }, corridor);
        if (Number.isFinite(d)) {
          distanceNm = Math.round(d);
          if (d <= radiusNm) matchedBy = matchedBy ? 'region+nearby' : 'nearby';
        }
      }
      if (!matchedBy) continue;
      // 只有"坐标邻近"命中的降一档：走廊是大圆直线，跨陆地时会有假阳性
      const matchConfidence = matchedBy === 'nearby' ? 'low' : 'high';
      out.push(Object.assign({}, inc, { matchedBy, distanceNm, matchConfidence }));
    }
    out.sort((x, y) => (x.distanceNm == null ? 1e9 : x.distanceNm) - (y.distanceNm == null ? 1e9 : y.distanceNm));
    return {
      ok: true,
      data: out,
      from: la.ok ? { code: la.code, nameCn: la.nameCn } : { key: String(a) },
      to: lb.ok ? { code: lb.code, nameCn: lb.nameCn } : { key: String(b) },
      radiusNm,
      basis: '以起讫港大圆直线为走廊估算，非真实航路',
    };
  }

  return { load, list, forPort, forRoute, URL_INCIDENTS, TTL_INCIDENTS, normalize, textMatch };
}

module.exports = { createIncidents, URL_INCIDENTS, TTL_INCIDENTS, STALE_CREATED_DAYS };
