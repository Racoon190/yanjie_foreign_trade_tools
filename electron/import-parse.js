/* 导入来件解析通道（#147）
 *
 * 干什么：把客户/自己手上的**已有单据**（PDF / Word .docx / Excel .xlsx / CSV）
 * 读成一份「候选字段 JSON」，交给 #148 的确认面板逐项核对。
 *
 * 口径来源：audit/caliber-rev-import/CALIBER.md（§3 字段清单、§3.4 识别不到、§4 映射）。
 * 三条纪律写在这里，改代码前先读：
 *   1) 字段名只许用 src/tpl-fields.js 的规范键（canonical() 归一别名），不另造同义字段；
 *   2) 单号 / 合计 / 定金 / 尾款 / 卖方 一律**不采纳**（A4、A13–A15），只进 ignored；
 *      别名归一 ≠ 采纳——来件里几乎一定带单号，靠「没有」兜底必漏，所以判据写在落表侧；
 *   3) 不写草稿、不判必填、不弹窗、不导出（§3.3）。必填由 #148 按既有导出闸判定。
 *
 * 出参（契约，见模块底部 module.exports）：
 *   {
 *     ok: boolean,
 *     kind: 'pdf' | 'docx' | 'xlsx' | 'csv',      // 实际解析走的通道
 *     fields: { [canonicalKey]: string | Item[] }, // 只含认得出的规范键
 *     confidence: { [canonicalKey]: 'high'|'medium'|'low' },
 *     sources: { [canonicalKey]: {kind, page?, line?, cell?, sheet?, snippet} }, // 逐项来源
 *     warnings: [{code, key?, value?, message}],
 *     ignored: [{key, value, reason, message}],
 *     source: {format, pages, chars, file, sheet?, fidelity},
 *     docType, reason?, message?, code?
 *   }
 *
 * 失败一律返回 ok:false（绝不抛到主进程顶层）。空结果按 §3.4 判失败，不返回空对象冒充成功。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

// 字段表只有一份。这里不抄第二份。
const tplFields = require('../src/tpl-fields');

/* 文件上限：再大就不是「一张待改的单据」了，读进内存也没意义 */
const MAX_BYTES = 40 * 1024 * 1024;

/* A4 / A13–A15：永不采纳。来件里带这些值是常态，所以判据放在这里，不指望来件没有 */
const NEVER_ADOPT = new Map([
  ['docNo', '单号由 docno.build() 生成；来件号只供核对（可存 revisionSourceNo），不落表'],
  ['total', '合计只按当前口径重算，不复用来件值；差额由面板提示'],
  ['deposit', '定金由定金比例与模式派生，外来值会绕开 100%/0% 行抑制与可退/不可退联动'],
  ['balance', '尾款同定金，一律按口径派生'],
  ['seller', '卖方抬头取本机档案；来件卖方只做「与档案不一致」提示，绝不改值'],
]);

/* §3.2-C 已补齐（#152）：tpl-fields VERSION '1'→'2'，买方四项有了 doc 级槽位，
 * 不再是「认到了但落不下去」。原来这里是一张 NO_SLOT_BUYER 名单 + warnings(NO_SLOT) 分支。
 *
 * CALIBER C2 记明的分叉必须留着：**联系人这一项在两张单的渲染层是两个不同的键名**
 *   - 报价单：quoteState.contact（src/quote.js:529）
 *   - PI：    buyerContact（src/pi.js:600）
 * 所以在 tpl-fields 里它归一成 buyerContact（别名 contact），而真正写进 fields 的键名
 * 按目标单据类型分叉。若在这里统一成一个名字，面板里改到了、纸面永远取不到。
 */
function outKeyFor(key, docType) {
  if (key === 'buyerContact' && docType === 'quote') return 'contact';
  return key;
}

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif', '.tif', '.tiff']);

const CURRENCY_RE = /^[A-Z]{3}$/;

/* ---------------- 小工具 ---------------- */

function text(value) {
  return value == null ? '' : String(value);
}

function squash(value) {
  return text(value).replace(/\s+/g, ' ').trim();
}

function canonical(key) {
  return tplFields.canonical(key);
}

function isNeverAdopt(key) {
  return NEVER_ADOPT.has(key);
}

function fail(code, reason, message, extra) {
  return Object.assign(
    { ok: false, code, reason, message, fields: {}, confidence: {}, sources: {}, warnings: [], ignored: [] },
    extra || {}
  );
}

/** 数字清洗：$1,234.56 → 1234.56。清洗后不是有限数就返回 null（不猜 1.O → 1.0） */
function toNumber(raw) {
  const raw0 = text(raw).trim();
  if (!raw0) return null;
  /* #168 实测（真实 PI_G20261125_sample.xlsx）：来件单价/金额列写作「7860$」，符号在后。
   * 旧尾类 [\s\w%]{0,3} 不含货币符号，于是「7860$」被判不可算，明细行单价与金额双双留空——
   * 那就还是「0 行可用」。尾类补上货币符号；后面的清洗本来就会把它们剥掉，不影响数值。 */
  /* 「7,860/unit」这种「数字/单位」写法：只有斜杠后确实是单位表里的词才剥，
   * 其余（如「1/2」）原样进判据，免得把分数读成整数。 */
  const slash = /\/\s*([^\d\s/]{1,12})\s*$/.exec(raw0);
  const raw1 = slash && unitWhitelisted(slash[1]) ? raw0.slice(0, slash.index).trim() : raw0;
  if (!/^[\s$€£¥₹A-Z]{0,6}[-+]?[\d\s.,]*\d[\s\w%$€£¥₹]{0,3}$/.test(raw1)) return null;
  const cleaned = raw1
    .replace(/^[\s$€£¥₹]+/, '')
    .replace(/^[A-Z]{2,4}(?=[\d.,])/, '') // "USD 1,234.00"
    .replace(/[,\s]/g, '')
    .replace(/[^\d.+-]/g, '');
  if (!/^[-+]?\d*\.?\d+$/.test(cleaned)) return null;
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : null;
}

/* ---------------- PDF ----------------
 *
 * 为什么不能照抄 main.js 的 readPdfText()：
 * 那个函数只认 `(...) Tj` 这种**字面文本**，而 Chromium 的 printToPDF（也就是言界自己导出的 PDF）
 * 把每个字都写成 `<0036> Tj` 的**字形编号**，且真实页面内容还在 Form XObject 里。
 * 实测 Documents\言界单据 里那份 1.12.27 导出的报价单：16 个流、`(...)Tj` 0 处、`<..>Tj` 865 处。
 * 不做 ToUnicode CMap 反查，抽出来全是乱码——「导入自己上一版单据」这个主场景直接废掉。
 *
 * 所以这里自带一层最小 PDF 解析：对象表 → 字体 ToUnicode → 内容流（含 XObject 递归）→ 文本行。
 * 不做的事（都如实降级，不猜）：加密 PDF 直接拒；对象流（ObjStm）不展开；不渲染、不 OCR。
 */

/** 扫出所有 `N G obj ... endobj`。先找 endstream 再找 endobj，避免二进制流里的 "endobj" 把对象切断。 */
function pdfObjects(raw) {
  const objs = new Map();
  const re = /(\d+)\s+(\d+)\s+obj\b/g;
  let m;
  while ((m = re.exec(raw)) !== null) {
    const num = Number(m[1]);
    const bodyStart = re.lastIndex;
    let bodyEnd;
    let stream = null;
    let streamEnd = -1;
    const si = raw.indexOf('stream', bodyStart);
    const endobjProbe = raw.indexOf('endobj', bodyStart);
    if (si >= 0 && (endobjProbe < 0 || si < endobjProbe)) {
      let p = si + 6;
      while (raw[p] === '\r' || raw[p] === '\n') p += 1;
      const ei = raw.indexOf('endstream', p);
      if (ei >= 0) {
        stream = Buffer.from(raw.slice(p, ei), 'latin1');
        streamEnd = ei + 9;
      }
      bodyEnd = streamEnd > 0 ? streamEnd : endobjProbe < 0 ? raw.length : endobjProbe;
    } else {
      bodyEnd = endobjProbe < 0 ? raw.length : endobjProbe;
    }
    const body = raw.slice(bodyStart, Math.max(bodyStart, bodyEnd));
    const siInBody = body.indexOf('stream');
    const dict = siInBody >= 0 ? body.slice(0, siInBody) : body;
    objs.set(num, { num, dict, stream });
    re.lastIndex = Math.max(re.lastIndex, bodyEnd);
  }
  return objs;
}

/** 解压一个流对象。只支持 FlateDecode（PDF 里 99% 是它），失败返回 null。 */
function pdfStreamText(obj) {
  if (!obj || !obj.stream) return null;
  const filter = (obj.dict.match(/\/Filter\s*(\[[^\]]*\]|\/[A-Za-z0-9]+)/) || [])[1] || '';
  if (!filter || /FlateDecode/.test(filter)) {
    try {
      return zlib.inflateSync(obj.stream).toString('latin1');
    } catch {
      try {
        return zlib.inflateRawSync(obj.stream).toString('latin1');
      } catch {
        return filter ? null : obj.stream.toString('latin1');
      }
    }
  }
  return null;
}

function utf16beFromHex(hex) {
  const clean = hex.length % 2 ? hex + '0' : hex;
  const bytes = Buffer.from(clean, 'hex');
  if (bytes.length % 2) return bytes.toString('latin1');
  const swapped = Buffer.alloc(bytes.length);
  for (let i = 0; i < bytes.length; i += 2) {
    swapped[i] = bytes[i + 1];
    swapped[i + 1] = bytes[i];
  }
  return swapped.toString('utf16le');
}

/**
 * 解 ToUnicode CMap：codespacerange 定码宽，bfchar/bfrange 建码 → 字符串。
 * 重叠时后写的覆盖先写的（PDF 规范里 bfchar 优先于 bfrange，这里按出现顺序覆盖即可，
 * 因为生成器一般不会在同一份 CMap 里自相矛盾）。
 */
function parseToUnicodeCMap(src) {
  const cmap = new Map();
  let width = 1;
  const s = text(src);
  const csr = /begincodespacerange([\s\S]*?)endcodespacerange/.exec(s);
  if (csr) {
    const hex = /<([0-9A-Fa-f]+)>/.exec(csr[1]);
    if (hex) width = Math.max(1, Math.min(4, Math.ceil(hex[1].length / 2)));
  }
  const decodeDst = (hex) => utf16beFromHex(hex);

  const bfcharBlock = /beginbfchar([\s\S]*?)endbfchar/g;
  let block;
  while ((block = bfcharBlock.exec(s)) !== null) {
    const pair = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g;
    let p;
    while ((p = pair.exec(block[1])) !== null) {
      const code = parseInt(p[1], 16);
      if (Number.isFinite(code)) cmap.set(code, decodeDst(p[2]));
    }
  }

  const bfrangeBlock = /beginbfrange([\s\S]*?)endbfrange/g;
  while ((block = bfrangeBlock.exec(s)) !== null) {
    const rows = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(<[0-9A-Fa-f]+>|\[[^\]]*\])/g;
    let r;
    while ((r = rows.exec(block[1])) !== null) {
      const lo = parseInt(r[1], 16);
      const hi = parseInt(r[2], 16);
      if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi < lo) continue;
      if (r[3].startsWith('[')) {
        const items = r[3].match(/<([0-9A-Fa-f]+)>/g) || [];
        items.forEach((item, index) => {
          const code = lo + index;
          if (code <= hi) cmap.set(code, decodeDst(item.slice(1, -1)));
        });
        continue;
      }
      const startHex = r[3].slice(1, -1);
      const startCode = parseInt(startHex, 16);
      const span = Math.min(hi - lo, 65535);
      for (let i = 0; i <= span; i += 1) {
        const next = startCode + i;
        if (!Number.isFinite(next)) break;
        cmap.set(lo + i, decodeDst(next.toString(16).padStart(startHex.length, '0')));
      }
    }
  }
  return { map: cmap, width };
}

/** 从 `<<` 起按嵌套深度切出完整字典。资源字典常嵌套（/Resources << ... /XObject << ... >> >>），
 *  用 indexOf('>>') 会在内层 `>>` 处切断，entries 少了收尾的 '>' 就一条都匹配不到——实测踩过。 */
function slicePdfDict(raw, openIdx) {
  if (raw.slice(openIdx, openIdx + 2) !== '<<') return '';
  let depth = 0;
  let i = openIdx;
  while (i < raw.length - 1) {
    if (raw[i] === '<' && raw[i + 1] === '<') {
      depth += 1;
      i += 2;
      continue;
    }
    if (raw[i] === '>' && raw[i + 1] === '>') {
      depth -= 1;
      i += 2;
      if (depth <= 0) return raw.slice(openIdx, i);
      continue;
    }
    i += 1;
  }
  return raw.slice(openIdx);
}

/** 资源字典里不该被当成「资源名」的结构键。 */
const RESOURCE_STRUCT_KEYS = new Set([
  'Font',
  'XObject',
  'Resources',
  'ExtGState',
  'ProcSet',
  'Pattern',
  'ColorSpace',
  'Shading',
  'Properties',
  'ToUnicode',
  'Length',
  'Filter',
  'Subtype',
  'Type',
]);

/** 全局收集 `/Font << /F1 5 0 R ... >>` 与 `/XObject << /X17 17 0 R >>` 的「资源名 → 对象号」。
 *  条目正则**不能**要求 `R` 紧跟 `>`：真实字体字典是多条目、`R` 后面是换行或空格的
 *  （实测 `<\</F4 4 0 R\n/F5 5 0 R\n/F6 6 0 R\n/F7 7 0 R>>`），旧写法只认单条目字典，
 *  结果 `/Font` 表一条都没收集到，全部 `Tf` 查不到字体。 */
