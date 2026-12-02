import io

root = 'C:/Users/Administrator/AccioWork/2026-12-02-11-17-52-734-121b6da7/repo/'


def patch(path, pairs):
    p = root + path
    s = io.open(p, encoding='utf-8').read()
    for old, new, label in pairs:
        if old not in s:
            raise SystemExit('missing in %s: %s' % (path, label))
        s = s.replace(old, new, 1)
    io.open(p, 'w', encoding='utf-8', newline='').write(s)
    print('patched', path)


# 出口单据抬头用 LOGO
patch('src/docs.js', [
    ("""    return `<div class="paper-brand"><div class="paper-mark">YJ</div><div><strong>${esc(name)}</strong><span>${esc(bits.join(' · '))}</span></div></div>`;""",
     """    const mark = window.YanJieLogos ? window.YanJieLogos.html('YJ') : '<div class="paper-mark">YJ</div>';
    return `<div class="paper-brand">${mark}<div><strong>${esc(name)}</strong><span>${esc(bits.join(' · '))}</span></div></div>`;""",
     'docs brand'),
])

# PI 抬头
patch('src/pi.js', [
    ("""          <div class="paper-mark">PI</div>""",
     """          ${window.YanJieLogos ? window.YanJieLogos.html('PI') : '<div class="paper-mark">PI</div>'}""",
     'pi mark'),
])

# 报价单抬头
patch('src/quote.js', [
    ("""          <div class="paper-mark">Q</div>""",
     """          ${window.YanJieLogos ? window.YanJieLogos.html('Q') : '<div class="paper-mark">Q</div>'}""",
     'quote mark'),
])

# index.html：引入 logos.js
patch('src/index.html', [
    ('    <script src="./seals.js"></script>',
     '    <script src="./logos.js"></script>\n    <script src="./seals.js"></script>',
     'logos script'),
])
