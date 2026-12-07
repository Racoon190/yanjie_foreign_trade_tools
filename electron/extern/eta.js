'use strict';

/*
 * 外部数据层：船期/运期估算。
 *
 * 这一块必须把话说清楚：**数据源没有船期**。
 * `/api/routes` 只有折线坐标，没有任何船公司、班次、航行天数、ETD/ETA 字段。
 * 所以这里给的是本机估算：
 *
 *   nm        = 沿已发布航线折线（若起讫港都对得上）或大圆距离 × 绕航系数
 *   seaDays   = nm ÷ (假定航速 × 24)
 *   totalDays = 航行天数 + 起讫港作业天数 + 缓冲天数
 *
 * 因此 `basis` 里必须写明「估算、非船公司班期」，`confidence` 最高只给 medium。
 * 谁也不许把这里的数字当船公司报价的船期用。
 */

const geo = require('./geo');

const DEFAULTS = {
  assumedKnots: 14, // 散杂/滚装船常见服务航速区间 12~16 节，取中位做默认
  portDays: 2,
  bufferDays: 2,
  detourFactor: 1.12, // 大圆直线→实际航路的经验绕航系数
};

const MIN_PER_HOUR = 60;
const MIN_PER_DAY = 1440;
// 商务口径：一个月按 30 天折算。**只用于「概览」**，准确天数永远单独给。
const DAYS_PER_MONTH = 30;

function round1(n) {
  return Math.round(Number(n) * 10) / 10;
}

/**
 * 分钟 → 人能读的「天 / 小时 / 分」。
 *
 * 关键点：**不许输出小数天**。6306 分钟要写「4 天 9 小时」，不是「4.375 天」——
 * 后者在单据和对话里都没法用，用户还得自己折算一遍。
 *
 * 超过 30 天时追加「（约 X.X 个月）」概览，但天数是准的，月只是给人一个量级感。
 */
function minutesToHuman(minutes, opts = {}) {
  const m = Number(minutes);
  if (!Number.isFinite(m) || m < 0) return '';
  const total = Math.round(m);
  let days = Math.floor(total / MIN_PER_DAY);
  const restMin = total - days * MIN_PER_DAY;
  let hours = Math.floor(restMin / MIN_PER_HOUR);
  const mins = restMin - hours * MIN_PER_HOUR;

  let head;
  if (days >= 1) {
    // 有「天」时小时四舍五入，分钟不单列：允许「4 天 9 小时」，不写「4 天 9 小时 6 分」
    const h = Math.round(restMin / MIN_PER_HOUR);
    if (h >= 24) {
      days += 1;
      hours = 0;
    } else {
      hours = h;
    }
    // 零小时不写「6 天 0 小时」——中文里没有这么说话的
    head = hours === 0 ? `${days} 天` : `${days} 天 ${hours} 小时`;
  } else if (hours >= 1) {
    head = mins > 0 ? `${hours} 小时 ${mins} 分` : `${hours} 小时`;
  } else {
    head = `${mins} 分钟`;
  }

  if (days > 30 && opts.months !== false) {
    head += `（约 ${round1(days / DAYS_PER_MONTH).toFixed(1)} 个月）`;
  }
  return head;
}

/**
 * 把估算结果整理成一句**显式中文**：「约 26 天（海上航行约 21.5 天 + 港口作业 2 天 + 缓冲 2 天）」。
 * 只丢一个「26」出去，用户问的就是「一般走多少天」，得先回答那句话。
 */
function durationTextOf(result) {
  if (!result || !result.ok) return '';
  const parts = [`海上航行约 ${result.seaDays} 天`];
  if (Number(result.portDays) > 0) parts.push(`港口作业 ${result.portDays} 天`);
  if (Number(result.bufferDays) > 0) parts.push(`缓冲 ${result.bufferDays} 天`);
  return `约 ${result.totalDays} 天（${parts.join(' + ')}）`;
}

function isoDate(ms) {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().slice(0, 10);
}

