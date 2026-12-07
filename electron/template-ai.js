'use strict';

/*
 * 模板解析的 AI 兜底层：只做「字段语义映射」和「区域角色判定」两件事。
 *
 * 不做的事（刻意不做）：
 *   - 不生成版式。图片模板仍以原图为底、把字段盖上去，像素级还原比模型吐 HTML 稳。
 *   - 不上传整份文件。只发 OCR 文本块 + 归一化坐标 + 邻块 id，客户单据不出本机。
 *   - 不推断原文里没有的值。原产国、声明条款、HS 编码属于「只能抄、不能猜」，
 *     模型给出的这类值一律降级为待确认。
 *
 * 失败一律回落本地解析，调用方拿到 ai.ok=false 自己提示，这里不抛。
 */

const PARSER_VERSION = '1.3.0';

// 字段表只有一份：src/tpl-fields.js。这里不再自己列一遍。
// 旧写法 piNo / portDestination / paymentTerms 已归一为 docNo / destination / payment，
// 别名归一在表里，旧缓存的字段名仍能解析。
const tplFields = require('../src/tpl-fields');
const FIELD_KEYS = tplFields.aiKeys();

const ZONES = ['header', 'items', 'totals', 'signature', 'other'];

// 只许摘录、不许推断的字段：置信度再高也不自动填，必须人工确认
// hsCode 不在可返回字段里（它是明细行级字段，纸面在 pi.js:1333），
// 所以不再需要把它降级。（不删它，就是「看着抽到、永远填不上」）
const EXTRACT_ONLY = new Set(['total']);

// 置信度分档：>=0.8 自动填；0.6~0.8 标黄待核；<0.6 只给候选块
const AUTO_FILL = 0.8;
const NEEDS_REVIEW = 0.6;

const SYSTEM_PROMPT = [
  '你在一家中国外贸公司的单据系统里做「字段定位」，不是做翻译，也不是做设计。',
  '输入是从一张客户 PI/报价单图片里切出来的文本块，每块带 id、文字和归一化坐标（0~100 的百分比）。',
  '你要做的只有两件事：',
  '1) 判断每块属于哪个区域：header（抬头/买卖双方/单号/日期）、items（商品明细行）、totals（合计/大写）、signature（签字盖章）、other。',
  '2) 把已知字段指向它所在的块：' + FIELD_KEYS.join('、') + '。',
  '硬性规则：',
  '- 只做定位和摘录。原文里没有的内容不许编造，宁可不给。',
  '- hsCode、total 只能原样摘录数字/编码，不许换算、不许补全。',
  '- 金额与日期保持原文写法，不改格式、不换币种。',
  '- 每给一个字段，必须给出依据块 id 和 0~1 的置信度。没把握就给低分，不要凑数。',
  '输出严格 JSON，不要 markdown 代码块，不要解释：',
  '{"zones":[{"id":"b3","zone":"items"}],"fields":{"piNo":{"blockId":"b5","value":"PI-2026-001","confidence":0.92}}}',
  '拿不准的块可以不返回；fields 里没有的键就不要出现。',
].join('\n');

/**
 * 按 y 坐标把块聚成「行」。
 * OCR 常把一个字段切成孤立块（标签一行、值一行、甚至「PI NO:」和号码分家），
 * 只给散块，模型看不出邻接关系，只能给出很低的分。聚行后它能看到「这一行是什么」。
 * 块 id 保持原样，模型仍能指回具体块，只是多了行级上下文。
 */
function buildLines(list, tolerance = 1.6) {
  const rows = [];
  const sorted = list.slice().sort((a, b) => (a.y - b.y) || (a.x - b.x));
  for (const block of sorted) {
    const last = rows[rows.length - 1];
    const sameLine = last && Math.abs(block.y - last.y) <= Math.max(tolerance, Math.min(block.h || 1, last.h || 1) / 2);
    if (sameLine) {
      last.ids.push(block.id);
      last.parts.push(block.text);
    } else {
      rows.push({ y: block.y, h: block.h, ids: [block.id], parts: [block.text] });
    }
  }
  return rows.map((row) => ({ ids: row.ids, text: row.parts.join(' ').slice(0, 160) }));
}

/** 只把文本块与坐标发出去，按体积截断，避免大图把 token 打满 */
function buildPrompt(blocks, limit = 120) {
  const list = (Array.isArray(blocks) ? blocks : [])
    .filter((block) => block && block.label && String(block.label).trim())
    .slice(0, limit)
    .map((block) => ({
      id: block.id,
      text: String(block.label).slice(0, 120),
      x: block.x,
      y: block.y,
      w: block.w,
      h: block.h,
    }));
  const lines = buildLines(list);
  // 文本只在「行」里发一次；块只留 id+坐标做定位。
  // 早先两处都带全文，等于把同一批文字发了两遍，token 翻倍、调用被顶到 20s 超时。
  const coords = list.map((block) => ({ id: block.id, x: block.x, y: block.y, w: block.w, h: block.h }));
  const body = [
    `块数量：${list.length}，聚成 ${lines.length} 行（按阅读顺序）`,
    '文本行（同一行内多个块用空格连接，ids 可回指块）：',
    JSON.stringify(lines),
    '块坐标（只用于定位，不含文字）：',
    JSON.stringify(coords),
    '',
    '请按约定输出 zones 与 fields 的 JSON。',
  ].join('\n');
  return [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: body },
  ];
}

