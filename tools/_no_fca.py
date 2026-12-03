# -*- coding: utf-8 -*-
"""单号：WANCHI 前缀 + 当日真实递增 + 连字符可关；术语补 FCA。"""
import io, sys

def patch(path, pairs):
    s = io.open(path, encoding='utf-8').read()
    for old, new, label in pairs:
        if old not in s:
            print('MISS', path, label)
            sys.exit(1)
        s = s.replace(old, new, 1)
        print('ok  ', label)
    io.open(path, 'w', encoding='utf-8').write(s)

patch('src/quote.js', [
    (
"""    return `YJ-${dateKey}-${String(sequence).padStart(3, '0')}`;
  }""",
"""    const seq = String(sequence).padStart(3, '0');
    const dash = readDocNoDash() ? '-' : '';
    return ['WANCHI', 'Q', dateKey, seq].join(dash);
  }

  /* 单号里的连字符可以由用户在设置里关掉 */
  function readDocNoDash() {
    try {
      const raw = window.localStorage.getItem('yanjie:docno:dash');
      return raw === null ? true : raw === '1';
    } catch {
      return true;
    }
  }

  window.YanJieDocNo = { dash: readDocNoDash };""",
        'quote numbering',
    ),
    (
"""    FOB: {
      domestic: true,
      freight: false,
      insurance: false,
      duty: false,
      note: '装运港船上交货：含内陆运输与报关，不含海运费、保险。',
    },""",
"""    FOB: {
      domestic: true,
      freight: false,
      insurance: false,
      duty: false,
      note: '装运港船上交货：含内陆运输与报关，不含海运费、保险。',
    },
    // FCA：交货给承运人即完成，含出口清关，不含海运费与保险
    FCA: {
      domestic: true,
      freight: false,
      insurance: false,
      duty: false,
    },""",
        'quote FCA rules',
    ),
])

patch('src/pi.js', [
    (
"""    const rand = String(Math.floor(Math.random() * 900) + 100);
    return `PI-${stamp}-${rand}`;""",
"""    let seq = 1;
    try {
      const key = `yanjie:pi:seq:${stamp}`;
      seq = Number(window.localStorage.getItem(key) || '0') + 1;
      window.localStorage.setItem(key, String(seq));
    } catch {
      seq = Math.floor(Math.random() * 900) + 100;
    }
    const dash = window.YanJieDocNo && window.YanJieDocNo.dash ? (window.YanJieDocNo.dash() ? '-' : '') : '-';
    return ['WANCHI', 'PI', stamp, String(seq).padStart(3, '0')].join(dash);""",
        'pi numbering',
    ),
])

patch('src/index.html', [
    (
"""                            <select id="quoteTradeTerm">
                              <option value="FOB">FOB</option>""",
"""                            <select id="quoteTradeTerm">
                              <option value="FOB">FOB</option>
                              <option value="FCA">FCA</option>""",
        'FCA option',
    ),
])
print('done')
