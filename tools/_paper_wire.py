import io

root = 'C:/Users/Administrator/AccioWork/2026-12-02-11-17-52-734-121b6da7/repo/'


def load(p):
    return io.open(root + p, encoding='utf-8').read()


def save(p, s):
    io.open(root + p, 'w', encoding='utf-8', newline='').write(s)


# 1) 纸张宽度自适应，别把出口单据预览撑破
s = load('src/paper-css.js')
s = s.replace('  width:794px; min-height:1123px; padding:44px 46px 34px;',
              '  width:100%; max-width:794px; min-height:1123px; padding:44px 46px 34px;')
s = s.replace('.paper-header{display:flex;', '.doc-paper{min-height:0;}\n.paper-header{display:flex;')
save('src/paper-css.js', s)

# 2) index.html 引入
s = load('src/index.html')
if 'paper-css.js' not in s:
    s = s.replace('    <script src="./templates.js"></script>',
                  '    <script src="./templates.js"></script>\n    <script src="./paper-css.js"></script>', 1)
    save('src/index.html', s)

# 3) PI 的 PDF：把自己的样式放前面，统一纸张样式放后面盖住冲突项
s = load('src/pi.js')
marker = "  function buildPdfHtml(language) {"
idx = s.find(marker)
if idx < 0:
    raise SystemExit('pi buildPdfHtml missing')
seg_end = s.find('</style>', idx)
if seg_end < 0:
    raise SystemExit('pi style end missing')
s = s[:seg_end] + '${window.YANJIE_PAPER_CSS || \'\'}\n      ' + s[seg_end:]
save('src/pi.js', s)

# 4) 报价单的 PDF 同理
s = load('src/quote.js')
marker = 'function buildPdfHtml'
idx = s.find(marker)
seg_end = s.find('</style>', idx)
if idx < 0 or seg_end < 0:
    raise SystemExit('quote pdf style missing')
s = s[:seg_end] + '${window.YANJIE_PAPER_CSS || \'\'}\n' + s[seg_end:]
save('src/quote.js', s)

print('ok')
