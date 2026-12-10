/* 修订态（#146）：基号之外派生 `-R{n}`，纸面与文件名共用同一出口。
 *
 * 口径见 audit/caliber-rev-import/CALIBER.md §1。三条硬约束（改之前先读）：
 *   1. 后缀**不进** `piState.piNo` / `quoteState.quoteNo`，只存 revisionNo；
 *   2. 后缀**不进** `docno.build()`，也不进 `signature()` 的指纹——
 *      否则已发出的单在下次打开时会被判成「规则变了」逐个重排（#132 烧号事故同型）；
 *   3. 递增判据是内容指纹 `payloadHash`，不是导出次数：重印一次不升版。
 *
 * 本模块是纯函数层：不读写 localStorage、不碰 DOM、不改别的单据的 state。
 * 三张单据各有一份 state，调用方自己把 state 传进来（#101 先例：不跨单据读）。
 */
(function () {
  'use strict';

  const PREFIX = '-R';

  /* 不参与指纹的键。
   * - 单号与其规则指纹：单号变了不代表纸面内容变了，且改了号规则不该升版（CALIBER §1.4）。
   * - 修订自身：R 号写进指纹就会每次导出都「变了」，自我循环。
   * - 语种与导出范围：同一份内容出中英两份，必须同一个 R 号。
   * - 汇率时间戳/来源：只是取数元信息，不上纸面。
   * - **汇率表本身 `rates`**（quote.js:525）：这是「跨轮漂移」的真因，单列一条——
   *   `refreshFxRates()` 在网络返回后一次性改写全部币种（4 位小数），而新 profile 的
   *   `ratesUpdatedAt=0` 会被判定过期、启动即自动刷新。于是用户一字未改，
   *   只要刷新落在两次导出之间，指纹就变 → 误升版到 R2（实测反例：
   *   6eafc6b96048b7cf → f818fd2367feef53）。CALIBER §1.4 的纳入清单不含汇率，
   *   成本侧变化由 fees / profitRate / 明细单价承担，汇率属取数。
   *   代价与待定项：手动改汇率若导致纸面折算金额变化，不会因此升版；
   *   若 Racyn 认为「改汇率也算改单」，须另立口径，不能只靠改这一行。
   * - 运费/保险计算器：它们的**结果**已回填进 fees.*，只认结果，不认输入过程
   *   （计算器内部的 rows 以商品 id 作键，id 每次新建都会变，纳入必然误升版）。 */
  const DROP = new Set([
    'piNo',
    'quoteNo',
    'docNoSig',
    'docNoSerial',
    'docNoIssued',
    'docNoManual',
    'revisionEnabled',
    'revisionNo',
    'revisionDate',
    'revisionIssued',
    'revisionSourceNo',
    'language',
    'exportScope',
    'rates',
    'ratesUpdatedAt',
    'ratesSource',
    'freightCalc',
    'insuranceCalc',
  ]);

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  /* 本地日期 YYYY-MM-DD。不用 toISOString()：那是 UTC，
   * 东八区晚上 8 点后会算成第二天，修订日期会平白跳一天。 */
  function localDateISO() {
    const d = new Date();
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  /* 印记只认「正整数 + 非空指纹」这一种形态；其它一律当没有印记。
   * 老草稿没有这个字段 → null，打开时不升版。 */
  function normalizeIssued(value) {
    if (!value || typeof value !== 'object') return null;
    const no = Number(value.no);
    const hash = typeof value.hash === 'string' ? value.hash : '';
    if (!Number.isFinite(no) || no < 1 || !hash) return null;
    return { no: Math.floor(no), hash };
  }

  /* 老草稿补齐五个字段：读出来必须是 revisionNo=0 / revisionEnabled=false /
   * revisionDate='' / revisionIssued=null / revisionSourceNo=''，且不换号、不报错。 */
  function normalize(state) {
    if (!state || typeof state !== 'object') return state;
    state.revisionEnabled = state.revisionEnabled === true;
    const no = Number(state.revisionNo);
    state.revisionNo = Number.isFinite(no) && no > 0 ? Math.floor(no) : 0;
    state.revisionDate = typeof state.revisionDate === 'string' ? state.revisionDate : '';
    state.revisionIssued = normalizeIssued(state.revisionIssued);
    state.revisionSourceNo = typeof state.revisionSourceNo === 'string' ? state.revisionSourceNo : '';
    // 印记比 revisionNo 新（例如外部改了 state）：以印记为准，避免回退到更小的 R 号
    if (state.revisionIssued && state.revisionNo < state.revisionIssued.no) {
      state.revisionNo = state.revisionIssued.no;
    }
    return state;
  }

  /** 当前该显示第几版；未开启修订返回 0（= 不带后缀） */
  function activeNo(state) {
    if (!state || state.revisionEnabled !== true) return 0;
    const issued = normalizeIssued(state.revisionIssued);
    const value = Math.max(Number(state.revisionNo) || 0, issued ? issued.no : 0);
    return value > 0 ? Math.floor(value) : 0;
  }

  /** 基号 + -R{n}。纸面与文件名都走这里，不许各拼各的。 */
  function displayNo(baseNo, state) {
    const base = baseNo == null ? '' : String(baseNo);
    const no = activeNo(state);
    return no > 0 ? `${base}${PREFIX}${no}` : base;
  }

  /* 稳定序列化：键排序、数值定点、空串与缺失等价。
   * 不做这三件事，每次保存的键顺序或浮点尾数都会让指纹「变」，一导出就升版。 */
  function canon(value) {
    if (value === null || value === undefined) return null;
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) return null;
      const rounded = Math.round(value * 1e6) / 1e6;
      return Object.is(rounded, -0) ? 0 : rounded;
    }
    if (typeof value === 'boolean') return value;
    if (typeof value === 'string') return value === '' ? null : value;
    if (Array.isArray(value)) {
      return value.map((item) => canon(item));
    }
    if (typeof value === 'object') {
      const out = {};
      Object.keys(value)
        .sort()
        .forEach((key) => {
          if (key === 'id') return; // 商品行 id 是界面身份，不是纸面内容
          if (key.charAt(0) === '_') return; // 内部临时键
          if (DROP.has(key)) return;
          const item = canon(value[key]);
          if (item === null) return; // 空值不进指纹，避免 undefined → '' 的假变更
          out[key] = item;
        });
      return out;
    }
    return null;
  }

  /* FNV-1a 64 位。同步、无依赖、同输入同输出，适合「同一份内容必须同号」的判据。
   * 不用 crypto.subtle：它是异步的，导出路径里已经有一堆 await，再插一个会让
   * 「动作开始时算一次」变成两次取样，中英可能拿到不同 R 号。 */
  function fnv1a64(text) {
    let hash = 0xcbf29ce484222325n;
    const prime = 0x100000001b3n;
    const mask = 0xffffffffffffffffn;
    for (let i = 0; i < text.length; i += 1) {
      hash ^= BigInt(text.charCodeAt(i));
      hash = (hash * prime) & mask;
    }
    return hash.toString(16).padStart(16, '0');
  }

  /** 内容指纹：决定纸面内容的业务字段做稳定序列化后取 hash */
  function payloadHash(state) {
    try {
      return fnv1a64(JSON.stringify(canon(state || {})));
    } catch {
      return '';
    }
  }

  /* 导出前定版：**一次导出动作只调一次**，返回值在本次动作内对所有语种复用。
   * 逐份文件调用会算出「中英不同 R 号」（CALIBER §1.4 第 2 条）。
   * 返回 { enabled, no, hash, mode, needsWrite, display(base) }：
   *   mode='off'  未开启修订 → 不带后缀
   *   mode='init' 首次定版（导入后还没导出过）→ 用当前 revisionNo（缺则 1）
   *   mode='keep' 内容未变 → 沿用印记的号，不 +1
   *   mode='bump' 内容变了 → 印记号 +1 */
  function prepareExport(state) {
    const off = {
      enabled: false,
      no: 0,
      hash: '',
      mode: 'off',
      needsWrite: false,
      display: (base) => (base == null ? '' : String(base)),
    };
    if (!state || state.revisionEnabled !== true) return off;

    const hash = payloadHash(state);
    const issued = normalizeIssued(state.revisionIssued);
    let no;
    let mode;

    if (!issued) {
      no = Math.max(1, activeNo(state));
      mode = 'init';
    } else if (issued.hash === hash) {
      no = issued.no;
      mode = 'keep';
    } else {
      no = issued.no + 1;
      mode = 'bump';
    }

    return {
      enabled: true,
      no,
      hash,
      mode,
      needsWrite: mode !== 'keep' || state.revisionNo !== no,
      display: (base) => `${base == null ? '' : String(base)}${PREFIX}${no}`,
    };
  }

  /* 导出**成功后**才写回：导出失败或用户取消不能烧掉一个 R 号。
   * bump 才更新 revisionDate；keep 只把 revisionNo 对齐印记，不动日期与印记。 */
  function commitExport(state, prepared) {
    if (!state || !prepared || !prepared.enabled) return state;
    if (prepared.mode === 'keep') {
      if (state.revisionNo !== prepared.no) state.revisionNo = prepared.no;
      return state;
    }
    state.revisionNo = prepared.no;
    state.revisionDate = localDateISO();
    state.revisionIssued = { no: prepared.no, hash: prepared.hash };
    return state;
  }

  /* 进入修订态的两个入口之一（另一个是导入落表，见 #148）：
   * 用户手动打开开关。开启即定住 R 号，未定版时置 1，日期记当天。 */
  function enable(state, options) {
    if (!state || typeof state !== 'object') return state;
    const opts = options || {};
    state.revisionEnabled = true;
    if (!(Number(state.revisionNo) > 0)) state.revisionNo = 1;
    if (!state.revisionDate) state.revisionDate = localDateISO();
    if (typeof opts.sourceNo === 'string' && opts.sourceNo) {
      state.revisionSourceNo = opts.sourceNo; // 来件单号：只存不印
    }
    return state;
  }

  /** 关掉开关 = 主动放弃标识；R 号留在草稿里，再次打开能接上（不是重置） */
  function disable(state) {
    if (!state || typeof state !== 'object') return state;
    state.revisionEnabled = false;
    return state;
  }

  /** 新建 / 清空单据：新单没有「改过」这回事 */
  function reset(state) {
    if (!state || typeof state !== 'object') return state;
    state.revisionEnabled = false;
    state.revisionNo = 0;
    state.revisionDate = '';
    state.revisionIssued = null;
    state.revisionSourceNo = '';
    return state;
  }

  window.YanJieRevision = {
    displayNo,
    activeNo,
    payloadHash,
    prepareExport,
    commitExport,
    enable,
    disable,
    reset,
    normalize,
    normalizeIssued,
    localDateISO,
  };
})();
