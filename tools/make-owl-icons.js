/* 生成猫头鹰图标（16/32/48/128 PNG），纯 Node，无依赖 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

function crc32(buf) {
  let table = crc32.table;
  if (!table) {
    table = crc32.table = new Int32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c;
    }
  }
  let c = -1;
  for (let i = 0; i < buf.length; i += 1) c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodePng(width, height, rgba) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (width * 4 + 1)] = 0;
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const BG = hex('#12352C');
const BODY = hex('#F6A21B');
const FACE = hex('#FFF6E5');
const DARK = hex('#0E2A23');

function draw(size) {
  const buf = Buffer.alloc(size * size * 4);
  const s = size;
  const cx = s / 2;
  const cy = s / 2 + s * 0.03;
  const rOuter = s * 0.46;
  const rBody = s * 0.35;
  const eyeY = cy - s * 0.05;
  const eyeDx = s * 0.135;
  const eyeR = s * 0.115;
  const pupilR = s * 0.055;

  for (let y = 0; y < s; y += 1) {
    for (let x = 0; x < s; x += 1) {
      const px = x + 0.5;
      const py = y + 0.5;
      const i = (y * s + x) * 4;
      // 圆角方块底
      const corner = s * 0.22;
      const dx = Math.max(Math.abs(px - cx) - (s / 2 - corner), 0);
      const dy = Math.max(Math.abs(py - cy) - (s / 2 - corner), 0);
      const inSquare = Math.hypot(dx, dy) <= corner;
      if (!inSquare) {
        buf[i + 3] = 0;
        continue;
      }
      let color = BG;
      buf[i + 3] = 255;
      const dBody = Math.hypot(px - cx, py - cy);
      if (dBody <= rBody) color = BODY;
      // 耳朵
      const earY = cy - rBody * 0.86;
      for (const sign of [-1, 1]) {
        const ex = cx + sign * rBody * 0.62;
        if (Math.hypot(px - ex, py - earY) <= s * 0.095) color = BODY;
      }
      // 眼白
      for (const sign of [-1, 1]) {
        const ex = cx + sign * eyeDx;
        if (Math.hypot(px - ex, py - eyeY) <= eyeR) color = FACE;
      }
      // 瞳孔
      for (const sign of [-1, 1]) {
        const ex = cx + sign * eyeDx;
        if (Math.hypot(px - ex - s * 0.012, py - eyeY) <= pupilR) color = DARK;
      }
      // 喙
      const beakTop = cy + s * 0.045;
      const beakH = s * 0.14;
      const t = (py - beakTop) / beakH;
      if (t >= 0 && t <= 1) {
        const halfW = s * 0.06 * (1 - t);
        if (Math.abs(px - cx) <= halfW) color = DARK;
      }
      // 底部描边留白，避免缩小时糊成一团
      if (dBody > rBody && dBody <= rBody + s * 0.012) color = FACE;
      buf[i] = color[0];
      buf[i + 1] = color[1];
      buf[i + 2] = color[2];
    }
  }
  return encodePng(s, s, buf);
}

const out = path.join(__dirname, '..', 'extensions', 'owl-translate', 'icons');
fs.mkdirSync(out, { recursive: true });
for (const size of [16, 32, 48, 128]) {
  fs.writeFileSync(path.join(out, `owl${size}.png`), draw(size));
  console.log(`owl${size}.png`);
}