function pdfResourceMap(raw, kind) {
  const out = new Map();
  const re = new RegExp(`/${kind}\\s*(\\d+\\s+\\d+\\s+R|<<)`, 'g');
  let m;
  while ((m = re.exec(raw)) !== null) {
    let body = '';
    if (m[1] === '<<') {
      body = slicePdfDict(raw, re.lastIndex - 2);
    } else {
      const num = Number(m[1].trim().split(/\s+/)[0]);
      const hit = new RegExp(`(?:^|[^0-9])${num}\\s+0\\s+obj([\\s\\S]{0,4000})`).exec(raw);
      body = hit ? hit[1] : '';
    }
    const entries = /\/([A-Za-z0-9#+._-]+)\s+(\d+)\s+\d+\s+R/g;
    let e;
    while ((e = entries.exec(body)) !== null) {
      if (RESOURCE_STRUCT_KEYS.has(e[1])) continue;
      if (!out.has(e[1])) out.set(e[1], Number(e[2]));
    }
  }
  return out;
}

/**
 * 解析 `/W [ cid [w…] first last w … ]`（Type0 复合字体字宽表，单位 1/1000 em）。
 * 有了它才能算出「一个字形本该占多宽」，从而把「词内正常进距」与「词间空格」分开。
 * 纯靠 x 间距阈值做不到：实测 `@` 字宽 1.015em、`W` 0.921em，比很多词间距还大。
 */
function parseWArray(txt) {
  const out = new Map();
  const toks = txt.match(/\[|\]|-?\d+(?:\.\d+)?/g) || [];
  let i = 0;
  while (i < toks.length) {
    const t = toks[i];
    if (t === '[' || t === ']') {
      i += 1;
      continue;
    }
    const first = Number(t);
    i += 1;
    if (toks[i] === '[') {
      i += 1;
      let cid = first;
      while (i < toks.length && toks[i] !== ']') {
        out.set(cid, Number(toks[i]) / 1000);
        cid += 1;
        i += 1;
      }
      i += 1;
    } else {
      const last = Number(toks[i]);
      const w = Number(toks[i + 1]);
      i += 2;
      if (!Number.isFinite(last) || !Number.isFinite(w)) continue;
      for (let cid = first; cid <= last && cid - first < 65536; cid += 1) out.set(cid, w / 1000);
    }
  }
  return out;
}

/** 取字体的字宽表：Type0 走 DescendantFonts 的 /W + /DW，简单字体走 /Widths + /FirstChar。 */
function fontWidths(obj, objs) {
  if (!obj) return { wmap: new Map(), dw: 0.5, firstChar: 0 };
  if (/\/Subtype\s*\/Type0/.test(obj.dict)) {
    const child = (/\/DescendantFonts\s*\[\s*(\d+)\s+\d+\s+R/.exec(obj.dict) || [])[1];
    const childObj = child ? objs.get(Number(child)) : null;
    const dwNum = childObj ? Number((/\/DW\s+(\d+)/.exec(childObj.dict) || [])[1]) : NaN;
    const dw = Number.isFinite(dwNum) ? dwNum / 1000 : 1;
    let wmap = new Map();
    if (childObj) {
      const wStart = childObj.dict.indexOf('/W');
      if (wStart >= 0) {
        const open = childObj.dict.indexOf('[', wStart);
        if (open >= 0) {
          let depth = 0;
          let end = open;
          for (let i = open; i < childObj.dict.length; i += 1) {
            if (childObj.dict[i] === '[') depth += 1;
            else if (childObj.dict[i] === ']') {
              depth -= 1;
              if (!depth) {
                end = i;
                break;
              }
            }
          }
          wmap = parseWArray(childObj.dict.slice(open, end + 1));
        }
      }
    }
    return { wmap, dw, firstChar: 0 };
  }
  const firstChar = Number((/\/FirstChar\s+(\d+)/.exec(obj.dict) || [])[1]);
  const wStart = obj.dict.indexOf('/Widths');
  let wmap = new Map();
  if (wStart >= 0) {
    const open = obj.dict.indexOf('[', wStart);
    const close = open >= 0 ? obj.dict.indexOf(']', open) : -1;
    if (open >= 0 && close > open) {
      const nums = obj.dict.slice(open + 1, close).match(/-?\d+(?:\.\d+)?/g) || [];
      nums.forEach((n, idx) => wmap.set(idx, Number(n) / 1000));
    }
  }
  return { wmap, dw: 0.5, firstChar: Number.isFinite(firstChar) ? firstChar : 0 };
}

/** 字体资源名 → { map, width, cmap }。
 *  - 有 ToUnicode：按 CMap 解码，`map` 非空。
 *  - 无 ToUnicode 的 Type0（Identity-H）：字形码是 GID，**没有映射就解不出可读文字**，
 *    这里保持 `map:null, width:2`，由 `pdfDecodeBytes` 如实记为 unmapped，绝不伪造文字。
 *  - 无 ToUnicode 的简单字体：单字节，Latin-1/PDFDocEncoding 在 ASCII 段一致，可近似。 */
function pdfFonts(raw, objs) {
  const fonts = new Map();
  const refs = pdfResourceMap(raw, 'Font');
  for (const [name, num] of refs) {
    const obj = objs.get(num);
    if (!obj) continue;
    const isType0 = /\/Subtype\s*\/Type0/.test(obj.dict);
    const widths = fontWidths(obj, objs);
    const tu = (/\/ToUnicode\s+(\d+)\s+\d+\s+R/.exec(obj.dict) || [])[1];
    if (tu) {
      const cmapObj = objs.get(Number(tu));
      const src = pdfStreamText(cmapObj);
      if (src) {
        const parsed = parseToUnicodeCMap(src);
        if (parsed.map.size) {
          fonts.set(name, Object.assign(parsed, widths, { cmap: true }));
          continue;
        }
      }
    }
    fonts.set(name, Object.assign({ map: null, width: isType0 ? 2 : 1, cmap: false }, widths));
  }
  return fonts;
}

/** 内容流分词。够用即可：字符串 / 十六进制串 / 名字 / 数字 / 操作符 / 数组 */
function* pdfTokens(src) {
  const s = src;
  const n = s.length;
  let i = 0;
  const delim = /[\s/<>[\](){}%]/;
  while (i < n) {
    const ch = s[i];
    if (ch === '%') {
      while (i < n && s[i] !== '\n' && s[i] !== '\r') i += 1;
      continue;
    }
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\f' || ch === '\0') {
      i += 1;
      continue;
    }
    if (ch === '(') {
      let depth = 1;
      let j = i + 1;
      let out = '';
      while (j < n) {
        const c = s[j];
        if (c === '\\') {
          out += c + (s[j + 1] === undefined ? '' : s[j + 1]);
          j += 2;
          continue;
        }
        if (c === '(') depth += 1;
        else if (c === ')') {
          depth -= 1;
          if (!depth) break;
        }
        out += c;
        j += 1;
      }
      yield { t: 'str', v: out };
      i = j + 1;
      continue;
    }
    if (ch === '<' && s[i + 1] === '<') {
      yield { t: 'dictOpen' };
      i += 2;
      continue;
    }
    if (ch === '>' && s[i + 1] === '>') {
      yield { t: 'dictClose' };
      i += 2;
      continue;
    }
    if (ch === '<') {
      const j = s.indexOf('>', i);
      const hex = s.slice(i + 1, j < 0 ? n : j).replace(/[^0-9A-Fa-f]/g, '');
      yield { t: 'hex', v: hex };
      i = j < 0 ? n : j + 1;
      continue;
    }
    if (ch === '[') {
      yield { t: 'arrOpen' };
      i += 1;
      continue;
    }
    if (ch === ']') {
      yield { t: 'arrClose' };
      i += 1;
      continue;
    }
    if (ch === '/') {
      let j = i + 1;
      while (j < n && !delim.test(s[j])) j += 1;
      yield { t: 'name', v: s.slice(i + 1, j) };
      i = j;
      continue;
    }
    let j = i;
    while (j < n && !delim.test(s[j])) j += 1;
    const word = s.slice(i, j);
    i = j;
    if (!word) {
      i += 1;
      continue;
    }
    if (/^[-+]?(?:\d+\.\d*|\.\d+|\d+)$/.test(word)) {
      yield { t: 'num', v: Number(word) };
      continue;
    }
    yield { t: 'op', v: word };
  }
}

/**
 * 解码一段字形编码。三种情况严格区分，**不许有任何一条悄悄"成功"**：
 *  1. 字体资源没解析出来（`font` 为 undefined）→ 纯失败：不说谎地吐 `\u00006`，
 *     直接全部计入 `unmapped` 并标 `missing`，让上层能判 `ok:false`。
 *  2. 字体是 Type0 但没有 ToUnicode → 字形码是 GID，无法还原文字 → 全部 `unmapped`。
 *  3. 没有 CMap 的单字节简单字体 → Latin-1 近似（ASCII 段忠实），不计 unmapped。
 * 旧实现把情况 1 落进了情况 3，于是"每行是码位垃圾但 unmapped=0"，属于假绿。
 */
function pdfDecodeBytes(bytes, font) {
  if (!font) {
    return { out: '', unmapped: bytes.length, missing: true, adv: 0 };
  }
  const width = font.width === 2 ? 2 : 1;
  const dw = Number.isFinite(font.dw) ? font.dw : 0.5;
  const wmap = font.wmap || null;
  const firstChar = font.firstChar || 0;
  let out = '';
  let unmapped = 0;
  let adv = 0;
  if (width === 2) {
    for (let i = 0; i + 1 < bytes.length; i += 2) {
      const code = (bytes[i] << 8) | bytes[i + 1];
      if (font.map && font.map.has(code)) out += font.map.get(code);
      else unmapped += 1;
      adv += (wmap && wmap.has(code) ? wmap.get(code) : dw);
    }
    return { out, unmapped, missing: false, adv };
  }
  for (let i = 0; i < bytes.length; i += 1) {
    const code = bytes[i];
    if (font.map && font.map.has(code)) {
      out += font.map.get(code);
    } else if (font.map) {
      // 单字节 CMap 没覆盖到：ASCII 段可判读，其余如实计为未映射
      if (code >= 0x20 && code <= 0x7e) out += String.fromCharCode(code);
      else unmapped += 1;
    } else {
      out += String.fromCharCode(code);
    }
    const slot = code - firstChar;
    adv += wmap && wmap.has(slot) ? wmap.get(slot) : dw;
  }
  return { out, unmapped, missing: false, adv };
}

function pdfUnescapeLiteral(raw) {
  return text(raw).replace(/\\([nrtbf()\\]|[0-7]{1,3})/g, (all, g) => {
    if (g === 'n') return '\n';
    if (g === 'r') return '\r';
    if (g === 't') return '\t';
    if (g === 'b') return '\b';
    if (g === 'f') return '\f';
    if (/^[0-7]+$/.test(g)) return String.fromCharCode(parseInt(g, 8));
    return g;
  });
}

/**
 * 走一段内容流，产出「行」。
 * 行结构 { y, runs: [{x, text, size}] }：保留 x，是因为明细表的列要靠位置分格，
 * 只拼成一行字符串的话「数量/单价/金额」会糊在一起，无法逐列核对。
 */
function walkPdfContent(src, fonts, state) {
  const lines = state.lines;
  let cur = null;
  let fontName = '';
  let fontSize = 9;
  let penX = 0;
  let penY = 0;
  let lastY = null;
  let pendingName = '';
  const operands = [];
  const arrStack = [];

  const startLine = (y) => {
    cur = { y, runs: [] };
    lines.push(cur);
    lastY = y;
  };
  const ensureLine = () => {
    if (!cur) startLine(penY);
    return cur;
  };
  const emit = (str, size, advEm) => {
    if (!str) return;
    const line = ensureLine();
    const last = line.runs[line.runs.length - 1];
    if (last && Math.abs(last.x - penX) < 0.01) {
      last.text += str;
      last.adv += Number(advEm) || 0;
      return;
    }
    line.runs.push({ x: penX, text: str, size: size || fontSize, adv: Number(advEm) || 0 });
  };

  for (const tok of pdfTokens(src)) {
    if (tok.t === 'arrOpen') {
      arrStack.push([]);
      continue;
    }
    if (tok.t === 'arrClose') {
      const arr = arrStack.pop() || [];
      if (arrStack.length) arrStack[arrStack.length - 1].push(arr);
      else operands.push(arr);
      continue;
    }
    if (tok.t === 'dictOpen' || tok.t === 'dictClose') continue;
    if (tok.t === 'name') {
      pendingName = tok.v;
      if (!arrStack.length) operands.push({ name: tok.v });
      else arrStack[arrStack.length - 1].push({ name: tok.v });
      continue;
    }
    if (tok.t === 'num' || tok.t === 'str' || tok.t === 'hex') {
      if (arrStack.length) arrStack[arrStack.length - 1].push(tok);
      else operands.push(tok);
      continue;
    }
    /* op */
    const op = tok.v;
    if (op === 'Tf') {
      const nameOp = operands.find((o) => o && o.name);
      const sizeNum = operands.find((o) => o && o.t === 'num');
      if (nameOp) fontName = nameOp.name;
      if (sizeNum) fontSize = sizeNum.v || fontSize;
    } else if (op === 'Tm') {
      const nums = operands.filter((o) => o && o.t === 'num').map((o) => o.v);
      if (nums.length >= 6) {
        penX = nums[4];
        const y = nums[5];
        if (lastY === null || Math.abs(y - lastY) > 0.6) startLine(y);
        else penY = y;
        penY = y;
        cur = lines[lines.length - 1];
      }
    } else if (op === 'Td' || op === 'TD') {
      const nums = operands.filter((o) => o && o.t === 'num').map((o) => o.v);
      if (nums.length >= 2) {
        penX += nums[0];
        if (Math.abs(nums[1]) > 0.6) {
          penY += nums[1];
          startLine(penY);
        }
      }
    } else if (op === 'T*') {
      penY += 10;
      startLine(penY);
    } else if (op === 'Tj' || op === "'" || op === '"') {
      if (op !== 'Tj') {
        penY += 10;
        startLine(penY);
      }
      const font = fonts.get(fontName);
      const arg = operands.find((o) => o && (o.t === 'str' || o.t === 'hex'));
      if (arg) {
        const bytes =
          arg.t === 'hex' ? Buffer.from(arg.v.length % 2 ? arg.v + '0' : arg.v, 'hex') : Buffer.from(pdfUnescapeLiteral(arg.v), 'latin1');
        const decoded = pdfDecodeBytes(bytes, font);
        state.unmapped += decoded.unmapped;
        if (decoded.missing) state.missingFonts.add(fontName);
        emit(decoded.out, fontSize, decoded.adv);
      }
    } else if (op === 'TJ') {
      const font = fonts.get(fontName);
      const arr = operands.find((o) => Array.isArray(o));
      if (arr) {
        for (const item of arr) {
          if (item && (item.t === 'str' || item.t === 'hex')) {
            const bytes =
              item.t === 'hex'
                ? Buffer.from(item.v.length % 2 ? item.v + '0' : item.v, 'hex')
                : Buffer.from(pdfUnescapeLiteral(item.v), 'latin1');
            const decoded = pdfDecodeBytes(bytes, font);
            state.unmapped += decoded.unmapped;
            if (decoded.missing) state.missingFonts.add(fontName);
            emit(decoded.out, fontSize, decoded.adv);
          } else if (item && item.t === 'num') {
            // 负数 = 向前的字距调整。换算成 pt 超过 0.2em 就当空格
            const gapPt = (-item.v / 1000) * fontSize;
            if (gapPt > 0.2 * fontSize) emit(' ', fontSize);
          }
        }
      }
    } else if (op === 'Do') {
      const nameOp = operands.find((o) => o && o.name);
      if (nameOp) {
        const target = state.xobjects.get(nameOp.name);
        if (target && state.depth < 6 && !state.seen.has(target)) {
          const obj = state.objs.get(target);
          const content = pdfStreamText(obj);
          if (content) {
            state.seen.add(target);
            const savedFonts = state.fonts;
            state.fonts = state.xobjectFonts(target) || savedFonts;
            walkPdfContent(content, state.fonts, Object.assign(state, { depth: state.depth + 1 }));
            state.fonts = savedFonts;
          }
        }
      }
    }
    operands.length = 0;
    pendingName = '';
  }
  return lines;
}

function pdfDocument(buf) {
  const raw = buf.toString('latin1');
  if (/\/Encrypt\s*(\d+\s+\d+\s+R|<<)/.test(raw)) {
    return { ok: false, code: 'ENCRYPTED', reason: '文件已加密，无法读取', message: '该 PDF 带密码保护，请先解除保护（另存为无密码副本）再导入。' };
  }
  const objs = pdfObjects(raw);
  if (!objs.size || !/obj/.test(raw)) {
    return { ok: false, code: 'CORRUPT', reason: '文件已损坏或不是 PDF', message: '没有找到任何 PDF 对象，文件可能不完整。' };
  }
  const fontMap = pdfFonts(raw, objs);
  const xobjects = pdfResourceMap(raw, 'XObject');
  const fontByXObject = new Map();
  for (const [, num] of xobjects) {
    const obj = objs.get(num);
    if (!obj) continue;
    const own = /\/Font\s*<</.exec(obj.dict);
    if (!own) continue;
    const body = slicePdfDict(obj.dict, own.index + own[0].length - 2);
    const nested = /<\/([A-Za-z0-9#+._-]+)\s+(\d+)\s+\d+\s+R>/g;
    const map = new Map();
    let m;
    while ((m = nested.exec(body)) !== null) {
      if (fontMap.has(m[1])) map.set(m[1], fontMap.get(m[1]));
    }
    if (map.size) fontByXObject.set(num, map);
  }

  const pages = [...objs.values()]
    .filter((obj) => /\/Type\s*\/Page[^s]/.test(obj.dict + ' ') && !/\/Type\s*\/Pages\b/.test(obj.dict))
    .sort((a, b) => a.num - b.num);

  if (!pages.length) {
    return { ok: false, code: 'CORRUPT', reason: '文件已损坏或不是 PDF', message: '找不到页面对象，文件可能不完整。' };
  }

  const outPages = [];
  const missingFonts = new Set();
  let unmappedTotal = 0;
  let mappedTotal = 0;
  for (const page of pages) {
    const state = {
      lines: [],
      objs,
      xobjects,
      fonts: fontMap,
      depth: 0,
      seen: new Set(),
      unmapped: 0,
      missingFonts: new Set(),
      xobjectFonts: (num) => fontByXObject.get(num) || null,
    };
    const contentsRefs = [];
    const single = /\/Contents\s+(\d+)\s+\d+\s+R/.exec(page.dict);
    if (single) contentsRefs.push(Number(single[1]));
    const many = /\/Contents\s*\[([^\]]*)\]/.exec(page.dict);
    if (many) {
      const refs = many[1].match(/(\d+)\s+\d+\s+R/g) || [];
      for (const r of refs) contentsRefs.push(Number(r.trim().split(/\s+/)[0]));
    }
    for (const num of contentsRefs) {
      const content = pdfStreamText(objs.get(num));
      if (content) walkPdfContent(content, fontMap, state);
    }
    unmappedTotal += state.unmapped;
    for (const name of state.missingFonts) missingFonts.add(name);
    mappedTotal += state.lines.reduce((sum, line) => sum + line.runs.reduce((s2, r) => s2 + r.text.length, 0), 0);
    outPages.push({ index: outPages.length + 1, lines: finalizePdfLines(state.lines) });
  }

  const chars = outPages.reduce((sum, page) => sum + page.lines.reduce((s, l) => s + l.text.length, 0), 0);
  const diag = {
    chars,
    unmapped: unmappedTotal,
    mappedChars: mappedTotal,
    fontsResolved: fontMap.size,
    missingFonts: [...missingFonts],
    objStm: /\/Type\s*\/ObjStm/.test(raw),
  };

  // 零字符 = 扫描件/纯图片，没有文本层 —— 必须如实失败，不能返回空 pages 冒充成功（CALIBER §3.4）
  if (chars === 0) {
    return Object.assign(
      fail(
        'NO_TEXT_LAYER',
        '没有文本层',
        unmappedTotal > 0
          ? '该 PDF 的文字是图形码，且字体资源无法解析，取不到可编辑文字。请用「另存为 PDF」重新导出，或直接给原始文档。'
          : '该 PDF 没有文本层（多为扫描件或图片导出），取不到可编辑文字。请给原始 Word/Excel，或用带文本层的 PDF。'
      ),
      diag
    );
  }

  return Object.assign(
    {
      ok: true,
      pages: outPages,
      pageCount: outPages.length,
    },
    diag
  );
}

/**
 * 把一行里的 runs 拼成 text，并按 x 间距切 cells（明细表列要用）。
 *
 * 不合成空格的依据：本电子的 `printToPDF` 每个字形都是独立 run 且带真实 x，
 * 真空格也**作为字形出现**（实测 `run:" "` 进距 0.292em）。所以词内不该插空格，
 * 唯一要判断的是「两个 run 之间的间距是否超过一个正常字形」。
 * 旧实现用 `text.length * size * 0.5` 估算字宽，宽字形（`W` 实测 0.921em）恒被高估，
 * 于是 `W anchiG roup`、`C om pany` 这类词内假空格遍地——根因是估算，不是阈值。
 * 现改为用**本行实测进距中位数**作基准，超 1.5 倍才算空格。真空格字形已在文本里，
 * 这一条只兜住「第三方 PDF 用 Td 定位、不带空格字形」的情况。
 */
function finalizePdfLines(rawLines) {
  const out = [];
  for (const line of rawLines) {
    const runs = line.runs
      .filter((r) => r.text && r.text !== '')
      .sort((a, b) => a.x - b.x);
    if (!runs.length) continue;

    const cells = [];
    let curCell = null;
    let prevEnd = null;
    for (const run of runs) {
      const size = run.size || 9;
      // gap = 上一个 run 的真实结束位置到本 run 起点的空隙。
      // 结束位置用的是字体 /W 算出的实际字宽，所以「宽字形」不会被误判成空格。
      const gap = prevEnd === null ? 0 : run.x - prevEnd;
      if (prevEnd === null || gap > size * 1.1) {
        curCell = { x: run.x, text: run.text };
        cells.push(curCell);
      } else if (gap > size * 0.12 && !/\s$/.test(curCell.text) && !/^\s/.test(run.text)) {
        curCell.text += ' ' + run.text;
      } else {
        curCell.text += run.text;
      }
      prevEnd = run.x + (Number(run.adv) || 0) * size;
    }
    const text = cells.map((c) => c.text.trim()).filter(Boolean).join('  ');
    if (!text) continue;
    out.push({ text, cells: cells.map((c) => c.text.trim()).filter(Boolean), y: line.y });
  }
  return out;
}

/* ================= 压缩包（docx / xlsx 共用） =================
 * 纯本地实现：读 EOCD → 中央目录 → 本地头 → inflateRaw。不 shell out（`Expand-Archive`
 * 走 PowerShell 会踩本项目历史上的 .cmd/ANSI 坑），也不引第三方 zip 库。 */

function zipEntries(buf) {
  const sig = 'PK\x05\x06';
  let i = buf.length - 22;
  const floor = Math.max(0, buf.length - 65558);
  while (i >= floor && buf.slice(i, i + 4).toString('latin1') !== sig) i -= 1;
  if (i < floor) return null;
  const total = buf.readUInt16LE(i + 10);
  const cdOff = buf.readUInt32LE(i + 16);
  const out = new Map();
  let p = cdOff;
  for (let n = 0; n < total; n += 1) {
    if (p + 46 > buf.length || buf.slice(p, p + 4).toString('latin1') !== 'PK\x01\x02') break;
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const cmtLen = buf.readUInt16LE(p + 32);
    const lhOff = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nameLen).toString('utf8');
    out.set(name, { method, compSize, lhOff });
    p += 46 + nameLen + extraLen + cmtLen;
  }
  return out;
}

function zipRead(buf, name) {
  const entries = zipEntries(buf);
  if (!entries) return null;
  const e = entries.get(name);
  if (!e || e.lhOff + 30 > buf.length) return null;
  const lhNameLen = buf.readUInt16LE(e.lhOff + 26);
  const lhExtraLen = buf.readUInt16LE(e.lhOff + 28);
  const start = e.lhOff + 30 + lhNameLen + lhExtraLen;
  // 有些生成器把大小写进 data descriptor，中央目录为 0 —— 回退读本地头
  let size = e.compSize;
  if (!size) size = buf.readUInt32LE(e.lhOff + 18);
  const raw = buf.slice(start, start + size);
  if (!raw.length) return Buffer.alloc(0);
  if (e.method === 0) return raw;
  if (e.method !== 8) return null;
  try {
    return zlib.inflateRawSync(raw);
  } catch {
    return null;
  }
}

const XML_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function xmlDecode(s) {
  return text(s).replace(/&(#x?[0-9A-Fa-f]+|amp|lt|gt|quot|apos);/g, (all, g) => {
    if (g[0] === '#') {
      const code = g[1] === 'x' || g[1] === 'X' ? parseInt(g.slice(2), 16) : parseInt(g.slice(1), 10);
      if (!Number.isFinite(code)) return all;
      try {
        return String.fromCodePoint(code);
      } catch {
        return all;
      }
    }
    const hit = XML_ENTITIES[g];
    return hit === undefined ? all : hit;
  });
}

function stripXml(frag) {
  return xmlDecode(text(frag).replace(/<[^>]*>/g, ''));
}

/** docx：word/document.xml → 行。表格按行拆 cells（明细表要靠它），段落整行为一个 cell。 */
function docxLines(buf) {
  const xml = zipRead(buf, 'word/document.xml');
  if (!xml) return null;
  const s = xml.toString('utf8');
  const out = [];
  const blockRe = /<w:tbl[>\s][\s\S]*?<\/w:tbl>|<w:p\b[\s\S]*?<\/w:p>|<w:p\s*\/>/g;
  const wtTextRe = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\s*\/>|<w:(?:br|cr)\b[^>]*\/>/g;
  const paraText = (frag) => {
    let acc = '';
    let m;
    wtTextRe.lastIndex = 0;
    while ((m = wtTextRe.exec(frag)) !== null) acc += m[1] === undefined ? ' ' : xmlDecode(m[1]);
    return acc.replace(/\s+/g, ' ').trim();
  };
  let b;
  while ((b = blockRe.exec(s)) !== null) {
    const block = b[0];
    if (block.startsWith('<w:tbl')) {
      const rowRe = /<w:tr\b[\s\S]*?<\/w:tr>/g;
      let r;
      while ((r = rowRe.exec(block)) !== null) {
        const cells = [];
        const cellRe = /<w:tc\b[\s\S]*?<\/w:tc>/g;
        const paras = [];
        let c;
        while ((c = cellRe.exec(r[0])) !== null) {
          const cellParas = c[0].match(/<w:p\b[\s\S]*?<\/w:p>/g) || [c[0]];
          const ct = cellParas.map(paraText).filter(Boolean).join(' ');
          cells.push(ct);
          if (ct) paras.push(ct);
        }
        if (cells.some(Boolean)) out.push({ text: cells.filter(Boolean).join('  '), cells: cells.filter(Boolean), table: true });
      }
      continue;
    }
    const t = paraText(block);
    if (t) out.push({ text: t, cells: [t] });
  }
  return out.length ? out : null;
}

/** xlsx 工作表路径：优先 sheet1.xml，否则取编号最小者。 */
function xlsxSheetPath(entries) {
  if (entries.has('xl/worksheets/sheet1.xml')) return 'xl/worksheets/sheet1.xml';
  let best = null;
  let bestNo = Infinity;
  for (const name of entries.keys()) {
    const m = /^xl\/worksheets\/sheet(\d+)\.xml$/.exec(name);
    if (m && Number(m[1]) < bestNo) {
      bestNo = Number(m[1]);
      best = name;
    }
  }
  return best;
}

function colIndex(ref) {
  const letters = (/^([A-Z]+)/.exec(text(ref).toUpperCase()) || [])[1] || '';
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/** xlsx → 二维字符串表。共享串 / 内联串 / 数字 / 布尔都认。 */
function xlsxRows(buf) {
  const entries = zipEntries(buf);
  if (!entries) return null;
  const sheetPath = xlsxSheetPath(entries);
  if (!sheetPath) return null;
  const sheetXml = zipRead(buf, sheetPath);
  if (!sheetXml) return null;

  const shared = [];
  const sstXml = zipRead(buf, 'xl/sharedStrings.xml');
  if (sstXml) {
    const sst = sstXml.toString('utf8');
    const siRe = /<si>([\s\S]*?)<\/si>/g;
    let m;
    while ((m = siRe.exec(sst)) !== null) shared.push(stripXml(m[1]).replace(/\s+/g, ' ').trim());
  }

  const rows = [];
  const sheet = sheetXml.toString('utf8');
  const rowRe = /<row\b([^>]*)>([\s\S]*?)<\/row>/g;
  let rm;
  while ((rm = rowRe.exec(sheet)) !== null) {
    const rAttr = rm[1] || '';
    const rNo = Number((/\br="(\d+)"/.exec(rAttr) || [])[1]);
    const cells = [];
    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cm;
    while ((cm = cellRe.exec(rm[2])) !== null) {
      const attr = cm[1] || '';
      const inner = cm[2] || '';
      const ref = (/\br="([A-Z]+\d+)"/.exec(attr) || [])[1] || '';
      const type = (/\bt="([^"]+)"/.exec(attr) || [])[1] || '';
      let val = '';
      if (type === 's') {
        const idx = Number(stripXml((/<v>([\s\S]*?)<\/v>/.exec(inner) || [])[1] || ''));
        val = Number.isFinite(idx) ? shared[idx] || '' : '';
      } else if (type === 'inlineStr') {
        val = stripXml(inner).replace(/\s+/g, ' ').trim();
      } else {
        const v = stripXml((/<v>([\s\S]*?)<\/v>/.exec(inner) || [])[1] || '').trim();
        val = v;
      }
      const col = ref ? colIndex(ref) : cells.length;
      while (cells.length < col) cells.push('');
      cells[col] = val;
    }
    const trimmed = cells.slice();
    while (trimmed.length && !text(trimmed[trimmed.length - 1]).trim()) trimmed.pop();
    if (!trimmed.some((c) => text(c).trim())) continue;
    rows.push({ r: Number.isFinite(rNo) ? rNo : rows.length + 1, cells: trimmed });
  }
  return rows.length ? rows : null;
}

/** CSV/TSV：按首行判分隔符，支持双引号包裹与转义。 */
function csvRows(buf) {
  let s = buf.toString('utf8').replace(/^\uFEFF/, '');
  if (!s.trim()) return null;
  const count = (ch) => (s.match(new RegExp(ch === '\t' ? '\\t' : `\\${ch}`, 'g')) || []).length;
  const delim = count('\t') > count(',') && count('\t') > count(';') ? '\t' : count(';') > count(',') ? ';' : ',';
  const rows = [];
  let cells = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else quoted = false;
      } else cur += ch;
      continue;
    }
    if (ch === '"') {
      quoted = true;
      continue;
    }
    if (ch === delim) {
      cells.push(cur.trim());
      cur = '';
      continue;
    }
    if (ch === '\r') continue;
    if (ch === '\n') {
      cells.push(cur.trim());
      if (cells.some(Boolean)) rows.push({ r: rows.length + 1, cells });
      cells = [];
      cur = '';
      continue;
    }
    cur += ch;
  }
  cells.push(cur.trim());
  if (cells.some(Boolean)) rows.push({ r: rows.length + 1, cells });
  return rows.length ? rows : null;
}