function extractJson(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fence ? fence[1] : raw;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(body.slice(start, end + 1));
  } catch {
    return null;
  }
}

/**
 * 把模型输出收敛成可信结构：
 * - 未知字段、不存在的 blockId、越界置信度一律丢弃（模型偶尔会编 block 号）
 * - EXTRACT_ONLY 字段强制降级，最多进入「待确认」
 */
function normalizeReply(text, blocks) {
  const parsed = extractJson(text);
  if (!parsed || typeof parsed !== 'object') return { ok: false, reason: '返回不是 JSON', fields: {}, zones: [] };

  const known = new Set((Array.isArray(blocks) ? blocks : []).map((block) => block && block.id).filter(Boolean));
  const fields = {};
  const dropped = [];

  const rawFields = parsed.fields && typeof parsed.fields === 'object' ? parsed.fields : {};
  for (const key of Object.keys(rawFields)) {
    const canon = tplFields.canonical(key);
    if (!canon || !FIELD_KEYS.includes(canon)) {
      dropped.push(key);
      continue;
    }
    const row = rawFields[key];
    const fieldKey = canon;
    if (!row || typeof row !== 'object') {
      dropped.push(key);
      continue;
    }
    const blockId = String(row.blockId || '').trim();
    if (blockId && !known.has(blockId)) {
      dropped.push(`${key}:block`);
      continue;
    }
    let confidence = Number(row.confidence);
    if (!Number.isFinite(confidence)) confidence = 0;
    confidence = Math.min(1, Math.max(0, confidence));
    const value = String(row.value == null ? '' : row.value).trim().slice(0, 200);
    if (!value) {
      dropped.push(`${key}:empty`);
      continue;
    }
    // 只能摘录的字段：概率再高也不自动填
    const extractOnly = EXTRACT_ONLY.has(fieldKey);
    if (extractOnly) confidence = Math.min(confidence, NEEDS_REVIEW);
    fields[fieldKey] = { value, blockId, confidence, extractOnly };
  }

  const zones = [];
  const rawZones = Array.isArray(parsed.zones) ? parsed.zones : [];
  for (const row of rawZones) {
    const id = String((row && row.id) || '').trim();
    const zone = String((row && row.zone) || '').trim();
    if (!id || !known.has(id) || !ZONES.includes(zone)) continue;
    zones.push({ id, zone });
  }

  return { ok: true, fields, zones, dropped };
}

/** 分档：自动填 / 待核 / 只给候选 */
function triage(normalized) {
  const auto = {};
  const review = {};
  const pending = {};
  const fields = (normalized && normalized.fields) || {};
  for (const key of Object.keys(fields)) {
    const row = fields[key];
    if (row.extractOnly) {
      review[key] = row;
      continue;
    }
    if (row.confidence >= AUTO_FILL) auto[key] = row;
    else if (row.confidence >= NEEDS_REVIEW) review[key] = row;
    else pending[key] = row;
  }
  return { auto, review, pending };
}

/** 本地正则已认出且与 AI 一致的字段，置信度提到 0.95（两路互证） */
function mergeWithLocal(normalized, blocks) {
  const byId = new Map((Array.isArray(blocks) ? blocks : []).map((block) => [block && block.id, block]));
  const fields = {};
  const source = (normalized && normalized.fields) || {};
  for (const key of Object.keys(source)) {
    const row = source[key];
    const block = byId.get(row.blockId);
    const localField = block && block.field;
    const agree = localField && localField === key;
    fields[key] = agree ? { ...row, confidence: Math.max(row.confidence, 0.95), agreedByLocal: true } : row;
  }
  return { ...normalized, fields };
}

/* ---------------- 缓存：按 文件 SHA256 + parserVersion 落在 userData/template-cache ---------------- */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

function fileSha256(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function cacheFile(dir, key) {
  return path.join(dir, `${key}.json`);
}

function readCache(dir, key) {
  try {
    const raw = fs.readFileSync(cacheFile(dir, key), 'utf8');
    const data = JSON.parse(raw);
    if (!data || data.parserVersion !== PARSER_VERSION) return null;
    return data;
  } catch {
    return null;
  }
}

function writeCache(dir, key, payload) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      cacheFile(dir, key),
      JSON.stringify({ ...payload, parserVersion: PARSER_VERSION, savedAt: new Date().toISOString() }, null, 2),
      'utf8'
    );
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  PARSER_VERSION,
  FIELD_KEYS,
  ZONES,
  EXTRACT_ONLY,
  AUTO_FILL,
  NEEDS_REVIEW,
  buildLines,
  buildPrompt,
  extractJson,
  normalizeReply,
  triage,
  mergeWithLocal,
  fileSha256,
  readCache,
  writeCache,
};
