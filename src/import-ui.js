/* 导入已有单据 + 修订态显示（#148）。
 *
 * 分工（读这段再改）：
 *   - 解析在 electron/import-parse.js（#147 已交付），这里只调 window.desktop.parseImportFile；
 *   - 递增与持久化在 src/revision.js（#146 已交付），这里**不碰** state，
 *     只调 QuoteApp/PIApp 暴露的 setRevision / getRevision；
 *   - 落表一律走「表单控件 + 派发 input/change」——表单是唯一数据源（铁律 5）。
 *     不写 quoteState/piState，不新增 IPC，不改 preload。
 *
 * 三条硬约束：
 *   1. 带后缀的号绝不写进 quoteNo/piNo（ensurePiNo 会用基号覆盖，历史坑）；
 *      来件单号只作为 revisionSourceNo 记在修订态里，不落单号框。
 *   2. 覆盖前必须二次确认：第一次是勾选+改值，第二次是列出「旧值 → 新值」再点确认。
 *   3. 认到但落不下去的（NO_SLOT / 选项不存在 / 无法换算）一律显式列出，不静默丢。
 */
(function () {
  'use strict';

  const EXT_OK = ['.pdf', '.docx', '.xlsx', '.csv'];
  const EXT_IMAGE = ['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif', '.tif', '.tiff'];
  const DAY_MS = 86400000;

  /* 落表映射：canonical 键 → 目标控件。
   * kind: text 直接写；date 写 YYYY-MM-DD；select 必须选项存在；days 由日期换算成天数。 */
  const DOCS = {
    quote: {
      name: '报价单',
      pane: '[data-quote-pane="quote"]',
      api: () => window.QuoteApp,
      entry: 'quoteImportOpen',
      file: 'quoteImportFile',
      chip: 'quoteRevChip',
      chipText: 'quoteRevText',
      fields: [
        { key: 'buyer', target: '#quoteCustomer' },
        /* #152 把买方四项补进字段表之后，解析层真的会返回这四个键了；
         * 映射表不接就是「认到了、界面上一个字都不出现」——静默丢弃，明令禁止。 */
        { key: 'contact', target: '#quoteContact' },
        { key: 'buyerAddress', target: '#quoteBuyerAddress' },
        { key: 'buyerPhone', target: '#quoteBuyerPhone' },
        { key: 'buyerEmail', target: '#quoteBuyerEmail' },
        { key: 'date', target: '#quoteDate', kind: 'date' },
        { key: 'validity', target: '#quoteValidity', kind: 'days' },
        { key: 'portLoading', target: '#quotePortLoading' },
        { key: 'destination', target: '#quoteDestination' },
        { key: 'tradeTerm', target: '#quoteTradeTerm', kind: 'select' },
        { key: 'currency', target: '#quoteCurrency', kind: 'select' },
        { key: 'payment', target: '#quotePayment' },
        { key: 'delivery', target: '#quoteDelivery' },
        { key: 'remarks', target: '#quoteNotes' },
      ],
      items: {
        container: '#quoteItems',
        add: '#quoteAddItem',
        remove: '[data-remove-item]',
        nameField: 'name',
        priceField: 'price',
        priceMode: '[data-item-mode="price"]',
      },
    },
    pi: {
      name: 'PI',
      pane: '[data-quote-pane="pi"]',
      api: () => window.PIApp,
      entry: 'piImportOpen',
      file: 'piImportFile',
      chip: 'piRevChip',
      chipText: 'piRevText',
      fields: [
        { key: 'buyer', target: '#piBuyer' },
        { key: 'buyerContact', target: '#piBuyerContact' },
        { key: 'contact', target: '#piBuyerContact' },
        { key: 'buyerAddress', target: '#piBuyerAddress' },
        { key: 'buyerPhone', target: '#piBuyerPhone' },
        { key: 'buyerEmail', target: '#piBuyerEmail' },
        { key: 'date', target: '#piDate', kind: 'date' },
        { key: 'validity', target: '#piValidity', kind: 'days' },
        { key: 'portLoading', target: '#piPortLoading' },
        { key: 'destination', target: '#piPortDestination' },
        { key: 'tradeTerm', target: '#piTradeTerm', kind: 'select' },
        { key: 'currency', target: '#piCurrency', kind: 'select' },
        { key: 'payment', target: '#piPayment' },
        { key: 'delivery', target: '#piDelivery' },
        { key: 'remarks', target: '#piRemarks' },
      ],
      items: {
        container: '#piItems',
        add: '#piAddItem',
        remove: '[data-item-remove]',
        nameField: 'description',
        priceField: 'unitPrice',
        priceMode: '',
      },
    },
  };

  /* 「未判」不是一个置信度档位，是「这一条没算出置信度」。它必须显式出现：
   * 空徽章看起来像加载没完，而绿色看起来像「没问题」——两种都是假象。 */
  const CONF_TEXT = { high: '高', medium: '中', low: '低', '': '未判' };
  const CONF_ORDER = { high: 3, medium: 2, low: 1 };

  /* ---------------- #169 顶栏三项：通道 / 积分 / 降级原因 ----------------
   *
   * 硬规矩（CALIBER §5.2 + H3），这一层只做“照原样显示”，一个数都不许自己造：
   *   1. 通道名不认识就原样印出来，绝不替它换成更好看的名字（编通道名＝撒谎）；
   *   2. 没有 credit 就不显示积分那一段；有 DeepSeek 必须印「不适用（自费通道）」，
   *      印 0 会被读成免费，而它其实在花用户的 API 钱；
   *   3. 降级要给出后端原文原因，只说「通道=本地」等于没解释。
   *
   * 通道枚举只映射“同一个东西的不同写法”（ai/local 这类代码 → 中文），
   * 不做 ai → Accio 这种猜测：ai 到底是 Accio 还是 DeepSeek，只有后端知道。 */
  const CHANNEL_LABEL = {
    ai: 'AI',
    accio: 'Accio',
    deepseek: 'DeepSeek',
    local: '本地解析',
    'local-parse': '本地解析',
    rule: '本地解析',
  };

  function channelToken(result) {
    return String((result && (result.channel || result.provider)) || '').trim().toLowerCase();
  }

  /* 这条回包到底是不是 AI 判的。用途只有一个：决定「缺置信度」怎么读。
   *   AI 通道：置信度是本地按契约 §3 算的，算不出来说明这条判不了 → 不许默认勾（不许假绿）；
   *   本地通道（#147 那条 pdf/docx/xlsx/csv）：本来就不产置信度，保持老行为全勾。
   * 判不准时按 AI 处理——宁可少勾一个让人自己点，也不能替他把没判过的值勾上。 */
  function isAiChannel(result) {
    const token = channelToken(result);
    if (token === 'local' || token === 'local-parse' || token === 'rule') return false;
    if (token) return true; // ai / accio / deepseek 以及任何后端新报的名字
    const label = typeof (result && result.channelLabel) === 'string' ? result.channelLabel : '';
    if (/本地|local/i.test(label)) return false;
    /* 既没有 channel 也没有 label：就是 #147 的本地链，没有 AI 参与。 */
    return false;
  }

  /* 默认勾选的唯一判据（#169 修正一）：
   *   明确判「高」→ 勾；判「中」/「低」→ 不勾；
   *   没有置信度 → AI 通道不勾（等于没判过），本地通道照老行为勾（本来就不产置信度）。
   * 想改这条之前先想清楚：它决定「有多少值会不问人直接写进单子」。 */
  function defaultCheckedFor(result, value) {
    if (value === 'high') return true;
    if (value === 'medium' || value === 'low') return false;
    return !isAiChannel(result);
  }

  function channelText(result) {
    if (!result) return '';
    if (typeof result.channelLabel === 'string' && result.channelLabel.trim()) {
      return result.channelLabel.trim();
    }
    const raw = String((result.channel || result.provider) || '').trim();
    if (raw) return CHANNEL_LABEL[raw.toLowerCase()] || raw;
    /* 没有 channel 字段 = #147 那条纯本地解析链（pdf / docx / xlsx / csv）。
     * 它确实是本地解析，所以写成「本地解析（xlsx）」——既不再让人误读成「通道名叫 xlsx」，
     * 也没有编造一个后端没报告的 AI 通道名。 */
    const kind = String(result.kind || '').trim();
    return kind ? '本地解析（' + kind + '）' : '';
  }

  /* 积分三态（#170 定）：有数值印数值；读不到印「积分未能回读」；DeepSeek 印「不适用（自费通道）」。
   * 关键：**「读不到」不许退化成 0**。上游 `accio-chat.js:296-301` 的 `Number(x) || 0`
   * 会把「字段名不匹配」和「真消耗 0」变成同一个形状（实测 83,357 tokens 用掉、回读却是 0），
   * 所以这里的 0 不能当有效读数：印「消耗 0 积分」＝把「没读到」说成「没花钱」，
   * 那正是「错的也标绿」。规则：0 一律按「未能回读」处理，等 #170 修好上游字段名再放开。
   * 这条是 #169 的规则选择，不是上游契约里的一档——写进回执，别当默认值。 */
  const CREDIT_UNREAD = '积分未能回读';
  const CREDIT_UNREAD_TIP = '上游回读的积分是 0，但本次确实走了通道（#170：字段名不匹配会让「读不到」与「真消耗 0」同形）。'
    + '这里照实报「未能回读」，不印 0，也不回填一个猜的数。';

  function creditText(result) {
    const token = channelToken(result);
    const credit = result && result.credit;
    if (token === 'deepseek') return '不适用（自费通道）';
    if (!credit || typeof credit !== 'object') {
      if (credit === null || credit === undefined) {
        /* 上游明确没给这一格：AI 通道=回读失败；本地通道=本来就没有积分这回事。 */
        return isAiChannel(result) ? CREDIT_UNREAD : '不适用';
      }
      return '';
    }
    if (credit.notApplicable === true) return '不适用';
    const net = Number(credit.net);
    const consumed = Number(credit.consumed);
    const refunded = Number(credit.refunded);
    const base = Number.isFinite(net) ? net : (Number.isFinite(consumed) ? consumed : null);
    if (base === null) return isAiChannel(result) ? CREDIT_UNREAD : '';
    if (base === 0) return isAiChannel(result) ? CREDIT_UNREAD : '不适用';
    const tail = Number.isFinite(refunded) && refunded > 0 ? `（已退 ${refunded}）` : '';
    return '消耗 ' + base + ' 积分' + tail;
  }

  function degradeText(result) {
    if (!result || result.degraded !== true) return '';
    const reason = String(result.degradeReason || result.reason || '').trim();
    return reason || '后端未给降级原因';
  }

  /* AI 契约里每个值是 {value, evidence}；本地解析给的是裸字符串。两种都收，不预设形状。 */
  function cellOf(value) {
    if (value == null) return '';
    if (typeof value === 'object') {
      const inner = value.value;
      return inner == null ? '' : String(inner);
    }
    return String(value);
  }

  /* 只认「干净数字」：带千分位或纯小数才算，其余（欧洲 1.234,56、带单位、带中文）一律判为不可算。
   * 宁可显示「差额无法算」，也不拿一个解析错的数去骗人。 */
  function numOf(value) {
    const text = String(value == null ? '' : value).trim().replace(/[\s\u00a0]/g, '');
    if (!text) return NaN;
    if (!/^-?\d{1,3}(,\d{3})*(\.\d+)?$/.test(text) && !/^-?\d+(\.\d+)?$/.test(text)) return NaN;
    const n = Number(text.replace(/,/g, ''));
    return Number.isFinite(n) ? n : NaN;
  }

  /* #169 修正三：金额列改成**按面板现值现算**。
   *
   * 方向是单向的：数量 × 单价 → 金额。
   * 绝不反过来用金额 ÷ 数量去凑单价、或 ÷ 单价去凑数量——那是「反推」，
   * 一旦来件金额本身是错的，反推会把错的数按比例摊到单价上，人看不出来。
   * 来件金额只当核对证据（摆进差额提示里），不落表；单据两侧本来就按现值重算。
   */
  function calcAmount(item) {
    const qty = numOf(item && item.qty);
    const price = numOf(item && item.unitPrice);
    if (!Number.isFinite(qty) || !Number.isFinite(price)) return '';
    return (Math.round(qty * price * 100) / 100).toFixed(2);
  }

  /* 差额优先按**现值**算（用户一改数量/单价就跟着变）；
   * 现值三个数不齐时才退回后端给的 diff。是否 amountMismatch 仍以解析层的判定起手，
   * 用户在面板上改动后由 refreshItemCalc 按现值重判——面板只把数摆出来，绝不改数去凑平。 */
  function diffOf(item) {
    const qty = numOf(item.qty);
    const price = numOf(item.unitPrice);
    const amount = numOf(item.amount);
    if (Number.isFinite(qty) && Number.isFinite(price) && Number.isFinite(amount)) {
      return Math.abs(amount - qty * price).toFixed(2);
    }
    const given = numOf(item.diff);
    if (Number.isFinite(given)) return given.toFixed(2);
    return '';
  }

  /* 金额格显示什么：有现值就显示现值；现值算不出（数量/单价不是可算的数）才显示来件原值。
   * 两种情况的 title 不一样，免得把「来件原值」看成「系统算出来的」。 */
  const AMOUNT_TIP_CALC = '按左边填的数量 × 单价由系统现算，改任一个都会跟着变；'
    + '这一格不写入表单，单据上的金额也按现值重算';
  const AMOUNT_TIP_RAW = '数量或单价不是可算的数字，这里显示来件金额原值（不写入表单）';

  function mismatchLine(item) {
    const parts = [
      `数量 <b>${esc(item.qty) || '—'}</b>`,
      `单价 <b>${esc(item.unitPrice) || '—'}</b>`,
      `来件金额 <b>${esc(item.amount) || '—'}</b>`,
    ];
    const calc = calcAmount(item);
    const diff = diffOf(item);
    return `数量 × 单价 ≠ 来件金额：${parts.join(' / ')}`
      + (calc ? `，现值 <b>${esc(calc)}</b>` : '')
      + (diff ? `，差 <b>${esc(diff)}</b>` : '，差额算不出（三个数不齐或不是普通数字格式）')
      + '。<u>金额不写入</u>，由系统按现值与本单口径重算；不要为凑平去改数量或单价。';
  }

  function confTitle(item) {
    if (item.conf === 'high') return '高置信度：三项都对得上，已默认勾选';
    if (item.conf === 'medium') return '中置信度：有一项靠推断，默认不勾，确认后再勾';
    if (item.conf === 'low') return '低置信度：这不是「错误」，是系统没把握，请自己看一眼依据再决定';
    return '解析层没有给这一行的置信度';
  }

  let session = null; // 当前一次导入
  let modal = null;
  let toastTimer = null;

  /* ---------------- 小工具 ---------------- */

  function tplLabel(key) {
    try {
      if (window.YanJieTplFields && typeof window.YanJieTplFields.label === 'function') {
        const label = window.YanJieTplFields.label(key);
        if (label && label !== key) return label;
      }
    } catch (_) {
      /* 字段表没加载时退回键名，不抛 */
    }
    const fallback = {
      buyer: '买方',
      contact: '联系人',
      buyerAddress: '买方地址',
      buyerContact: '买方联系人',
      buyerPhone: '买方电话',
      buyerEmail: '买方邮箱',
      date: '日期',
      validity: '有效期',
      portLoading: '启运港',
      destination: '目的港',
      tradeTerm: '贸易术语',
      currency: '币种',
      payment: '付款方式',
      delivery: '交货期',
      remarks: '备注',
      docNo: '来件单号',
    };
    return fallback[key] || key;
  }

  function extOf(name) {
    const raw = String(name || '');
    const dot = raw.lastIndexOf('.');
    return dot < 0 ? '' : raw.slice(dot).toLowerCase();
  }

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function trim(value, max) {
    const text = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
    return text.length > max ? text.slice(0, max - 1) + '…' : text;
  }

  function sourceText(source) {
    if (!source) return '';
    const bits = [];
    if (source.kind === 'table' || source.kind === 'cell') bits.push('表格');
    else if (source.kind === 'text') bits.push('正文');
    else if (source.kind) bits.push(String(source.kind));
    if (source.page) bits.push('第 ' + source.page + ' 页');
    if (source.line) bits.push('第 ' + source.line + ' 行');
    if (source.cell) bits.push(source.cell);
    const head = bits.join(' · ');
    const snippet = source.snippet ? trim(source.snippet, 46) : '';
    return snippet ? (head ? head + '：' : '') + snippet : head;
  }

  function toast(message, options) {
    const opts = options || {};
    let node = document.getElementById('quoteImportToast');
    if (!node) {
      node = document.createElement('div');
      node.id = 'quoteImportToast';
      node.className = 'quote-import-toast';
      document.body.appendChild(node);
    }
    node.textContent = message;
    node.classList.toggle('is-warn', opts.warn === true);
    node.classList.add('is-on');
    if (toastTimer) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => node.classList.remove('is-on'), opts.duration || 4200);
  }

  /* ---------------- 修订态（只读 + 开关，改 state 一律走 App API） ---------------- */

  function revOf(docType) {
    const api = DOCS[docType].api();
    if (!api || typeof api.getRevision !== 'function') return null;
    try {
      return api.getRevision();
    } catch (_) {
      return null;
    }
  }

  function syncRev(docType) {
    const conf = DOCS[docType];
    const chip = document.getElementById(conf.chip);
    const text = document.getElementById(conf.chipText);
    if (!chip || !text) return;
    const rev = revOf(docType);
    const enabled = Boolean(rev && rev.enabled);
    chip.setAttribute('aria-pressed', enabled ? 'true' : 'false');
    chip.classList.toggle('is-on', enabled);
    if (!rev) {
      text.textContent = '未修订';
      chip.title = '修订态模块未加载（revision.js）';
      return;
    }
    if (enabled) {
      const no = Number(rev.no) > 0 ? Number(rev.no) : 1;
      text.textContent = 'R' + no + (rev.date ? ' · ' + rev.date : '');
      chip.title = '本单已标记为修订版：导出单号与文件名带 -R' + no + '。点一下可关闭。';
    } else {
      text.textContent = '未修订';
      chip.title = '标记为修订版：导出时单号与文件名带 -R{n}，内容再改才递增。未修订时不带后缀。';
    }
  }

  function toggleRev(docType) {
    const conf = DOCS[docType];
    const api = conf.api();
    if (!api || typeof api.setRevision !== 'function') {
      toast('修订态模块未加载，无法切换', { warn: true });
      return;
    }
    const rev = revOf(docType);
    const next = !(rev && rev.enabled);
    const applied = api.setRevision({ enabled: next });
    syncRev(docType);
    if (next && applied) {
      toast('已标记为修订版：下一次导出为 R' + (applied.no || 1));
    } else if (next) {
      toast('已打开修订开关');
    } else {
      toast('已关闭修订：导出不再带 -R 后缀（R 号保留在草稿里）');
    }
  }

  /* ---------------- 弹窗骨架 ---------------- */

  function ensureModal() {
    if (modal) return modal;
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    backdrop.id = 'importModal';
    backdrop.hidden = true;
    backdrop.innerHTML = `
      <div class="modal quote-import-modal" role="dialog" aria-modal="true" aria-labelledby="importTitle">
        <button class="modal-close" id="importClose" type="button" aria-label="关闭">
          <svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" /></svg>
        </button>
        <p class="modal-kicker">IMPORT &amp; REVISE</p>
        <h2 id="importTitle">导入已有单据</h2>
        <p class="modal-intro" id="importIntro"></p>
        <div class="quote-import-body" id="importBody"></div>
        <div class="quote-import-foot" id="importFoot"></div>
      </div>`;
    document.body.appendChild(backdrop);
    modal = backdrop;
    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) closeModal();
    });
    backdrop.querySelector('#importClose').addEventListener('click', () => closeModal());
    return modal;
  }

  function closeModal() {
    ensureModal().hidden = true;
    document.body.classList.remove('is-importing');
    session = null;
  }

  function openModal(docType, title, intro) {
    const node = ensureModal();
    node.hidden = false;
    document.body.classList.add('is-importing');
    node.querySelector('#importTitle').textContent = title;
    node.querySelector('#importIntro').innerHTML = intro;
    node.querySelector('#importBody').innerHTML = '';
    node.querySelector('#importFoot').innerHTML = '';
    node.querySelector('#importBody').dataset.docType = docType;
  }

  function foot(buttons) {
    const node = ensureModal().querySelector('#importFoot');
    node.innerHTML = '';
    for (const item of buttons) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'quote-import-action' + (item.kind ? ' is-' + item.kind : '');
      btn.textContent = item.label;
      if (item.disabled) btn.disabled = true;
      btn.addEventListener('click', item.onClick);
      node.appendChild(btn);
    }
  }

  /* ---------------- 解析：入口 → 进度 → 结果 ---------------- */

  function startImport(docType, file) {
    const conf = DOCS[docType];
    const fileName = (file && file.name) || '未命名文件';
    const ext = extOf(fileName);
    const path = file && window.desktop && window.desktop.pathForFile
      ? String(window.desktop.pathForFile(file) || '')
      : '';

    session = {
      docType,
      fileName,
      filePath: path,
      startedAt: Date.now(),
      elapsed: 0,
      result: null,
      rows: [],
      items: [],
      unlandable: [],
      priceSkipped: 0,
      revWanted: true,
      sourceNo: '',
      replaceItems: true,
    };

    /* 格式不符：就地提示，不调解析（CALIBER §3.1：先挡在门外，别让主进程去猜） */
    if (!EXT_OK.includes(ext)) {
      const isImage = EXT_IMAGE.includes(ext);
      renderError({
        title: '这个格式不能导入',
        code: isImage ? 'IMAGE_NOT_SUPPORTED' : 'FORMAT_UNSUPPORTED',
        reason: isImage ? '暂不支持图片导入' : '只支持 PDF / Word(.docx) / Excel(.xlsx) / CSV',
        message: isImage
          ? '图片需要 OCR 才能取字段，本轮通道没有纳入。请给原文档或带文本层的 PDF。'
          : `「${fileName}」是 ${ext || '无扩展名'}，不在可导入范围内。请换 PDF、Word(.docx)、Excel(.xlsx) 或 CSV。`,
        retry: () => pickFile(docType),
      });
      return;
    }

    if (!path) {
      renderError({
        title: '拿不到文件路径',
        code: 'NO_PATH',
        reason: 'Electron 没有返回真实路径',
        message: '当前环境取不到文件的磁盘路径（浏览器预览就是这样）。请在桌面端里导入。',
        retry: () => pickFile(docType),
      });
      return;
    }

    if (!window.desktop || typeof window.desktop.parseImportFile !== 'function') {
      renderError({
        title: '解析通道没接上',
        code: 'IPC_ERROR',
        reason: 'window.desktop.parseImportFile 不存在',
        message: '这是 preload / 主进程接线的问题（#147），不是文件的问题。请重启应用；仍不行就报给 Electron。',
        retry: () => pickFile(docType),
      });
      return;
    }

    openModal(
      docType,
      '正在解析「' + trim(fileName, 36) + '」',
      '读取文字层、认字段、算置信度；明细行会单独列出。<b>这一步不写任何表单</b>，认完先给你逐项确认。'
    );
    renderLoading();
    foot([{ label: '取消', onClick: () => closeModal() }]);

    const body = ensureModal().querySelector('#importBody');
    const timer = window.setInterval(() => {
      const node = body.querySelector('[data-elapsed]');
      if (node && session) node.textContent = Date.now() - session.startedAt + ' ms';
    }, 100);

    Promise.resolve()
      .then(() => window.desktop.parseImportFile(path, docType))
      .then((result) => {
        if (!session || session.filePath !== path) return; // 已被取消/换文件
        session.elapsed = Date.now() - session.startedAt;
        session.result = result || { ok: false, code: 'EMPTY_RESULT', reason: '解析没有返回结果', message: '这是装置问题：IPC 返回空。' };
        if (session.result.ok !== true) {
          renderError({
            title: '没能认出这张单',
            code: session.result.code || 'NO_RESULT',
            reason: session.result.reason || '解析失败',
            message: session.result.message || '换一份更清晰的来件，或直接手填。',
            retry: () => pickFile(docType),
            partial: session.result,
          });
          return;
        }
        buildPlan();
        renderReady();
      })
      .catch((error) => {
        if (!session) return;
        renderError({
          title: '解析过程抛错了',
          code: 'IPC_ERROR',
          reason: '通道异常',
          message: String((error && error.message) || error || '未知错误') + '。这一条属装置问题，不是文件格式。',
          retry: () => pickFile(docType),
        });
      })
      .then(() => window.clearInterval(timer));
  }

  function renderLoading() {
    const body = ensureModal().querySelector('#importBody');
    body.innerHTML = `
      <div class="qi-loading">
        <span class="qi-spinner" aria-hidden="true"></span>
        <div>
          <strong>正在读取 ${esc(session ? session.fileName : '')}</strong>
          <p>已用 <em data-elapsed>0 ms</em> · 上限 40 MB · 只读，不改文件</p>
        </div>
      </div>`;
  }

  function renderError(info) {
    openModal(
      session ? session.docType : 'quote',
      info.title || '导入失败',
      '失败不等于要重来：下面写清是哪一步没过。取消不会改动表单里的任何内容。'
    );
    const body = ensureModal().querySelector('#importBody');
    const partial = info.partial || {};
    const meta = [];
    if (session && session.fileName) meta.push(trim(session.fileName, 42));
    if (partial.kind) meta.push(String(partial.kind));
    if (partial.source && partial.source.chars) meta.push(partial.source.chars + ' 字符');
    body.innerHTML = `
      <div class="qi-error">
        <div class="qi-error-head">
          <span class="qi-code">${esc(info.code || 'ERROR')}</span>
          <strong>${esc(info.reason || '')}</strong>
        </div>
        <p>${esc(info.message || '')}</p>
        ${meta.length ? `<p class="qi-meta">${esc(meta.join(' · '))}</p>` : ''}
      </div>`;
    foot([
      { label: '重试 / 换一个文件', kind: 'primary', onClick: () => (info.retry ? info.retry() : pickFile(session ? session.docType : 'quote')) },
      { label: '取消', onClick: () => closeModal() },
    ]);
  }

  /* ---------------- 建计划：哪些能落表、落到哪、落不下去为什么 ---------------- */

  function buildPlan() {
    const conf = DOCS[session.docType];
    const result = session.result || {};
    const fields = result.fields || {};
    const confidence = result.confidence || {};
    const sources = result.sources || {};
    const docDate = String(fields.date || '');
    session.rows = [];
    session.unlandable = [];

    const consumed = new Set();
    const usedTargets = new Set();
    /* #169 默认勾选只给「明确判为高」的（契约 §6-③）。「没有置信度」不等于「高」，按通道分流：
     *   AI 通道：置信度是本地按 §3 算的，某个值缺置信度 = 这一条算不出来 → **不勾**，等人看；
     *   本地通道（#147 那条 pdf/docx/xlsx/csv）：本来就不产置信度 → 保持老行为全勾，
     *     但顶栏会明确印「本地解析」，不冒充「AI 判过」。
     * 这一条是「假绿」的唯一入口，别为了少让人点几下就全勾上。 */
    const defaultChecked = (value) => defaultCheckedFor(result, value);

    for (const entry of conf.fields) {
      if (fields[entry.key] == null || fields[entry.key] === '') continue;
      consumed.add(entry.key);
      const raw = fields[entry.key];
      const rowConf = confidence[entry.key] || '';
      const row = {
        key: entry.key,
        label: tplLabel(entry.key),
        kind: entry.kind || 'text',
        target: entry.target,
        conf: rowConf,
        source: sources[entry.key] || null,
        checked: defaultChecked(rowConf),
        value: String(raw),
        note: '',
        land: null,
        reason: '',
      };

      if (row.kind === 'days') {
        /* 表单里的「有效期」是天数，来件给的是日期。换算不出来就不落，绝不把日期塞进数字框。 */
        const base = /^\d{4}-\d{2}-\d{2}$/.test(docDate) ? docDate : '';
        const valid = /^\d{4}-\d{2}-\d{2}$/.test(row.value) ? row.value : '';
        if (!valid) {
          row.reason = '有效期不是可识别日期';
        } else if (!base) {
          row.reason = '来件没有可用的单据日期，无法换算成天数';
        } else {
          const days = Math.round((Date.parse(valid + 'T00:00:00') - Date.parse(base + 'T00:00:00')) / DAY_MS);
          if (!Number.isFinite(days) || days < 1 || days > 365) {
            row.reason = `换算得 ${days} 天，超出 1–365 的允许范围`;
          } else {
            row.value = String(days);
            row.note = `由 ${valid} 换算（单据日期 ${base}）`;
          }
        }
      }

      if (!row.reason) {
        const el = document.querySelector(row.target);
        if (!el) {
          row.reason = '本面板没有这个输入框';
        } else if (row.kind === 'select') {
          const exists = Array.prototype.some.call(el.options, (opt) => opt.value === row.value);
          if (!exists) row.reason = `下拉里没有「${row.value}」这个选项`;
          else row.land = { el, kind: 'select' };
        } else {
          row.land = { el, kind: row.kind === 'date' ? 'date' : 'text' };
        }
      }

      if (row.land) {
        /* 同一个控件只落一次（PI 侧 buyerContact 与 contact 会指向同一格） */
        if (usedTargets.has(entry.target)) continue;
        usedTargets.add(entry.target);
        session.rows.push(row);
      } else {
        session.unlandable.push({ key: row.key, label: row.label, value: row.value, reason: row.reason });
      }
    }

    /* 兜底：解析层给回来的、但本面板没有映射的键，一律列成「认到了但落不下」。
     * 少了这一层，往字段表里加键（#152 就是这样）就会变成「解析有值、界面一个字没有」——
     * 那是最难查的一类静默丢弃。 */
    const showable = (value) => {
      if (value == null) return '';
      if (Array.isArray(value)) return value.map((piece) => String(piece)).join(' / ');
      if (typeof value === 'object') return JSON.stringify(value);
      return String(value);
    };
    for (const key of Object.keys(fields)) {
      if (key === 'items' || consumed.has(key)) continue;
      const value = showable(fields[key]);
      if (!value) continue;
      session.unlandable.push({
        key,
        label: tplLabel(key),
        value,
        reason: '认到了，但本面板没有这个字段的输入框',
      });
    }

    /* 明细（CALIBER §2 八键）。
     * 金额与币种、备注三者的处置不一样，别混：
     *   amount  —— 只用于校验与显示，**不落表**（两侧都现算），所以面板里是只读文本；
     *   currency—— 明细行级不收（整单一个币种），**不造行级输入框**，只显示取值来源；
     *   remarks —— 明细行没有槽位，走 unmapped + 文档级备注补录，**不做行级输入**。
     * confidence 由后端算好传来（§3：面板不许自己判），这里只决定默认勾不勾（仅“高”）。 */
    const items = Array.isArray(fields.items) ? fields.items : [];
    session.items = items.map((item, index) => {
      const raw = item && typeof item === 'object' ? item : {};
      const itemConf = typeof raw.conf === 'string' ? raw.conf : '';
      return {
        index,
        conf: itemConf,
        /* 明细行同样只勾「高」：AI 通道缺 conf = 这一行没判过 → 不勾（§3.4：低置信度不是错误，
         * 但不许默认勾；缺置信度更不许当高）。本地通道仍按老行为全勾。 */
        checked: defaultChecked(itemConf),
        description: cellOf(raw.description),
        spec: cellOf(raw.spec),
        qty: cellOf(raw.qty),
        unit: cellOf(raw.unit),
        unitPrice: cellOf(raw.unitPrice),
        amount: cellOf(raw.amount),
        amountMismatch: raw.amountMismatch === true,
        diff: cellOf(raw.diff),
        currency: cellOf(raw.currency),
        remarks: cellOf(raw.remarks),
        hsCode: cellOf(raw.hsCode),
      };
    });
    if (items.length && !document.querySelector(DOCS[session.docType].items.container)) {
      session.unlandable.push({ key: 'items', label: '商品明细', value: items.length + ' 行', reason: '本面板找不到明细容器' });
      session.items = [];
    }

    /* 来件单号：只作为修订来源记录，绝不写进单号框 */
    const ignored = Array.isArray(result.ignored) ? result.ignored : [];
    const docNoRow = ignored.find((entry) => entry && entry.key === 'docNo');
    session.sourceNo = docNoRow ? String(docNoRow.value || '') : '';

    /* warnings 里认到了但落不下去的（NO_SLOT 买方四项等），与上表合并展示 */
    const warnings = Array.isArray(result.warnings) ? result.warnings : [];
    session.warnings = warnings;
    session.ignored = ignored;
  }

  function existingItems() {
    const conf = DOCS[session.docType].items;
    const box = document.querySelector(conf.container);
    if (!box) return [];
    return Array.prototype.slice.call(box.querySelectorAll('.quote-item'));
  }

  function renderReady() {
    const conf = DOCS[session.docType];
    const result = session.result || {};
    const body = ensureModal().querySelector('#importBody');
    const high = session.rows.filter((row) => row.conf === 'high').length;
    const mid = session.rows.filter((row) => row.conf === 'medium').length;
    const low = session.rows.filter((row) => row.conf === 'low').length;
    const unjudged = session.rows.filter((row) => !CONF_TEXT[row.conf] || row.conf === '').length;
    const items = existingItems();

    ensureModal().querySelector('#importTitle').textContent = '确认「' + trim(session.fileName, 34) + '」认到的内容';

    /* 顶栏：通道 / 耗时 / 积分 / 已截断 / 降级原因（CALIBER §5.2 + H3）。
     * 每一段都只印后端给的原值，缺哪段就不印哪段——绝不补 0、绝不替后端起名。 */
    const introBits = [`通道 <b>${esc(channelText(result) || '未报告')}</b>`];
    introBits.push(`耗时 <b>${session.elapsed} ms</b>`);
    const credit = creditText(result);
    if (credit) {
      const creditTip = credit === CREDIT_UNREAD ? ` title="${esc(CREDIT_UNREAD_TIP)}"` : '';
      /* 「积分未能回读」「消耗 12 积分」本身都带「积分」二字，再套一个「积分」标签就变成
       * 「积分 积分未能回读」「积分 消耗 12 积分」——顶栏本来就是一行卡片式短句，
       * 重复词会让它读起来像 bug。所以按「文案里有没有积分二字」判断，不是按首字。
       * 「不适用」不带这两个字，仍然需要「积分 不适用」才说得清在说什么不适用。 */
      const label = /积分/.test(credit) ? '' : '积分 ';
      introBits.push(`${label}<b${creditTip}>${esc(credit)}</b>`);
    }
    if (result.truncated === true) {
      introBits.push('<b class="qi-trunc" title="来件正文超过通道上限，后半段没有送去抽取；下面缺的字段可能就在被截掉的那段里">已截断</b>');
    }
    const degrade = degradeText(result);
    const mismatchCount = session.items.filter((item) => item.amountMismatch).length;
    ensureModal().querySelector('#importIntro').innerHTML =
      introBits.join(' · ')
      + `<br>识别 <b>${session.rows.length}</b> 个字段（高 ${high} / 中 ${mid} / 低 ${low}${unjudged ? ` / 未判 ${unjudged}` : ''}）`
      + ` · 明细 <b>${session.items.length}</b> 行`
      + (mismatchCount ? `（<b class="qi-mismatch-mark">${mismatchCount} 行金额对不上</b>）` : '')
      + '。'
      + (degrade ? `<br><span class="qi-degrade">已降级：${esc(degrade)}</span>` : '')
      + `<br>勾掉的不会写；值可以直接改。<b>点「下一步」后还要再确认一次才会覆盖表单。</b>`;

    let html = '';
    if (!session.rows.length) {
      html += '<div class="qi-empty">没有认出任何可落表的字段。可以取消后手填，或换一份更清晰的来件。</div>';
    } else {
      html += '<div class="qi-rows">';
      for (const row of session.rows) {
        const title = sourceText(row.source);
        html += `
          <label class="qi-row${row.checked ? '' : ' is-off'}">
            <input type="checkbox" data-row-key="${esc(row.key)}"${row.checked ? ' checked' : ''} />
            <span class="qi-label">${esc(row.label)}<em>${esc(row.key)}</em></span>
            <span class="qi-value">
              <input class="qi-input" data-row-input="${esc(row.key)}" value="${esc(row.value)}" />
              ${row.note ? `<i class="qi-note">${esc(row.note)}</i>` : ''}
            </span>
             <span class="qi-conf is-${row.conf === 'high' || row.conf === 'medium' || row.conf === 'low' ? row.conf : 'unjudged'}"${row.conf ? '' : ' title="解析层没有给这个字段置信度：AI 通道下这等于「没判过」，所以默认不勾，请自己看一眼依据"'}>${esc(CONF_TEXT[row.conf] || '未判')}</span>
            <span class="qi-src" title="${esc(title)}">${esc(trim(title, 26))}</span>
          </label>`;
      }
      html += '</div>';
    }

    if (session.items.length) {
      const replace = session.replaceItems && items.length > 0;
      html += `
        <div class="qi-items">
          <div class="qi-items-head">
            <strong>商品明细 ${session.items.length} 行</strong>
            ${items.length ? `
              <span class="qi-items-mode">
                <label><input type="radio" name="qiItemsMode" value="replace"${replace ? ' checked' : ''} /> 替换现有 ${items.length} 行</label>
                <label><input type="radio" name="qiItemsMode" value="append"${replace ? '' : ' checked'} /> 追加到末尾</label>
              </span>` : '<span class="qi-items-mode">当前没有明细，直接写入</span>'}
          </div>
          <div class="qi-items-table">
            <div class="qi-item qi-item-head" aria-hidden="true">
              <span></span>
              <span>品名</span>
              <span>规格</span>
              <span>数量</span>
              <span>单位</span>
              <span>单价</span>
              <span>金额<i>现算</i></span>
              <span>币种</span>
              <span>HS</span>
              <span>备注</span>
              <span></span>
            </div>
            <div class="qi-items-rows">
              ${session.items.map((item) => {
                const note = item.amountMismatch ? mismatchLine(item) : '';
                return `
              <div class="qi-item${item.checked ? '' : ' is-off'}${item.amountMismatch ? ' is-mismatch' : ''}" data-item-row="${item.index}">
                <input type="checkbox" data-item-index="${item.index}"${item.checked ? ' checked' : ''} title="${esc(confTitle(item))}" />
                <input class="qi-input" data-item-input="description:${item.index}" value="${esc(item.description)}" placeholder="品名" />
                <input class="qi-input" data-item-input="spec:${item.index}" value="${esc(item.spec)}" placeholder="规格" />
                <input class="qi-input qi-item-num" data-item-input="qty:${item.index}" value="${esc(item.qty)}" placeholder="数量" />
                <input class="qi-input qi-item-num" data-item-input="unit:${item.index}" value="${esc(item.unit)}" placeholder="单位" />
                <input class="qi-input qi-item-num" data-item-input="unitPrice:${item.index}" value="${esc(item.unitPrice)}" placeholder="单价" />
                <span class="qi-item-ro" data-item-amount="${item.index}" title="${esc(calcAmount(item) ? AMOUNT_TIP_CALC + (item.amount !== '' && item.amount != null ? `；来件金额 ${item.amount} 仅作核对` : '') : AMOUNT_TIP_RAW)}">${esc(calcAmount(item) || item.amount) || '—'}</span>
                <span class="qi-item-ro qi-item-cur" title="明细行不收币种：整单只用一个币种；来件混用即整份需人工">${esc(item.currency) || '—'}</span>
                <input class="qi-input qi-item-num" data-item-input="hsCode:${item.index}" value="${esc(item.hsCode)}" placeholder="HS" title="HS 编码按来件原样写入；空着就不动表单里的值" />
                <span class="qi-item-ro qi-item-remark" title="${esc(item.remarks) || '来件没有给这一行的备注'}">${esc(trim(item.remarks, 16)) || '—'}</span>
                <button class="qi-item-del" type="button" data-item-remove-row="${item.index}" title="删掉这一行：不写入本单，也不影响其他行">×</button>
                ${note ? `<p class="qi-item-mismatch">${note}</p>` : ''}
              </div>`;
              }).join('')}
            </div>
          </div>
          <p class="qi-hint">单价按<b>来件原值</b>写入：报价单会切到「固定单价」模式，PI 直接写单价列。金额列<b>按现值 数量 × 单价 现算</b>、不落表：改数量或单价它会立刻跟着变，来件金额只在差额提示里留作核对。</p>
          ${session.items.some((item) => item.remarks) ? '<p class="qi-hint">备注列来自来件「认到但没槽位」的内容，只作展示；要补进单子请用下面的补录（写进<b>文档级备注</b>，不冒充行级备注）。</p>' : ''}
        </div>`;
    }

    /* warnings 里「认到了但没采纳」的也要能看见。已经进 rows 的键不再列——
     * 那是「这一条已经落表了，另外还有一条备选因冲突被丢」，混进「落不下去」里就是撒谎。 */
    const unlandable = session.unlandable.slice();
    const landedKeys = new Set(session.rows.map((row) => row.key));
    for (const warn of (session.warnings || [])) {
      if (!warn || !warn.key) continue;
      if (landedKeys.has(warn.key)) continue;
      if (unlandable.some((row) => row.key === warn.key)) continue;
      unlandable.push({
        key: warn.key,
        label: tplLabel(warn.key),
        value: warn.value == null ? '' : String(warn.value),
        reason: warn.message || warn.code || '未采纳',
      });
    }
    if (unlandable.length) {
      html += `
        <details class="qi-unlandable" open>
          <summary>${unlandable.length} 项认到了但没有落表 —— 逐条列出，不静默丢</summary>
          <ul>
            ${unlandable.map((row) => `
              <li><b>${esc(row.label)}</b><em>${esc(row.key)}</em>
                <span class="qi-val">${esc(trim(row.value, 48)) || '—'}</span>
                <span class="qi-why">${esc(row.reason)}</span></li>`).join('')}
          </ul>
        </details>`;
    }

    if (session.sourceNo) {
      html += `<p class="qi-source-no">来件单号 <b>${esc(session.sourceNo)}</b> 只记进修订来源，<u>不写进单号框</u>（单号由本机规则生成，带 -R 的号更不能回写）。</p>`;
    }

    /* 解析层明确不采纳的（docNo / total / seller 等）：按设计不落表，但要让人看得见。
     * 来件里 seller 会出现很多次（卖方块每行一条），按 key 去重，只留第一条作代表。 */
    const seenIgnored = new Set();
    const ignoredExtra = (session.ignored || []).filter((entry) => {
      if (!entry || !entry.key || entry.key === 'docNo') return false;
      if (seenIgnored.has(entry.key)) return false;
      seenIgnored.add(entry.key);
      return true;
    });
    if (ignoredExtra.length) {
      html += `
        <details class="qi-unlandable">
          <summary>${ignoredExtra.length} 项按设计不采纳 —— 列出来是为了让你核对有没有该手填的</summary>
          <ul>
            ${ignoredExtra.map((entry) => `
              <li><b>${esc(tplLabel(entry.key))}</b><em>${esc(entry.key)}</em>
                <span class="qi-val">${esc(trim(entry.value, 48)) || '—'}</span>
                <span class="qi-why">${esc(entry.reason || '来件里的这类值由本机规则或卖方档案决定，不从来件取')}</span></li>`).join('')}
          </ul>
        </details>`;
    }

    html += `
      <label class="qi-rev">
        <input type="checkbox" id="qiRevWanted"${session.revWanted ? ' checked' : ''} />
        <span>标记为修订版：导出时单号与文件名带 <b>-R{n}</b></span>
        <em id="qiRevState">${esc(revStateText())}</em>
      </label>`;

    body.innerHTML = html;

    body.querySelectorAll('[data-row-key]').forEach((box) => {
      box.addEventListener('change', () => {
        const row = session.rows.find((item) => item.key === box.dataset.rowKey);
        if (!row) return;
        row.checked = box.checked;
        box.closest('.qi-row').classList.toggle('is-off', !box.checked);
        updateFoot();
      });
    });
    body.querySelectorAll('[data-row-input]').forEach((input) => {
      input.addEventListener('input', () => {
        const row = session.rows.find((item) => item.key === input.dataset.rowInput);
        if (row) row.value = input.value;
      });
    });
    body.querySelectorAll('[data-item-index]').forEach((box) => {
      box.addEventListener('change', () => {
        const item = session.items.find((entry) => String(entry.index) === box.dataset.itemIndex);
        if (!item) return;
        item.checked = box.checked;
        box.closest('.qi-item').classList.toggle('is-off', !box.checked);
        updateFoot();
      });
    });
    body.querySelectorAll('[data-item-input]').forEach((input) => {
      input.addEventListener('input', () => {
        const [field, index] = String(input.dataset.itemInput).split(':');
        const item = session.items.find((entry) => String(entry.index) === index);
        if (!item) return;
        item[field] = input.value;
        /* 改数量或单价，金额必须当场跟着变（#169 修正三）。
         * 只重画这一行的金额格与差额提示，不整表重绘——整表重绘会把焦点和光标位置弄丢。 */
        if (field === 'qty' || field === 'unitPrice') refreshItemCalc(input.closest('.qi-item'), item);
      });
    });
    /* 删行：直接从待写入清单里移走（不是只取消勾选——取消勾选还能再勾回来，删是明确不要了）。
     * 删完重画一次，行号与「N 行」计数才不会对不上。 */
    body.querySelectorAll('[data-item-remove-row]').forEach((button) => {
      button.addEventListener('click', () => {
        const index = button.dataset.itemRemoveRow;
        const at = session.items.findIndex((entry) => String(entry.index) === index);
        if (at < 0) return;
        const gone = session.items.splice(at, 1)[0];
        toast('已删掉第 ' + (Number(index) + 1) + ' 行'
          + (gone && gone.description ? '「' + trim(gone.description, 14) + '」' : '')
          + '，不写入本单');
        renderReady();
      });
    });
    body.querySelectorAll('input[name="qiItemsMode"]').forEach((radio) => {
      radio.addEventListener('change', () => {
        session.replaceItems = radio.value === 'replace';
      });
    });
    const revBox = body.querySelector('#qiRevWanted');
    if (revBox) {
      revBox.addEventListener('change', () => {
        session.revWanted = revBox.checked;
        const state = body.querySelector('#qiRevState');
        if (state) state.textContent = revStateText();
      });
    }

    updateFoot();
  }

  /* 改数量/单价后，只重画这一行的金额格与差额提示。
   * 金额永远由 qty × price 现算；来件金额不再出现时，就靠差额提示那一行把它留着，
   * 否则「来件原来写的是多少」这条证据会在用户改动的那一刻消失。 */
  function refreshItemCalc(rowEl, item) {
    if (!rowEl || !item) return;
    const cell = rowEl.querySelector('[data-item-amount]');
    const calc = calcAmount(item);
    if (cell) {
      cell.textContent = calc || String(item.amount || '') || '—';
      cell.title = calc
        ? AMOUNT_TIP_CALC + (item.amount !== '' && item.amount != null ? `；来件金额 ${item.amount} 仅作核对` : '')
        : AMOUNT_TIP_RAW;
    }
    const liveDiff = numOf(diffOf(item));
    const mismatch = Number.isFinite(liveDiff) ? liveDiff > 0.005 : item.amountMismatch === true;
    item.amountMismatch = mismatch;
    rowEl.classList.toggle('is-mismatch', mismatch);
    const note = rowEl.querySelector('.qi-item-mismatch');
    if (mismatch) {
      const html = mismatchLine(item);
      if (note) note.innerHTML = html;
      else rowEl.insertAdjacentHTML('beforeend', `<p class="qi-item-mismatch">${html}</p>`);
    } else if (note) {
      note.remove();
    }
  }

  function revStateText() {
    const rev = revOf(session.docType);
    if (!rev) return '修订态模块未加载';
    if (!session.revWanted) return rev.enabled ? '当前已标记，本次会关掉' : '当前未修订';
    if (rev.enabled) return '当前已标记 R' + (rev.no || 1);
    return '当前未修订，导入后会标记为 R1';
  }

  function updateFoot() {
    const picked = session.rows.filter((row) => row.checked).length + session.items.filter((item) => item.checked).length;
    foot([
      {
        label: '下一步：确认覆盖',
        kind: 'primary',
        disabled: picked === 0,
        onClick: () => renderConfirm(),
      },
      { label: '取消', onClick: () => closeModal() },
    ]);
  }

  /* ---------------- 二次确认：把「旧值 → 新值」摆出来 ---------------- */

  function currentOf(row) {
    const el = row.land && row.land.el;
    return el ? String(el.value == null ? '' : el.value) : '';
  }

  function renderConfirm() {
    const body = ensureModal().querySelector('#importBody');
    const conf = DOCS[session.docType];
    const picked = session.rows.filter((row) => row.checked);
    const skipped = session.rows.length - picked.length;
    const writes = [];
    const overwrites = [];
    for (const row of picked) {
      const before = currentOf(row);
      const next = String(row.value);
      if (before === next) continue;
      writes.push({ row, before, next });
      if (before) overwrites.push({ row, before, next });
    }
    const items = session.items.filter((item) => item.checked);
    const existing = existingItems().length;
    const willClear = items.length > 0 && session.replaceItems && existing > 0;

    ensureModal().querySelector('#importTitle').textContent = '最后确认：这些会写进表单';
    ensureModal().querySelector('#importIntro').innerHTML =
      '这一步点了「确认写入」才真正改表单。取消或返回都不会动一个字符。';

    let html = `
      <div class="qi-confirm">
        <p class="qi-confirm-line">
          将写入 <b>${writes.length}</b> 个字段${items.length ? ` + <b>${items.length}</b> 行明细` : ''}；
          ${overwrites.length ? `其中 <b class="qi-danger">${overwrites.length}</b> 项会覆盖已有内容` : '不会覆盖任何已有内容'}。
        </p>`;

    if (overwrites.length) {
      html += `<ul class="qi-diff">${overwrites.map((item) => `
        <li><b>${esc(item.row.label)}</b>
          <span class="qi-old">${esc(trim(item.before, 40))}</span>
          <span class="qi-arrow">→</span>
          <span class="qi-new">${esc(trim(item.next, 40))}</span>
        </li>`).join('')}</ul>`;
    }
    if (writes.length > overwrites.length) {
      html += `<details class="qi-fills"><summary>另外 ${writes.length - overwrites.length} 项是填空（原来为空）</summary><ul>
        ${writes.filter((item) => !item.before).map((item) => `<li><b>${esc(item.row.label)}</b> → ${esc(trim(item.next, 44))}</li>`).join('')}
      </ul></details>`;
    }
    if (willClear) {
      html += `<p class="qi-warn">明细按「替换」写入：现有 <b>${existing}</b> 行会被清掉（这一步不可撤销，但可以再手填回来）。</p>`;
    } else if (items.length) {
      html += `<p class="qi-hint">明细按「追加」写入：现有 ${existing} 行保留，新 ${items.length} 行加到末尾。</p>`;
    }
    if (skipped) html += `<p class="qi-hint">有 ${skipped} 个字段被勾掉，不会写入。</p>`;
    if (session.unlandable.length) {
      html += `<p class="qi-hint">另有 ${session.unlandable.length} 项没有落点（见上一步清单），本次不写。</p>`;
    }
    html += `<p class="qi-hint">修订态：${esc(session.revWanted ? '写入后标记为修订版' : '保持当前设置，不标记')}${
      session.sourceNo ? '；来件单号 ' + esc(session.sourceNo) + ' 只记进修订来源' : ''
    }。</p>`;
    html += '</div>';

    body.innerHTML = html;
    foot([
      { label: '确认写入', kind: 'primary', onClick: () => applyPlan() },
      { label: '返回修改', onClick: () => renderReady() },
      { label: '取消', onClick: () => closeModal() },
    ]);
  }

  /* ---------------- 落表：只碰表单控件，不碰 state ---------------- */

  /* 落表是「写控件 + 派发 input」，而派发 input 会顺手把可搜索下拉（combo.js）叫起来：
   * 国别 / 目的港 / 有效期都挂了 combo，候选层弹出来不会自己消失，
   * 导入结束后表单上就留一块「没有匹配项，可直接填写」的浮层挡视线（真机截图抓到过）。
   *
   * 走 combo 自己的关闭路径：combo.js:210 在 surface 上监听 Esc → hideNow()。
   * 注意**不能**用「派发 mousedown 让全局 dismiss 收掉」那招——combo 的全局 dismiss
   * （combo.js:53 bindGlobalDismiss）只在 open() 里注册，而派发 input 走的是另一条分支
   * （combo.js:174-188），压根没注册过，mousedown 派了也没人听（第一版就是这么失败的）。 */
  function closeCombo(el) {
    if (!el) return;
    /* select 被 combo 增强后，真正的 surface 是它前面那个 input.combo-input；没增强就只有它自己 */
    let surface = el;
    if (el.tagName === 'SELECT') {
      surface = el.id ? document.querySelector('input.combo-input[data-combo-for="' + el.id + '"]') : null;
    }
    if (!surface) return;
    surface.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  }

  function writeField(row) {
    const el = row.land.el;
    const kind = row.land.kind;
    const value = String(row.value);
    const before = String(el.value == null ? '' : el.value);
    if (before === value) return 'same';
    if (kind === 'select') {
      el.value = value;
      if (el.value !== value) return 'fail';
      el.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      el.value = value;
      /* type=date 收到非法值会被浏览器清空；用回读判真假，不假装成功 */
      if (el.value !== value) return 'fail';
      el.dispatchEvent(new Event('input', { bubbles: true }));
      closeCombo(el);
    }
    return before ? 'overwrite' : 'write';
  }

  function setRowField(row, field, value) {
    const el = row.querySelector(`[data-item-field="${field}"]`);
    if (!el) return false;
    el.value = value == null ? '' : String(value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }

  /* 复用那一行必须先清干净：留着上一行的规格/HS 就等于把 A 的规格挂到 B 的品名下，
   * 是最难被发现的一类脏数据。这里清的是「被替换掉的旧行」，不是「来件没给值」。 */
  function clearRow(row) {
    setRowField(row, 'spec', '');
    setRowField(row, 'hsCode', '');
  }

  function fillRow(row, item) {
    const conf = DOCS[session.docType].items;
    setRowField(row, conf.nameField, item.description || '');
    /* 来件没给数量就不动这一格（§3.4：识别不到的不写入），绝不自造 1 */
    if (item.qty !== '' && item.qty != null) setRowField(row, 'qty', item.qty);
    if (item.unit) setRowField(row, 'unit', item.unit);
    /* #169：规格与品名在两侧表单里是两个独立输入（quote.js:1806 / pi.js:950）。
     * 不落规格＝「面板上看得见、单子上没有」，等于把来件的规格静默丢掉。 */
    if (item.spec) setRowField(row, 'spec', item.spec);
    if (item.hsCode) setRowField(row, 'hsCode', item.hsCode);
    if (!item.unitPrice) return;
    /* 报价单：单价列只在「固定单价」模式下存在，先切模式（点击即切，会重画这一行） */
    if (conf.priceMode) {
      const id = row.dataset.id;
      const button = row.querySelector(conf.priceMode);
      if (button && !button.classList.contains('is-active')) button.click();
      const again = document.querySelector(`${conf.container} .quote-item[data-id="${id}"]`) || row;
      /* #187 来件的计价币种在这条通道里拿不到：解析器只出数字，不出「这是哪种钱」。
       * 而报价单的「报价单价」框有自己的录入币种（`priceInput.currency`）：
       *   ① 空串 = 跟随报价币种（这是本系统对该字段的既定语义，不是我默认出来的）→ 数字原样落进去是对的；
       *   ② 已切成 CNY 等 → 原样落进去会被再折一次，20,774.62 变 3,113.95。
       * 所以只走 ①；② 一律不写数值，改成记进「认到了但没落表」清单，
       * 让用户看到「来件有单价、因为币种不明没写」，而不是静默塞一个错的数字进去。 */
      const inputCurrency = String(
        (window.QuoteApp && window.QuoteApp.getData ? window.QuoteApp.getData().priceInput || {} : {}).currency || ''
      );
      if (inputCurrency) {
        session.priceSkipped = (session.priceSkipped || 0) + 1;
        return;
      }
      setRowField(again, conf.priceField, item.unitPrice);
      return;
    }
    setRowField(row, conf.priceField, item.unitPrice);
  }

  function landItems() {
    const items = session.items.filter((item) => item.checked);
    const conf = DOCS[session.docType].items;
    const box = document.querySelector(conf.container);
    const addBtn = document.querySelector(conf.add);
    if (!items.length || !box) return { rows: 0, cleared: 0 };

    const before = box.querySelectorAll('.quote-item').length;
    let cleared = 0;
    if (session.replaceItems && before > 0) {
      /* 两边实现都保留至少一行（pi.js:2305 直接弹「至少保留一行」，quote.js:2906 删空后自动补一行），
       * 所以这里只删到剩 1 行，再把这一行当「第一行」复用，避免多出一条空行。 */
      let guard = 0;
      while (box.querySelectorAll('.quote-item').length > 1 && guard < 80) {
        const rows = box.querySelectorAll('.quote-item');
        const button = rows[0].querySelector(conf.remove);
        if (!button) break;
        button.click();
        guard += 1;
      }
      cleared = before - box.querySelectorAll('.quote-item').length;
    }

    let landed = 0;
    let reuse = 0;
    if (session.replaceItems) {
      const rest = box.querySelectorAll('.quote-item');
      const row = rest[rest.length - 1];
      if (row) {
        clearRow(row);
        fillRow(row, items[0]);
        landed += 1;
        reuse = 1;
      }
    }
    for (const item of items.slice(reuse)) {
      if (!addBtn) break;
      addBtn.click();
      const rows = box.querySelectorAll('.quote-item');
      fillRow(rows[rows.length - 1], item);
      landed += 1;
    }
    return { rows: landed, cleared, priceSkipped: session.priceSkipped || 0 };
  }

  function applyPlan() {
    const conf = DOCS[session.docType];
    let written = 0;
    let overwritten = 0;
    let same = 0;
    const failed = [];
    for (const row of session.rows) {
      if (!row.checked) continue;
      const outcome = writeField(row);
      if (outcome === 'write') written += 1;
      else if (outcome === 'overwrite') {
        written += 1;
        overwritten += 1;
      } else if (outcome === 'same') same += 1;
      else failed.push(row.label);
    }

    const itemResult = landItems();

    let revNote = '修订态未改';
    const api = conf.api();
    if (session.revWanted && api && typeof api.setRevision === 'function') {
      const applied = api.setRevision({ enabled: true, sourceNo: session.sourceNo || undefined });
      revNote = applied && applied.no ? '已标记为 R' + applied.no : '已标记为修订版';
    } else if (session.revWanted === false && api && typeof api.setRevision === 'function') {
      /* 用户取消勾选：只在当前已是修订态时才需要关掉，未修订就别多调一次 */
      const now = revOf(session.docType);
      if (now && now.enabled) {
        api.setRevision({ enabled: false });
        revNote = '已关闭修订';
      }
    }
    syncRev(session.docType);

    const parts = [
      `写入 ${written} 个字段`,
      overwritten ? `覆盖 ${overwritten} 项` : '',
      same ? `${same} 项本来相同` : '',
      itemResult.rows ? `明细 ${itemResult.rows} 行${itemResult.cleared ? `（清掉原 ${itemResult.cleared} 行）` : ''}` : '',
      itemResult.priceSkipped
        ? `${itemResult.priceSkipped} 行报价单价因来件币种不明未写入（硬写会缩水，请手填）`
        : '',
      revNote,
      failed.length ? `写入失败 ${failed.length} 项：${failed.join('、')}` : '',
    ].filter(Boolean);

    closeModal();
    toast(parts.join(' · '), { warn: failed.length > 0, duration: failed.length ? 7000 : 4200 });
  }

  /* ---------------- 入口：点选 + 拖拽 ---------------- */

  function pickFile(docType) {
    const input = document.getElementById(DOCS[docType].file);
    if (!input) {
      toast('找不到文件选择框（' + DOCS[docType].file + '），界面可能没加载完整', { warn: true });
      return;
    }
    input.value = '';
    input.click();
  }

  function dropHint(docType) {
    let node = document.getElementById('importDropHint');
    if (!node) {
      node = document.createElement('div');
      node.id = 'importDropHint';
      node.className = 'quote-import-drop';
      node.innerHTML = `
        <div class="quote-import-drop-card">
          <strong>松手导入<span data-drop-doc></span></strong>
          <p>支持 PDF / Word(.docx) / Excel(.xlsx) / CSV · 只读来件，认完先确认再落表</p>
        </div>`;
      document.body.appendChild(node);
    }
    const label = node.querySelector('[data-drop-doc]');
    if (label) label.textContent = ' · ' + DOCS[docType].name;
    return node;
  }

  function bindPane(docType) {
    const pane = document.querySelector(DOCS[docType].pane);
    if (!pane) return false;
    let depth = 0;
    pane.addEventListener('dragenter', (event) => {
      if (!event.dataTransfer) return;
      event.preventDefault();
      depth += 1;
      dropHint(docType).classList.add('is-on');
    });
    pane.addEventListener('dragover', (event) => {
      if (!event.dataTransfer) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
    });
    pane.addEventListener('dragleave', (event) => {
      event.preventDefault();
      depth = Math.max(0, depth - 1);
      if (depth === 0) dropHint(docType).classList.remove('is-on');
    });
    pane.addEventListener('drop', (event) => {
      event.preventDefault();
      depth = 0;
      dropHint(docType).classList.remove('is-on');
      const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
      if (!file) {
        toast('没拿到文件：拖进来的不是文件，或者是空拖拽', { warn: true });
        return;
      }
      startImport(docType, file);
    });
    return true;
  }

  function bindDoc(docType) {
    const conf = DOCS[docType];
    const button = document.getElementById(conf.entry);
    if (button) {
      button.addEventListener('click', () => pickFile(docType));
    }
    const input = document.getElementById(conf.file);
    if (input) {
      input.addEventListener('change', () => {
        const file = input.files && input.files[0];
        if (file) startImport(docType, file);
      });
    }
    const chip = document.getElementById(conf.chip);
    if (chip) {
      chip.addEventListener('click', () => toggleRev(docType));
    }
    bindPane(docType);
    syncRev(docType);
  }

  function init() {
    bindDoc('quote');
    bindDoc('pi');
    /* 切 tab / 草稿被外部改动后，R 号要跟着刷新：读的是 App 的 getRevision，不是本地缓存 */
    document.querySelectorAll('[data-quote-tab]').forEach((tab) => {
      tab.addEventListener('click', () => {
        window.setTimeout(() => {
          syncRev('quote');
          syncRev('pi');
        }, 60);
      });
    });
    document.addEventListener('yanjie:docno-changed', () => {
      syncRev('quote');
      syncRev('pi');
    });
  }

  /* 测试/诊断入口：CDP 探针需要绕开系统文件选择框，直接喂一个「带真实路径的类 File」 */
  window.YanJieImportUI = {
    startImport,
    pick: pickFile,
    state: () => (session ? {
      docType: session.docType,
      fileName: session.fileName,
      filePath: session.filePath,
      elapsed: session.elapsed,
      /* result 为 null = 解析通道压根没被调用（格式不符时就是这样），探针靠它证明「没有解析」 */
      result: session.result
        ? { ok: session.result.ok, kind: session.result.kind || '', code: session.result.code || '' }
        : null,
      rows: session.rows.map((row) => ({ key: row.key, value: row.value, checked: row.checked, conf: row.conf })),
      items: session.items.map((item) => ({ ...item })),
      unlandable: session.unlandable.map((row) => ({ ...row })),
      revWanted: session.revWanted,
      sourceNo: session.sourceNo,
    } : null),
    renderConfirm,
    apply: applyPlan,
    close: closeModal,
    /* 顶栏三段与勾选判据都是纯函数，直接暴露给探针断言：
     * 探针验的必须是这份代码本身，不能另抄一份「应该长这样」的样例页。 */
    probe: {
      channelText,
      creditText,
      degradeText,
      isAiChannel,
      defaultCheckedFor,
      confTitle,
      calcAmount,
      diffOf,
      CONF_TEXT,
    },
    syncRev,
    revOf,
    /* 直接读表单现值，用于断言「取消不改一个字符」 */
    snapshot: (docType) => {
      const out = {};
      for (const entry of DOCS[docType].fields) {
        const el = document.querySelector(entry.target);
        if (el) out[entry.key] = el.value;
      }
      return out;
    },
    items: (docType) => {
      const box = document.querySelector(DOCS[docType].items.container);
      if (!box) return [];
      return Array.prototype.slice.call(box.querySelectorAll('.quote-item')).map((row) => {
        const pick = (field) => {
          const el = row.querySelector(`[data-item-field="${field}"]`);
          return el ? el.value : null;
        };
        return {
          id: row.dataset.id || row.dataset.itemId || '',
          name: pick('name') ?? pick('description'),
          qty: pick('qty'),
          unit: pick('unit'),
          price: pick('price') ?? pick('unitPrice'),
          hsCode: pick('hsCode'),
          mode: row.classList.contains('is-price-mode') ? 'price' : 'cost',
        };
      });
    },
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
