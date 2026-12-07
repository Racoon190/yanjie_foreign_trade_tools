'use strict';

/*
 * 外部数据层自检（离线、无网络、无 electron）。
 *
 * 为什么要有它：这一层最容易出错的不是网络，而是**匹配**（哪条码头算哪个港）
 * 和**时间语义**（事件是"已生效""预告"还是"陈旧"）。这些都写成了纯函数，
 * 所以能在这里直接断言，不靠点界面。
 *
 *   node -e "console.log(require('./electron/extern/selftest').run())"
 *   #57 的 smoke 断言可以直接调 run() 读 total/failed，不会烧网络。
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const geo = require('./geo');
const { createHttp } = require('./http');
const { createCache } = require('./cache');
const { createPorts, statusToLevel, worstLevel, splitArea, stripCountrySuffix } = require('./ports');
const { createRoutes } = require('./routes');
const { createIncidents } = require('./incidents');
const { createEta, minutesToHuman } = require('./eta');
const { createRoad } = require('./road');
const { createHs, parseSearchHtml } = require('./hs');

function memCache() {
  return {
    read: () => ({ hit: false, data: null, fetchedAt: 0, ageMs: 0, stale: false, reason: 'MISS' }),
    write: () => ({ ok: true }),
    prune: () => ({ ok: true, removed: 0 }),
    dir: () => '',
  };
}

function stubHttp(routes) {
  return {
    getJson: async (url) => {
      const hit = Object.keys(routes).find((k) => url.startsWith(k));
      if (!hit) return { ok: false, reason: 'NO_STUB', json: null };
      return { ok: true, status: 200, json: routes[hit], text: '', bytes: 0, ms: 0 };
    },
    getText: async (url) => {
      const hit = Object.keys(routes).find((k) => url.startsWith(k));
      if (!hit) return { ok: false, reason: 'NO_STUB', text: '' };
      return { ok: true, status: 200, text: routes[hit], bytes: 0, ms: 0 };
    },
  };
}

function fixturePorts() {
  const p = (id, code, en, cn, st, lat, lng) => ({
    code,
    nameEn: en,
    nameCn: cn,
    shortCn: '',
    country: '测试国',
    status: st,
    details: '',
    lat: lat || 39,
    lng: lng || 117,
    inland: false,
    updatedAt: '',
    id,
  });
  return {
    ports: [
      p(1, 'CNTSN', 'Tianjin  A Terminal', '天津港北疆港区-甲码头', '1', 39.05, 117.75),
      p(2, 'CNTSN', 'Tianjin  B Terminal', '天津港北疆港区-乙码头', '2', 39.06, 117.76),
      p(3, 'QADOH', 'Doha Port', '多哈港', '0', 25.29, 51.53),
      p(4, 'XXDOB', 'Doha Bay', '多哈湾', '', 25.6, 51.6),
      // #66 ① 的对照组：真实存在但名字只有三个字母的港，松散匹配不许拿它去撞长串
      p(5, 'JPOTG', 'Ota', '太田', '', 35.0, 139.0),
    ],
    others: [
      // 现实里青岛/大连/连云港 只在 railway 类别里有，海港表没有
      { code: 'QDJ', nameEn: 'Qingdao', nameCn: '青岛', shortCn: '', country: '中国', category: 'railway', lat: 36.06, lng: 120.31 },
      { code: 'DLC', nameEn: 'Dalian', nameCn: '大连', shortCn: '', country: '中国', category: 'railway', lat: 38.92, lng: 121.63 },
    ],
  };
}

function fixtureCongestion() {
  const t = (id, name, st, lat, lng) => ({
    id,
    name,
    module: 'port',
    congestion_status: String(st),
    details: `${name} 来源原文：平均等待 1.47 天`,
    color: st === 2 ? 'rgb(244, 67, 54)' : 'rgb(255, 152, 0)',
    latitude: lat,
    longitude: lng,
  });
  return {
    data: [
      // 天津：甲码头与端口同名挂到 CNTSN；丙码头靠港区前缀挂过去 —— 黄 + 红并存
      t(101, '天津港北疆港区-甲码头', 1, 39.05, 117.75),
      t(102, '天津港北疆港区-丙码头', 2, 39.06, 117.77),
      // 青岛：海港表里没有青岛，这 3 个终端必须自成一个港，否则默认装运港永远灰灯
      t(201, '青岛港前湾港区-QQCTU码头', 1, 35.99, 120.19),
      t(202, '青岛港前湾港区-QQCT码头', 1, 36.01, 120.2),
      t(203, '青岛港前湾港区-QQCTN码头', 1, 36.02, 120.21),
      // 多哈：端口自称绿色(0)，但拥堵源说红 —— 必须取拥堵源
      t(301, '多哈港', 2, 25.29, 51.53),
      { ...t(302, '某铁路场站', 1, 30, 110), module: 'railway' },
    ],
  };
}

function fixtureIncidents(nowMs) {
  const iso = (ms) => new Date(ms).toISOString().slice(0, 19);
  const day = 86400000;
  return {
    data: [
      {
        id: 1,
        alert_title: '实弹射击演练',
        alert_description: '来源原文',
        category: 'emergency',
        category_label: '紧急',
        region: '黄海南部',
        effective_from: iso(nowMs - 2 * day),
        created_at: iso(nowMs - 2 * day),
        latitude: 35,
        longitude: 122,
      },
      {
        id: 2,
        alert_title: '桥梁封闭（预告）',
        alert_description: '来源原文',
        category: 'normal',
        category_label: '常规',
        region: '美国洛杉矶港',
        effective_from: iso(nowMs + 90 * day),
        created_at: iso(nowMs - 1 * day),
        latitude: 33.7,
        longitude: -118.2,
      },
      {
        id: 3,
        alert_title: '陈旧通告',
        alert_description: '来源原文',
        category: 'normal',
        category_label: '常规',
        region: '中国西藏',
        effective_from: iso(nowMs - 200 * day),
        created_at: iso(nowMs - 200 * day),
        latitude: 28,
        longitude: 85,
      },
    ],
    page: 1,
    pages: 1,
    total: 3,
  };
}

const HS_FIXTURE = `<table>
<tr><th>商品编码</th><th>商品名称</th><th>计量单位</th><th>出口退税率(%)</th><th>监管条件</th><th>检验检疫</th><th>更多信息</th></tr>
<tr><td>8429521200 [过期]</td><td>挖掘机 Excavating machinery</td><td>台/千克</td><td>13%</td><td>O,A</td><td>M</td><td>详情</td></tr>
<tr><td>8429521900</td><td>挖掘机 &amp; 配件</td><td>台/千克</td><td>13%</td><td>O,A</td><td>M</td><td>详情</td></tr>
<tr><td>8429521900</td><td>重复行</td><td>台</td><td>13%</td><td></td><td></td><td>详情</td></tr>
</table>`;

async function run() {
  const rows = [];
  const check = (name, fn) => {
    try {
      const r = fn();
      rows.push({ name, ok: r === true, value: r === true ? 'ok' : r });
    } catch (error) {
      rows.push({ name, ok: false, value: String((error && error.message) || error) });
    }
  };
  const checkAsync = async (name, fn) => {
    try {
      const r = await fn();
      rows.push({ name, ok: r === true, value: r === true ? 'ok' : r });
    } catch (error) {
      rows.push({ name, ok: false, value: String((error && error.message) || error) });
    }
  };

  /* ---- geo ---- */
  check('geo-haversine-shanghai-singapore', () => {
    const nm = geo.haversineNm({ lat: 31.23, lng: 121.47 }, { lat: 1.29, lng: 103.85 });
    return nm > 1950 && nm < 2200 ? true : `nm=${nm}`;
  });
  check('geo-haversine-zero', () => {
    const nm = geo.haversineNm({ lat: 10, lng: 10 }, { lat: 10, lng: 10 });
    return nm < 0.001 ? true : `nm=${nm}`;
  });
  check('geo-haversine-bad-coords', () => Number.isNaN(geo.haversineNm({ lat: 'x' }, { lat: 1, lng: 2 })) || 'should be NaN');
  check('geo-compact-lagos-paren', () => (geo.compactName('Lagos (Apapa)') === 'lagosapapa' ? true : geo.compactName('Lagos (Apapa)')));
  check('geo-compact-lagos-dashes', () => (geo.compactName('LAGOS--APAPA') === 'lagosapapa' ? true : geo.compactName('LAGOS--APAPA')));
  check('geo-norm-double-space', () => (geo.normName('Tianjin  TCT') === 'tianjin tct' ? true : geo.normName('Tianjin  TCT')));
  check('geo-polyline-1deg', () => {
    const nm = geo.polylineNm([{ lat: 0, lng: 0 }, { lat: 1, lng: 0 }]);
    return nm > 59 && nm < 61 ? true : `nm=${nm}`;
  });
  check('geo-point-on-segment', () => {
    const d = geo.pointToPolylineNm({ lat: 0.5, lng: 0 }, [{ lat: 0, lng: 0 }, { lat: 1, lng: 0 }]);
    return d < 0.5 ? true : `d=${d}`;
  });
  check('geo-token-seq-contains', () => {
    const ok1 = geo.tokenSeqContains(['lagos'], ['lagos', 'apapa']) === true;
    const ok2 = geo.tokenSeqContains(['ota'], ['zzqq', 'not', 'a', 'real', 'port', '999']) === false;
    const ok3 = geo.tokenSeqContains(['port', 'klang'], ['klang', 'port']) === false;
    // 词边界：只有整词连续出现才算，字符子串不算
    const ok4 = geo.tokenSeqContains(['ota'], ['zzqq', 'not', 'a', 'real', 'port', '999'], true) === false;
    return ok1 && ok2 && ok3 && ok4 ? true : JSON.stringify({ ok1, ok2, ok3, ok4 });
  });
  check('geo-token-fuzzy-translit', () => {
    // 音译尾部差异允许（Aqaba↔AQABAH、Malmo↔MALMOE），但不许放行三字码
    const f1 = geo.tokenSeqContains(['aqaba'], ['aqabah'], true) === true;
    const f2 = geo.tokenSeqContains(['malmo'], ['malmoe'], true) === true;
    const f3 = geo.tokenSeqContains(['aqaba'], ['aqabah'], false) === false;
    const f4 = geo.tokenSeqContains(['ota'], ['ota'], true) === true; // 全等永远允许
    const f5 = geo.tokenSeqContains(['ota'], ['otaru'], true) === false; // 3 字码不许前缀放宽
    return f1 && f2 && f3 && f4 && f5 ? true : JSON.stringify({ f1, f2, f3, f4, f5 });
  });
  check('geo-point-off-segment', () => {
    const d = geo.pointToPolylineNm({ lat: 0.5, lng: 1 }, [{ lat: 0, lng: 0 }, { lat: 1, lng: 0 }]);
    return d > 55 && d < 62 ? true : `d=${d}`;
  });

  /* ---- http ---- */
  await checkAsync('http-offline-no-throw', async () => {
    const http = createHttp({ offline: true, fetchImpl: async () => ({ ok: true }) });
    const res = await http.getText('https://example.com/x');
    return res.ok === false && res.reason === 'OFFLINE_MODE' ? true : JSON.stringify(res);
  });
  await checkAsync('http-timeout-maps-to-TIMEOUT', async () => {
    const http = createHttp({
      timeoutMs: 50,
      fetchImpl: () =>
        new Promise((_res, rej) => {
          setTimeout(() => {
            const e = new Error('aborted');
            e.name = 'AbortError';
            rej(e);
          }, 120);
        }),
    });
    const res = await http.getText('https://example.com/x');
    return res.ok === false && res.reason === 'TIMEOUT' ? true : JSON.stringify(res);
  });
  await checkAsync('http-bad-url', async () => {
    const http = createHttp({ fetchImpl: async () => ({ ok: true }) });
    const res = await http.getText('ftp://x');
    return res.ok === false && res.reason === 'BAD_URL' ? true : JSON.stringify(res);
  });

  /* ---- cache（真落盘） ---- */
  const cacheDir = path.join(os.tmpdir(), `yj-extern-selftest-${process.pid}`);
  try {
    fs.rmSync(cacheDir, { recursive: true, force: true });
    let clock = Date.parse('2026-12-04T10:00:00Z');
    const cache = createCache({ dir: cacheDir, now: () => clock });
    check('cache-write-ok', () => {
      const w = cache.write('https://example.com/a', { hello: 1 });
      return w.ok === true ? true : JSON.stringify(w);
    });
    check('cache-read-hit', () => {
      const r = cache.read('https://example.com/a', 60000);
      return r.hit === true && r.data.hello === 1 ? true : JSON.stringify(r);
    });
    check('cache-file-date-bucketed', () => {
      const files = fs.readdirSync(cacheDir);
      return files.length === 1 && /@\d{8}\.json$/.test(files[0]) ? true : files.join(',');
    });
    check('cache-ttl-expired-returns-stale', () => {
      clock += 10 * 60 * 1000;
      const r = cache.read('https://example.com/a', 60000);
      return r.hit === false && r.stale === true && r.data.hello === 1 ? true : JSON.stringify(r);
    });
    check('cache-miss-unknown-url', () => {
      const r = cache.read('https://example.com/never', 60000);
      return r.hit === false && r.reason === 'MISS' ? true : JSON.stringify(r);
    });
    check('cache-prune', () => {
      for (let i = 0; i < 5; i += 1) cache.write(`https://example.com/p${i}`, { i });
      const res = cache.prune(3);
      const left = fs.readdirSync(cacheDir).length;
      return res.ok === true && left <= 3 ? true : `left=${left} res=${JSON.stringify(res)}`;
    });
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }

  /* ---- ports ---- */
  const ports = createPorts({
    cache: memCache(),
    http: stubHttp({
      'https://map.huodaitianyan.com/api/ports': fixturePorts(),
      'https://map.huodaitianyan.com/api/congestion-points': fixtureCongestion(),
    }),
  });
  check('ports-status-level-map', () => {
    const m = [statusToLevel('0'), statusToLevel('1'), statusToLevel('2'), statusToLevel(''), statusToLevel(null)];
    return m.join(',') === 'green,yellow,red,unknown,unknown' ? true : m.join(',');
  });
  check('ports-worst-level', () => {
    return worstLevel(['green', 'red', 'yellow']) === 'red' && worstLevel([]) === 'unknown' ? true : 'worstLevel wrong';
  });
  check('ports-split-area-terminal', () => {
    const a = splitArea('青岛港前湾港区-QQCTU码头');
    const b = splitArea('拉各斯--庭坎');
    return a.area === '青岛港前湾港区' && a.terminal === 'QQCTU码头' && b.area === '拉各斯--庭坎' && b.terminal === ''
      ? true
      : JSON.stringify([a, b]);
  });
  await checkAsync('ports-same-area-yellow-red-takes-worst', async () => {
    const r = await ports.status('CNTSN');
    return r.ok && r.level === 'red' && r.terminals === 2 && r.levelSource === 'congestion-points'
      ? true
      : JSON.stringify({ level: r.level, terminals: r.terminals, src: r.levelSource, rows: r.terminalRows });
  });
  await checkAsync('ports-token-match-same-code', async () => {
    const r = await ports.status('Tianjin');
    return r.ok && r.code === 'CNTSN' && r.level === 'red' ? true : JSON.stringify(r);
  });
  await checkAsync('ports-qingdao-from-congestion-only', async () => {
    const r = await ports.status('Qingdao');
    return r.ok && r.level === 'yellow' && r.terminals === 3 && r.levelSource === 'congestion-points' && r.matchedBy === 'city-cn'
      ? true
      : JSON.stringify({ ok: r.ok, level: r.level, terminals: r.terminals, src: r.levelSource, by: r.matchedBy, reason: r.reason });
  });
  check('ports-strip-country-suffix', () => {
    const a = stripCountrySuffix('Qingdao, China');
    const b = stripCountrySuffix('Lagos, Nigeria');
    const c = stripCountrySuffix('Lagos (Apapa)'); // 无逗号，必须原样不动
    const d = stripCountrySuffix('Qingdao');
    return a === 'Qingdao' && b === 'Lagos' && c === '' && d === '' ? true : JSON.stringify({ a, b, c, d });
  });
  await checkAsync('ports-comma-country-still-resolves', async () => {
    // 应用里港口值就是「港名, 国家」这种写法（pi.js 默认 portLoading='Qingdao, China'）
    const r = await ports.status('Ota, Japan');
    return r.ok === true && r.matchedBy === 'name' && r.normalizedFrom === 'Ota, Japan' && r.normalizedTo === 'Ota'
      ? true
      : JSON.stringify({ ok: r.ok, by: r.matchedBy, from: r.normalizedFrom, to: r.normalizedTo, reason: r.reason });
  });
  await checkAsync('ports-comma-country-still-unknown', async () => {
    const r = await ports.status('Nowhere, China');
    return r.ok === false && r.reason === 'NOT_FOUND' && r.level === 'unknown' ? true : JSON.stringify(r);
  });
  await checkAsync('ports-qingdao-cjk-query', async () => {
    const r = await ports.status('青岛');
    return r.ok && r.level === 'yellow' && r.terminals === 3 ? true : JSON.stringify(r);
  });
  await checkAsync('ports-congestion-overrides-ports-green', async () => {
    const r = await ports.status('QADOH');
    return r.ok && r.level === 'red' && r.levelSource === 'congestion-points' ? true : JSON.stringify(r);
  });
  await checkAsync('ports-absent-from-congestion-is-not-green', async () => {
    const r = await ports.status('多哈湾');
    return r.ok === true && r.level === 'unknown' && r.levelSource === 'none' ? true : JSON.stringify(r);
  });
  await checkAsync('ports-unknown-port-is-unknown', async () => {
    const r = await ports.status('Nowhere Port');
    return r.ok === false && r.level === 'unknown' && r.reason === 'NOT_FOUND' ? true : JSON.stringify(r);
  });
  // #66 ① 回归：假港名的紧凑串里含 "ota"，曾命中日本「太田 / OTA」，浮层会显示错港
  await checkAsync('ports-fake-name-no-false-match', async () => {
    const r = await ports.status('Zzqq Not A Real Port 999');
    return r.ok === false && r.level === 'unknown' && r.reason === 'NOT_FOUND' ? true : JSON.stringify(r);
  });
  // 反过来：用户**整名**输入 "Ota" 是精确命中，允许；只有"长串里含 ota"才算误配（上一条）
  await checkAsync('ports-exact-short-name-allowed', async () => {
    const r = await ports.status('ota');
    return r.ok === true && r.matchedBy === 'name' && r.level === 'unknown' ? true : JSON.stringify({ ok: r.ok, level: r.level, by: r.matchedBy });
  });
  await checkAsync('ports-ambiguous-different-codes', async () => {
    const r = await ports.status('Doha');
    return r.ok === false && r.reason === 'AMBIGUOUS' && Array.isArray(r.candidates) && r.candidates.length === 2 ? true : JSON.stringify(r);
  });
  await checkAsync('ports-locate-seaport', async () => {
    const r = await ports.locate('CNTSN');
    return r.ok && r.coordSource === 'seaport' ? true : JSON.stringify(r);
  });
  await checkAsync('ports-locate-congestion-source', async () => {
    const r = await ports.locate('Qingdao');
    return r.ok && r.coordSource === 'congestion-points' && r.lat > 35 ? true : JSON.stringify(r);
  });
  await checkAsync('ports-locate-rail-fallback-labelled', async () => {
    const r = await ports.locate('Dalian');
    return r.ok && r.coordSource === 'railway' && r.lat > 38 ? true : JSON.stringify(r);
  });
  await checkAsync('ports-meta-counts', async () => {
    const m = await ports.meta();
    return m.ok && m.count === 6 && m.fromPorts === 5 && m.congestionOnlyAreas === 1 && m.congestionTerminals === 6
      ? true
      : JSON.stringify(m);
  });

  /* ---- incidents ---- */
  const nowMs = Date.parse('2026-12-04T00:00:00Z');
  const incidents = createIncidents({
    cache: memCache(),
    http: stubHttp({ 'https://map.huodaitianyan.com/api/incidents': fixtureIncidents(nowMs) }),
    now: () => nowMs,
  });
  await checkAsync('incidents-count', async () => {
    const r = await incidents.list();
    return r.ok && r.data.length === 3 ? true : JSON.stringify(r);
  });
  await checkAsync('incidents-emergency-is-high', async () => {
    const r = await incidents.list();
    const hit = r.data.find((x) => x.id === 1);
    return hit && hit.severity === 'high' && hit.pending === false ? true : JSON.stringify(hit);
  });
  await checkAsync('incidents-future-is-pending', async () => {
    const r = await incidents.list();
    const hit = r.data.find((x) => x.id === 2);
    return hit && hit.pending === true ? true : JSON.stringify(hit);
  });
  await checkAsync('incidents-old-is-stale', async () => {
    const r = await incidents.list();
    const hit = r.data.find((x) => x.id === 3);
    return hit && hit.stale === true && hit.createdDaysAgo > 30 ? true : JSON.stringify(hit);
  });
  await checkAsync('incidents-never-claims-ongoing', async () => {
    const r = await incidents.list();
    return r.data.every((x) => /未提供结束时间/.test(x.note)) ? true : 'note missing';
  });
  check('incidents-date-suspect-flagged', () => {
    const n = incidents.normalize({
      id: 9,
      alert_title: '桥梁封闭',
      category: 'normal',
      effective_from: '2028-03-07T00:00:00',
      created_at: '2026-10-29T00:00:00',
      region: '美国洛杉矶港',
    });
    // #66 ②：两句必须同时出现，dateSuspect 不许把免责句顶掉
    return n.dateSuspect === true && /疑把结束日期/.test(n.note) && /未提供结束时间/.test(n.note)
      ? true
      : JSON.stringify(n);
  });
  check('incidents-normal-date-not-suspect', () => {
    const n = incidents.normalize({
      id: 10,
      alert_title: '演练',
      category: 'emergency',
      effective_from: '2026-12-01T00:00:00',
      created_at: '2026-11-30T00:00:00',
      region: '黄海',
    });
    return n.dateSuspect === false && /未提供结束时间/.test(n.note) ? true : JSON.stringify(n);
  });
  await checkAsync('incidents-pending-sorts-last', async () => {
    const r = await incidents.list();
    return r.data[r.data.length - 1].pending === true ? true : r.data.map((x) => x.pending).join(',');
  });
  check('incidents-textmatch-rejects-country', () => incidents.textMatch({ region: '中国西藏' }, '中国') === false || 'matched country');
  check('incidents-textmatch-accepts-exact-cjk', () => incidents.textMatch({ region: '青岛' }, '青岛') === true || 'exact cjk failed');
  check('incidents-textmatch-rejects-long-substring', () => incidents.textMatch({ region: '黄海南部' }, 'Shanghai') === false || 'false positive');

  /* ---- hs ---- */
  check('hs-parse-two-rows', () => {
    const items = parseSearchHtml(HS_FIXTURE);
    return items.length === 2 ? true : `len=${items.length}`;
  });
  check('hs-expired-flag', () => {
    const items = parseSearchHtml(HS_FIXTURE);
    return items[0].code === '8429521200' && items[0].expired === true && items[1].expired === false ? true : JSON.stringify(items);
  });
  check('hs-entity-decoded', () => {
    const items = parseSearchHtml(HS_FIXTURE);
    return items[1].name.includes('&') ? true : items[1].name;
  });
  check('hs-dedupe-by-code', () => {
    const items = parseSearchHtml(HS_FIXTURE);
    return items.filter((x) => x.code === '8429521900').length === 1 ? true : 'dup kept';
  });
  await checkAsync('hs-lookup-through-stub', async () => {
    const hs = createHs({ cache: memCache(), http: stubHttp({ 'https://www.hsbianma.com/search': HS_FIXTURE }) });
    const r = await hs.lookup('挖掘机');
    return r.ok && r.data.length === 2 ? true : JSON.stringify(r);
  });
  await checkAsync('hs-empty-name', async () => {
    const hs = createHs({ cache: memCache(), http: stubHttp({}) });
    const r = await hs.lookup('   ');
    return r.ok === false && r.reason === 'EMPTY_NAME' ? true : JSON.stringify(r);
  });

  /* ---- eta ---- */
  const etaPorts = {
    locate: async (key) => {
      const map = { A: { lat: 0, lng: 0 }, B: { lat: 1, lng: 0 } };
      const hit = map[key];
      if (!hit) return { ok: false, reason: 'NOT_FOUND' };
      return { ok: true, code: key, nameCn: key, nameEn: key, lat: hit.lat, lng: hit.lng, coordSource: 'seaport' };
    },
  };
  const etaRoutes = { match: async () => ({ ok: false, reason: 'NO_ROUTE' }) };
  const eta = createEta({ ports: etaPorts, routes: etaRoutes, now: () => nowMs });
  await checkAsync('eta-greatcircle-math', async () => {
    const r = await eta.estimate('A', 'B');
    return r.ok && r.method === 'greatcircle' && r.nm === 67 && r.seaDays === 0.2 && r.totalDays === 5 ? true : JSON.stringify(r);
  });
  await checkAsync('eta-basis-says-not-schedule', async () => {
    const r = await eta.estimate('A', 'B');
    return /非船公司班期/.test(r.basis) && r.confidence === 'low' ? true : JSON.stringify(r);
  });
  await checkAsync('eta-missing-port', async () => {
    const r = await eta.estimate('A', 'ZZZ');
    return r.ok === false && r.reason === 'PORT_NOT_FOUND' && r.missing.length === 1 ? true : JSON.stringify(r);
  });
  check('eta-minutes-to-human', () => {
    // 不许输出小数天：6306 分钟就是「4 天 9 小时」
    const a = minutesToHuman(6306);
    const b = minutesToHuman(45);
    const c = minutesToHuman(150);
    const d = minutesToHuman(0);
    const e = minutesToHuman(1440);
    return a === '4 天 9 小时' && b === '45 分钟' && c === '2 小时 30 分' && d === '0 分钟' && e === '1 天'
      ? true
      : JSON.stringify({ a, b, c, d, e });
  });
  check('eta-minutes-months-overview', () => {
    // 超 30 天才加概览，且天数仍然是准的
    const over = minutesToHuman(40 * 1440);
    const under = minutesToHuman(30 * 1440);
    return /^约?\s*40 天/.test(over.replace('约 ', '')) && /约 1\.3 个月/.test(over) && !/个月/.test(under)
      ? true
      : JSON.stringify({ over, under });
  });
  await checkAsync('eta-duration-text-explicit', async () => {
    const r = await eta.estimate('A', 'B');
    return r.ok && /约 \d+ 天（海上航行约/.test(r.durationText) && r.durationText.includes('B'.replace('B', '')) === true
      ? true
      : JSON.stringify({ durationText: r.durationText, totalDays: r.totalDays });
  });
  await checkAsync('eta-polyline-when-route-matched', async () => {
    const eta2 = createEta({
      ports: etaPorts,
      routes: { match: async () => ({ ok: true, id: 1, name: '测试航线', points: [{}, {}], distanceNm: 1200 }) },
      now: () => nowMs,
    });
    const r = await eta2.estimate('A', 'B');
    return r.ok && r.method === 'polyline' && r.nm === 1200 && r.confidence === 'medium' ? true : JSON.stringify(r);
  });

  /* ---- road（陆运驾车，本地估算） ---- */
  const road = createRoad({ ports: etaPorts });
  await checkAsync('road-local-method-never-mapbox', async () => {
    const r = await road.estimate('A', 'B');
    // 查的是「有没有偷来的 token / 有没有打到 directions 接口」，
    // 不是查 "Mapbox" 这个词——roadmap 字段本来就该点名说明「需自申请」。
    const noToken = !/access_token|\bpk\.|directions\/v5/i.test(JSON.stringify(r));
    const honest = /\u672c机\u4f30\u7b97/.test(r.basis) && /\u975e\u771f\u5b9e\u8def\u51b5/.test(r.basis);
    return r.ok && r.method === 'local' && r.confidence === 'low' && noToken && honest ? true : JSON.stringify(r);
  });
  await checkAsync('road-minutes-to-days-math', async () => {
    const r = await road.estimate('A', 'B');
    const expectDays = Math.max(1, Math.ceil(r.drivingMinutes / (r.hoursPerDay * 60)));
    const humanOk = minutesToHuman(r.drivingMinutes) === r.drivingHuman;
    return r.ok && r.daysOnRoad === expectDays && humanOk && r.drivingMinutes > 0 ? true : JSON.stringify(r);
  });
  await checkAsync('road-missing-point-no-guess', async () => {
    const r = await road.estimate('A', 'ZZZ');
    return r.ok === false && r.reason === 'POINT_NOT_FOUND' && r.missing.length === 1 && r.method === 'local'
      ? true
      : JSON.stringify(r);
  });

  /* ---- routes ---- */
  const routes = createRoutes({
    cache: memCache(),
    http: stubHttp({
      'https://map.huodaitianyan.com/api/routes': {
        routes: [
          { id: 9, name: '测试线', is_active: true, points: [{ name: '厦门港', latitude: 24.5, longitude: 118.1, order: 1 }, { name: '胡志明', latitude: 10.7, longitude: 106.7, order: 2 }] },
        ],
        total: 1,
        pages: 1,
      },
    }),
  });
  await checkAsync('routes-match-by-point-names', async () => {
    const r = await routes.match('厦门', '胡志明');
    return r.ok && r.id === 9 && r.distanceNm > 900 ? true : JSON.stringify(r);
  });
  await checkAsync('routes-no-match-returns-reason', async () => {
    const r = await routes.match('上海', '鹿特丹');
    return r.ok === false && r.reason === 'NO_ROUTE' ? true : JSON.stringify(r);
  });

  const failed = rows.filter((r) => !r.ok);
  return { total: rows.length, failed: failed.length, rows, ok: failed.length === 0 };
}

module.exports = { run };

if (require.main === module) {
  run().then((res) => {
    res.rows.forEach((r) => {
      if (!r.ok) console.log(`FAIL ${r.name} -> ${JSON.stringify(r.value)}`);
    });
    console.log(`TOTAL=${res.total} FAILED=${res.failed}`);
    process.exit(res.failed ? 1 : 0);
  });
}
