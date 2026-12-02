import io

p = 'src/docs.js'
s = io.open(p, encoding='utf-8').read()

start = s.find('  const DOC_CSS = `')
end = s.find('`;', start) + 2
if start < 0 or end < 2:
    raise SystemExit('css markers missing')

css = '''  const DOC_CSS = `
/* 屏幕预览按 492px 的纸张宽度排，字号用 em 随基础字号缩放；
   PDF 里把 .doc-paper 的基础字号提到 13px 就是 A4 正常大小。 */
.doc-paper{--doc-ink:#14281f;--doc-line:#d8e2dc;--doc-soft:#f4f8f6;--doc-accent:#0f6b4f;
  background:#fff;color:var(--doc-ink);padding:2.6em 2.4em 2em;font-size:7.8px;line-height:1.55;
  font-family:"Helvetica Neue",Arial,"PingFang SC","Microsoft YaHei",sans-serif;width:100%;}
.doc-paper *{box-sizing:border-box;}
.doc-paper .paper-header{display:flex;justify-content:space-between;align-items:flex-start;gap:1.4em;padding-bottom:1em;border-bottom:2px solid var(--doc-ink);}
.doc-paper .paper-brand{display:flex;gap:.9em;align-items:center;max-width:60%;}
.doc-paper .paper-mark{width:3.2em;height:3.2em;border-radius:.7em;background:var(--doc-ink);color:#fff;display:grid;place-items:center;font-weight:700;font-size:1.25em;flex:0 0 auto;}
.doc-paper .paper-brand strong{display:block;font-size:1.35em;line-height:1.25;}
.doc-paper .paper-brand span{display:block;font-size:.92em;color:#5d7268;margin-top:.2em;}
.doc-paper .paper-title{text-align:right;min-width:0;}
.doc-paper .paper-title h2{margin:0;font-size:1.9em;line-height:1.15;letter-spacing:.08em;text-transform:uppercase;}
.doc-paper .paper-title p{margin:.25em 0 0;font-size:1em;color:#6d8378;letter-spacing:.1em;}
.doc-paper .paper-meta{display:flex;justify-content:space-between;gap:1.6em;margin-top:1.2em;}
.doc-paper .paper-meta-left{max-width:58%;min-width:0;font-size:1em;color:#3d554a;}
.doc-paper .paper-meta-left strong{display:block;font-size:1.15em;color:var(--doc-ink);white-space:normal;overflow:visible;text-overflow:clip;word-break:break-word;}
.doc-paper .paper-meta-left span{display:block;word-break:break-word;}
.doc-paper .paper-meta-label{font-size:.85em;letter-spacing:.12em;color:#8aa196;text-transform:uppercase;}
.doc-paper .paper-meta-right{min-width:34%;}
.doc-paper .doc-meta-row{display:flex;justify-content:space-between;gap:.9em;padding:.25em 0;border-bottom:1px dashed var(--doc-line);font-size:1em;}
.doc-paper .doc-meta-row span{color:#7d9287;white-space:nowrap;}
.doc-paper .doc-meta-row b{font-weight:600;text-align:right;word-break:break-word;}
.doc-paper .doc-terms{display:flex;flex-wrap:wrap;gap:.4em 1.4em;margin:1em 0 .8em;padding:.6em .8em;background:var(--doc-soft);border-radius:.5em;font-size:.98em;}
.doc-paper .doc-terms i{font-style:normal;color:#7d9287;margin-right:.5em;}
.doc-paper .paper-table{width:100%;border-collapse:collapse;margin-top:.9em;table-layout:fixed;font-size:1em;}
.doc-paper .paper-table th{background:var(--doc-soft);text-align:left;padding:.55em .5em;border-bottom:1px solid var(--doc-line);font-size:.86em;letter-spacing:.04em;text-transform:uppercase;color:#4b6157;word-break:break-word;}
.doc-paper .paper-table td{padding:.5em;border-bottom:1px solid var(--doc-line);vertical-align:top;word-break:break-word;}
.doc-paper .paper-table tfoot td{padding:.55em;border-top:1.5px solid var(--doc-ink);font-weight:600;}
.doc-paper .paper-qty{text-align:center;}
.doc-paper .paper-money{text-align:right;white-space:nowrap;}
.doc-paper .doc-sub{display:block;color:#6d8378;font-size:.92em;margin-top:.15em;font-weight:400;}
.doc-paper .paper-total-box{margin-left:auto;margin-top:.9em;width:46%;}
.doc-paper .paper-total-row{display:flex;justify-content:space-between;padding:.28em 0;font-size:1em;border-bottom:1px dashed var(--doc-line);}
.doc-paper .paper-total-row.is-grand{border-top:1.5px solid var(--doc-ink);border-bottom:0;margin-top:.3em;padding-top:.5em;font-size:1.35em;}
.doc-paper .paper-words{margin-top:.9em;padding:.6em .8em;background:var(--doc-soft);border-left:3px solid var(--doc-accent);font-size:.95em;}
.doc-paper .paper-words span{color:#7d9287;margin-right:.6em;letter-spacing:.06em;}
.doc-paper .paper-words b{font-weight:600;}
.doc-paper .paper-notes{margin-top:1em;font-size:.95em;color:#3d554a;}
.doc-paper .paper-notes p{margin:0 0 .3em;display:flex;gap:.6em;}
.doc-paper .paper-notes b{flex:0 0 auto;color:#1d3a2d;}
.doc-paper .paper-footer{display:flex;justify-content:space-between;gap:2em;margin-top:1.6em;padding-top:.8em;border-top:1px solid var(--doc-line);font-size:.92em;color:#5d7268;}
.doc-paper .paper-sign{flex:1;min-width:0;}
.doc-paper .paper-sign i{display:block;margin-top:2em;border-top:1px solid #9fb3a8;}
.doc-paper .doc-parties{display:flex;gap:1.2em;margin-top:1em;font-size:1em;}
.doc-paper .doc-parties>div{flex:1;border:1px solid var(--doc-line);border-radius:.5em;padding:.6em .8em;min-width:0;}
.doc-paper .doc-parties i{display:block;font-style:normal;font-size:.85em;letter-spacing:.1em;color:#8aa196;margin-bottom:.25em;}
.doc-paper .doc-parties b{display:block;font-size:1.1em;word-break:break-word;}
.doc-paper .doc-parties span{display:block;color:#5d7268;word-break:break-word;}
.doc-paper .doc-clauses{margin-top:.9em;font-size:.95em;}
.doc-paper .doc-clauses p{margin:0 0 .25em;display:flex;gap:.5em;}
.doc-paper .doc-clauses b{flex:0 0 auto;}
.doc-paper .doc-grid{display:grid;grid-template-columns:1fr 1fr;gap:0 1.6em;margin-top:1em;}
.doc-paper .doc-draft-head{display:flex;justify-content:space-between;gap:1.6em;margin-top:1.2em;}
.doc-paper .doc-draft-head .doc-meta-row{flex:1;}
.doc-paper .doc-draft-body{margin-top:1.2em;font-size:1em;line-height:1.9;}
.doc-paper .doc-draft-body p{margin:0 0 .8em;}
.doc-paper[data-tpl="graphite"]{--doc-line:#e4e4e4;--doc-soft:#f6f6f6;--doc-accent:#333;--doc-ink:#1b1b1b;}
.doc-paper[data-tpl="graphite"] .paper-table th{background:#fff;border-bottom:1.5px solid #1b1b1b;}
.doc-paper[data-tpl="ocean"]{--doc-ink:#0d2d4a;--doc-line:#d5e2ee;--doc-soft:#f1f6fb;--doc-accent:#0d6efd;}
.doc-paper[data-tpl="ocean"] .paper-table th{background:#0d2d4a;color:#fff;}
.doc-paper[data-tpl="amber"]{--doc-ink:#3a2a12;--doc-line:#e8dcc5;--doc-soft:#fdf6e7;--doc-accent:#b57a12;}
.doc-paper[data-tpl="amber"] .paper-table th{background:#f5e6c8;color:#3a2a12;}
`;

  /* PDF：A4 幅面下把基础字号放大到正常阅读尺寸 */
  const DOC_PDF_CSS = `
@page{size:A4;margin:12mm}
body{margin:0;background:#fff;font-family:"Helvetica Neue",Arial,"PingFang SC","Microsoft YaHei",sans-serif}
.doc-paper{font-size:12.4px;padding:0;}
.doc-paper{box-shadow:none;border:0;border-radius:0;min-height:0;}
@media print{body{margin:0;background:#fff}}
`;'''

s = s[:start] + css + s[end:]

# PDF 页面改用 DOC_PDF_CSS
s = s.replace(
    """      ${DOC_CSS}
    </style></head><body>${body}</body></html>`;""",
    """      ${DOC_CSS}
      ${DOC_PDF_CSS}
    </style></head><body>${body}</body></html>`;""",
)

# 金额大写不要重复 SAY
s = s.replace(
    """  function words(amount, currency) {
    try {
      if (window.PIApp?.amountInWords) return window.PIApp.amountInWords(amount, currency);""",
    """  function words(amount, currency) {
    try {
      if (window.PIApp?.amountInWords) {
        const text = String(window.PIApp.amountInWords(amount, currency) || '').trim();
        return text.replace(/^SAY\\s+/i, '');
      }""",
)
s = s.replace('<div class="paper-words"><span>SAY TOTAL</span>', '<div class="paper-words"><span>SAY</span>')

io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('ok')