/* ================= 字段抽取（CALIBER §3.2 字段表 / §4.2 映射表） =================
 * 只做「认字」，不做判断：不判必填、不覆盖、不落表（§3.3）。 */

/** 规范化标签：小写、去尾部冒号与标点、压空格，只留字母数字与汉字。 */
function nkey(s) {
  return text(s)
    .toLowerCase()
    .replace(/[（(].*?[)）]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/[\s.。,，;；:：、]+$/g, '')
    .trim();
}

/** §4.2 逐字段映射表：来件写法 → 规范键。 */
const DOC_LABEL_RULES = [
  { key: 'docNo', labels: ['pi no', 'pi no.', 'proforma invoice no', 'proforma invoice no.', 'proforma invoice number', 'pi number', 'quotation no', 'quotation no.', 'quote no', 'quote no.', 'quotation number', 'invoice no', 'invoice no.', 'reference no', 'reference no.', 'ref no', 'ref no.', 'doc no', 'document no', '单据号', '单号', '发票号', '参考号', '合同号'] },
  { key: 'date', labels: ['quotation date', 'pi date', 'invoice date', 'date', 'issue date', '报价日期', '日期', '开具日期'] },
  { key: 'validity', labels: ['quotation validity', 'validity', 'valid until', 'validity date of pi', 'validity days', '有效期', '有效期至'] },
  { key: 'seller', labels: ['seller', 'beneficiary', 'shipper', 'from', 'vendor', '卖方', '发货人', '供货方'] },
  { key: 'buyer', labels: ['invoice to contact', 'invoice to attention', 'buyer contact name', 'buyer', 'consignee', 'to', 'invoice to', 'messrs', 'client', 'customer', '买方', '客户', '收货人', '抬头'] },
  { key: 'destination', labels: ['port of destination', 'destination', 'destination port', 'delivery port', 'final destination', 'place of destination', '目的港', '目的国'] },
  { key: 'portLoading', labels: ['port of loading', 'port of shipment', 'place of shipment', 'loading port', 'pol', '装运港', '起运港'] },
  { key: 'tradeTerm', labels: ['terms of delivery', 'trade term', 'trade terms', 'incoterm', 'incoterms', 'price term', 'price terms', 'delivery term', '交货条款', '贸易术语', '价格条款'] },
  { key: 'payment', labels: ['payment terms', 'terms of payment', 'payment', '付款方式', '付款条款'] },
  { key: 'delivery', labels: ['delivery time', 'time of delivery', 'shipment date', 'delivery date', 'delivery', '交货期', '装运期'] },
  { key: 'bank', labels: ['bank information', 'bank details', 'beneficiary bank', 'bank address', 'bank', '银行信息', '银行'] },
  { key: 'total', labels: ['total', 'total amount', 'grand total', 'amount in total', 'cif total', 'total price', '合计', '总额', '总金额'] },
  { key: 'deposit', labels: ['deposit', 'down payment', 'advance payment', 'advance', '定金', '订金', '预付'] },
  { key: 'balance', labels: ['balance payment', 'balance against', 'balance', '尾款', '余款'] },
  { key: 'currency', labels: ['currency', 'ccy', '币种', '货币'] },
  { key: 'remarks', labels: ['remarks conditions', 'remarks', 'remark', 'observaciones', 'observations', 'note', 'notes', '备注', '说明'] },
];

