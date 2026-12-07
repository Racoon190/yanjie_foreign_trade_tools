'use strict';

/*
 * 外部数据层：港口拥堵（红绿灯）。
 *
 * 两个源的分工（#58 修正，改前用错了主源）：
 *   /api/congestion-points  217 条（214 条 port）**按终端更新，是等级的主源**
 *                            实测状态分布：黄 148 / 红 69 —— **一条绿色都没有**
 *   /api/ports              2848 条（海港 1000）**坐标 / UN-LOCODE / 唯一的绿色来源**
 *                            中国海港只有 19 条，青岛/大连/连云港不在其中
 *
 * 因此三条不能弄反的规则：
 *   1. 等级先取拥堵点的终端状态；拥堵源没有这一港 ≠ 畅通，只能是 unknown；
 *   2. 绿色**只能**来自 /api/ports 的 congestion_status="0"；
 *   3. 拥堵源里有一批"只有终端、没有海港记录"的港（青岛前湾 3 个码头），
 *      必须让它们进目录，否则青岛永远灰灯 —— 那正是默认装运港。
 *
 * 拥堵点条目本身只有 {id,name,module,latitude,longitude,congestion_status,details,color}，
 * **没有 code、没有英文名、没有国别**，所以英文港名要靠 CN_CITY 做一层名字桥。
 */

const geo = require('./geo');

const URL_PORTS = 'https://map.huodaitianyan.com/api/ports';
const URL_CONGESTION = 'https://map.huodaitianyan.com/api/congestion-points';
const TTL_PORTS = 24 * 60 * 60 * 1000;
const TTL_CONGESTION = 6 * 60 * 60 * 1000;

const LEVEL_BY_STATUS = { 0: 'green', 1: 'yellow', 2: 'red' };
const RANK = { unknown: 0, green: 1, yellow: 2, red: 3 };

/* 英文/拼音港名 → 中文城名。只做"名字桥"，不做港口判定：
 * 桥过去以后仍要按名字匹配，对不上照样 unknown。 */
const CN_CITY = {
  qingdao: '青岛',
  dalian: '大连',
  lianyungang: '连云港',
  yantai: '烟台',
  rizhao: '日照',
  weihai: '威海',
  dongying: '东营',
  qinhuangdao: '秦皇岛',
  tangshan: '唐山',
  huanghua: '黄骅',
  tianjin: '天津',
  shanghai: '上海',
  ningbo: '宁波',
  zhoushan: '舟山',
  taizhou: '台州',
  wenzhou: '温州',
  fuzhou: '福州',
  quanzhou: '泉州',
  xiamen: '厦门',
  shantou: '汕头',
  shenzhen: '深圳',
  shekou: '蛇口',
  guangzhou: '广州',
  zhuhai: '珠海',
  zhanjiang: '湛江',
  fangchenggang: '防城港',
  qinzhou: '钦州',
  beihai: '北海',
  haikou: '海口',
  sanya: '三亚',
  hongkong: '香港',
  kaohsiung: '高雄',
  keelung: '基隆',
  taichung: '台中',
  taipei: '台北',
};

/* 「Lagos (Apapa)」这类应用内写法 → UN/LOCODE 的人工对照（只收无歧义项）。 */
const ALIASES = {
  lagosapapa: 'NGAPP',
  tincanisland: 'NGTIN',
  apapa: 'NGAPP',
  tincan: 'NGTIN',
  shekou: 'CNSHK',
  yantian: 'CNYTN',
  nansha: 'CNNSA',
  waigaoqiao: 'CNSHA',
  yangshan: 'CNSHA',
};

function statusToLevel(raw) {
  const key = String(raw == null ? '' : raw).trim();
  return LEVEL_BY_STATUS[key] || 'unknown';
}

function worstLevel(levels) {
  let out = 'unknown';
  for (const l of levels) if (RANK[l] > RANK[out]) out = l;
  return out;
}

