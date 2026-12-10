/* 单据编号规则：前缀、分隔符、序号位数都在设置里改，报价单与 PI 共用。
 * 之前 'WANCHI' 和 '-' 是写死在代码里的，用户在设置里找不到。
 */
(function () {
  'use strict';

  // 键随「计价版本」走：yj.docno.<trade|truck>.config。两版单号规则与计数器各一份，互不推进。
  const KEY = window.YanJieMode.key('docno:config');
  // 前缀默认值取版本配置：通用版 WANCHI（与改动前逐字一致），卡车版 WANCHI-T（号段分开）。
  // 用户仍可在设置里改，改完只影响当前版本。
  const DEFAULT_PREFIX = (window.YanJieMode && window.YanJieMode.cfg().docNoPrefix) || 'WANCHI';
  const DEFAULTS = { prefix: DEFAULT_PREFIX, dash: true, padding: 3, autoSerial: true };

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

  /* 日期段 YYYYMMDD。
   * 'YYYY-MM-DD' 必须直接切分：字符串交给 new Date() 会被忽略，结果恒取「今天」，
   * 于是单号日期段永远等于今天，而且每改一次开立日期就在今天的计数器上多烧一个流水。
   * Date 实例（含时区）仍走原逻辑，非法输入回落今天。 */
  function dateKey(date) {
    const pad = (n) => String(n).padStart(2, '0');
    if (typeof date === 'string') {
      const hit = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(date.trim());
      if (hit) {
        const year = Number(hit[1]);
        const month = Number(hit[2]);
        const day = Number(hit[3]);
        if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
          return `${year}${pad(month)}${pad(day)}`;
        }
      }
    }
    const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
    return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
  }

  function nextSerial(kind, day) {
    // 流水计数器按版本各一份：卡车版开单不会推进通用版的序号，反之亦然
    const key = window.YanJieMode.key(`docno:seq:${kind}:${day}`);
    try {
      const current = Number(window.localStorage.getItem(key) || '0') + 1;
      window.localStorage.setItem(key, String(current));
      return current;
    } catch {
      return Math.floor(Date.now() / 1000) % 1000;
    }
  }

  /* #160 占位：把某天的计数器抬到「至少 serial」。
   * 背景：R-1b 选 C 之后，改日期会把同一个流水号借到新日期那天复用
   * （build(kind, 新日期, serial) 不消耗流水）。如果那天已经有别的单领到同号，
   * 两张单就会撞号。所以借号的同时必须占位。
   * 只抬不降：max(当前值, serial)，已经更大的计数器绝不回退（回退=给当天新单发旧号）。 */
  function reserveSerial(kind, day, serial) {
    const want = Number(serial);
    if (!Number.isFinite(want) || want <= 0) return 0;
    const key = window.YanJieMode.key(`docno:seq:${kind}:${day}`);
    try {
      const current = Number(window.localStorage.getItem(key) || '0');
      const next = Math.max(current, want);
      window.localStorage.setItem(key, String(next));
      return next;
    } catch {
      return 0;
    }
  }

  /* #160 只读：某天已经被占到哪个流水号。不写、不消耗、不推进。
   * 用途：改日期借号之前先问一句「我这个流水号在那天是不是已经有人用了」，
   * 用过了就不能借，否则两张单同一天同号（真撞号，不是占位问题）。 */
  function peekSerial(kind, day) {
    const key = window.YanJieMode.key(`docno:seq:${kind}:${day}`);
    try {
      return Number(window.localStorage.getItem(key) || '0') || 0;
    } catch {
      return 0;
    }
  }

  /** kind: 'Q' 报价单 / 'PI' 形式发票；serial 传了就用它重排，不传才消耗新流水号 */
  function build(kind, date, serial) {
    const conf = read();
    const day = dateKey(date);
    const value = serial == null ? (conf.autoSerial ? nextSerial(kind, day) : 1) : serial;
    const padded = String(value).padStart(Number(conf.padding) || 3, '0');
    const sep = conf.dash ? '-' : '';
    const prefix = String(conf.prefix || '').trim();
    return [prefix, kind, day, padded].filter(Boolean).join(sep);
  }

  /** 规则指纹：前缀/分隔符/位数任一变化，已发但未定稿的单号要重排 */
  function signature() {
    const conf = read();
    return [String(conf.prefix || '').trim(), conf.dash ? 'dash' : 'plain', Number(conf.padding) || 3].join('|');
  }

  /** 外部（设置面板）改完规则后广播，单据面板据此重排当前单号 */
  function announce() {
    try {
      document.dispatchEvent(new CustomEvent('yanjie:docno-changed', { detail: read() }));
    } catch {}
  }

  window.YanJieDocNo = { read, save, build, signature, nextSerial, reserveSerial, peekSerial, announce, dateKey };
})();
