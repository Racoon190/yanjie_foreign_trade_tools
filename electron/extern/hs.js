'use strict';

/*
 * 外部数据层：HS 编码按品名反查。
 *
 * 数据源：https://www.hsbianma.com/search?keywords=<品名>  → 服务端渲染的 HTML 表格
 *   实测（关键词「挖掘机」）：HTTP 200 / 44,145 B / 21 个 <tr>
 *   列：商品编码 | 商品名称 | 计量单位 | 出口退税率(%) | 监管条件 | 检验检疫 | 更多信息
 *   编码列可能带「[过期]」标记，过期码必须原样标出来 —— 报关用过期码是要退单的。
 *
 * 只做解析，不猜。同名商品常有多个码（整机 + 配件），全部返回，由用户选。
 * 付费归类通道 platform.hsciq.com 本期不接，留 TODO。
 */

const URL_SEARCH = 'https://www.hsbianma.com/search?keywords=';
const TTL_HS = 30 * 24 * 60 * 60 * 1000;
const MAX_ROWS = 20;

const ENTITIES = {
  '&nbsp;': ' ',
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
  '&mdash;': '—',
  '&ndash;': '–',
};

function decodeEntities(text) {
  return String(text || '')
    .replace(/&#(\d+);/g, (_m, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, code) => String.fromCharCode(parseInt(code, 16)))
    .replace(/&[a-z]+;|&#\d+;/gi, (m) => (ENTITIES[m.toLowerCase()] != null ? ENTITIES[m.toLowerCase()] : m));
}

function stripTags(html) {
  return decodeEntities(String(html || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function cellTexts(rowHtml) {
  const cells = rowHtml.match(/<t[dh][\s\S]*?<\/t[dh]>/gi) || [];
  return cells.map(stripTags);
}

function isHeaderRow(cells) {
  return cells.some((c) => /商品编码|商品名称/.test(c));
}

/** 解析搜索结果页 → 结构化码表。纯函数，便于离线断言。 */
function parseSearchHtml(html) {
  const rows = String(html || '').match(/<tr[\s\S]*?<\/tr>/gi) || [];
  const out = [];
  const seen = new Set();
  for (const row of rows) {
    const cells = cellTexts(row);
    if (!cells.length || isHeaderRow(cells)) continue;
    const rawCode = cells[0] || '';
    const m = rawCode.match(/(\d{6,10})/);
    if (!m) continue;
    const code = m[1];
    if (seen.has(code)) continue;
    seen.add(code);
    const expired = /过期/.test(rawCode) || /过期/.test(row);
    out.push({
      code,
      name: cells[1] || '',
      unit: cells[2] || '',
      rebate: cells[3] || '',
      control: cells[4] || '',
      inspection: cells[5] || '',
      expired,
    });
    if (out.length >= MAX_ROWS) break;
  }
  return out;
}

function createHs(options = {}) {
  const cache = options.cache;
  const http = options.http;
  const now = typeof options.now === 'function' ? options.now : () => Date.now();

  async function lookup(productName) {
    const name = String(productName == null ? '' : productName).trim();
    if (!name) return { ok: false, reason: 'EMPTY_NAME', data: [] };
    if (name.length > 60) return { ok: false, reason: 'NAME_TOO_LONG', data: [] };

    const url = URL_SEARCH + encodeURIComponent(name);
    const cached = cache ? cache.read(url, TTL_HS) : null;
    if (cached && cached.hit && cached.data) {
      return { ok: true, data: cached.data.items || [], query: name, cached: true, fetchedAt: cached.fetchedAt, source: 'hsbianma.com' };
    }

    const res = await http.getText(url, {
      timeoutMs: 10000,
      maxBytes: 3 * 1024 * 1024,
      accept: 'text/html,application/xhtml+xml',
      headers: { 'Accept-Language': 'zh-CN,zh;q=0.9' },
    });

    if (!res.ok) {
      if (cached && cached.data) {
        return { ok: true, data: cached.data.items || [], query: name, cached: true, stale: true, reason: res.reason, source: 'hsbianma.com' };
      }
      return { ok: false, reason: res.reason || 'NO_DATA', data: [], query: name };
    }

    const items = parseSearchHtml(res.text);
    // 空结果不缓存：可能是暂时性反爬页，缓存 30 天等于把自己锁死
    if (items.length && cache) cache.write(url, { items, query: name }, { kind: 'hs' });

    return {
      ok: true,
      data: items,
      query: name,
      empty: items.length === 0,
      cached: false,
      fetchedAt: now(),
      source: 'hsbianma.com',
      note: '来自第三方页面解析，报关前需与海关归类/报关行复核',
    };
  }

  return { lookup, parseSearchHtml, URL_SEARCH, TTL_HS };
}

module.exports = { createHs, parseSearchHtml, stripTags, decodeEntities, URL_SEARCH, TTL_HS };