/* 卖方 / 买方抬头下的子项。tpl-fields 没有分项键（§3.2-C），所以只能按所属区块分流：
 * 卖方区块 → 永不导入；买方区块 → warnings（认到了但落不下去）。 */
const SUB_LABELS = new Map([
  ['company', 'company'],
  ['companyname', 'company'],
  ['address', 'address'],
  ['buyeraddress', 'address'],
  ['email', 'email'],
  ['emailaddress', 'email'],
  ['buyeremail', 'email'],
  ['contact', 'contact'],
  ['contactperson', 'contact'],
  ['buyercontact', 'contact'],
  ['phone', 'phone'],
  ['tel', 'phone'],
  ['telephone', 'phone'],
  ['mobile', 'phone'],
  ['whatsapp', 'phone'],
  ['buyerphone', 'phone'],
]);

const DOC_LABELS = new Map();
const ALL_LABEL_TEXTS = [];
for (const rule of DOC_LABEL_RULES) {
  for (const label of rule.labels) {
    const n = nkey(label);
    if (!DOC_LABELS.has(n)) DOC_LABELS.set(n, rule.key);
    ALL_LABEL_TEXTS.push(label);
  }
}
for (const label of ['Company Name', 'Company', 'Address', 'Email', 'Email Address', 'Contact', 'Contact Person', 'Phone', 'Tel', 'Telephone', 'Mobile', 'WhatsApp']) {
  ALL_LABEL_TEXTS.push(label);
}
ALL_LABEL_TEXTS.sort((a, b) => b.length - a.length);

/* 多词标签里的空白要弹性：xlsx 用双空格拼接单元格，「Invoice to  Contact：」中间是两个空格，
 * 写死一个空格就匹配不上，会退化到更短的子标签（实测把公司名塞进了买方联系人）。 */
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
const INLINE_LABEL_RE = new RegExp(`(${ALL_LABEL_TEXTS.map(escapeRe).join('|')})\\s*[:：]`, 'gi');

/** 把「同一行/同一格里塞了多个 标签:值」的写法拆开（Excel 来件很常见）。
 *  连同 `leading` 一起返回：首个标签**之前**的文字。块级字段（银行信息/备注）里
 *  这段往往是没有冒号的正文（`SWIFT/BIC Code: …`），丢掉就是内容丢失。 */
function parseInline(raw) {
  const s = text(raw);
  const rawHits = [];
  INLINE_LABEL_RE.lastIndex = 0;
  let m;
  while ((m = INLINE_LABEL_RE.exec(s)) !== null) {
    rawHits.push({ norm: nkey(m[1]), start: m.index, valueStart: INLINE_LABEL_RE.lastIndex });
  }
  if (!rawHits.length) return { hits: [], leading: '' };
  const hits = rawHits.map((h, i) => ({
    norm: h.norm,
    value: s.slice(h.valueStart, i + 1 < rawHits.length ? rawHits[i + 1].start : s.length).trim(),
  }));
  return { hits, leading: s.slice(0, rawHits[0].start).trim() };
}

/** 标签 → 规范键。section 决定子项归卖方还是买方。 */
function resolveLabel(norm, section) {
  const docKey = DOC_LABELS.get(norm);
  if (docKey) return { key: docKey, nextSection: docKey === 'seller' ? 'seller' : docKey === 'buyer' ? 'buyer' : null };
  const sub = SUB_LABELS.get(norm.replace(/[^a-z]/g, ''));
  if (!sub) return null;
  if (section === 'seller') return { key: 'seller', sub, subOf: 'seller' };
  /* #170 P0：分区没判明时**不许**把这些子项算成买方的。
   * 真实 PI 的卖方块开头是公司名（没有 From/Seller 这类标签），section 从空开始，
   * 于是「Contact： Racyn Zhai」被记成 buyerContact —— 那是我方业务员，
   * 留着会被印到 PI 上发给客户。宁可不认，也不跨区兜底。 */
  if (section !== 'buyer') return { key: '', sub, subOf: 'unknown', unsectioned: true };
  return { key: `buyer${sub[0].toUpperCase()}${sub.slice(1)}`, sub, subOf: 'buyer' };
}

/** 取下一个非空的「下一行」，最多看 2 行（PDF 里值常掉到下一行）。 */
function nextLineValue(lines, i) {
  for (let k = i + 1; k < lines.length && k <= i + 2; k += 1) {
    const v = squash(lines[k].text);
    if (v) return { value: v, line: k + 1 };
  }
  return null;
}

const DATE_SHAPE = /^(\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{4}|[A-Za-z]{3,9}\.?\s+\d{1,2},?\s+\d{4}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4})$/;

