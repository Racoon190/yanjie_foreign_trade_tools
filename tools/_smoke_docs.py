import io

p = 'electron/main.js'
s = io.open(p, encoding='utf-8').read()


def rep(old, new):
    global s
    if old not in s:
        raise SystemExit('missing: ' + old[:60])
    s = s.replace(old, new, 1)


rep("""      const expect = {
        ci: 'COMMERCIAL INVOICE',
        pl: 'PACKING LIST',
        sc: 'SALES CONTRACT',
        booking: 'BOOKING NOTE',
        customs: '出口货物报关单',
        insurance: '投保单',
        co: 'CERTIFICATE OF ORIGIN',
        draft: 'BILL OF EXCHANGE',
      };""",
    """      const expect = {
        ci: 'COMMERCIAL INVOICE',
        pl: 'PACKING LIST',
        sc: 'SALES CONTRACT',
        sa: 'SHIPPING ADVICE',
        draft: 'BILL OF EXCHANGE',
      };""")

rep("      let allOk = chips.length === 8;", "      let allOk = chips.length === 5;")
rep("      return { ok: allOk && chips.length === 8 && totalOk, chips: chips.length, results: results, total: totalOk, expected: expected };",
    """      const brief = window.DocApp.briefText();
      const briefOk = brief.indexOf('SHIPPER:') >= 0 && brief.indexOf('GOODS:') >= 0 && brief.indexOf('TOTAL:') >= 0 && brief.indexOf('PACKAGES:') >= 0;
      return {
        ok: allOk && chips.length === 5 && totalOk && briefOk,
        chips: chips.length,
        results: results,
        total: totalOk,
        expected: expected,
        briefOk: briefOk,
      };""")

io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('ok')