function cropPort(item) {
  return {
    code: String(item.code || '').toUpperCase(),
    nameEn: String(item.port_name_en || item.port_name || '').replace(/\s+/g, ' ').trim(),
    nameCn: String(item.port_name_cn || '').trim(),
    shortCn: String(item.abbreviation || '').trim(),
    country: String(item.country_name || '').trim(),
    status: String(item.congestion_status == null ? '' : item.congestion_status).trim(),
    details: String(item.details || '').replace(/\s+/g, ' ').trim(),
    lat: Number(item.latitude) || 0,
    lng: Number(item.longitude) || 0,
    inland: item.inland_port === '是',
    updatedAt: geo.isoOrEmpty(item.updated_at),
    id: Number(item.id) || 0,
  };
}

/**
 * 港区名：把「青岛港前湾港区-QQCTU码头」切成 area=青岛港前湾港区 / terminal=QQCTU码头。
 * 但「拉各斯--庭坎」里的 `--` 是名字分隔符不是终端分隔符，切错了会把庭坎与阿帕帕并成一个港。
 * 所以只有后缀长得像终端（含"码头/泊位/C段/terminal"或大写字母数字串）才切。
 */
function splitArea(name) {
  const s = String(name || '').trim();
  const idx = s.indexOf('-');
  if (idx <= 0) return { area: s, terminal: '' };
  const area = s.slice(0, idx).trim();
  const terminal = s.slice(idx + 1).trim();
  const looksTerminal = /码头|泊位|C段|terminal|Terminal/.test(terminal) || /^[A-Z0-9]{2,}/.test(terminal);
  if (!looksTerminal) return { area: s, terminal: '' };
  return { area, terminal };
}

function areaKey(name) {
  return splitArea(name).area;
}

/**
 * 剥掉尾部「, 国家」。
 * 应用里的港口值是给客户看的写法（`Qingdao, China`、`Lagos, Nigeria`），纸面 `Port of loading`
 * 直接印这串，所以**不能改默认值**，只能在查询时归一化。
 * 只剥逗号/分号后的最后一段；**括号一律不动**——`Lagos (Apapa)` 的括号是区分码头的关键，
 * 剥掉就变成有歧义的 `Lagos`。
 */
function stripCountrySuffix(value) {
  const s = String(value == null ? '' : value).trim();
  const hit = /^(.+?)[,;，；]\s*([^,;，；]{2,40})$/.exec(s);
  if (!hit) return '';
  const base = hit[1].trim();
  if (base.length < 2) return '';
  return base === s ? '' : base;
}

/** 中文城名前两字：上海/宁波/天津/深圳/青岛 这类"同一城市的多个港区"靠它归并。 */
function cityPrefix(name) {
  const m = String(name || '').match(/^[\u3400-\u9fff]{2,3}/);
  return m ? m[0].slice(0, 2) : '';
}