function createEta(options = {}) {
  const ports = options.ports;
  const routes = options.routes;
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const settings = Object.assign({}, DEFAULTS, options.defaults || {});

  async function estimate(a, b, opts = {}) {
    const keyA = String(a == null ? '' : a).trim();
    const keyB = String(b == null ? '' : b).trim();
    if (!keyA || !keyB) return { ok: false, reason: 'EMPTY_ENDPOINT' };

    const knots = Number(opts.assumedKnots) > 0 ? Number(opts.assumedKnots) : settings.assumedKnots;
    const portDays = Number(opts.portDays) >= 0 && opts.portDays != null ? Number(opts.portDays) : settings.portDays;
    const bufferDays = Number(opts.bufferDays) >= 0 && opts.bufferDays != null ? Number(opts.bufferDays) : settings.bufferDays;

    const la = ports && ports.locate ? await ports.locate(keyA) : { ok: false };
    const lb = ports && ports.locate ? await ports.locate(keyB) : { ok: false };
    if (!la.ok || !lb.ok) {
      const missing = [];
      if (!la.ok) missing.push({ key: keyA, reason: la.reason, candidates: la.candidates || [] });
      if (!lb.ok) missing.push({ key: keyB, reason: lb.reason, candidates: lb.candidates || [] });
      return { ok: false, reason: 'PORT_NOT_FOUND', missing };
    }

    let nm = NaN;
    let method = 'greatcircle';
    let routeInfo = null;
    let detour = 1;

    if (routes && routes.match) {
      const m = await routes.match(keyA, keyB);
      if (m.ok && Number.isFinite(m.distanceNm) && m.distanceNm > 0) {
        nm = m.distanceNm;
        method = 'polyline';
        routeInfo = { id: m.id, name: m.name, points: m.points.length };
      }
    }
    if (!Number.isFinite(nm)) {
      const gc = geo.haversineNm({ lat: la.lat, lng: la.lng }, { lat: lb.lat, lng: lb.lng });
      if (!Number.isFinite(gc) || gc <= 0) return { ok: false, reason: 'NO_GEOMETRY' };
      detour = settings.detourFactor;
      nm = gc * detour;
    }

    const seaDaysExact = nm / (knots * 24);
    const seaDays = round1(seaDaysExact);
    const totalDays = Math.max(1, Math.ceil(seaDaysExact + portDays + bufferDays));
    const departMs = opts.departAt ? new Date(opts.departAt).getTime() : now();
    const etaMs = Number.isFinite(departMs) ? departMs + totalDays * 86400000 : NaN;

    const coordNote =
      [la.coordSource, lb.coordSource].some((s) => s && s !== 'seaport')
        ? `部分端点坐标非海港基准点（来源：${la.coordSource}/${lb.coordSource}），距离精度略降`
        : '';
    const basis = [
      method === 'polyline'
        ? `沿已发布航线「${routeInfo.name}」折线 ${Math.round(nm)} 海里`
        : `大圆距离 ${Math.round(nm / detour)} 海里 × 绕航系数 ${detour}`,
      `÷ 假定航速 ${knots} 节`,
      `+ 港口作业 ${portDays} 天 + 缓冲 ${bufferDays} 天`,
      coordNote,
      '本机估算，非船公司班期',
    ]
      .filter(Boolean)
      .join('；');

    const confidence = method === 'polyline' && !coordNote ? 'medium' : 'low';

    return {
      ok: true,
      nm: Math.round(nm),
      seaDays,
      portDays,
      bufferDays,
      totalDays,
      // 「一般走多少天」的显式答案，界面直接显示这句，不要只丢数字
      durationText: durationTextOf({ ok: true, totalDays, seaDays, portDays, bufferDays }),
      method,
      basis,
      confidence,
      assumedKnots: knots,
      etaDate: Number.isFinite(etaMs) ? isoDate(etaMs) : '',
      departDate: Number.isFinite(departMs) ? isoDate(departMs) : '',
      // 同一件事的「分钟→天/小时」口径，与陆运驾车保持一致
      totalMinutes: Math.round(totalDays * MIN_PER_DAY),
      durationHuman: minutesToHuman(totalDays * MIN_PER_DAY),
      from: { key: keyA, code: la.code, nameCn: la.nameCn, nameEn: la.nameEn, coordSource: la.coordSource },
      to: { key: keyB, code: lb.code, nameCn: lb.nameCn, nameEn: lb.nameEn, coordSource: lb.coordSource },
      route: routeInfo,
      source: 'map.huodaitianyan.com（仅坐标与航线折线，船期为估算）',
      estimate: true,
    };
  }

  return { estimate, defaults: () => Object.assign({}, settings) };
}

module.exports = { createEta, DEFAULTS, minutesToHuman, durationTextOf, DAYS_PER_MONTH };