/** Excel 序列日 → ISO。来件在 Excel 里存的是 46351 这种数字。 */
function excelSerialToIso(n) {
  if (!Number.isFinite(n) || n < 20000 || n > 80000) return null;
  const ms = Math.round(n) * 86400000 + Date.UTC(1899, 11, 30);
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

function normaliseDate(raw) {
  const v = squash(raw);
  if (!v) return null;
  if (DATE_SHAPE.test(v)) return v;
  const n = toNumber(v);
  if (n !== null) return excelSerialToIso(n);
  return null;
}

function currencyOf(raw) {
  const v = squash(raw).toUpperCase();
  // A10：只认干净的 3 字母代码，绝不从 $ / US$ 之类符号去猜币种
  return CURRENCY_RE.test(v) ? v : null;
}

/* ---------- 明细表 ---------- */

const ITEM_COL_RULES = [
  { field: 'description', keys: ['description', 'descriptionofgoods', 'product', 'products', 'item', 'commodity', 'goods', 'productspecification', 'descriptionofgoods', '品名', '产品', '货物描述'] },
  { field: 'qty', keys: ['qty', 'quantity', 'totalquantityvehicle', 'totalquantity', '数量'] },
  { field: 'unit', keys: ['unit', 'uom', '单位'] },
  { field: 'unitPrice', keys: ['unitprice', 'price', 'cifpricevehicle', 'cifprice', 'unitpriceusd', '单价'] },
  { field: 'amount', keys: ['amount', 'totalprice', 'subtotal', 'amountusd', '金额', '小计'] },
  { field: 'hsCode', keys: ['hscode', 'hs', 'tariffno', '海关编码'] },
];

const STOP_WORDS = ['goodsvalue', 'total', 'grandtotal', 'ciftotal', 'deposit', 'balance', 'freight', 'insurance', 'inland', 'othercharges', 'paymentterms', 'remarks', 'observaciones', 'bankinformation', 'pi comment', 'pi汇总', '汇总', '合计', '总计', '定金', '尾款', '运费', '保险费'];

function colField(cellRaw) {
  const raw = text(cellRaw).trim();
  // `ITEM#` / `No.` / `S/N` 是行号列，不是品名列。nkey 会把 '#' 去掉，所以先按原文判。
  if (/#\s*$/.test(raw) || /^(no|s\/n|sn|序号|行号)\.?$/i.test(raw)) return 'rowIndex';
  const n = nkey(cellRaw).replace(/[^a-z0-9\u4e00-\u9fa5]/g, '');
  if (!n) return null;
  for (const rule of ITEM_COL_RULES) {
    for (const k of rule.keys) {
      const kk = k.replace(/[^a-z0-9\u4e00-\u9fa5]/g, '');
      if (n === kk || (kk.length >= 5 && n.includes(kk))) return rule.field;
    }
  }
  return null;
}

function isStopRow(cellsRaw) {
  const n = nkey((cellsRaw || []).join(' ')).replace(/[^a-z\u4e00-\u9fa5]/g, '');
  if (!n) return false;
  return STOP_WORDS.some((w) => {
    const ww = w.replace(/[^a-z\u4e00-\u9fa5]/g, '');
    return n.startsWith(ww);
  });
}

/** 数量单元格可能是 "1 unit"，也可能只是 "1"。单位只在明确是字母词时才取（B4：不猜）。 */
function splitQtyUnit(raw) {
  const v = squash(raw);
  const m = /^([\d.,]+)\s*([A-Za-z]{2,6})?$/.exec(v);
  if (m) return { qty: toNumber(m[1]), unit: m[2] ? m[2].toUpperCase() : '' };
  const n = toNumber(v);
  return { qty: n, unit: '' };
}

const UNIT_WORDS = new Set(['UNIT', 'UNITS', 'PCS', 'PC', 'SET', 'SETS', 'PALLET', 'PALLETS', 'CTN', 'CTNS', 'TON', 'TONS', 'KG', 'M', 'M2', 'M3', 'LOT']);

function buildItem(row, colMap, warnings) {
  const get = (field) => {
    const idx = colMap[field];
    return idx === undefined ? '' : squash(row[idx]);
  };
  const qtyCell = get('qty');
  const unitCell = get('unit');
  const parsed = splitQtyUnit(qtyCell);
  const qty = parsed.qty;
  let unit = unitCell ? unitCell.toUpperCase() : parsed.unit;
  if (unit && !UNIT_WORDS.has(unit)) {
    warnings.push({ code: 'UNIT_UNCLEAR', key: 'items', value: unit, message: `单位「${unit}」不是常见写法，已留空待人工确认（CALIBER B4：不猜单位）` });
    unit = '';
  }
  const unitPrice = toNumber(get('unitPrice'));
  const described = get('description');
  const amountIncoming = toNumber(get('amount'));
  const item = { description: described, qty, unit, unitPrice };
  const hs = get('hsCode');
  if (hs) item.hsCode = hs;
  if (amountIncoming !== null && qty !== null && unitPrice !== null) {
    const recomputed = Math.round(qty * unitPrice * 100) / 100;
    if (Math.abs(recomputed - amountIncoming) > 0.011) {
      warnings.push({
        code: 'AMOUNT_RECOMPUTED',
        key: 'items',
        value: amountIncoming,
        message: `来件行金额 ${amountIncoming} 与 数量×单价 = ${recomputed} 不符，按重算值计（CALIBER B5）`,
      });
    }
  }
  return item;
}

/** 明细抽取：先按「表头行 + 列位」走；PDF 段落式来件退化为「文本块 + 数字行」。 */
function extractItems(lines, warnings) {
  const items = [];
  const tableRows = lines.filter((l) => l.table && Array.isArray(l.cells));
  const sources = [];

  // 一、结构化表格（docx 表格 / xlsx）
  for (let i = 0; i < tableRows.length; i += 1) {
    const cells = tableRows[i].cells;
    const colMap = {};
    let hits = 0;
    cells.forEach((c, idx) => {
      const f = colField(c);
      if (f && colMap[f] === undefined) {
        colMap[f] = idx;
        hits += 1;
      }
    });
    if (hits < 2 || colMap.description === undefined || colMap.qty === undefined) continue;
    let j = i + 1;
    for (; j < tableRows.length; j += 1) {
      const row = tableRows[j].cells;
      if (isStopRow(row)) break;
      const item = buildItem(row, colMap, warnings);
      if (!squash(item.description) || item.qty === null || item.unitPrice === null) continue;
      items.push(item);
      sources.push({ kind: 'table', line: tableRows[j].r || j + 1 });
    }
    if (items.length) return { items, sources };
  }

  // 二、PDF 段落式：表头行取列名 → 数字行取数量/单价/金额，数字行之前的文字行归为品名
  const plain = lines.filter((l) => !l.table);
  for (let i = 0; i < plain.length; i += 1) {
    const headerCells = Array.isArray(plain[i].cells) ? plain[i].cells : [];
    const colMap = {};
    let hits = 0;
    headerCells.forEach((c, idx) => {
      const f = colField(c);
      if (f && colMap[f] === undefined) {
        colMap[f] = idx;
        hits += 1;
      }
    });
    if (hits < 2 || colMap.description === undefined || colMap.qty === undefined || colMap.unitPrice === undefined) continue;

    let descParts = [];
    let lastNumericLine = null;
    let numericCells = null;
    for (let j = i + 1; j < plain.length; j += 1) {
      const cells = Array.isArray(plain[j].cells) && plain[j].cells.length ? plain[j].cells : [plain[j].text];
      if (isStopRow(cells)) break;
      const numbers = cells.map((c) => toNumber(c)).filter((v) => v !== null);
      if (numbers.length >= 2) {
        lastNumericLine = j;
        numericCells = cells;
        break;
      }
      const joined = cells.join(' ').replace(/^\d{1,3}\s+/, '').trim();
      if (joined) descParts.push(joined);
    }
    if (!numericCells) continue;
    // 数字行右端对齐：表头认定了几列钱（qty / unitPrice / amount），就取最右这么多格。
    // 不能取「第一个数字」当数量——`1 unit` 这种带单位的单元格 toNumber 为 null，
    // 会把右侧的金额误当数量（实测踩过：qty=580000）。
    const moneyCols = ['qty', 'unitPrice', 'amount'].filter((k) => colMap[k] !== undefined);
    const take = Math.min(moneyCols.length, numericCells.length);
    const picked = numericCells.slice(numericCells.length - take);
    const byField = {};
    moneyCols.slice(0, take).forEach((k, idx) => {
      byField[k] = picked[idx] === undefined ? '' : picked[idx];
    });
    const parsedQty = splitQtyUnit(byField.qty !== undefined ? byField.qty : '');
    const unitPrice = byField.unitPrice !== undefined ? toNumber(byField.unitPrice) : null;
    const incomingAmount = byField.amount !== undefined ? toNumber(byField.amount) : null;
    const textCells = numericCells
      .filter((c) => toNumber(c) === null)
      .map((c) => squash(c))
      .filter((c) => c && c !== squash(byField.qty || ''));
    const description = squash([...descParts, ...textCells].join(' '));
    if (!description || parsedQty.qty === null || unitPrice === null) continue;
    const unit = parsedQty.unit && UNIT_WORDS.has(parsedQty.unit) ? parsedQty.unit : '';
    if (incomingAmount !== null && Math.abs(Math.round(parsedQty.qty * unitPrice * 100) / 100 - incomingAmount) > 0.011) {
      warnings.push({
        code: 'AMOUNT_RECOMPUTED',
        key: 'items',
        value: incomingAmount,
        message: `来件行金额 ${incomingAmount} 与 数量×单价 = ${Math.round(parsedQty.qty * unitPrice * 100) / 100} 不符，按重算值计（CALIBER B5）`,
      });
    }
    items.push({ description, qty: parsedQty.qty, unit, unitPrice });
    sources.push({ kind: 'text', line: lastNumericLine + 1 });
    return { items, sources };
  }

  return { items, sources };
}

/* ---------- 装配：行流 → 候选字段 JSON ---------- */

const DOC_KEYS = new Set(DOC_LABEL_RULES.map((r) => r.key));

/* 块级字段：值是多行/多段正文，内联拆分时要保住首个标签之前的文字 */
const BLOCK_KEYS = new Set(['bank', 'remarks']);

/* 分区锚点。买方侧：来件常用「Invoice to Contact：」（invoice to 后面没冒号），必须在内。
 * 卖方侧：显式的 From/Seller/Exporter 标签。卖方块开头常常**只有公司名、没有标签**，
 * 那种情况靠「抬头第一个块默认是卖方」兜（见 collectDocFields 的 section 初值）。 */
const BUYER_ZONE_ANCHORS = ['invoice to', 'the buyer', 'consignee', 'sold to', 'ship to', 'buyer'];
const SELLER_ZONE_ANCHORS = ['from:', 'seller:', 'exporter:', 'beneficiary:', 'shipper:', 'manufacturer:'];

/** 一段文字里有没有区块锚点？有就返回区块名，没有返回空。 */
function zoneAnchorOf(text) {
  const t = String(text || '').toLowerCase();
  if (!t) return '';
  for (const a of BUYER_ZONE_ANCHORS) if (t.indexOf(a) >= 0) return 'buyer';
  for (const a of SELLER_ZONE_ANCHORS) if (t.indexOf(a) >= 0) return 'seller';
  return '';
}

function makeSink(docType) {
  const fields = {};
  const confidence = {};
  const sources = {};
  const warnings = [];
  const ignored = [];

  const pushIgnored = (key, value, src, conf, code) => {
    const reason = NEVER_ADOPT.get(key) || '按口径不采纳';
    const codeName = code || (key === 'docNo' ? 'DOCNO_NOT_ADOPTED' : key === 'seller' ? 'SELLER_NOT_IMPORTED' : 'NEVER_ADOPTED');
    ignored.push({ key, value, reason, source: src, confidence: conf });
    warnings.push({ code: codeName, key, value, message: `${key} 未采纳：${reason}` });
  };

  const put = (rawKey, rawValue, src, conf) => {
    const key = canonical(rawKey) || rawKey;
    // 落表的键名：平时就是规范键；联系人这一项按单据类型分叉（CALIBER C2）。
    const out = outKeyFor(key, docType);
    const value = squash(rawValue);
    if (!value) return;

    if (isNeverAdopt(key)) {
      pushIgnored(key, value, src, conf);
      return;
    }

    /* 「落不下去的字段不许进 fields」（字段表头部纪律）。判据**由字段表自己给**，不再是一张
     * 手写名单：canonical 为空 = 表里没这个键；hasSlot 为假 = 键在但 scope 不合法。
     * 两种都只进 warnings，绝不写进 fields——否则面板会显示一个填不进去的候选。
     * 实测踩过：买方区块的 `Company:` 会归一成 buyerCompany，表里没有这个键，旧代码照样写进
     * fields，等于给界面递了一个永远落不了纸面的格子。 */
    if (!canonical(key) || !tplFields.hasSlot(key)) {
      warnings.push({
        code: 'NO_SLOT',
        key,
        value,
        message: `认到了${key}，但 src/tpl-fields.js 里没有这个键的槽位（CALIBER §3.2-C），只提示、不落表`,
      });
      return;
    }

    let finalValue = value;
    let finalConf = conf;

    if (key === 'date' || key === 'validity') {
      const d = normaliseDate(value);
      if (!d) {
        warnings.push({ code: 'VALUE_INVALID', key, value, message: `${key} 的值「${value}」不是可识别日期，按认不到处理、留空（CALIBER §3.4 不猜）` });
        return;
      }
      finalValue = d;
      finalConf = 'medium';
    }

    if (key === 'currency') {
      const c = currencyOf(value);
      if (!c) {
        // A10：绝对不从 $ / US$ 这类符号推币种
        warnings.push({ code: 'CURRENCY_SYMBOL_ONLY', key, value, message: `来件币种写作「${value}」，不是干净的 3 字母代码，不予采纳；沿用当前单据币种（CALIBER A10）` });
        return;
      }
      finalValue = c;
      finalConf = 'high';
    }

    if (fields[out] !== undefined) {
      if (String(fields[out]) !== String(finalValue)) {
        warnings.push({
          code: 'CONFLICT',
          key: out,
          value: finalValue,
          message: `${out} 出现多个不同值：已取首个「${fields[out]}」为默认，另一个「${finalValue}」留作冲突候选（CALIBER §3.4 不静默选一个）`,
        });
      }
      return;
    }

    fields[out] = finalValue;
    confidence[out] = finalConf;
    sources[out] = src;
  };

  return { fields, confidence, sources, warnings, ignored, put, pushIgnored };
}

/**
 * 行流 → 候选字段。section 状态机处理 FROM/TO 两个区块：
 * 卖方区块下的 Company/Address/Email… 全归卖方（永不导入），买方区块下的才归买方四项。
 * 买方四项自 #152 起有槽位（tpl-fields VERSION '2'），直接进 fields；联系人按 docType 分叉键名。
 */
/** 这段文字本身是不是一个标签（用于避免「FROM」把下一行的「Company:」当成卖方名）。 */
function isLabelText(s) {
  if (parseInline(s).hits.length) return true;
  const n = nkey(s);
  if (!n) return false;
  if (DOC_LABELS.has(n)) return true;
  return SUB_LABELS.has(n.replace(/[^a-z]/g, ''));
}

function collectDocFields(lines, sink) {
  /* #170：抬头第一个块默认是卖方。真实 PI 第 1 行只有公司名（没有 From/Seller 标签），
   * 从空区起步的话「Contact： Racyn Zhai」会被算成买方联系人。宁可判成卖方。 */
  let section = 'seller';
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const src = { kind: line.table ? 'row' : 'line', line: line.r || i + 1, snippet: squash(line.text).slice(0, 100) };
    const cells = Array.isArray(line.cells) && line.cells.length ? line.cells : [line.text];
    const { hits: inline, leading } = parseInline(line.text);

    if (inline.length) {
      /* 「Invoice to Contact：…」里的 invoice to 没有冒号，落在 leading 里。
       * 不先用它切区块，后面那个 Contact 就会被判成卖方（或分区不明）。 */
      if (leading) {
        const leadZone = zoneAnchorOf(leading);
        if (leadZone) section = leadZone;
      }
      for (let h = 0; h < inline.length; h += 1) {
        const hit = inline[h];
        const resolved = resolveLabel(hit.norm, section);
        if (!resolved) continue;
        if (resolved.unsectioned) {
          /* 认到了但分不清是买方还是卖方联系人 → 留空 + 告警，不进 fields（§3.4 不猜） */
          sink.warnings.push({
            code: 'SECTION_UNKNOWN',
            key: resolved.sub,
            value: squash(hit.value),
            message: `「${hit.label || hit.norm}」出现在分区不明的位置（既不在 From/Seller 块，也不在 Buyer/Invoice to 块），为免把卖方的人填进买方，按认不到处理`,
          });
          continue;
        }
        if (resolved.nextSection) section = resolved.nextSection;
        let value = squash(hit.value);
        if (!value) {
          const next = nextLineValue(lines, i);
          if (next && !isLabelText(next.value)) value = next.value;
        }
        // 块级字段：首个标签之前那段没冒号的正文属于同一个块，并回来，别丢
        if (h === 0 && leading && BLOCK_KEYS.has(resolved.key)) value = squash(`${leading} ${value}`);
        if (!value) continue;
        sink.put(resolved.key, value, src, resolved.sub ? 'low' : 'high');
      }
      continue;
    }

    // 无冒号的「标签 + 值」写法：PDF 里靠单元格双空格分隔（`PAYMENT TERMS  30% T/T deposit …`）
    if (cells.length >= 2) {
      const headResolved = resolveLabel(nkey(cells[0]), section);
      if (headResolved) {
        if (headResolved.nextSection) section = headResolved.nextSection;
        const value = squash(cells.slice(1).join(' '));
        if (value) sink.put(headResolved.key, value, src, headResolved.sub ? 'low' : 'medium');
        continue;
      }
    }

    const norm = nkey(line.text);
    const resolved = resolveLabel(norm, section);
    if (!resolved) continue;
    if (resolved.nextSection) section = resolved.nextSection;
    const next = nextLineValue(lines, i);
    const value = next && !isLabelText(next.value) ? next.value : '';
    if (!value) continue;
    sink.put(resolved.key, value, src, resolved.sub ? 'low' : 'medium');
  }
  return section;
}

function rowsToLines(rows) {
  return rows.map((row) => ({
    text: row.cells.map((c) => squash(c)).filter(Boolean).join('  '),
    cells: row.cells.map((c) => squash(c)).filter((c) => c),
    table: true,
    r: row.r,
  }));
}

function assemble(kind, lines, meta, docType, wantText) {
  const sink = makeSink(docType === 'pi' ? 'pi' : 'quote');
  collectDocFields(lines, sink);
  const { items, sources: itemSources } = extractItems(lines, sink.warnings);
  if (items.length) {
    sink.fields.items = items;
    sink.confidence.items = items.length && items.every((i) => i.description && i.qty > 0 && i.unitPrice > 0) ? 'high' : 'medium';
    sink.sources.items = { kind: itemSources[0] ? itemSources[0].kind : 'text', count: items.length, first: itemSources[0] || null };
  }

  const fieldCount = Object.keys(sink.fields).length;
  const base = {
    kind,
    fields: sink.fields,
    confidence: sink.confidence,
    sources: sink.sources,
    warnings: sink.warnings,
    ignored: sink.ignored,
    source: meta,
  };

  const textExtra = wantText ? { rawText: buildRawText(lines) } : {};

  if (!fieldCount) {
    return Object.assign(
      fail('NO_FIELDS', '未识别到可编辑字段', '能读到文件内容，但没有认出任何一个可编辑字段。可能是单据版式与预期差异过大，或来件不是本类单据。'),
      base,
      textExtra,
      { ok: false }
    );
  }

  return Object.assign({ ok: true }, base, { fieldCount }, textExtra);
}

/* ===================================================================== *
 * #206 图片来件：OCR 块 → 行流 → 与 PDF/Word/Excel 完全同构的候选 JSON
 *
 * 设计：**不新建通道**。图片只是「另一种把字节变成 lines 的办法」，
 * 变成 lines 之后走的是同一个 assemble() / buildRawText() / buildAiPrompt() /
 * applyAiReply()。所以字段表、置信度规则、证据闸、降级顺序、面板契约一个字都不用改。
 *
 * 三条边界：
 *   ① OCR 不在本文件里做。本文件是纯 Node（能直接 node audit/xxx.js 跑），
 *      而 Windows OCR 要 Electron 的 nativeImage —— 所以由主进程**注入**
 *      deps.readImageText(filePath)，与 callAi 注入同一个套路。
 *   ② 同步入口 parseImportFile 仍然拒图（它没法 await OCR）。图片走
 *      parseImportFileAsync —— 调用方要拿图片，就必须显式改用异步入口，
 *      不会出现「以为支持了、其实没跑」。
 *   ③ 底噪闸：OCR 对着无关照片也会吐几个词，直接送 AI 是白烧额度，还可能被
 *      编出字段（图片没有文本层可按字比对，置信度是唯一防线）。
 *      所以先按行数/字数判「这像不像一份单据」，不像就直接给空结果。
 * ===================================================================== */

/* 判定「这段 OCR 文本够不够格当一份单据送 AI」。两个数都取保守值：
 * 一份单据至少要有抬头、单号、金额几行；少于 3 行或 24 字，正常单据截图不会这么空。 */
const MIN_OCR_LINES = 3;
const MIN_OCR_CHARS = 24;

/**
 * OCR 文字块 → 行流。
 *
 * 为什么必须分行：collectDocFields 靠「同一行里 标签 | 值」判断字段归属
 * （见 :15595 的 cells.length >= 2 分支）。OCR 块本身没有行的概念，
 * 全平铺成一行会把「买方名」和「单价」串到一起，字段全乱。
 *
 * 分行规则：按块中心 y 聚类，容差取块高的 0.6（同一行上下抖动不过界）；
 * 行内按 x 从左到右排，标签之间用**双空格**连接 —— 与 rowsToLines 写法一致，
 * 这样 collectDocFields 的两条既有分支（inline 冒号写法 / cells 双空格写法）都能吃。
 *
 * @param {Array<{label:string,x:number,y:number,w?:number,h?:number}>} blocks
 * @returns {Array<{text:string,cells:string[],r:number,ocr:true}>}
 */
function blocksToOcrLines(blocks) {
  const list = (Array.isArray(blocks) ? blocks : [])
    .map((block) => ({
      label: squash(block && block.label),
      x: Number(block && block.x) || 0,
      y: Number(block && block.y) || 0,
      h: Math.max(0, Number(block && block.h) || 0),
    }))
    .filter((block) => block.label.length);
  if (!list.length) return [];

  const bands = [];
  for (const block of list.slice().sort((a, b) => (a.y - b.y) || (a.x - b.x))) {
    const centerY = block.y + block.h / 2;
    const tolerance = Math.max(0.5, block.h * 0.6);
    let band = null;
    for (const candidate of bands) {
      if (Math.abs(candidate.centerY - centerY) <= tolerance) {
        band = candidate;
        break;
      }
    }
    if (!band) {
      band = { centerY, items: [] };
      bands.push(band);
    }
    band.items.push(block);
    /* 行心跟着平均，避免第一个块把整行拽偏 */
    band.centerY = band.centerY + (centerY - band.centerY) / band.items.length;
  }

  return bands
    .sort((a, b) => a.centerY - b.centerY)
    .map((band, index) => {
      const cells = band.items
        .slice()
        .sort((a, b) => a.x - b.x)
        .map((block) => block.label)
        .filter(Boolean);
      return { text: cells.join('  '), cells, r: index + 1, ocr: true };
    })
    .filter((line) => line.cells.length);
}

/**
 * 一行里**所有** cell 都能解析成字段标签 → 这是「标签表头行」，这一行没有值。
 *
 * 为什么必须拆：真机实测撞到的（audit/run206/ocr-blocks.json 第 8 行）
 *   `目的港  目的国`
 * collectDocFields 的 cells 分支会拿 cells[0] 当标签（目的港 → destination）、
 * 把 cells[1..] 当值拼起来 —— 于是 destination 被填成 **「目的国」**，
 * 置信度还是 medium，没有一条告警。用户拿到的是"看起来认出来了"的错值。
 *
 * 判据只用既有标签表（resolveLabel 对 seller/buyer 两个分区各试一次），不新造词表：
 * 两个 cell 都是标签 → 这一行是列名，值的正文在别处，宁可漏也不拿列名当值。
 * 只在图片通道调用 —— PDF/Excel 那条路的 cells 是版面真实单元格，不能动
 * （那是 #147 契约的一部分，改了会牵动别人的断言）。
 */
function stripLabelOnlyRows(lines) {
  const isLabelCell = (value) => {
    const norm = nkey(value);
    if (!norm) return false;
    return Boolean(resolveLabel(norm, 'seller') || resolveLabel(norm, 'buyer'));
  };
  return (Array.isArray(lines) ? lines : []).map((line) => {
    const cells = Array.isArray(line && line.cells) ? line.cells : [];
    if (cells.length < 2) return line;
    if (!cells.every(isLabelCell)) return line;
    /* 清空 cells：collectDocFields 会退回「整行当一个 cell」，
     * 整行文本解析不出标签 → 这一行被忽略。rawText 里这行仍在，AI 那条腿还能看到。 */
    return Object.assign({}, line, { cells: [], labelOnly: true });
  });
}

/* ---------- 入口 ---------- */

const FORMAT_OF_EXT = {
  '.pdf': 'pdf',
  '.docx': 'docx',
  '.xlsx': 'xlsx',
  '.xlsm': 'xlsx',
  '.csv': 'csv',
  '.tsv': 'csv',
};

/** 按文件头嗅探真实格式（扩展名可能与内容不符）。 */
function sniffFormat(buf) {
  if (buf.length >= 4 && buf.slice(0, 4).toString('latin1') === '%PDF') return 'pdf';
  if (buf.length >= 4 && buf.slice(0, 4).toString('latin1') === 'PK\x03\x04') {
    const entries = zipEntries(buf);
    if (entries) {
      if (entries.has('word/document.xml')) return 'docx';
      if (xlsxSheetPath(entries)) return 'xlsx';
    }
    return 'zip-unknown';
  }
  return 'text';
}

/**
 * 解析一份来件，返回候选字段 JSON。永不抛错：任何内部异常都收成 ok:false + 中文原因（CALIBER §3.3）。
 * @param {string} filePath 来件绝对路径
 * @param {'quote'|'pi'} targetDocType 目标单据类型（只回填进结果，不影响解析口径）
 */
function parseImportFile(filePath, targetDocType, wantText) {
  const docType = targetDocType === 'pi' ? 'pi' : 'quote';
  try {
    const p = text(filePath);
    if (!p) return Object.assign(fail('NO_PATH', '没有文件路径', '没有拿到文件路径。'), { docType });

    const ext = path.extname(p).toLowerCase();
    if (IMAGE_EXT.has(ext)) {
      return Object.assign(
        fail(
          'IMAGE_NOT_SUPPORTED',
          '暂不支持图片导入',
          '本轮导入通道只覆盖 PDF / Word(.docx) / Excel(.xlsx, .csv)：图片需要 OCR，尚未纳入范围。请给原文档或带文本层的 PDF。'
        ),
        { docType, kind: 'image' }
      );
    }

    let stat;
    try {
      stat = fs.statSync(p);
    } catch {
      return Object.assign(fail('NOT_FOUND', '找不到文件', '文件不存在或已被移动，请重新选择。'), { docType });
    }
    if (!stat.isFile()) return Object.assign(fail('NOT_FILE', '不是文件', '选中的不是一个文件。'), { docType });
    if (stat.size === 0) return Object.assign(fail('EMPTY_FILE', '文件是空的', '文件大小为 0，没有可解析内容。'), { docType });
    if (stat.size > MAX_BYTES) {
      return Object.assign(
        fail('TOO_LARGE', '文件过大', `文件 ${(stat.size / 1048576).toFixed(1)} MB，超过 ${MAX_BYTES / 1048576} MB 上限。`),
        { docType }
      );
    }

    const buf = fs.readFileSync(p);
    let format = FORMAT_OF_EXT[ext] || '';
    const sniffed = sniffFormat(buf);
    if (!format) format = sniffed === 'zip-unknown' ? '' : sniffed;
    if (sniffed !== 'text' && sniffed !== 'zip-unknown' && format && sniffed !== format) format = sniffed;

    // fieldTableVersion 进 source：字段表升版后，下游（缓存键 / 面板留痕）能看出这份候选是按哪版表算的。
    // 目前全库还没有读 tpl-fields.VERSION 的缓存实现，这个字段就是给将来的失效键留的实测位。
    const meta = { format: format || sniffed, file: path.basename(p), bytes: stat.size, pages: null, chars: 0, rows: 0, fieldTableVersion: tplFields.VERSION };

    if (format === 'pdf') {
      const pdf = pdfDocument(buf);
      if (!pdf.ok) return Object.assign(pdf, { docType, kind: 'pdf', source: Object.assign(meta, { chars: pdf.chars || 0, pages: pdf.pageCount || 0, unmapped: pdf.unmapped || 0, fontsResolved: pdf.fontsResolved || 0, missingFonts: pdf.missingFonts || [] }) });
      const lines = [];
      for (const page of pdf.pages) {
        for (const l of page.lines) lines.push({ text: l.text, cells: l.cells, y: l.y, page: page.index });
      }
      const chars = lines.reduce((s, l) => s + l.text.length, 0);
      if (chars === 0) {
        return Object.assign(
          fail('NO_TEXT_LAYER', '没有文本层', '该 PDF 抽不到任何文字（多为扫描件），请给原文档或带文本层的 PDF。'),
          { docType, kind: 'pdf', source: meta }
        );
      }
      return Object.assign(assemble('pdf', lines, Object.assign(meta, { pages: pdf.pageCount, chars }), docType, wantText), { docType });
    }

    if (format === 'docx') {
      const lines = docxLines(buf);
      if (!lines || !lines.length) {
        return Object.assign(fail('NO_TEXT_LAYER', '没有正文', 'docx 里读不到正文段落（可能是空文档或结构异常）。'), { docType, kind: 'docx', source: meta });
      }
      const chars = lines.reduce((s, l) => s + l.text.length, 0);
      if (chars === 0) return Object.assign(fail('NO_TEXT_LAYER', '没有正文', 'docx 正文里没有文字。'), { docType, kind: 'docx', source: meta });
      return Object.assign(assemble('docx', lines, Object.assign(meta, { chars, rows: lines.length }), docType, wantText), { docType });
    }

    if (format === 'xlsx') {
      const rows = xlsxRows(buf);
      if (!rows || !rows.length) {
        return Object.assign(fail('NO_CONTENT', '没有表格内容', 'xlsx 里读不到非空单元格。'), { docType, kind: 'xlsx', source: meta });
      }
      const lines = rowsToLines(rows);
      const chars = lines.reduce((s, l) => s + l.text.length, 0);
      if (chars === 0) return Object.assign(fail('NO_CONTENT', '没有表格内容', 'xlsx 里没有非空单元格。'), { docType, kind: 'xlsx', source: meta });
      return Object.assign(assemble('xlsx', lines, Object.assign(meta, { chars, rows: rows.length, sheet: 'sheet1' }), docType, wantText), { docType });
    }

    if (format === 'csv') {
      const rows = csvRows(buf);
      if (!rows || !rows.length) {
        return Object.assign(fail('NO_CONTENT', '没有表格内容', 'CSV 里读不到非空行。'), { docType, kind: 'csv', source: meta });
      }
      const lines = rowsToLines(rows);
      const chars = lines.reduce((s, l) => s + l.text.length, 0);
      return Object.assign(assemble('csv', lines, Object.assign(meta, { chars, rows: rows.length }), docType, wantText), { docType });
    }

    return Object.assign(
      fail('UNKNOWN_FORMAT', '格式不支持', `认不出这个文件的格式（扩展名 ${ext || '无'}）。本轮只支持 PDF / .docx / .xlsx / .csv。`),
      { docType, kind: format || 'unknown', source: meta }
    );
  } catch (err) {
    // 错误隔离：解析器内部抛错不许冒到主进程顶层
    return Object.assign(
      fail('PARSE_ERROR', '解析失败', `解析过程中出错：${err && err.message ? err.message : String(err)}`),
      { docType }
    );
  }
}

/* ---------- #206 图片入口（异步） ---------- */

/**
 * 图片来件 → 候选字段 JSON。永不抛错，一切异常收成 ok:false + 中文原因。
 *
 * @param {string} filePath
 * @param {'quote'|'pi'} targetDocType
 * @param {boolean} wantText 是否把 OCR 原文一起带回去（供 buildRawText / 证据核对）
 * @param {{readImageText?:Function}} deps 主进程注入的 OCR 读取器
 */
async function parseImageImport(filePath, targetDocType, wantText, deps) {
  const docType = targetDocType === 'pi' ? 'pi' : 'quote';
  const attach = (result, extra) => Object.assign(result, { docType, kind: 'image' }, extra || {});
  try {
    const p = text(filePath);
    if (!p) return attach(fail('NO_PATH', '没有文件路径', '没有拿到文件路径。'));

    /* 限额与文本通道完全一致（MAX_BYTES），不为图片单独放大。 */
    let stat;
    try {
      stat = fs.statSync(p);
    } catch {
      return attach(fail('NOT_FOUND', '找不到文件', '文件不存在或已被移动，请重新选择。'));
    }
    if (!stat.isFile()) return attach(fail('NOT_FILE', '不是文件', '选中的不是一个文件。'));
    if (stat.size === 0) return attach(fail('EMPTY_FILE', '文件是空的', '文件大小为 0，没有可解析内容。'));
    if (stat.size > MAX_BYTES) {
      return attach(
        fail('TOO_LARGE', '文件过大', `图片 ${(stat.size / 1048576).toFixed(1)} MB，超过 ${MAX_BYTES / 1048576} MB 上限。`)
      );
    }

    const readImageText = deps && typeof deps.readImageText === 'function' ? deps.readImageText : null;
    if (!readImageText) {
      /* 没接线就明说，不许"看起来支持了"。同步入口 parseImportFile 也是这个口径。 */
      return attach(
        fail(
          'IMAGE_NOT_WIRED',
          '图片识别未接线',
          '当前进程没有接入图片文字识别（需要主进程注入 OCR 读取器），图片来件暂不可用。'
        )
      );
    }

    let read = null;
    try {
      read = await readImageText(p);
    } catch (error) {
      /* OCR 进程崩了/超时：隔离在本文件内，不冒到 IPC 顶层 */
      read = { ok: false, code: 'OCR_ERROR', message: String((error && error.message) || error) };
    }
    if (!read || read.ok !== true) {
      return attach(
        fail(
          (read && read.code) || 'IMAGE_UNREADABLE',
          (read && read.reason) || '图片读不出来',
          (read && read.message) || '这张图片读不出来，换一张或先转成 jpg / png。'
        )
      );
    }

    const blocks = Array.isArray(read.blocks) ? read.blocks : [];
    /* 先分行，再拆掉「标签表头行」——见 stripLabelOnlyRows 的注释（真机踩过的错值）。 */
    const lines = stripLabelOnlyRows(blocksToOcrLines(blocks));
    const chars = lines.reduce((sum, line) => sum + line.text.length, 0);
    const meta = {
      format: 'image',
      file: path.basename(p),
      bytes: stat.size,
      pages: 1,
      chars,
      rows: lines.length,
      fieldTableVersion: tplFields.VERSION,
      width: Number(read.width) || null,
      height: Number(read.height) || null,
      ocrWords: Number(read.ocr) || 0,
      ocrBlocks: Number(read.recognised) || blocks.filter((block) => squash(block && block.label)).length,
    };

    /* 空结果判定（① 一张图里压根没有文字）：给结构化原因，不抛错。 */
    if (!lines.length) {
      return attach(
        fail(
          'IMAGE_NO_TEXT',
          '图片里没有文字',
          '这张图里认不出任何文字（可能是照片、纯图形，或分辨率太低）。请给单据截图，或直接给原文档。'
        ),
        { source: meta }
      );
    }

    /* 空结果判定（② 有字但明显不是一份单据）：不送 AI。
     * 理由写在这里而不是藏在注释里——面板会把 message 原样印给用户看。 */
    if (lines.length < MIN_OCR_LINES || chars < MIN_OCR_CHARS) {
      return attach(
        fail(
          'IMAGE_NOT_A_DOCUMENT',
          '这张图不像单据',
          `图片里只认出 ${lines.length} 行、${chars} 个字，判定为非单据或识别失败。为避免被"补全"出不存在的字段，未送 AI 识别。`
        ),
        { source: meta }
      );
    }

    /* 到这里就是「像一份单据」：走与文本通道完全相同的装配与字段识别。 */
    return attach(assemble('image', lines, meta, docType, wantText), { source: meta });
  } catch (err) {
    return attach(
      fail('PARSE_ERROR', '解析失败', `解析图片过程中出错：${err && err.message ? err.message : String(err)}`)
    );
  }
}

/**
 * 异步统一入口：图片走 OCR，其余格式原样交给同步的 parseImportFile。
 * 文本格式的行为**逐字节不变**（直接委派，不做任何包装），
 * 所以 #147/#168 已有的断言不受影响；图片只有走这个入口才可用。
 */
async function parseImportFileAsync(filePath, targetDocType, wantText, deps) {
  const p = text(filePath);
  const ext = p ? path.extname(p).toLowerCase() : '';
  if (!IMAGE_EXT.has(ext)) return parseImportFile(filePath, targetDocType, wantText);
  return parseImageImport(filePath, targetDocType, wantText, deps);
}

/* ===================================================================== *
 * #168 导入 AI 结构化通道
 *
 * 背景：本地解析器（本文件上半部分，71 KB）全靠正则猜字段，明细**恒 0 行**——
 * 因为 tpl-fields 里明细全部 aiExtract:false，而 aiKeys() 第一行就 return 掉非 doc scope。
 * 本块给导入单独接一条 AI 通道，用自己的 schema（tpl-fields.importDocKeys/importItemKeys），
 * 不动 aiExtract、不动 aiKeys()、不动模板 AI 那条线。
 *
 * 三条不可让的边界（口径 §0.1 / §6）：
 *   H1 只有最后一条 user 消息会被转发 → 指令 + 键表 + 格式全写进**同一个**字符串；
 *      buildAiPrompt() 的返回值就是那条消息本身。
 *   H2 通道只吃纯文本 → #206 起图片先经本地 OCR 变成 lines 再进来（parseImportFileAsync），
 *     送到这里的**永远还是纯文本**；同步入口 parseImportFile 仍旧拒图
 *     且**不假装能识图**（它没法 await OCR）。
 *   H3 DeepSeek 兜底没有 credit 字段 → 这里 credit 一律留 null，由面板印「不适用（自费通道）」，
 *      绝不给 0（0 会被读成免费，实际在花用户的 API 钱）。
 *   H4 超长会被截断 → 超过 AI_MAX_CHARS 不硬塞，整份降级并说明，避免半份单据被当完整结果。
 *
 * 一条设计判断（§1.1）：**置信度不让 AI 自评**。AI 只输出内容 + evidence，
 * 本地做逐字子串校验；找不到就判低。这是唯一可执行的防编造闸门。
 * ===================================================================== */

/* 正文上限：DEEPSEEK_MAX_CHARS = 240000 是整条请求的字符预算，留给提示词与回复余量。
 * 超过就不送，整份降级（H4：宁可让人换文件，也不给一份看起来完整的结果）。 */
const AI_MAX_CHARS = 180000;

/* 单位白名单 = i18n/terms.json「单位」组四概念 × 六语的并集（§2-4）。
 * 不认识的单位判低但**保留原样**——报关口径不许替客户改单位。 */
let UNIT_SET = null;
function unitWhitelist() {
  if (UNIT_SET) return UNIT_SET;
  const out = new Set();
  /* #168 实测：真实 PI 的明细列头是「Total Quantity (Vehicle)」，模型照抄出 unit="Vehicle"，
   * 被白名单判不认识 → 整行判低。vehicle/truck 是干净英文单位写法，补进兜底表。
   * （是否作为正式概念进 i18n/terms.json 的「单位」组、要不要六语，属口径组的事，我在这不擅自加。） */
  ["vehicle", "vehicles", "truck", "trucks"].forEach((u) => out.add(u));
  try {
    const terms = require('../i18n/terms.json');
    const group = (terms && terms.groups && terms.groups['单位']) || {};
    for (const concept of Object.keys(group)) {
      for (const lang of Object.keys(group[concept] || {})) {
        String(group[concept][lang] || '')
          .split('/')
          .forEach((piece) => {
            const v = squash(piece).toLowerCase();
            if (!v) return;
            out.add(v);
            out.add(v.replace(/\.$/, '')); // «шт.» 与 «шт» 视为同一个
          });
      }
    }
  } catch {
    /* 词表读不到就退到最小集合，不抛错：少判几行白名单总比整条导入挂掉强 */
  }
  ['pc', 'pcs', 'unit', 'units', 'set', 'sets', 'ton', 'tons', 'mt', 'kg', 'lot'].forEach((v) => out.add(v));
  UNIT_SET = out;
  return out;
}

function unitWhitelisted(raw) {
  const v = squash(raw).toLowerCase();
  if (!v) return false;
  return unitWhitelist().has(v) || unitWhitelist().has(v.replace(/\.$/, ''));
}

/* 空白归一：evidence 与正文都过一遍，换行/多个空格不影响逐字匹配；
 * 但**不做任何同义词替换**——归一只能消空白，不能把改写过的句子变成「找得到」。 */
function squashAll(value) {
  return text(value).replace(/\s+/g, ' ').trim();
}

/** 行流 → 送给 AI 的纯文本。与 evidence 校验用的是**同一份**，这样才比得上。 */
function buildRawText(lines) {
  const list = Array.isArray(lines) ? lines : [];
  return list
    .map((line) => squash(line && line.text != null ? line.text : ''))
    .filter(Boolean)
    .join('\n');
}

const DOC_TYPE_ENUM = ['pi', 'quote', 'commercial_invoice', 'packing_list', 'sales_contract', 'unknown'];

/**
 * 组装提示词。返回值**就是**那条唯一的 user 消息（H1：system 送不出去）。
 * 键名不手抄，从 tpl-fields 取——两处一旦分叉，会出现「AI 返回一个落不下的键」。
 */
function buildAiPrompt(rawText, docType, source) {
  const docKeys = tplFields.importDocKeys().join(', ');
  const itemKeys = tplFields.importItemKeys().join(', ');
  const body = text(rawText);
  /* #206：图片来件的正文是 OCR 结果，必须**在提示词里说清**。
   * 不说清的后果是模型按"常见单据长什么样"把认不清的字段补全——图片没有文本层可按字比对，
   * 编出来的值还能骗过 evidence 闸（只要它把这句也编进 evidence 里）。
   * 文本通道（source 缺省）的提示词逐字不变，避免 #168 的断言出现无意义漂移。 */
  const image = source === 'image';
  const rules = [
    '2) 每个值写成 {"value":"...","evidence":"该值在原文中的原句片段"}。evidence 必须逐字摘自原文。',
    '3) 认到但上面没有对应键的内容，放进 unmapped：[{"label":"原文标签","value":"...","evidence":"..."}]。',
    '4) 单号、合计、定金、尾款、卖方名称一律**不要**放进 fields，放 unmapped。',
    '5) 缺失就写 ""，禁止写 null、"N/A"、"未填写"、"—"。',
    '6) 所有值都用字符串，保留原文数字写法（不要帮我算）。',
    '7) 明细行一行一个对象；原文是合并单元格的，按"品名+数量+单价+金额"落成一行；无法判断归属的不要猜。',
    '8) 只输出这样的 JSON：{"docType":"...","fields":{...},"items":[...],"unmapped":[...],"truncated":false}',
    '   docType 取 ' + DOC_TYPE_ENUM.join(' | '),
    '9) 本次目标单据类型是 "' + (docType === 'pi' ? 'pi' : 'quote') + '"，但请按来件实际内容判断 docType。',
  ];
  if (image) {
    rules.push(
      '10) 这段正文是**图片 OCR 的结果**，可能认错字、漏字、错行。只写你能在正文里逐字找到的内容；',
      '    认不准的字段一律写 ""，**禁止**按常见单据格式推测补全（例如原文没有单价就不要填单价）。',
      '    数字、单号、日期尤其要照抄，不要"修正"成看起来合理的样子。'
    );
  }
  return [
    image
      ? '你是外贸单据字段抽取器。下面是一份单据**截图经本地 OCR 得到的纯文本**（可能有错行、缺字、认错的字）。'
      : '你是外贸单据字段抽取器。下面是一份单据的纯文本（由本地从 PDF/Word/Excel 抽出，可能有错行、缺字）。',
    '严格按格式输出 JSON，不要解释、不要 markdown 代码块。',
    '',
    '规则：',
    '1) 字段名只能用这些规范键：',
    '   文档级 ' + docKeys,
    '   明细级 ' + itemKeys,
    /* 2)–9) 在 rules 里；图片多一条 10)。文本通道拼出来的字符串与改前逐字一致。 */
    ...rules,
    '',
    '原文：',
    '<<<',
    body,
    '>>>',
  ].join('\n');
}

/**
 * 严格 JSON 解析。允许的宽容只有三件（都会留痕，不假装模型很规矩）：
 *   ① 去掉 BOM；② 去掉最外层的一对 markdown 代码围栏；③ 去掉对象前后的说明文字。
 * 解析不了就返回 ok:false + 原始报错，由调用方降级——**不做正则猜字段**。
 */
function parseAiJson(reply) {
  let s2 = text(reply).replace(/^\uFEFF/, '').trim();
  if (!s2) return { ok: false, reason: '返回内容为空' };
  let fenced = false;
  const fence = /^\x60\x60\x60(?:json)?\s*([\s\S]*?)\s*\x60\x60\x60$/i.exec(s2);
  if (fence) {
    s2 = fence[1].trim();
    fenced = true;
  }
  let sliced = false;
  const first = s2.indexOf('{');
  const last = s2.lastIndexOf('}');
  if (first >= 0 && last > first && (first > 0 || last < s2.length - 1)) {
    s2 = s2.slice(first, last + 1);
    sliced = true;
  }
  let data;
  try {
    data = JSON.parse(s2);
  } catch (error) {
    return { ok: false, reason: String((error && error.message) || error), fenced, sliced };
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false, reason: '顶层不是对象', fenced, sliced };
  }
  return { ok: true, data, fenced, sliced };
}

