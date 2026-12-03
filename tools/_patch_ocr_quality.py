import io

p = 'electron/image-template.js'
s = io.open(p, encoding='utf-8').read()

# 1) OCR 前先把小图放大：Windows OCR 对小字号很差，放大到 1600 宽明显更准
old = """function runOcr(filePath) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      resolve([]);
      return;
    }
    const script = ocrScriptPath();"""
new = """function prepareForOcr(filePath) {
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
    const script = ocrScriptPath();"""
assert old in s
s = s.replace(old, new, 1)

old = """    const done = (words) => {
      if (settled) return;
      settled = true;
      try {
        fs.unlinkSync(outFile);
      } catch {
        /* 忽略 */
      }
      resolve(words);
    };"""
new = """    const done = (words) => {
      if (settled) return;
      settled = true;
      try {
        fs.unlinkSync(outFile);
      } catch {
        /* 忽略 */
      }
      cleanup();
      resolve(words);
    };"""
assert old in s
s = s.replace(old, new, 1)

# 2) 中文逐字识别会把「报价计算器」拼成「报 价 计 算 器」，相邻汉字之间不留空格
old = """      inside.sort((a, b) => a.x - b.x);
      const label = cleanLabel(inside.map((word) => word.t).join(' '));"""
new = """      inside.sort((a, b) => a.x - b.x);
      const joined = inside
        .map((word) => word.t)
        .join(' ')
        .replace(/([\\u4e00-\\u9fa5])\\s+(?=[\\u4e00-\\u9fa5])/g, '$1');
      const label = cleanLabel(joined);"""
assert old in s
s = s.replace(old, new, 1)

io.open(p, 'w', encoding='utf-8', newline='\n').write(s)
print('image-template.js patched')
