'use strict';

/*
 * 外部数据层：地理与字符串工具（纯函数，无 IO、无 electron 依赖）。
 *
 * 这一层存在的理由：港口名来自第三方（"LAGOS--APAPA"、"Port of Shanghai Waigaoqio"），
 * 而应用里用的是人写的港口值（"Lagos (Apapa)"、"Shanghai"）。
 * 匹配规则必须是可复现的纯函数，否则"为什么这个港口没红绿灯"没人答得上来。
 */

const NM_PER_KM = 1 / 1.852;
const R_EARTH_KM = 6371.0088;
const RAD = Math.PI / 180;

function toRad(deg) {
  return Number(deg) * RAD;
}

/** 两点大圆距离（海里）。坐标缺失返回 NaN，调用方必须自己判。 */
function haversineNm(a, b) {
  if (!a || !b) return NaN;
  const lat1 = Number(a.lat != null ? a.lat : a.latitude);
  const lng1 = Number(a.lng != null ? a.lng : a.longitude);
  const lat2 = Number(b.lat != null ? b.lat : b.latitude);
  const lng2 = Number(b.lng != null ? b.lng : b.longitude);
  if (![lat1, lng1, lat2, lng2].every((n) => Number.isFinite(n))) return NaN;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R_EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h))) * NM_PER_KM;
}

/** 折线总长（海里）。points 支持 [lng,lat] 或 {lat,lng}。 */
function polylineNm(points) {
  if (!Array.isArray(points) || points.length < 2) return NaN;
  let sum = 0;
  for (let i = 1; i < points.length; i += 1) {
    const a = ptToObj(points[i - 1]);
    const b = ptToObj(points[i]);
    const seg = haversineNm(a, b);
    if (!Number.isFinite(seg)) return NaN;
    sum += seg;
  }
  return sum;
}

function ptToObj(p) {
  if (!p) return null;
  if (Array.isArray(p)) return { lng: Number(p[0]), lat: Number(p[1]) };
  return { lat: Number(p.lat != null ? p.lat : p.latitude), lng: Number(p.lng != null ? p.lng : p.longitude) };
}

/** 点到线段的最短距离（海里）。用于判断事件是否压在航线走廊上。 */
function pointToSegmentNm(p, a, b) {
  const P = ptToObj(p);
  const A = ptToObj(a);
  const B = ptToObj(b);
  if (!P || !A || !B) return NaN;
  if (![P.lat, P.lng, A.lat, A.lng, B.lat, B.lng].every(Number.isFinite)) return NaN;
  // 平面近似：以 P 为原点、经度按纬度修正，几十海里尺度足够
  const kx = Math.cos(toRad(P.lat));
  const ax = (A.lng - P.lng) * kx;
  const ay = A.lat - P.lat;
  const bx = (B.lng - P.lng) * kx;
  const by = B.lat - P.lat;
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? -(ax * dx + ay * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  const km = Math.sqrt(cx * cx + cy * cy) * 111.32;
  return km * NM_PER_KM;
}

/** 点到折线的最短距离（海里）。 */
function pointToPolylineNm(p, points) {
  if (!Array.isArray(points) || points.length < 2) return NaN;
  let best = Infinity;
  for (let i = 1; i < points.length; i += 1) {
    const d = pointToSegmentNm(p, points[i - 1], points[i]);
    if (Number.isFinite(d) && d < best) best = d;
  }
  return Number.isFinite(best) ? best : NaN;
}

/** 归一化：小写、折叠空白、把各种连字符/斜杠/括号统一成空格。保留中日韩字符。 */
function normName(value) {
  return String(value == null ? '' : value)
    .toLowerCase()
    .replace(/[\u3000\s]+/g, ' ')
    .replace(/[（）()【】\[\]{}]/g, ' ')
    .replace(/[·•・.,;:!?'"“”‘’`~@#$%^&*+=|\\/<>_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 紧凑形式：去掉一切分隔符。"LAGOS--APAPA" 与 "Lagos (Apapa)" 都得到 "lagosapapa"。 */
function compactName(value) {
  return normName(value).replace(/\s+/g, '');
}

function tokens(value) {
  return normName(value).split(' ').filter(Boolean);
}

/**
 * 词元序列是否被包含（连续、按词边界）。
 * 用来替代"紧凑串子串包含"：后者会让 "not a real port" 里的 "ota" 命中日本太田港。
 */
function tokenPairOk(a, b, fuzzy) {
  if (a === b) return true;
  if (!fuzzy) return false;
  // 只容忍音译/拼写尾部差异：Aqaba↔AQABAH、Malmo↔MALMOE（长度 ≥5、差 ≤2）
  const [s, l] = a.length <= b.length ? [a, b] : [b, a];
  return s.length >= 5 && l.length - s.length <= 2 && l.startsWith(s);
}

function tokenSeqContains(shorter, longer, fuzzy) {
  const a = Array.isArray(shorter) ? shorter : normName(shorter).split(' ').filter(Boolean);
  const b = Array.isArray(longer) ? longer : normName(longer).split(' ').filter(Boolean);
  if (!a.length || a.length > b.length) return false;
  for (let i = 0; i + a.length <= b.length; i += 1) {
    let ok = true;
    for (let j = 0; j < a.length; j += 1) {
      if (!tokenPairOk(a[j], b[i + j], fuzzy)) {
        ok = false;
        break;
      }
    }
    if (ok) return true;
  }
  return false;
}

function hasCjk(value) {
  return /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(String(value || ''));
}

/** 取一个合理的"最新时间"，用于 updatedAt/stale 展示；失败返回空串。 */
function isoOrEmpty(value) {
  if (!value) return '';
  const s = String(value).replace(/\.\d+$/, '');
  const d = new Date(s.includes('T') ? s : s.replace(/\./g, '-'));
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString();
}

module.exports = {
  haversineNm,
  polylineNm,
  pointToSegmentNm,
  pointToPolylineNm,
  normName,
  compactName,
  tokens,
  tokenSeqContains,
  hasCjk,
  isoOrEmpty,
  ptToObj,
};
