# -*- coding: utf-8 -*-
"""单号改公司口径+当日流水；报价单补装运港。"""
import io, sys

def load(p):
    return io.open(p, encoding='utf-8').read()

def save(p, s):
    io.open(p, 'w', encoding='utf-8').write(s)

# ---------- quote.js ----------
p = 'src/quote.js'
s = load(p)

old = """    if (!sequence) {
      sequence = Math.floor(Date.now() / 1000) % 1000;
    }
    return `YJ-${dateKey}-${String(sequence).padStart(3, '0')}`;"""
new = """    if (!sequence) {
      sequence = Math.floor(Date.now() / 1000) % 1000;
    }
    return `WANCHI-Q-${dateKey}-${String(sequence).padStart(3, '0')}`;"""
assert old in s, 'quoteNo'
s = s.replace(old, new, 1)

# 当日流水号（报价与 PI 共用）
helper = """
  /* 当日流水号：按天归零，报价与 PI 各一条计数器 */
  function nextDailySeq(key) {
    try {
      const today = localDateKey();
      const raw = JSON.parse(window.localStorage.getItem('yanjie:docseq') || '{}');
      if (raw.date !== today) {
        raw.date = today;
        raw.q = 0;
        raw.pi = 0;
      }
      raw[key] = (raw[key] || 0) + 1;
      window.localStorage.setItem('yanjie:docseq', JSON.stringify(raw));
      return String(raw[key]).padStart(3, '0');
    } catch {
      return '001';
    }
  }

  window.YanJieDocNo = { next: nextDailySeq };
"""
s = s.replace("  function localDateKey(date = new Date()) {", helper + "\n  function localDateKey(date = new Date()) {", 1)

# 装运港默认值
s = s.replace(
"""    destination: 'Lagos',""",
"""    destination: 'Lagos',
    originPort: 'Qingdao',""",
1,
)
save(p, s)
print('quote.js numbering + origin field state')

# ---------- pi.js ----------
p = 'src/pi.js'
s = load(p)
old = """    const rand = String(Math.floor(Math.random() * 900) + 100);
    return `PI-${stamp}-${rand}`;"""
new = """    const seq = window.YanJieDocNo ? window.YanJieDocNo.next('pi') : String(Math.floor(Math.random() * 900) + 100);
    return `WANCHI-PI-${stamp}-${seq}`;"""
assert old in s, 'piNo'
s = s.replace(old, new, 1)
save(p, s)
print('pi.js numbering')
