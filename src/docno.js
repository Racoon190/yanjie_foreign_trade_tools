/* 单据编号规则：前缀、分隔符、序号位数都在设置里改，报价单与 PI 共用。
 * 之前 'WANCHI' 和 '-' 是写死在代码里的，用户在设置里找不到。
 */
(function () {
  'use strict';

  const KEY = 'yanjie:docno:v1';
  const DEFAULTS = { prefix: 'WANCHI', dash: true, padding: 3, autoSerial: true };

  function read() {
    try {
      const raw = window.localStorage.getItem(KEY);
      const merged = raw ? { ...DEFAULTS, ...JSON.parse(raw) } : { ...DEFAULTS };
      // 迁移旧开关
      if (!raw) {
        const legacyDash = window.localStorage.getItem('yanjie:docno:dash');
        if (legacyDash !== null) merged.dash = legacyDash === '1';
      }
      return merged;
    } catch {
      return { ...DEFAULTS };
    }
  }

  function save(patch) {
    const next = { ...read(), ...patch };
    try {
      window.localStorage.setItem(KEY, JSON.stringify(next));
    } catch {}
    return next;
  }

  function dateKey(date) {
    const d = date instanceof Date ? date : new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
  }

  function nextSerial(kind, day) {
    const key = `yanjie:docno:seq:${kind}:${day}`;
    try {
      const current = Number(window.localStorage.getItem(key) || '0') + 1;
      window.localStorage.setItem(key, String(current));
      return current;
    } catch {
      return Math.floor(Date.now() / 1000) % 1000;
    }
  }

  /** kind: 'Q' 报价单 / 'P' PI */
  function build(kind, date) {
    const conf = read();
    const day = dateKey(date);
    const serial = String(conf.autoSerial ? nextSerial(kind, day) : 1).padStart(Number(conf.padding) || 3, '0');
    const sep = conf.dash ? '-' : '';
    const prefix = String(conf.prefix || '').trim();
    return [prefix, kind, day, serial].filter(Boolean).join(sep);
  }

  window.YanJieDocNo = { read, save, build, dateKey };
})();