/* 「证据在不在正文里」：逐字子串，只做空白归一。1 个字符的片段不算证据（太容易撞上）。 */
function evidenceFound(evidence, hay) {
  const needle = squashAll(evidence);
  if (needle.length < 2) return false;
  return hay.indexOf(needle) >= 0;
}

/** 单个值是 {value, evidence} 还是裸字符串，两种都收（本地通道给的是裸字符串）。 */
function cell(raw) {
  if (raw == null) return { value: '', evidence: '' };
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return { value: squash(raw.value), evidence: squash(raw.evidence) };
  }
  return { value: squash(raw), evidence: '' };
}

/**
 * 单据级三档（§3.1/§3.2/§3.3-⑧）。
 * 判序固定：空 → 低（依据找不到）→ 中（没有依据）→ 高。
 * 注意 evidence 为空**最高只能中**（§1.2），这是契约里唯一允许的「没依据也算可用」。
 */
function docStateOf(value, evidence, hay) {
  const v = squash(value);
  if (!v) return { state: 'none', why: 'empty' };
  const ev = squash(evidence);
  if (!ev) return { state: 'medium', why: 'no-evidence' };
  if (!evidenceFound(ev, hay)) return { state: 'low', why: 'evidence-not-found' };
  return { state: 'high', why: '' };
}

