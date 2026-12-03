'use strict';

/*
 * 图片转模板：把一张单据照片/扫描件拆成「版式 + 可编辑字段」。
 *
 * 做法（全部在本机算，不联网、不烧推理）：
 *   1. nativeImage 解出像素，缩到分析用尺寸；
 *   2. 二值化后先抹掉长横线/长竖线（表格框线），再做行投影切出「文字行带」；
 *   3. 每个行带内按竖直空白切列，得到一个个文字块（x/y/w/h 全部换算成百分比）；
 *   4. 用 Windows 自带 OCR（Windows.Media.Ocr）尽力识别每个块的文字；
 *      识别不出来就留空，交给用户手填 —— 绝不编造字段名；
 *   5. 识别到的字样按关键词猜一个绑定字段（Reference No → 单号 等）。
 *
 * 输出的 blocks 直接给渲染进程做「图片底图 + 覆盖字段」用，
 * 所以版式还原是像素级的，不需要重建合并单元格。
 */

const { nativeImage } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MAX_ANALYSIS = 1400;
const INK_THRESHOLD = 152;
const RULE_RATIO = 0.52;
const OCR_TIMEOUT_MS = 25000;

/* ------------------------------ 字段词典 ------------------------------ */

// 顺序有意义：先匹配更具体的，再落到泛化的
const FIELD_RULES = [
  [/(reference|ref)\s*(no|#)|quotation\s*no|quote\s*no|pi\s*no|invoice\s*no|单据号|报价单号|发票号/i, 'docNo'],
  [/(validity|valid\s*until|有效期)/i, 'validity'],
  [/(quotation\s*date|date\b|日期)/i, 'date'],
  [/\bfrom\b|seller|exporter|beneficiary\s*company|卖方|供方|出口商/i, 'seller'],
  [/\bto\b|buyer|consignee|importer|买方|需方|客户/i, 'buyer'],
  [/(amount\s*chargeable|total|grand\s*total|合计|总计|总价)/i, 'total'],
  [/(deposit|down\s*payment|定金|预付)/i, 'deposit'],
  [/(balance|余款|尾款)/i, 'balance'],
  [/(destination|port\s*of\s*destination|目的港|卸货港)/i, 'destination'],
  [/(port\s*of\s*loading|loading\s*port|启运港|装运港)/i, 'portLoading'],
  [/(trade\s*term|price\s*term|incoterm|成交方式|贸易术语)/i, 'tradeTerm'],
  [/(payment|terms?\s*of\s*payment|付款)/i, 'payment'],
  [/(delivery\s*time|shipment\s*time|交货期|装运期)/i, 'delivery'],
  [/(bank|swift|account\s*no|a\/c|开户行|银行)/i, 'bank'],
  [/(quantity|qty|数量)/i, 'qty'],
  [/(unit\s*price|price|单价)/i, 'unitPrice'],
  [/(description|commodity|goods|品名|货物)/i, 'items'],
  [/(remark|declaration|note|备注|声明)/i, 'remarks'],
  [/(currency|币种)/i, 'currency'],
];

function guessField(label) {
  const text = String(label || '').trim();
  if (!text) return '';
  for (const [pattern, field] of FIELD_RULES) {
    if (pattern.test(text)) return field;
  }
  return '';
}

// OCR 结果经常夹着乱码，宁可留空也不要把垃圾塞进字段名
function cleanLabel(raw) {
  const text = String(raw || '')
    .replace(/\s+/g, ' ')
    .replace(/[|¦_~`^]/g, ' ')
    .trim();
  if (text.length < 2 || text.length > 48) return '';
  const letters = (text.match(/[A-Za-z\u4e00-\u9fa5]/g) || []).length;
  const junk = (text.match(/[^\w\s.,:;()/&'’#%+\-\u4e00-\u9fa5]/g) || []).length;
  if (letters < 2) return '';
  if (junk > text.length * 0.25) return '';
  return text;
}

/* ------------------------------ 像素分析 ------------------------------ */

function toLuma(buffer, width, height) {
  const scale = Math.min(1, MAX_ANALYSIS / Math.max(width, height));
  const aw = Math.max(1, Math.round(width * scale));
  const ah = Math.max(1, Math.round(height * scale));
  const luma = new Uint8Array(aw * ah);
  for (let y = 0; y < ah; y += 1) {
    const sy = Math.min(height - 1, Math.round(y / scale));
    for (let x = 0; x < aw; x += 1) {
      const sx = Math.min(width - 1, Math.round(x / scale));
      const offset = (sy * width + sx) * 4;
      luma[y * aw + x] =
        (buffer[offset] * 29 + buffer[offset + 1] * 150 + buffer[offset + 2] * 77) >> 8;
    }
  }
  return { luma, aw, ah, scale };
}

function detectBlocks(luma, aw, ah) {
  const ink = new Uint8Array(aw * ah);
  for (let i = 0; i < luma.length; i += 1) ink[i] = luma[i] < INK_THRESHOLD ? 1 : 0;

  // 先找长横线 / 长竖线，把它们从墨迹里抹掉，免得整条表格框线被当成一行字
  const rowInk = new Int32Array(ah);
  const colInk = new Int32Array(aw);
  for (let y = 0; y < ah; y += 1) {
    let count = 0;
    for (let x = 0; x < aw; x += 1) count += ink[y * aw + x];
    rowInk[y] = count;
  }
  for (let x = 0; x < aw; x += 1) {
    let count = 0;
    for (let y = 0; y < ah; y += 1) count += ink[y * aw + x];
    colInk[x] = count;
  }
  for (let y = 0; y < ah; y += 1) {
    if (rowInk[y] > aw * RULE_RATIO) ink.fill(0, y * aw, (y + 1) * aw);
  }
  for (let x = 0; x < aw; x += 1) {
    if (colInk[x] > ah * RULE_RATIO) {
      for (let y = 0; y < ah; y += 1) ink[y * aw + x] = 0;
    }
  }

  // 行投影：先按「零间隙」切出最细的墨迹行，再用中位行高决定合并阈值。
  // 直接拿行带自身高度当阈值会越吞越大（整页最后并成一块），所以必须两遍。
  const rowOn = new Uint8Array(ah);
  for (let y = 0; y < ah; y += 1) {
    let count = 0;
    for (let x = 0; x < aw; x += 1) count += ink[y * aw + x];
    rowOn[y] = count >= 2 ? 1 : 0;
  }

  const runs = [];
  let y = 0;
  while (y < ah) {
    if (!rowOn[y]) {
      y += 1;
      continue;
    }
    const start = y;
    while (y < ah && rowOn[y]) y += 1;
    runs.push({ y0: start, y1: y });
  }
  if (!runs.length) return [];
  const runHeights = runs.map((run) => run.y1 - run.y0).sort((a, b) => a - b);
  const lineHeight = runHeights[Math.floor(runHeights.length / 2)] || 6;
  const gapTolerance = Math.max(1, Math.round(lineHeight * 0.55));

  const bands = [];
  for (const run of runs) {
    const last = bands[bands.length - 1];
    if (last && run.y0 - last.y1 <= gapTolerance && run.y1 - last.y0 <= lineHeight * 2.2) {
      last.y1 = run.y1;
    } else {
      bands.push({ y0: run.y0, y1: run.y1 });
    }
  }

  const boxes = [];
  for (const band of bands) {
    const height = band.y1 - band.y0;
    if (height < 2) continue;
    // 行带内找墨迹列：列间隙超过 1.4 倍行高才当成「另一格」
    const active = new Uint8Array(aw);
    for (let x = 0; x < aw; x += 1) {
      let hit = 0;
      for (let yy = band.y0; yy < band.y1; yy += 1) hit += ink[yy * aw + x];
      active[x] = hit > 0 ? 1 : 0;
    }
    const minGap = Math.max(4, Math.round(lineHeight * 1.1));
    let x = 0;
    while (x < aw) {
      if (!active[x]) {
        x += 1;
        continue;
      }
      const x0 = x;
      let lastInk = x;
      let gap = 0;
      while (x < aw) {
        if (active[x]) {
          lastInk = x;
          gap = 0;
        } else {
          gap += 1;
          if (gap > minGap) break;
        }
        x += 1;
      }
      const x1 = lastInk + 1;
      if (x1 - x0 >= 4) boxes.push({ x0, x1, y0: band.y0, y1: band.y1 });
    }
  }

  // 太扁太长、四周几乎没墨的块扔掉（表格框线残留）
  const heights = boxes.map((box) => box.y1 - box.y0).sort((a, b) => a - b);
  const median = heights.length ? heights[Math.floor(heights.length / 2)] : 6;
  return boxes.filter((box) => {
    const h = box.y1 - box.y0;
    const w = box.x1 - box.x0;
    if (h < Math.max(2, median * 0.36)) return false;
    if (w < 6) return false;
    return true;
  });
}

/* ------------------------------ OCR ------------------------------ */

const OCR_SCRIPT = [
  '$ErrorActionPreference = "Stop"',
  'Add-Type -AssemblyName System.Runtime.WindowsRuntime',
  "$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]",
  'function Await($WinRtTask, $ResultType) {',
  '  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)',
  '  $netTask = $asTask.Invoke($null, @($WinRtTask))',
  '  $netTask.Wait(-1) | Out-Null',
  '  $netTask.Result',
  '}',
  '[Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime] | Out-Null',
  '[Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics,ContentType=WindowsRuntime] | Out-Null',
  '[Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime] | Out-Null',
  '$src = $args[0]',
  '$out = $args[1]',
  '$file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($src)) ([Windows.Storage.StorageFile])',
  '$stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])',
  '$decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])',
  '$bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])',
  '$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()',
  'if ($null -eq $engine) { "[]" | Set-Content -Encoding UTF8 $out; exit 0 }',
  '$res = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])',
  '$items = New-Object System.Collections.ArrayList',
  'foreach ($line in $res.Lines) {',
  '  foreach ($word in @($line.Words)) {',
  '    $r = $word.BoundingRect',
  '    [void]$items.Add([pscustomobject]@{ t = $word.Text; x = [math]::Round([double]$r.X, 1); y = [math]::Round([double]$r.Y, 1); w = [math]::Round([double]$r.Width, 1); h = [math]::Round([double]$r.Height, 1) })',
  '  }',
  '}',
  '$items | ConvertTo-Json -Depth 4 -Compress | Set-Content -Encoding UTF8 $out',
  '"OK " + $items.Count',
].join('\r\n');

function ocrScriptPath() {
  const file = path.join(os.tmpdir(), 'yanjie-ocr.ps1');
  try {
    if (!fs.existsSync(file) || fs.statSync(file).size < OCR_SCRIPT.length) {
      // PowerShell 5.1 按 ANSI 读 .ps1，没有 BOM 会把脚本读坏，必须带 BOM 落盘
      fs.writeFileSync(file, `\ufeff${OCR_SCRIPT}`, 'utf8');
    }
  } catch {
    /* 写不了就每次现传；不影响主流程 */
  }
  return file;
}

function prepareForOcr(filePath) {
  // Windows OCR 对 12px 以下的中文字几乎无解，统一放大到 ~1600px 再识别
  try {
    const image = nativeImage.createFromPath(filePath);
    if (image.isEmpty()) return filePath;
    const size = image.getSize();
    const target = 1600;
    const scale = target / Math.max(size.width, size.height);
    if (scale <= 1.02) return filePath;
    const grown = image.resize({
      width: Math.round(size.width * scale),
      height: Math.round(size.height * scale),
      quality: 'best',
    });
    const out = path.join(os.tmpdir(), `yanjie-ocr-src-${process.pid}-${Date.now()}.png`);
    fs.writeFileSync(out, grown.toPNG());
    return out;
  } catch {
    return filePath;
  }
}

function runOcr(rawPath) {
  const filePath = prepareForOcr(rawPath);
  const cleanup = () => {
    if (filePath !== rawPath) {
      try {
        fs.unlinkSync(filePath);
      } catch {
        /* 忽略 */
      }
    }
  };
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      resolve([]);
      return;
    }
    const script = ocrScriptPath();
    const outFile = path.join(os.tmpdir(), `yanjie-ocr-${process.pid}-${Date.now()}.json`);
    let settled = false;
    const done = (words) => {
      if (settled) return;
      settled = true;
      try {
        fs.unlinkSync(outFile);
      } catch {
        /* 忽略 */
      }
      cleanup();
      resolve(words);
    };
    let child;
    try {
      child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, filePath, outFile],
        { windowsHide: true }
      );
    } catch {
      resolve([]);
      return;
    }
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* 忽略 */
      }
      done([]);
    }, OCR_TIMEOUT_MS);
    child.on('error', () => {
      clearTimeout(timer);
      done([]);
    });
    child.on('close', () => {
      clearTimeout(timer);
      try {
        // PowerShell 5.1 的 Set-Content -Encoding UTF8 会带 BOM，JSON.parse 吃不下
        const raw = fs.readFileSync(outFile, 'utf8').replace(/^\uFEFF/, '');
        const parsed = JSON.parse(raw);
        done(Array.isArray(parsed) ? parsed : []);
      } catch {
        done([]);
      }
    });
  });
}

/* ------------------------------ 主流程 ------------------------------ */

function pickAccent(buffer, width, height) {
  // 取四角一圈的中位色当纸面底色，避免把整张图当背景色
  const samples = [];
  const step = Math.max(1, Math.floor((width + height) / 240));
  for (let x = 0; x < width; x += step) {
    for (const y of [0, Math.min(height - 1, 2), height - 1]) {
      const i = (y * width + x) * 4;
      samples.push([buffer[i], buffer[i + 1], buffer[i + 2]]);
    }
  }
  if (!samples.length) return '#ffffff';
  const channel = (index) => {
    const values = samples.map((px) => px[index]).sort((a, b) => a - b);
    return values[Math.floor(values.length / 2)];
  };
  const hex = (value) => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0');
  return `#${hex(channel(2))}${hex(channel(1))}${hex(channel(0))}`;
}

async function parseImageTemplate(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return { ok: false, message: '文件不存在' };
  let image;
  try {
    image = nativeImage.createFromPath(filePath);
  } catch (error) {
    return { ok: false, message: String((error && error.message) || error) };
  }
  if (!image || image.isEmpty()) {
    return { ok: false, message: '这张图片读不出来，换一张或先转成 jpg / png' };
  }
  const size = image.getSize();
  if (!size.width || !size.height) return { ok: false, message: '图片尺寸异常' };
  if (size.width * size.height > 40_000_000) return { ok: false, message: '图片太大了，先压到 4000 万像素以内' };

  const buffer = image.toBitmap();
  const { luma, aw, ah, scale } = toLuma(buffer, size.width, size.height);
  const raw = detectBlocks(luma, aw, ah);
  const bg = pickAccent(buffer, size.width, size.height);

  const words = await runOcr(filePath);

  const blocks = raw
    .map((box, index) => {
      const left = (box.x0 / aw) * 100;
      const top = (box.y0 / ah) * 100;
      const boxW = ((box.x1 - box.x0) / aw) * 100;
      const boxH = ((box.y1 - box.y0) / ah) * 100;
      // 把 OCR 词按中心点落进块里（OCR 坐标是原图像素）
      const x0 = box.x0 / scale;
      const x1 = box.x1 / scale;
      const y0 = box.y0 / scale;
      const y1 = box.y1 / scale;
      const inside = words.filter((word) => {
        const cx = word.x + word.w / 2;
        const cy = word.y + word.h / 2;
        return cx >= x0 - 2 && cx <= x1 + 2 && cy >= y0 - 2 && cy <= y1 + 2;
      });
      inside.sort((a, b) => a.x - b.x);
      const joined = inside
        .map((word) => word.t)
        .join(' ')
        .replace(/([\u4e00-\u9fa5])\s+(?=[\u4e00-\u9fa5])/g, '$1');
      const label = cleanLabel(joined);
      return {
        id: `b${index + 1}`,
        x: Number(left.toFixed(3)),
        y: Number(top.toFixed(3)),
        w: Number(boxW.toFixed(3)),
        h: Number(boxH.toFixed(3)),
        label,
        field: guessField(label),
        align: boxW > 60 ? 'left' : 'left',
      };
    })
    .filter((block) => block.w >= 1.2 && block.h >= 0.35)
    .slice(0, 160);

  return {
    ok: true,
    kind: 'image',
    name: path.basename(filePath, path.extname(filePath)),
    width: size.width,
    height: size.height,
    accent: bg,
    ocr: words.length,
    blocks,
    recognised: blocks.filter((block) => block.label).length,
  };
}

module.exports = { parseImageTemplate, guessField, cleanLabel };
