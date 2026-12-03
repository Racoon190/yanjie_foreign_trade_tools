import io
p = 'electron/main.js'
s = io.open(p, encoding='utf-8').read()
old = "    const sample = path.join(__dirname, '..', 'assets', 'templates', 'sample-quotation.png');"
new = """    // 样张随包放在 assets 里，asar 内的路径 PowerShell 读不到（OCR 会空），先落到临时目录
    const sampleSource = path.join(__dirname, '..', 'assets', 'templates', 'sample-quotation.png');
    const sample = path.join(os.tmpdir(), 'yanjie-smoke-quotation.png');
    try {
      fs.copyFileSync(sampleSource, sample);
    } catch (error) {
      console.error('[smoke] 复制样张失败:', error.message);
    }"""
assert old in s
s = s.replace(old, new, 1)
io.open(p, 'w', encoding='utf-8', newline='\n').write(s)
print('smoke sample copy patched')