/* ⑦ 汇总行不得当明细（中英六语常见写法） */
const SUMMARY_ROW_RE = /(^|\s)(合计|总计|小计|求和|total|subtotal|sub-total|grand\s*total|sum)(\s|$|[:：])/i;

/** §2.1 容差：分位 + 「单价先取整到分再乘」的累积误差。 */
function amountTolerance(qty) {
  return Math.max(0.02, 0.005 * Number(qty || 0) + 0.01);
}

/**
 * 明细行置信度（§3.1-5 / §3.3 逐条）。
 * 返回 { conf, reasons[], amountMismatch, diff }。reasons 是给人看的判低理由，不编。
 */
function judgeItem(row, hay) {
  const reasons = [];
  const description = squash(row.description);
  const unit = squash(row.unit);
  const qty = row.qty;
  const unitPrice = row.unitPrice;
  const amount = row.amount;

  /* ⑦ 汇总行 */
  if (description && SUMMARY_ROW_RE.test(description)) reasons.push('summary-row');

  /* ⑧ evidence 逐字校验：品名/规格/数量/单价/金额 五项，缺依据的只降不判低。
   * 注意：**没有值的字段不要求依据** —— 空值不是错（§2.2-⑤、#136「空值不打印」），
   * 要求一个空字段也带 evidence，只会把正常行无谓压到「中」。 */
  const hasValue = {
    description: Boolean(squash(row.description)),
    spec: Boolean(squash(row.spec)),
    qty: qty !== null,
    unitPrice: unitPrice !== null,
    amount: amount !== null,
  };
  const noEvidence = [];
  for (const key of ['description', 'spec', 'qty', 'unitPrice', 'amount']) {
    if (!hasValue[key]) continue;
    const ev = squash((row.evidence || {})[key]);
    if (!ev) {
      noEvidence.push(key);
      continue;
    }
    if (!evidenceFound(ev, hay)) reasons.push('evidence-not-found:' + key);
  }

  /* ④ 数量/单价必须 > 0 */
  if (qty === null || !(qty > 0)) reasons.push('qty-invalid');
  if (unitPrice === null || !(unitPrice > 0)) reasons.push('unitPrice-invalid');

  /* ③⑥ 有金额但缺构成 */
  if (amount !== null && (qty === null || unitPrice === null)) reasons.push('amount-without-parts');

  /* ② 金额不自洽：只判、只告警，**绝不反推改数** */
  let amountMismatch = false;
  let diff = 0;
  if (amount !== null && qty !== null && unitPrice !== null && qty > 0 && unitPrice > 0) {
    diff = Math.abs(amount - Math.round(qty * unitPrice * 100) / 100);
    const tol = amountTolerance(qty);
    if (diff > tol) {
      amountMismatch = true;
      reasons.push('amount-mismatch');
    }
  }

  /* ① 单位不认识 → 低，但原样保留 */
  if (unit && !unitWhitelisted(unit)) reasons.push('unit-unclear');

  let conf;
  if (reasons.length) conf = 'low';
  else if (noEvidence.length) conf = 'medium';
  else if (!unit) conf = 'medium'; // §3.1-5：单位不在白名单内（含空）拿不到「高」
  else conf = 'high';

  return { conf, reasons, amountMismatch, diff };
}

/* 标签级 NEVER_ADOPT 兜底：模型给的 label 常是中文/原文写法（「Invoice No.」「合计金额」），
 * canonical 归不了。这只影响**不采纳**判定，不影响任何可编辑字段。 */
const NEVER_LABEL_RE = [
  [/单号|单据号|发票号|合同号|proforma\s*invoice\s*no|invoice\s*(no|number)|pi\s*(no|number)|document\s*(no|number)|quote\s*(no|number)/i, 'docNo'],
  /* #168 实测漏网两例：来件写「CIF Total (Tanga Port, Tanzania) 7860$」与「70% FINAL PAYMENT 5502$」，
   * 旧判据要求 total 出现在行首或「grand total/total amount」，于是它们掉进 unmapped，
   * 而 unmapped 是可一键补录的——那就等于给「采纳来件合计/尾款」开后门（口径 §4）。
   * \btotal\b 不会命中 subtotal（sub|total 之间没有词边界）。 */
  [/(^|\s)(合计|总计|总金额|金额合计|grand\s*total|total\s*amount)|\btotal\b/i, 'total'],
  [/定金|deposit/i, 'deposit'],
  [/尾款|余款|balance|final\s*payment/i, 'balance'],
  [/卖方|供货方|seller|supplier|beneficiary/i, 'seller'],
];
function neverAdoptByLabel(label) {
  const raw = squash(label);
  if (!raw) return '';
  for (const [re, key] of NEVER_LABEL_RE) {
    if (re.test(raw)) return key;
  }
  return '';
}

/** NEVER_ADOPT 的告警码，与 makeSink.pushIgnored 保持同一套写法 */
function neverAdoptCode(key) {
  if (key === 'docNo') return 'DOCNO_NOT_ADOPTED';
  if (key === 'seller') return 'SELLER_NOT_IMPORTED';
  return 'NEVER_ADOPTED';
}

/**
 * 把 AI 的 JSON 落成候选字段。AI 只提供内容；**置信度、去留、落哪个键，全在本地判**。
 * AI 自带的任何 confidence 字段在这里被无视（§6-⑤）。
 */
/** 买方专属的四项：联系人/地址/邮箱/电话。它们必须有分区依据才许填。 */
const BUYER_ZONE_KEYS = new Set(['buyerContact', 'buyerAddress', 'buyerEmail', 'buyerPhone']);

/**
 * 这条依据落在哪个区块？
 * 判据（按优先级）：
 *   1) 依据之前最近的买方锚 / 卖方锚，谁更近算谁；
 *   2) 都没有：若全篇存在买方锚且依据在它之前 → seller（外贸单据卖方在抬头，先出现）；
 *   3) 仍然判不出 → '' （分区不明，调用方按拒收处理，不许猜）。
 * 只用于**拒收越区值**，不用于给字段赋值。
 */
function zoneOf(rawText, evidence) {
  const hay = String(rawText || '').toLowerCase();
  const needle = String(evidence || '').trim().toLowerCase();
  if (!hay || !needle) return '';
  const at = hay.indexOf(needle);
  if (at < 0) return '';
  let bestBuyer = -1;
  for (const a of BUYER_ZONE_ANCHORS) {
    const i = hay.lastIndexOf(a, at);
    if (i > bestBuyer) bestBuyer = i;
  }
  let bestSeller = -1;
  for (const a of SELLER_ZONE_ANCHORS) {
    const i = hay.lastIndexOf(a, at);
    if (i > bestSeller) bestSeller = i;
  }
  if (bestSeller > bestBuyer && bestSeller >= 0) return 'seller';
  if (bestBuyer >= 0) return 'buyer';
  /* 全篇第一个买方锚点：在它之前的都算卖方/抬头区 */
  let firstBuyer = -1;
  for (const a of BUYER_ZONE_ANCHORS) {
    const i = hay.indexOf(a);
    if (i >= 0 && (firstBuyer < 0 || i < firstBuyer)) firstBuyer = i;
  }
  if (firstBuyer >= 0 && at < firstBuyer) return 'seller';
  return '';
}