function createPorts(options = {}) {
  const cache = options.cache;
  const http = options.http;
  const now = typeof options.now === 'function' ? options.now : () => Date.now();

  let loaded = null;
  let loading = null;

  function cropPayload(all) {
    const ports = [];
    const others = [];
    for (const item of all) {
      if (!item) continue;
      if (item.category === 'port') {
        ports.push(cropPort(item));
      } else if (item.category) {
        others.push({
          code: String(item.code || '').toUpperCase(),
          nameEn: String(item.port_name_en || item.port_name || '').replace(/\s+/g, ' ').trim(),
          nameCn: String(item.port_name_cn || '').trim(),
          shortCn: String(item.abbreviation || '').trim(),
          country: String(item.country_name || '').trim(),
          category: String(item.category || ''),
          lat: Number(item.latitude) || 0,
          lng: Number(item.longitude) || 0,
        });
      }
    }
    return { ports, others };
  }

  async function fetchPortsRaw(force) {
    const cached = cache && !force ? cache.read(URL_PORTS, TTL_PORTS) : null;
    if (cached && cached.hit && cached.data && Array.isArray(cached.data.ports)) {
      return { ok: true, payload: cached.data, fetchedAt: cached.fetchedAt, stale: false, cached: true };
    }
    const res = await http.getJson(URL_PORTS, { timeoutMs: 12000, maxBytes: 8 * 1024 * 1024 });
    if (res.ok && res.json) {
      if (Array.isArray(res.json.ports)) {
        const payload = { ports: res.json.ports, others: res.json.others || [] };
        if (cache) cache.write(URL_PORTS, payload, { kind: 'ports-cropped', kept: payload.ports.length });
        return { ok: true, payload, fetchedAt: now(), stale: false, cached: false };
      }
      const all = Array.isArray(res.json) ? res.json : Array.isArray(res.json.data) ? res.json.data : [];
      if (!all.length) return { ok: false, reason: 'EMPTY' };
      const payload = cropPayload(all);
      if (cache) cache.write(URL_PORTS, payload, { kind: 'ports-cropped', raw: all.length, kept: payload.ports.length });
      return { ok: true, payload, fetchedAt: now(), stale: false, cached: false };
    }
    if (cached && cached.data && Array.isArray(cached.data.ports)) {
      return { ok: true, payload: cached.data, fetchedAt: cached.fetchedAt, stale: true, cached: true, reason: res.reason };
    }
    return { ok: false, payload: null, reason: res.reason || 'NO_DATA' };
  }

  /**
   * 只保留海港口径的拥堵点（实测 217 条里有 1 条 railway、2 条 highway）。
   * 归一化必须在**读缓存与取网络之后各走一遍**：老版本缓存里存的是未过滤的 217 条，
   * 直接当命中用会把铁路场站一起算进港口目录。
   */
  function normalizeCongestion(body) {
    const arr = Array.isArray(body) ? body : (body && body.data) || [];
    return arr.filter((x) => x && x.module === 'port');
  }

  async function fetchCongestionRaw(force) {
    const cached = cache && !force ? cache.read(URL_CONGESTION, TTL_CONGESTION) : null;
    if (cached && cached.hit && cached.data) {
      return { ok: true, list: normalizeCongestion(cached.data), fetchedAt: cached.fetchedAt, stale: false };
    }
    const res = await http.getJson(URL_CONGESTION, { timeoutMs: 8000 });
    if (res.ok && res.json) {
      const list = normalizeCongestion(res.json);
      if (cache) cache.write(URL_CONGESTION, list, { kind: 'congestion-port', count: list.length });
      return { ok: true, list, fetchedAt: now(), stale: false };
    }
    if (cached && cached.data) return { ok: true, list: normalizeCongestion(cached.data), fetchedAt: cached.fetchedAt, stale: true };
    return { ok: false, list: [], reason: res.reason || 'NO_DATA' };
  }

  function terminalOf(item) {
    const parts = splitArea(item.name);
    return {
      id: Number(item.id) || 0,
      name: String(item.name || '').trim(),
      area: parts.area,
      terminal: parts.terminal,
      status: String(item.congestion_status == null ? '' : item.congestion_status).trim(),
      level: statusToLevel(item.congestion_status),
      details: String(item.details || '').replace(/\s+/g, ' ').trim(),
      color: String(item.color || '').trim(),
      lat: Number(item.latitude) || 0,
      lng: Number(item.longitude) || 0,
    };
  }

  /**
   * 把两个源合成一个"港口目录"。每条目录项都是可匹配、可渲染的港：
   *   { code, nameEn, nameCn, country, lat, lng, portStatus, terminals[] }
   * 拥堵终端的挂载顺序：中文名精确 → 简称精确 → 港区名相等 → 同城前缀 → 10nm 就近。
   * 挂不上的港区不丢，建成 code 为空的"仅拥堵"条目（青岛就靠这条进来）。
   */
  function buildDirectory(ports, congestion) {
    const entries = ports.map((p) => ({
      code: p.code,
      nameEn: p.nameEn,
      nameCn: p.nameCn || p.shortCn,
      shortCn: p.shortCn,
      country: p.country,
      lat: p.lat,
      lng: p.lng,
      portStatus: p.status,
      updatedAt: p.updatedAt,
      portId: p.id,
      origin: 'ports',
      terminals: [],
    }));

    const byNameCn = new Map();
    const byShortCn = new Map();
    const byArea = new Map();
    const byCity = new Map();
    for (const e of entries) {
      const cn = geo.compactName(e.nameCn);
      if (cn) {
        if (!byNameCn.has(cn)) byNameCn.set(cn, []);
        byNameCn.get(cn).push(e);
      }
      const short = geo.compactName(e.shortCn);
      if (short) {
        if (!byShortCn.has(short)) byShortCn.set(short, []);
        byShortCn.get(short).push(e);
      }
      const a = areaKey(e.nameCn);
      if (a) {
        if (!byArea.has(a)) byArea.set(a, []);
        byArea.get(a).push(e);
      }
      const city = cityPrefix(e.nameCn);
      if (city) {
        if (!byCity.has(city)) byCity.set(city, []);
        byCity.get(city).push(e);
      }
    }

    const pickOne = (list) => {
      if (!list || !list.length) return null;
      if (list.length === 1) return list[0];
      // 同名多记录时取坐标最近的那个（下面再按坐标细化），这里先返回带坐标的第一条
      return list.find((e) => e.lat && e.lng) || list[0];
    };

    const orphans = [];
    for (const item of congestion) {
      const t = terminalOf(item);
      let target =
        pickOne(byNameCn.get(geo.compactName(t.name))) ||
        pickOne(byShortCn.get(geo.compactName(t.name))) ||
        pickOne(byArea.get(t.area));

      if (!target) {
        const city = cityPrefix(t.area);
        const pool = city ? byCity.get(city) : null;
        if (pool && pool.length) {
          // 同城只挂到"最近的那条"，避免把罗泾的等级复制给外高桥
          let best = null;
          let bestD = Infinity;
          for (const e of pool) {
            const d = geo.haversineNm({ lat: e.lat, lng: e.lng }, { lat: t.lat, lng: t.lng });
            if (Number.isFinite(d) && d < bestD) {
              bestD = d;
              best = e;
            }
          }
          if (best && bestD <= 30) target = best;
        }
      }

      if (!target) {
        let best = null;
        let bestD = Infinity;
        for (const e of entries) {
          const d = geo.haversineNm({ lat: e.lat, lng: e.lng }, { lat: t.lat, lng: t.lng });
          if (Number.isFinite(d) && d < bestD) {
            bestD = d;
            best = e;
          }
        }
        if (best && bestD <= 10) target = best;
      }

      if (target) {
        target.terminals.push(t);
      } else {
        orphans.push(t);
      }
    }

    // 挂不上的终端 → 按港区聚成"仅拥堵"条目
    const areaGroups = new Map();
    for (const t of orphans) {
      const key = t.area || t.name;
      if (!areaGroups.has(key)) areaGroups.set(key, []);
      areaGroups.get(key).push(t);
    }
    let congestionOnly = 0;
    for (const [area, terms] of areaGroups) {
      const lat = terms.reduce((s, t) => s + (Number(t.lat) || 0), 0) / terms.length;
      const lng = terms.reduce((s, t) => s + (Number(t.lng) || 0), 0) / terms.length;
      entries.push({
        code: '',
        nameEn: '',
        nameCn: area,
        shortCn: area.replace(/港/g, ''),
        country: '',
        lat,
        lng,
        portStatus: '',
        updatedAt: '',
        portId: 0,
        origin: 'congestion',
        terminals: terms,
      });
      congestionOnly += 1;
    }

    return { entries, congestionOnly };
  }

  /**
   * 等级：拥堵终端优先；没有终端时才用 /api/ports 自带的状态兜底。
   * 注意「兜底」用的是该港自己的 status，不是"没出现在拥堵列表就默认绿"——
   * 源站拥堵表里一条绿色都没有（实测 148 黄 / 69 红），凭空发绿是造数据。
   */
  function levelOfEntry(entry) {
    if (entry.terminals && entry.terminals.length) {
      return { level: worstLevel(entry.terminals.map((t) => t.level)), levelSource: 'congestion-points' };
    }
    const st = String(entry.portStatus == null ? '' : entry.portStatus).trim();
    if (st === '0' || st === '1' || st === '2') return { level: statusToLevel(st), levelSource: 'ports' };
    return { level: 'unknown', levelSource: 'none' };
  }

  function buildIndex(list) {
    const byCode = new Map();
    const byCompact = new Map();
    const byToken = new Map();
    for (const p of list) {
      if (p.code) {
        if (!byCode.has(p.code)) byCode.set(p.code, []);
        byCode.get(p.code).push(p);
      }
      for (const raw of [p.nameEn, p.nameCn, p.shortCn]) {
        const c = geo.compactName(raw);
        if (!c) continue;
        if (!byCompact.has(c)) byCompact.set(c, []);
        byCompact.get(c).push(p);
      }
      for (const t of new Set(geo.tokens(p.nameEn).concat(geo.tokens(p.nameCn)))) {
        if (t.length < 3) continue;
        if (!byToken.has(t)) byToken.set(t, new Set());
        byToken.get(t).add(p);
      }
    }
    return { byCode, byCompact, byToken };
  }

  async function load(force) {
    if (loaded && !force) return loaded;
    if (loading) return loading;
    loading = (async () => {
      const raw = await fetchPortsRaw(force);
      if (!raw.ok) {
        const empty = { list: [], byCode: new Map(), byCompact: new Map(), byToken: new Map(), otherByCompact: new Map() };
        loaded = Object.assign({ ok: false, reason: raw.reason, fetchedAt: 0, stale: false, congestionTerminals: 0 }, empty);
        return loaded;
      }

      let congestion = [];
      let congestionStale = false;
      let congestionReason = '';
      try {
        const cg = await fetchCongestionRaw(force);
        congestion = cg.list || [];
        congestionStale = Boolean(cg.stale);
        congestionReason = cg.reason || '';
      } catch {
        congestionReason = 'CONGESTION_FAILED';
      }

      const dir = buildDirectory(raw.payload.ports, congestion);
      const index = buildIndex(dir.entries);
      const otherByCompact = new Map();
      for (const o of raw.payload.others || []) {
        for (const rawName of [o.nameEn, o.nameCn, o.shortCn]) {
          const c = geo.compactName(rawName);
          if (!c) continue;
          if (!otherByCompact.has(c)) otherByCompact.set(c, []);
          otherByCompact.get(c).push(o);
        }
      }

      loaded = Object.assign(
        {
          ok: true,
          fetchedAt: raw.fetchedAt,
          stale: Boolean(raw.stale) || congestionStale,
          congestionTerminals: congestion.length,
          congestionOnly: dir.congestionOnly,
          congestionReason,
          others: raw.payload.others || [],
          otherByCompact,
        },
        index,
        { list: dir.entries }
      );
      return loaded;
    })();
    try {
      return await loading;
    } finally {
      loading = null;
    }
  }

  function terminalSummary(terminals) {
    const seen = new Set();
    const details = [];
    const rows = [];
    for (const t of terminals) {
      if (seen.has(t.id)) continue;
      seen.add(t.id);
      if (t.details && !details.includes(t.details)) details.push(t.details);
      rows.push({ name: t.terminal || t.name, level: t.level, detail: t.details });
    }
    return { count: rows.length, details: details.join(' / ').slice(0, 800), rows };
  }

  function sameCode(list) {
    if (!Array.isArray(list) || !list.length) return false;
    const code = list[0].code;
    if (!code) return false;
    return list.every((p) => p.code === code);
  }

  function candidateOf(p) {
    return { code: p.code, nameCn: p.nameCn || p.shortCn, nameEn: p.nameEn, country: p.country, level: levelOfEntry(p).level };
  }

  function resolveIn(index, key) {
    const raw = String(key == null ? '' : key).trim();
    if (!raw) return { ok: false, reason: 'EMPTY_KEY' };

    const direct = resolveCore(index, raw);
    if (direct.ok) return direct;

    // 原串解析不出来时再试剥国家后缀；剥出来的结果若命中，标明是从哪个写法归一来的
    const base = stripCountrySuffix(raw);
    if (!base) return direct;
    const stripped = resolveCore(index, base);
    if (stripped.ok) return Object.assign({}, stripped, { normalizedFrom: raw, normalizedTo: base });
    // 「Lagos, Nigeria」这类：剥完仍多港同名，那就把歧义如实带出去，而不是退回 NOT_FOUND
    if (stripped.reason === 'AMBIGUOUS') {
      return Object.assign({}, stripped, { normalizedFrom: raw, normalizedTo: base });
    }
    return direct;
  }

  function resolveCore(index, raw) {
    const compact = geo.compactName(raw);

    const codeKey = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (codeKey.length >= 4 && index.byCode.has(codeKey)) {
      return { ok: true, matches: index.byCode.get(codeKey), matchedBy: 'code' };
    }

    const norm = geo.normName(raw);
    const nameHits = index.list.filter((p) => geo.normName(p.nameEn) === norm || geo.normName(p.nameCn) === norm);
    if (nameHits.length) return { ok: true, matches: nameHits, matchedBy: 'name' };

    const compactHits = index.byCompact.get(compact);
    if (compactHits && compactHits.length) return { ok: true, matches: compactHits, matchedBy: 'compact' };

    if (geo.hasCjk(raw)) {
      const cjkHits = index.list.filter(
        (p) => (p.nameCn && p.nameCn.includes(raw)) || (p.shortCn && p.shortCn.includes(raw))
      );
      if (cjkHits.length) return { ok: true, matches: cjkHits, matchedBy: 'cjk' };
    }

    // 英文/拼音港名 → 中文城名 → 目录里含该城名的港（青岛、大连走这条）
    if (!geo.hasCjk(raw)) {
      const city = CN_CITY[compact];
      if (city) {
        const cityHits = index.list.filter((p) => (p.nameCn && p.nameCn.includes(city)) || (p.shortCn && p.shortCn.includes(city)));
        if (cityHits.length === 1) return { ok: true, matches: cityHits, matchedBy: 'city-cn' };
        if (cityHits.length > 1 && sameCode(cityHits)) return { ok: true, matches: cityHits, matchedBy: 'city-cn' };
        if (cityHits.length > 1) {
          return { ok: true, matches: cityHits, matchedBy: 'city-cn' };
        }
      }
    }

    const aliasCode = ALIASES[compact];
    if (aliasCode && index.byCode.has(aliasCode)) {
      return { ok: true, matches: index.byCode.get(aliasCode), matchedBy: 'alias' };
    }

    const tk = geo.tokens(raw).filter((t) => t.length >= 4);
    if (tk.length) {
      let pool = null;
      for (const t of tk) {
        const set = index.byToken.get(t);
        if (!set) {
          pool = null;
          break;
        }
        pool = pool ? new Set([...pool].filter((x) => set.has(x))) : new Set(set);
      }
      if (pool && pool.size > 1) {
        const arr = Array.from(pool);
        if (sameCode(arr)) return { ok: true, matches: arr, matchedBy: 'token' };
        return { ok: false, reason: 'AMBIGUOUS', candidates: arr.slice(0, 5).map(candidateOf) };
      }
      if (pool && pool.size === 1) return { ok: true, matches: Array.from(pool), matchedBy: 'token' };
    }

    /*
     * 最后一道宽松匹配。原先做的是紧凑形式双向子串，实测会张冠李戴：
     * 假港名 "Zzqq Not A Real Port 999" 的紧凑串里含 "ota"，于是命中了日本「太田 / OTA / JPOTG」。
     * 灯是对的（灰），但浮层会显示「太田」——错港比没数据更坏，用户会当成真的。
     *
     * 现在两道闸门：
     *   1) 被短的一方（紧凑长度）≥ 4 个字符 —— `ota` 这类三字码只许走精确/代号命中；
     *   2) 必须是**词边界**上的连续词元（token 序列包含），不做字符级子串。
     *      这正是干掉误配的那一条：`zzqq not a real port 999` 的词元里没有 `ota`。
     * 4 而不是 5：应用里带限定词的写法（`Tema (transit)`、`Hamburg (transit)`）基点只有 4 个字符，
     * 抬到 5 会把这些**合法**港口一起掐掉（实测掉 9 个，全是这类）。
     */
    if (compact.length >= 5) {
      const qTokens = geo.tokens(raw);
      const loose = index.list.filter((p) => {
        for (const name of [p.nameEn, p.nameCn]) {
          const nTokens = geo.tokens(name);
          if (!nTokens.length) continue;
          const qLen = qTokens.join('').length;
          const nLen = nTokens.join('').length;
          const shorter = qLen <= nLen ? qTokens : nTokens;
          const longer = qLen <= nLen ? nTokens : qTokens;
          if (shorter.join('').length < 4) continue;
          if (geo.tokenSeqContains(shorter, longer, true)) return true;
        }
        return false;
      });
      if (loose.length === 1) return { ok: true, matches: loose, matchedBy: 'loose' };
      if (loose.length > 1) {
        if (sameCode(loose)) return { ok: true, matches: loose, matchedBy: 'loose' };
        return { ok: false, reason: 'AMBIGUOUS', candidates: loose.slice(0, 5).map(candidateOf) };
      }
    }

    return { ok: false, reason: 'NOT_FOUND', candidates: [] };
  }

  /** 多条目录项聚合成一个"港"：等级取最重，终端去重计数。 */
  function aggregate(matches) {
    const terminals = [];
    for (const m of matches) terminals.push(...(m.terminals || []));
    const summary = terminalSummary(terminals);
    const levels = matches.map((m) => levelOfEntry(m).level);
    const level = worstLevel(levels);
    const source = terminals.length
      ? 'congestion-points'
      : matches.some((m) => levelOfEntry(m).levelSource === 'ports')
        ? 'ports'
        : 'none';
    const first = matches[0];
    const codes = new Set(matches.map((m) => m.code).filter(Boolean));
    const updated = matches.map((m) => m.updatedAt).filter(Boolean).sort().pop() || '';
    return {
      level,
      levelSource: source,
      code: codes.size ? Array.from(codes).join(',') : '',
      nameCn: first.nameCn || first.shortCn,
      nameEn: first.nameEn,
      country: first.country,
      detail: summary.details,
      updatedAt: updated,
      lat: first.lat,
      lng: first.lng,
      terminals: summary.count,
      terminalRows: summary.rows,
      entries: matches.length,
    };
  }

  /**
   * 同名命中单个码头时，把它同 UN/LOCODE 的其它码头一并纳入：
   * 「Ningbo」原本只命中 nameEn="Ningbo" 的那一条，而宁波有 5 个码头分属 5 条记录。
   * 同一个 LOCODE 就是同一个港，聚合时要齐。不同 LOCODE 绝不合并。
   */
  function expandByCode(index, matches) {
    if (!matches.length) return matches;
    const codes = new Set(matches.map((m) => m.code).filter(Boolean));
    if (codes.size !== 1) return matches;
    const code = Array.from(codes)[0];
    const pool = index.byCode.get(code) || [];
    if (pool.length <= matches.length) return matches;
    const seen = new Set(matches);
    const out = matches.slice();
    for (const p of pool) if (!seen.has(p)) out.push(p);
    return out;
  }

  async function status(key) {
    const index = await load();
    if (!index.ok) return { ok: false, reason: index.reason || 'NO_DATA', level: 'unknown' };
    const hit = resolveIn(index, key);
    if (!hit.ok) {
      return { ok: false, reason: hit.reason, level: 'unknown', key, candidates: hit.candidates || [] };
    }
    const agg = aggregate(expandByCode(index, hit.matches));
    const extra = hit.normalizedFrom ? { normalizedFrom: hit.normalizedFrom, normalizedTo: hit.normalizedTo } : {};
    return Object.assign(
      { ok: true, key, matchedBy: hit.matchedBy, source: 'map.huodaitianyan.com', fetchedAt: index.fetchedAt },
      extra,
      agg
    );
  }

  async function bulk(keys) {
    const list = Array.isArray(keys) ? keys : [];
    const index = await load();
    const out = {};
    if (!index.ok) {
      for (const k of list) out[String(k)] = { ok: false, level: 'unknown', reason: index.reason || 'NO_DATA' };
      return { ok: false, reason: index.reason || 'NO_DATA', data: out };
    }
    for (const k of list) {
      const hit = resolveIn(index, k);
      out[String(k)] = hit.ok
        ? Object.assign(
            { ok: true, key: String(k), matchedBy: hit.matchedBy },
            hit.normalizedFrom ? { normalizedFrom: hit.normalizedFrom, normalizedTo: hit.normalizedTo } : {},
            aggregate(expandByCode(index, hit.matches))
          )
        : {
            ok: false,
            level: 'unknown',
            key: String(k),
            reason: hit.reason,
            candidates: hit.candidates || [],
            ...(hit.normalizedFrom ? { normalizedFrom: hit.normalizedFrom, normalizedTo: hit.normalizedTo } : {}),
          };
    }
    return { ok: true, data: out, fetchedAt: index.fetchedAt };
  }

  async function meta() {
    const index = await load();
    const list = index.list || [];
    const withCongestion = list.filter((e) => e.terminals && e.terminals.length).length;
    const greenOnly = list.filter((e) => levelOfEntry(e).level === 'green').length;
    return {
      ok: Boolean(index.ok),
      source: 'map.huodaitianyan.com',
      primary: 'congestion-points',
      fetchedAt: index.fetchedAt || 0,
      count: list.length,
      fromPorts: list.filter((e) => e.origin === 'ports').length,
      congestionOnlyAreas: index.congestionOnly || 0,
      congestionTerminals: index.congestionTerminals || 0,
      entriesWithCongestion: withCongestion,
      greenFromPorts: greenOnly,
      stale: Boolean(index.stale),
      reason: index.reason,
    };
  }

  async function locate(key) {
    const index = await load();
    if (!index.ok) return { ok: false, reason: index.reason || 'NO_DATA' };
    const hit = resolveIn(index, key);
    if (hit.ok) {
      const p = hit.matches[0];
      return {
        ok: true,
        code: p.code,
        nameCn: p.nameCn || p.shortCn,
        nameEn: p.nameEn,
        country: p.country,
        lat: p.lat,
        lng: p.lng,
        coordSource: p.origin === 'congestion' ? 'congestion-points' : 'seaport',
      };
    }
    const raw = String(key == null ? '' : key).trim();
    const compact = geo.compactName(raw);
    const fallback = (index.otherByCompact && index.otherByCompact.get(compact)) || [];
    if (fallback.length) {
      const o = fallback[0];
      return {
        ok: true,
        code: o.code,
        nameCn: o.nameCn,
        nameEn: o.nameEn,
        country: o.country,
        lat: o.lat,
        lng: o.lng,
        coordSource: String(o.category || 'other'),
        coordNote: '该地点没有海港/拥堵记录，坐标取自同名的铁路/机场点位',
      };
    }
    return { ok: false, reason: hit.reason, candidates: hit.candidates || [] };
  }

  return {
    load,
    status,
    bulk,
    meta,
    locate,
    resolveIn,
    resolveCore,
    stripCountrySuffix,
    aggregate,
    URL_PORTS,
    URL_CONGESTION,
    TTL_PORTS,
    TTL_CONGESTION,
  };
}

module.exports = {
  createPorts,
  statusToLevel,
  worstLevel,
  cropPort,
  splitArea,
  stripCountrySuffix,
  areaKey,
  cityPrefix,
  CN_CITY,
  ALIASES,
  URL_PORTS,
  URL_CONGESTION,
};
