'use strict';

/*
 * 外部数据层：陆运（驾车）里程与时长估算。
 *
 * ── 一条合规红线，写在这里防止后来人"顺手接上" ────────────────────────────
 * 数据源站点的驾车规划走 `api.mapbox.com/directions/v5/...?access_token=<他们的 token>`。
 * **我们不复用那个 token**：偷的是别人的配额，违反 ToS，一旦被限流/封禁，责任是我们背。
 * 要真实路况就自己去申请免费 token（约 10 万次/月），由 Racyn 定；他定了再接。
 *
 * 所以本模块只做**本地估算**，并且：
 *   1. `method` 恒为 `'local'`，绝不冒充 `'mapbox'` 之类；
 *   2. `basis` 里必须写清「本机估算、非真实路况」；
 *   3. `confidence` 恒为 `'low'`；
 *   4. 全程不发任何网络请求（坐标由外部传入，或从已缓存的港口目录取）。
 *
 * 算法（能解释、能复核，不用黑盒）：
 *   km            = 大圆距离 × 陆路绕行系数（默认 1.25，公路比直线绕）
 *   drivingMin    = km ÷ 平均车速 × 60
 *   daysOnRoad    = ceil(drivingMin ÷ (每日可驶小时 × 60))   —— 司机必须休息，不能按 24 小时连开
 *
 * 未计入（如实写在 basis 里）：实时路况、通关排队、轮渡班次、装卸等待。
 */

const geo = require('./geo');
const { minutesToHuman } = require('./eta');

const DEFAULTS = {
  assumedKmh: 65, // 重卡高速巡航常见 60~70，取 65；不含停车装卸
  roadFactor: 1.25, // 大圆直线 → 实际公路里程的经验绕行系数
  hoursPerDay: 9, // 每日可驶小时（长途双驾上限，欧洲法规口径 9~10 小时）
};

const KM_PER_NM = 1.852;

function round1(n) {
  return Math.round(Number(n) * 10) / 10;
}

function isLatLng(value) {
  if (!value || typeof value !== 'object') return false;
  return Number.isFinite(Number(value.lat)) && Number.isFinite(Number(value.lng));
}

function createRoad(options = {}) {
  const ports = options.ports;
  const settings = Object.assign({}, DEFAULTS, options.defaults || {});

  /**
   * 端点可以是港口名（走已缓存的港口目录），也可以是 {lat,lng,label}（界面自己拿到的坐标）。
   * 传坐标是为了地址不是港口也能算——陆运从厂门口起算，本来就不该只认港口。
   */
  async function resolvePoint(value) {
    if (isLatLng(value)) {
      return {
        ok: true,
        lat: Number(value.lat),
        lng: Number(value.lng),
        label: String(value.label || value.key || ''),
        code: '',
        coordSource: 'given',
      };
    }
    const key = String(value == null ? '' : value).trim();
    if (!key) return { ok: false, reason: 'EMPTY_ENDPOINT' };
    const hit = ports && ports.locate ? await ports.locate(key) : { ok: false, reason: 'NO_PORTS' };
    if (!hit.ok) return { ok: false, reason: hit.reason || 'NOT_FOUND', key, candidates: hit.candidates || [] };
    return {
      ok: true,
      lat: Number(hit.lat),
      lng: Number(hit.lng),
      label: hit.nameCn || hit.nameEn || key,
      code: hit.code || '',
      coordSource: hit.coordSource || 'seaport',
    };
  }

  async function estimate(from, to, opts = {}) {
    const a = await resolvePoint(from);
    const b = await resolvePoint(to);
    if (!a.ok || !b.ok) {
      const missing = [];
      if (!a.ok) missing.push({ key: String(from), reason: a.reason, candidates: a.candidates || [] });
      if (!b.ok) missing.push({ key: String(to), reason: b.reason, candidates: b.candidates || [] });
      return { ok: false, reason: 'POINT_NOT_FOUND', method: 'local', missing };
    }

    const kmh = Number(opts.assumedKmh) > 0 ? Number(opts.assumedKmh) : settings.assumedKmh;
    const factor = Number(opts.roadFactor) > 0 ? Number(opts.roadFactor) : settings.roadFactor;
    const hoursPerDay =
      Number(opts.hoursPerDay) > 0 && Number(opts.hoursPerDay) <= 24 ? Number(opts.hoursPerDay) : settings.hoursPerDay;

    const straightNm = geo.haversineNm({ lat: a.lat, lng: a.lng }, { lat: b.lat, lng: b.lng });
    if (!Number.isFinite(straightNm) || straightNm <= 0) return { ok: false, reason: 'NO_GEOMETRY', method: 'local' };

    const straightKm = straightNm * KM_PER_NM;
    const km = straightKm * factor;
    const drivingMinutes = Math.round((km / kmh) * 60);
    const daysOnRoad = Math.max(1, Math.ceil(drivingMinutes / (hoursPerDay * 60)));

    const basis = [
      `大圆直线 ${Math.round(straightKm)} 公里 × 陆路绕行系数 ${factor}`,
      `÷ 平均车速 ${kmh} km/h`,
      `每日可驶 ${hoursPerDay} 小时（司机须休息，不按 24 小时连开）`,
      '未计入实时路况、通关排队、轮渡班次与装卸等待',
      '本机估算，非真实路况',
    ].join('；');

    return {
      ok: true,
      // 恒为 local：谁看到 mapbox/directions 字样出现在这里，就是有人接错了
      method: 'local',
      km: Math.round(km),
      straightKm: Math.round(straightKm),
      drivingMinutes,
      drivingHuman: minutesToHuman(drivingMinutes),
      daysOnRoad,
      daysHuman: `${daysOnRoad} 天`,
      hoursPerDay,
      assumedKmh: kmh,
      roadFactor: factor,
      basis,
      confidence: 'low',
      estimate: true,
      from: { key: String(a.label || from), lat: a.lat, lng: a.lng, code: a.code, coordSource: a.coordSource },
      to: { key: String(b.label || to), lat: b.lat, lng: b.lng, code: b.code, coordSource: b.coordSource },
      source: '本机估算（坐标来自 map.huodaitianyan.com 缓存或调用方传入）',
      // 明确告诉界面：想要真实路况得自己去申请 token，别把这个数字当导航结果
      roadmap: '接入真实驾车路况需自申请 Mapbox 免费 token，当前未接入',
    };
  }

  return { estimate, defaults: () => Object.assign({}, settings) };
}

module.exports = { createRoad, DEFAULTS };