function applyAiReply(data, rawText, docType, local) {
  const hay = squashAll(rawText);
  const fields = {};
  const confidence = {};
  const sources = {};
  const warnings = [];
  const ignored = [];
  const unmapped = [];

  const docKeys = new Set(tplFields.importDocKeys());
  const itemKeys = new Set(tplFields.importItemKeys());
  const stats = { checked: 0, failed: 0 };

  const rawFields = data && data.fields && typeof data.fields === 'object' ? data.fields : {};
  for (const rawKey of Object.keys(rawFields)) {
    const entry = cell(rawFields[rawKey]);
    if (!entry.value) continue;

    /* 依据统计：给「大面积编造就整份降级」用（§5.1 第三个触发点） */
    if (entry.evidence) {
      stats.checked += 1;
      if (!evidenceFound(entry.evidence, hay)) stats.failed += 1;
    }

    const canon = canonical(rawKey);

    /* 单号/合计/定金/尾款/卖方：来件几乎一定带，判据写在落表侧（A4、A13–A15）。
     * **必须先于「在不在 schema 里」判** —— 这几个键故意不在导入 schema 的 doc 列表里，
     * 若先走 schema 判据，它们会掉进 unmapped；而 unmapped 是「可一键补录」的，
     * 那就等于给「采纳来件单号」开了后门（口径 §4 明令禁止）。 */
    if (canon && isNeverAdopt(canon)) {
      const reason = NEVER_ADOPT.get(canon);
      ignored.push({ key: canon, value: entry.value, reason, source: { kind: 'ai', snippet: entry.evidence }, confidence: 'low' });
      warnings.push({ code: neverAdoptCode(canon), key: canon, value: entry.value, message: canon + ' 未采纳：' + reason });
      continue;
    }

    /* 不在字段表 / 表外键：不落表，进 unmapped（认到了但没键，不许静默丢） */
    if (!canon || (!docKeys.has(canon) && !itemKeys.has(canon))) {
      const never = neverAdoptByLabel(rawKey);
      if (never) {
        ignored.push({ key: never, value: entry.value, reason: NEVER_ADOPT.get(never), source: { kind: 'ai', snippet: entry.evidence }, confidence: 'low' });
        warnings.push({ code: neverAdoptCode(never), key: never, value: entry.value, message: never + ' 未采纳：' + NEVER_ADOPT.get(never) });
        continue;
      }
      unmapped.push({ label: rawKey, value: entry.value, evidence: entry.evidence, reason: 'NO_SLOT' });
      continue;
    }

    /* 明细键跑到 fields 里：归 unmapped，不往单据级槽位塞 */
    if (!docKeys.has(canon)) {
      unmapped.push({ label: rawKey, value: entry.value, evidence: entry.evidence, reason: 'NO_SLOT' });
      continue;
    }

    /* #170 P0：买方四项必须有分区依据。evidence 命中只证明「这句话在正文里」，
     * 不证明「它在买方区」。真实 PI 的卖方块开头是公司名（没有 From/Seller 标签），
     * 「Contact： Racyn Zhai」在卖方块里却被填进 buyerContact —— 那是我方业务员，
     * 印到 PI 上发给客户就是事故。落在卖方区或判不出区 → 拒收。 */
    if (BUYER_ZONE_KEYS.has(canon)) {
      const zone = zoneOf(rawText, entry.evidence || entry.value);
      if (zone !== 'buyer') {
        warnings.push({
          code: 'ZONE_REJECTED',
          key: canon,
          value: entry.value,
          message: canon + ' 的依据落在' + (zone === 'seller' ? '卖方' : '无法判定的')
            + '区（没有 Buyer / Invoice to / Consignee 作为分区依据），为免把卖方的人填进买方，按认不到处理',
        });
        continue;
      }
    }

    let value = entry.value;
    let state = docStateOf(value, entry.evidence, hay).state;

    if (canon === 'date' || canon === 'validity') {
      const d = normaliseDate(value);
      if (!d) {
        /* #170 P1：有效期在来件里常写成「7 days / 30 days / 15 天」，这是常规写法不是脏数据。
         * 日期字段仍严格（不可识别就不猜），但 validity 原样收下判「中」——
         * 既保住这条信息，又不假装它是校准过的日期。等 #167 出正式口径再收紧。 */
        if (canon === 'validity') {
          warnings.push({ code: 'VALIDITY_NOT_DATE', key: canon, value, message: 'validity 的值「' + value + '」不是日期，按原样收下并判「中」（可能是天数写法）' });
          if (state === 'high') state = 'medium';
        } else {
          warnings.push({ code: 'VALUE_INVALID', key: canon, value, message: canon + ' 的值「' + value + '」不是可识别日期，按认不到处理、留空（§3.4 不猜）' });
          continue;
        }
      } else {
        value = d; // 日期转 ISO 属允许的无损归一（§3.1），不因此降档
      }
    }

    if (canon === 'currency') {
      const c = currencyOf(value);
      if (!c) {
        warnings.push({ code: 'CURRENCY_SYMBOL_ONLY', key: canon, value, message: '来件币种写作「' + value + '」，不是干净的 3 字母代码，不予采纳（A10）' });
        continue;
      }
      value = c;
      if (state === 'medium' && entry.evidence) state = 'high';
    }

    const outKey = outKeyFor(canon, docType);
    if (fields[outKey] !== undefined) {
      if (String(fields[outKey]) !== String(value)) {
        warnings.push({ code: 'CONFLICT', key: outKey, value, message: outKey + ' 出现多个不同值：已取首个「' + fields[outKey] + '」，另一个「' + value + '」留作冲突候选' });
      }
      continue;
    }

    fields[outKey] = value;
    confidence[outKey] = state;
    sources[outKey] = { kind: 'ai', snippet: entry.evidence };
  }

  /* AI 自报的 unmapped 同样要过 NEVER_ADOPT（§4：这几项不提供补录按钮）。
   * 提示词第 4 条就是让模型把单号/合计/定金/尾款/卖方**放进 unmapped**，
   * 所以这里不过一遍，面板就会给来件单号配一个「补录到备注」的按钮——正是开不了的口子。 */
  const rawUnmapped = Array.isArray(data.unmapped) ? data.unmapped : [];
  for (const entry of rawUnmapped) {
    if (!entry || typeof entry !== 'object') continue;
    const label = squash(entry.label);
    const value = squash(entry.value);
    if (!value && !label) continue;
    const never = canonical(label) && isNeverAdopt(canonical(label)) ? canonical(label) : neverAdoptByLabel(label);
    if (never) {
      if (ignored.some((x) => x.key === never && String(x.value) === String(value))) continue;
      ignored.push({ key: never, value, reason: NEVER_ADOPT.get(never), source: { kind: 'ai', snippet: squash(entry.evidence) }, confidence: 'low' });
      warnings.push({ code: neverAdoptCode(never), key: never, value, message: never + ' 未采纳：' + NEVER_ADOPT.get(never) });
      continue;
    }
    unmapped.push({ label, value, evidence: squash(entry.evidence), reason: 'NO_SLOT' });
  }

  /* ── 明细 ───────────────────────────────────────────────────────── */
  const rawItems = Array.isArray(data.items) ? data.items : [];
  const items = [];
  const itemConfidence = [];
  let mixedCurrency = false;
  const docCurrency = String(fields.currency || (local && (local.fields || {}).currency) || '').trim();

  for (let index = 0; index < rawItems.length; index += 1) {
    const rawItem = rawItems[index] && typeof rawItems[index] === 'object' ? rawItems[index] : {};
    const description = cell(rawItem.description).value;
    const spec = cell(rawItem.spec).value;
    const unit = cell(rawItem.unit).value;
    const hsCode = cell(rawItem.hsCode).value;
    const remarks = cell(rawItem.remarks).value;
    const currCell = cell(rawItem.currency);
    const qty = toNumber(cell(rawItem.qty).value);
    const unitPrice = toNumber(cell(rawItem.unitPrice).value);
    const amount = toNumber(cell(rawItem.amount).value);

    /* 明细行没有币种槽位（整单一个币种，表头一个 ISO 代码 §2-7）。
     * 来件混用两种币 → 整份判「需人工」，不许假设。 */
    if (currCell.value && docCurrency && currCell.value !== docCurrency) mixedCurrency = true;

    /* 一行都没有品名也没有数字：模型空转给的空对象，直接丢，不占面板行 */
    if (!description && qty === null && unitPrice === null) continue;

    const evidence = {
      description: cell(rawItem.description).evidence,
      spec: cell(rawItem.spec).evidence,
      qty: cell(rawItem.qty).evidence,
      unit: cell(rawItem.unit).evidence,
      unitPrice: cell(rawItem.unitPrice).evidence,
      amount: cell(rawItem.amount).evidence,
      hsCode: cell(rawItem.hsCode).evidence,
    };

    const judged = judgeItem({ description, spec, unit, qty, unitPrice, amount, evidence }, hay);

    if (judged.amountMismatch) {
      warnings.push({
        code: 'AMOUNT_MISMATCH',
        key: 'items',
        value: amount,
        message: '第 ' + (index + 1) + ' 行：来件金额 ' + amount + ' ≠ 数量×单价 ' + Math.round(qty * unitPrice * 100) / 100 + '（差 ' + Math.round(judged.diff * 100) / 100 + '）。只写数量与单价，金额由系统重算，不反推改数',
      });
    }

    /* 明细备注没有行级槽位（§2-8）→ unmapped，可一键补录到文档级备注。不许静默丢。 */
    if (remarks) {
      unmapped.push({ label: '明细第 ' + (index + 1) + ' 行备注', value: remarks, evidence: cell(rawItem.remarks).evidence, reason: 'NO_SLOT', target: 'remarks' });
    }

    items.push({
      description,
      spec,
      qty: qty === null ? '' : qty,
      unit,
      unitPrice: unitPrice === null ? '' : unitPrice,
      /* 金额只作校验与显示，**不落表**：两侧都是现算的（pi.js:965 / quote.js:1129-1132） */
      amount: amount === null ? '' : amount,
      amountMismatch: judged.amountMismatch,
      diff: judged.amountMismatch ? Math.round(judged.diff * 100) / 100 : '',
      currency: currCell.value,
      remarks,
      hsCode,
      conf: judged.conf,
      reasons: judged.reasons,
    });
    itemConfidence.push(judged.conf);
  }

  if (mixedCurrency) {
    warnings.push({
      code: 'CURRENCY_MIXED',
      key: 'items',
      value: docCurrency,
      message: '来件明细里出现与整单不同的币种，整份判「需人工」：明细行没有币种槽位（§2-7），不假设归属',
    });
    /* ⑤ 币种混用 → 明细行统一判低，不许升 */
    for (const item of items) {
      item.conf = 'low';
      item.reasons = (item.reasons || []).concat('currency-mixed');
    }
    for (let i = 0; i < itemConfidence.length; i += 1) itemConfidence[i] = 'low';
  }

  /* ── 与本地结果合并：AI 赢，本地补空 ─────────────────────────────── */
  const localFields = (local && local.fields) || {};
  const localConf = (local && local.confidence) || {};
  const localSources = (local && local.sources) || {};
  for (const key of Object.keys(localFields)) {
    if (key === 'items') continue;
    if (fields[key] !== undefined) {
      if (String(fields[key]) !== String(localFields[key])) {
        warnings.push({
          code: 'MERGE_CONFLICT',
          key,
          value: localFields[key],
          message: key + '：AI 给「' + fields[key] + '」，本地规则给「' + localFields[key] + '」，已取 AI 值，本地值留作候选',
        });
      }
      continue;
    }
    fields[key] = localFields[key];
    confidence[key] = localConf[key] || 'medium';
    sources[key] = localSources[key] || { kind: 'local' };
  }

  if (items.length) {
    fields.items = items;
    confidence.items = itemConfidence.every((c) => c === 'high') ? 'high' : (itemConfidence.some((c) => c === 'medium') ? 'medium' : 'low');
    sources.items = { kind: 'ai', count: items.length };
  } else if (Array.isArray(localFields.items) && localFields.items.length) {
    /* AI 一行没给出时沿用本地规则的行（不退回 0 行），并如实标成本地来源 */
    fields.items = localFields.items;
    confidence.items = localConf.items || 'medium';
    sources.items = localSources.items || { kind: 'local' };
  }

  /* 认到但没落表的本地字段（NO_SLOT 买方等）也要带出去，面板合并展示 */
  const localWarnings = Array.isArray(local && local.warnings) ? local.warnings : [];
  for (const w of localWarnings) {
    if (!w) continue;
    if (w.code === 'NO_SLOT' || w.code === 'AMOUNT_RECOMPUTED' || w.code === 'UNIT_UNCLEAR') warnings.push(w);
  }
  const localIgnored = Array.isArray(local && local.ignored) ? local.ignored : [];
  for (const entry of localIgnored) {
    if (!entry) continue;
    if (ignored.some((x) => x.key === entry.key && String(x.value) === String(entry.value))) continue;
    ignored.push(entry);
  }

  const fieldCount = Object.keys(fields).length;

  return {
    result: {
      ok: fieldCount > 0,
      fields,
      confidence,
      sources,
      warnings,
      ignored,
      unmapped,
      itemConfidence,
      fieldCount,
      code: fieldCount > 0 ? undefined : 'NO_FIELDS',
      reason: fieldCount > 0 ? undefined : 'AI 与本地规则都没有认出可编辑字段',
      message: fieldCount > 0 ? undefined : '能读到文件内容，但 AI 与本地规则都没认出任何一个可编辑字段。',
    },
    evidenceStats: stats,
    mixedCurrency,
  };
}

/**
 * 入口（异步）：本地抽文本 → AI 结构化 → 校验 → 降级。
 *
 * callAi 由主进程注入（那里才拿得到 askAccio 与超时闸），本模块保持纯逻辑、可单测。
 * 返回结构在 #147 契约上**只增不改**：新增 channel / channelLabel / credit / usage /
 * degraded / degradeReason / ms / truncated / unmapped / itemConfidence，老字段一个不动。
 */
async function parseImportFileWithAi(filePath, targetDocType, callAi, deps) {
  const started = Date.now();
  const docType = targetDocType === 'pi' ? 'pi' : 'quote';
  /* #206：改走异步入口 —— 图片要先 OCR 再进来；非图片格式由它原样委派给
   * parseImportFile，行为与改前逐字节一致。deps 由主进程注入（readImageText）。 */
  const local = await parseImportFileAsync(filePath, docType, true, deps);
  const rawText = typeof local.rawText === 'string' ? local.rawText : '';
  delete local.rawText; // 原文不进 IPC：面板不需要它，别把几十万字符搬来搬去

  const stamp = (extra) =>
    Object.assign({}, local, {
      channel: 'local',
      channelLabel: '本地解析',
      aiEngine: '',
      credit: null,
      creditState: 'unreadable', // #170：降级也算「没拿到可用的积分回读」，不印 0
      usage: null,
      degraded: false,
      degradeReason: '',
      aiError: '',
      truncated: false,
      ms: Date.now() - started,
    }, extra || {});

  const degrade = (reason, extra) => stamp(Object.assign({ degraded: true, degradeReason: reason, aiError: reason }, extra || {}));

  /* 本地完全没读出正文（图片/找不到/无文本层）：没有可送的东西，直接返回本地结果。
   * 这不是「降级」，是本地就失败了——面板走错误分支，原因用本地原文。 */
  if (!rawText.trim()) return stamp({ code: local.code, reason: local.reason, message: local.message });

  if (typeof callAi !== 'function') return degrade('AI 通道未接线');

  if (rawText.length > AI_MAX_CHARS) {
    return degrade('正文 ' + rawText.length + ' 字，超过 AI 通道上限 ' + AI_MAX_CHARS + ' 字，已整份降级为本地解析（不截断硬送，避免半份单据被当成完整结果）');
  }

  const prompt = buildAiPrompt(rawText, docType, local.kind === 'image' ? 'image' : 'text');
  let out;
  try {
    out = await callAi(prompt);
  } catch (error) {
    out = { ok: false, error: String((error && error.message) || error) };
  }
  if (!out || !out.ok) {
    const why = String((out && (out.error || out.reason)) || '未知原因');
    return degrade('AI 通道没有返回结果：' + why, { aiError: why });
  }

  const parsed = parseAiJson(out.text);
  if (!parsed.ok) {
    return degrade('AI 返回的不是合法 JSON：' + parsed.reason, { aiError: parsed.reason, aiRawHead: text(out.text).slice(0, 400) });
  }

  const applied = applyAiReply(parsed.data, rawText, docType, local);

  /* §5.1 第三个触发点：依据大面积找不到 → 整份降级，不给半真半假的结果 */
  if (applied.evidenceStats.checked >= 3 && applied.evidenceStats.failed / applied.evidenceStats.checked > 0.5) {
    return degrade(
      'AI 给出的原文依据有 ' + applied.evidenceStats.failed + '/' + applied.evidenceStats.checked + ' 条在正文里找不到，超过一半，整份降级为本地解析',
      { aiError: 'EVIDENCE_MOSTLY_MISSING' }
    );
  }

  const engine = String(out.engine || 'Accio');
  const channel = engine === 'DeepSeek' ? 'deepseek' : 'accio';

  /* #170 P0：积分三分，本地可判定，不靠服务端配合。
   * 实测：GET /subscription/message-credit 对**任意自编 messageId** 都回 success:true + 全 0
   * （见 audit/run170/credit-probe.json），而我们的 messageId 是客户端自编的
   * yjm-<ts>-<rand>，账务侧认不认它无法自证 —— 所以那个 0 的含义是「查无此账」。
   * 挡法：这一轮 usage.total_tokens > 0 说明 token 真烧了，三个积分值却全 0，物理上不可能，
   * 判「未能回读」（null）；面板据此印「积分未能回读」，不许印 0 冒充。
   * 三种状态：正数/真 0 → 原样（但真 0 必须有 usage 佐证）；查无此账 → null；自费通道 → null。 */
  const totalTokens = Number(out.usage && out.usage.total_tokens);
  const rawCredit = out.credit || null;
  const creditAllZero = Boolean(rawCredit) && !rawCredit.consumed && !rawCredit.refunded && !rawCredit.net;
  const credit = channel === 'deepseek'
    ? null /* H3：自费通道没有积分字段，给 0 会被读成免费 */
    : (creditAllZero && Number.isFinite(totalTokens) && totalTokens > 0 ? null : rawCredit);

  return Object.assign({}, applied.result, {
    kind: local.kind,
    source: local.source,
    docType,
    channel,
    channelLabel: channel === 'deepseek' ? 'DeepSeek' : 'Accio',
    aiEngine: engine,
    /* #170：三分结果直接交给面板，值本身不再二次加工。
     * null 有歧义（自费通道 / 查无此账），面板要分两句印，所以另给 creditState。 */
    credit,
    creditState: channel === 'deepseek' ? 'na' : credit ? 'value' : 'unreadable',
    usage: out.usage || null,
    degraded: false,
    degradeReason: '',
    aiError: '',
    truncated: parsed.data.truncated === true,
    aiJsonSloppy: Boolean(parsed.fenced || parsed.sliced),
    evidence: { checked: applied.evidenceStats.checked, failed: applied.evidenceStats.failed },
    ms: Date.now() - started,
    localFieldCount: local.fieldCount || 0,
    aiFieldCount: Object.keys(applied.result.fields || {}).length,
  });
}

module.exports = {
  parseImportFile,
  /* #206：图片来件的入口。文本格式由它原样委派给 parseImportFile，行为不变。 */
  parseImportFileAsync,
  /* #168 AI 结构化通道：本地抽文本 → AI 出 JSON → 本地判置信度 → 失败降级本地 */
  parseImportFileWithAi,
  /* 纯函数导出，便于单测；不供渲染层直接调用 */
  internals: {
    /* #206：OCR 块 → 行流（纯函数，断言直接喂块，不必起 Electron） */
    blocksToOcrLines,
    stripLabelOnlyRows,
    parseImageImport,
    /* #168：AI 通道的纯函数件，断言直接调，不必起 Electron */
    buildRawText,
    buildAiPrompt,
    parseAiJson,
    applyAiReply,
    docStateOf,
    judgeItem,
    amountTolerance,
    unitWhitelisted,
    evidenceFound,
    zoneOf,
    resolveLabel,
    BUYER_ZONE_KEYS,
    pdfDocument,
    finalizePdfLines,
    parseToUnicodeCMap,
    parseWArray,
    pdfFonts,
    pdfResourceMap,
    pdfDecodeBytes,
    docxLines,
    xlsxRows,
    csvRows,
    zipEntries,
    zipRead,
    collectDocFields,
    extractItems,
    normaliseDate,
    toNumber,
    parseInline,
  },
  NEVER_ADOPT,
  /* CALIBER C2 的单据类型分叉：buyerContact 在报价单侧落 contact、PI 侧落 buyerContact。
   * 导出成纯函数，断言可以直接验分叉，不用去模拟点击。 */
  outKeyFor,
  MAX_BYTES,
  /* #168 */
  AI_MAX_CHARS,
  /* #206：图片底噪闸的两个阈值，断言按同一份常量判，不手抄数字 */
  MIN_OCR_LINES,
  MIN_OCR_CHARS,
};

