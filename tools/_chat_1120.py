# -*- coding: utf-8 -*-
"""chat.js：Accio 默认引擎、带入单据、去掉快捷提示。"""
import io, sys

p = 'src/chat.js'
s = io.open(p, encoding='utf-8').read()

def sub(old, new, label, count=1):
    global s
    if old not in s:
        print('MISS:', label)
        sys.exit(1)
    s = s.replace(old, new, count)
    print('ok  :', label)

# 1) state：新增引擎状态与单据上下文
sub(
"""    quoteContext: false,
    settingsOpen: false,
  };""",
"""    quoteContext: false,
    docContext: '',
    engine: null,
    engineNote: '',
    settingsOpen: false,
  };""",
    'state fields')

# 2) 模式读写
sub(
"""  function loadMode() {
    try {
      const stored = window.localStorage.getItem(MODE_KEY);
      return stored === 'web' ? 'web' : 'api';
    } catch {
      return 'api';
    }
  }""",
"""  function loadMode() {
    try {
      const stored = window.localStorage.getItem(MODE_KEY);
      return stored === 'web' || stored === 'api' ? stored : 'accio';
    } catch {
      return 'accio';
    }
  }""",
    'loadMode')

# 3) setMode 支持 accio
sub(
"""  function setMode(mode, options = {}) {
    state.mode = mode === 'web' ? 'web' : 'api';""",
"""  function setMode(mode, options = {}) {
    state.mode = mode === 'web' ? 'web' : mode === 'api' ? 'api' : 'accio';""",
    'setMode assign')

sub(
"""    if (els.api) els.api.hidden = state.mode !== 'api';
    els.web.hidden = state.mode !== 'web';
    els.panel.classList.toggle('is-web', state.mode === 'web');""",
"""    if (els.api) els.api.hidden = state.mode === 'web';
    els.web.hidden = state.mode !== 'web';
    els.panel.classList.toggle('is-web', state.mode === 'web');
    els.panel.classList.toggle('is-accio', state.mode === 'accio');""",
    'setMode panes')

sub(
"""    if (state.mode === 'api') {
      els.input.focus();
      scrollToBottom(true);
    }""",
"""    if (state.mode !== 'web') {
      els.input.focus();
      scrollToBottom(true);
    }
    refreshEngine();""",
    'setMode focus')

# 4) 引擎探测
sub(
"""  function renderConfigState() {""",
"""  /* 引擎状态：Accio 通道有没有推理接口、DeepSeek 有没有 Key，UI 上说清楚 */
  async function refreshEngine() {
    if (!window.desktop?.aiEngine) {
      state.engine = null;
      return null;
    }
    try {
      state.engine = await window.desktop.aiEngine();
    } catch (error) {
      state.engine = { error: String((error && error.message) || error) };
    }
    renderEngineState();
    return state.engine;
  }

  function renderEngineState() {
    const engine = state.engine;
    if (!els?.keyState) return;
    if (!engine) {
      els.keyState.innerHTML = '<i></i>正在检测 Accio 通道…';
      return;
    }
    if (engine.error) {
      els.keyState.innerHTML = '<i></i>引擎状态未知';
      els.keyState.title = engine.error;
      return;
    }
    const accio = engine.accio || {};
    const deepseek = engine.deepseek || {};
    if (state.mode === 'web') {
      els.keyState.innerHTML = '<i></i>网页版对话';
      els.keyState.classList.remove('is-ready', 'is-warn');
      return;
    }
    if (state.mode === 'api') {
      els.keyState.classList.toggle('is-ready', Boolean(deepseek.hasKey));
      els.keyState.innerHTML = deepseek.hasKey
        ? `<i></i>DeepSeek · ${escapeHtml(deepseek.model || '')}`
        : '<i></i>未配置 DeepSeek Key';
      return;
    }
    // Accio 模式
    const online = Boolean(accio.reachable || accio.configured);
    const canChat = Boolean(accio.inference);
    els.keyState.classList.toggle('is-ready', canChat || Boolean(deepseek.hasKey));
    els.keyState.classList.toggle('is-warn', online && !canChat);
    if (canChat) {
      els.keyState.innerHTML = `<i></i>Accio 通道 · 推理可用${
        accio.tools ? ` · ${accio.tools} 个工具` : ''
      }`;
      els.keyState.title = '本条对话由 Accio 网关直接回答';
    } else if (online && deepseek.hasKey) {
      els.keyState.innerHTML = '<i></i>Accio 在线 · 推理走 DeepSeek';
      els.keyState.title = accio.reason || 'Accio 网关未开放推理接口';
    } else if (online) {
      els.keyState.innerHTML = '<i></i>Accio 在线 · 无推理接口';
      els.keyState.title = accio.reason || '';
    } else {
      els.keyState.innerHTML = '<i></i>Accio 未连接';
      els.keyState.title = accio.reason || '确认 Accio Work 正在运行';
    }
  }

  function renderConfigState() {""",
    'refreshEngine')

# 5) hint 与引擎联动
sub(
"""  function updateHint() {
    const config = state.config;
    if (!config) {
      els.hint.textContent = '';
      return;
    }
    if (!config.hasKey) {
      els.hint.textContent = '未配置 Key，点击右上角设置填写';
      return;
    }""",
"""  function updateHint() {
    const config = state.config;
    const accio = state.engine?.accio || null;
    if (state.mode === 'accio') {
      const count = state.messages.filter((message) => message.role === 'user').length;
      const tail = count ? ` · ${count} 轮对话` : '';
      if (accio && !accio.inference && !state.config?.hasKey) {
        els.hint.textContent = 'Accio 通道只开工具不开推理，请配置 DeepSeek Key 或切网页版';
      } else if (accio && !accio.inference) {
        els.hint.textContent = `Accio 通道 · 推理由 DeepSeek 完成${tail}`;
      } else if (accio && accio.inference) {
        els.hint.textContent = `Accio 通道 · 直接回答${tail}`;
      } else {
        els.hint.textContent = state.docContext ? '下一条消息会带上所选单据' : '';
      }
      return;
    }
    if (!config) {
      els.hint.textContent = '';
      return;
    }
    if (!config.hasKey) {
      els.hint.textContent = '未配置 Key，点击右上角设置填写';
      return;
    }""",
    'updateHint')

# 6) 单据摘要
sub(
"""  function appendLocalNotice(text, type = 'error') {""",
"""  /* 「带入单据」：报价单 / PI / 出口单据 5 种，取当前真实数据 */
  const DOC_OPTIONS = [
    { id: 'quote', label: '报价单', group: '报价' },
    { id: 'pi', label: 'PI 形式发票', group: '单据' },
    { id: 'ci', label: '商业发票 CI', group: '单据' },
    { id: 'pl', label: '装箱单 PL', group: '单据' },
    { id: 'sc', label: '商业合同 SC', group: '单据' },
    { id: 'sa', label: '装船通知 SA', group: '单据' },
    { id: 'draft', label: '汇票 DRAFT', group: '单据' },
  ];

  function docContextText(id) {
    if (!id) return '';
    if (id === 'quote') return quoteSummaryText();
    if (id === 'pi') {
      const data = window.PIApp?.getData?.() || {};
      const computed = window.PIApp?.getComputed?.() || {};
      const currency = data.currency || 'USD';
      const items = (data.items || []).map(
        (item, index) =>
          `${index + 1}. ${item.description || item.name || '未命名'}${
            item.spec ? ' / ' + item.spec : ''
          } × ${item.qty} ${item.unit || ''} @ ${item.unitPrice} ${currency}${
            item.hsCode ? '，HS ' + item.hsCode : ''
          }`
      );
      return [
        `【PI 形式发票】单号 ${data.piNo || '—'}，日期 ${data.date || '—'}，有效期 ${data.validityDays || 0} 天`,
        `买方 ${data.buyer || '未填'}（${data.buyerAddress || '无地址'}）电话 ${data.buyerPhone || '—'} 邮箱 ${data.buyerEmail || '—'}`,
        `条款 ${data.tradeTerm}，装运港 ${data.portLoading || '—'}，目的港 ${data.portDestination || '—'}，币种 ${currency}`,
        `货物 ${items.length} 项：`,
        ...items,
        `货值 ${computed.subtotal} + 运费 ${computed.freight} + 保险 ${computed.insurance} = ${computed.total} ${currency}（保险费${
          data.insuranceMode === 'manual' ? '手填' : '按货值×110%×0.1%自动'
        }）`,
        `定金 ${computed.depositPct}% = ${computed.deposit}，余款 ${computed.balance}`,
        `付款 ${data.payment || '—'}；交货 ${data.delivery || '—'}`,
      ].join('\\n');
    }
    const snapshot = window.DocApp?.snapshot?.(id);
    if (!snapshot) return '';
    const option = DOC_OPTIONS.find((row) => row.id === id);
    return [
      `【${option ? option.label : id}】发票号 ${snapshot.invoiceNo || '—'}，日期 ${snapshot.invoiceDate || '—'}`,
      `买方 ${snapshot.buyer || '—'}；收货人 ${snapshot.consignee || '—'}；通知人 ${snapshot.notifyParty || '—'}`,
      `合同号 ${snapshot.contractNo || '—'}；信用证号 ${snapshot.lcNo || '—'}；提单号 ${snapshot.blNo || '—'}`,
      `条款 ${snapshot.term}；装运港 ${snapshot.portLoading || '—'}；目的港 ${snapshot.portDestination || '—'}`,
      `船名航次 ${[snapshot.vessel, snapshot.voyage].filter(Boolean).join(' / ') || '—'}；ETD ${snapshot.etd || '—'}；ETA ${snapshot.eta || '—'}`,
      `件数 ${snapshot.packageCount || 0} ${snapshot.packageType || ''}；毛重 ${snapshot.grossWeight || 0} KGS；净重 ${snapshot.netWeight || 0} KGS；体积 ${snapshot.measurement || 0} CBM`,
      `金额：货值 ${snapshot.subtotal} + 运费 ${snapshot.freight} + 保险 ${snapshot.insurance} = ${snapshot.total} ${snapshot.currency}`,
      `货物 ${snapshot.items.length} 项：`,
      ...snapshot.items.map(
        (item, index) =>
          `${index + 1}. ${item.description || '—'}${item.spec ? ' / ' + item.spec : ''} × ${item.qty} ${item.unit} @ ${item.unitPrice}`
      ),
    ].join('\\n');
  }

  function docAvailability(id) {
    if (id === 'quote') {
      const summary = window.QuoteApp?.getSummary?.() || {};
      return Boolean(summary.itemCount);
    }
    if (id === 'pi') {
      const data = window.PIApp?.getData?.() || {};
      return Boolean(data.buyer || (data.items || []).length);
    }
    const snapshot = window.DocApp?.snapshot?.(id);
    return Boolean(snapshot && (snapshot.buyer || snapshot.total));
  }

  function renderDocMenu() {
    if (!els?.docMenu) return;
    const rows = DOC_OPTIONS.map((option) => {
      const ready = docAvailability(option.id);
      return `<button type="button" class="chat-doc-item${state.docContext === option.id ? ' is-active' : ''}" data-doc="${option.id}">
        <span>${escapeHtml(option.label)}</span>
        <em>${ready ? '有内容' : '空'}</em>
      </button>`;
    }).join('');
    els.docMenu.innerHTML =
      '<div class="chat-doc-group">' +
      rows.slice(0, 0) +
      rows +
      '</div>' +
      '<p class="chat-doc-tip">只带入数据摘要，不发送附件</p>';
  }

  function openDocMenu(open) {
    if (!els?.docMenu) return;
    const next = open === undefined ? els.docMenu.hidden : open;
    els.docMenu.hidden = !next;
    els.docContext?.setAttribute('aria-expanded', next ? 'true' : 'false');
    if (next) renderDocMenu();
  }

  function setDocContext(id) {
    state.docContext = id || '';
    if (els?.docLabel) {
      const option = DOC_OPTIONS.find((row) => row.id === state.docContext);
      els.docLabel.textContent = option ? `带入：${option.label}` : '带入单据';
    }
    els?.docContext?.classList.toggle('is-on', Boolean(state.docContext));
    if (els?.docClear) els.docClear.hidden = !state.docContext;
    openDocMenu(false);
    updateHint();
  }

  function appendLocalNotice(text, type = 'error') {""",
    'doc context helpers')

# 7) send：Accio 走非流式，其余保持不变
sub(
"""  async function send() {
    if (state.streaming) return;
    const text = els.input.value.trim();
    if (!text) return;
    if (!state.config?.hasKey) {
      // The key may have been configured elsewhere (e.g. settings modal or a
      // previous session) — re-read before refusing the request.
      await loadConfig();
    }
    if (!state.config?.hasKey) {
      openSettings();
      setSettingsStatus('请先填写 DeepSeek API Key。', 'error');
      return;
    }

    const content = state.quoteContext ? `${quoteSummaryText()}\\n\\n${text}`.trim() : text;
    state.messages.push({ id: uid(), role: 'user', content, ts: now() });
    if (state.quoteContext) {
      state.quoteContext = false;
      els.quoteContext.classList.remove('is-on');
    }
    els.input.value = '';
    autoGrow();
""",
"""  async function send() {
    if (state.streaming) return;
    const text = els.input.value.trim();
    if (!text) return;
    if (state.mode === 'accio') return sendViaAccio(text);

    if (!state.config?.hasKey) {
      // The key may have been configured elsewhere (e.g. settings modal or a
      // previous session) — re-read before refusing the request.
      await loadConfig();
    }
    if (!state.config?.hasKey) {
      openSettings();
      setSettingsStatus('请先填写 DeepSeek API Key。', 'error');
      return;
    }

    const prefix = state.docContext ? docContextText(state.docContext) : state.quoteContext ? quoteSummaryText() : '';
    const content = prefix ? `${prefix}\\n\\n${text}`.trim() : text;
    state.messages.push({ id: uid(), role: 'user', content, ts: now() });
    state.quoteContext = false;
    els.quoteContext?.classList.remove('is-on');
    if (state.docContext) setDocContext('');
    els.input.value = '';
    autoGrow();
""",
    'send prefix')

sub(
"""  function setStreamingUi(streaming) {""",
"""  /* Accio 模式：一次请求拿到整段回答；引擎由主进程决定并回报 */
  async function sendViaAccio(text) {
    const prefix = state.docContext ? docContextText(state.docContext) : '';
    const content = prefix ? `${prefix}\\n\\n${text}`.trim() : text;
    state.messages.push({ id: uid(), role: 'user', content, ts: now() });
    if (state.docContext) setDocContext('');
    els.input.value = '';
    autoGrow();

    const assistant = { id: uid(), role: 'assistant', content: '', reasoning: '', ts: now(), streaming: true };
    state.messages.push(assistant);
    state.streaming = true;
    setStreamingUi(true);
    renderThread({ scroll: true, force: true });
    saveThread();

    if (!window.desktop?.aiAsk) {
      assistant.streaming = false;
      assistant.error = '当前环境没有 AI 通道，请用安装版打开。';
      state.streaming = false;
      setStreamingUi(false);
      renderThread({ scroll: true, force: true });
      saveThread();
      return;
    }

    const messages = [
      { role: 'system', content: SYSTEM_PROMPT },
      ...state.messages
        .filter((message) => message !== assistant && !message.error && String(message.content || '').trim())
        .map((message) => ({ role: message.role, content: message.content })),
    ];

    let result;
    try {
      result = await window.desktop.aiAsk({ messages });
    } catch (error) {
      result = { ok: false, reason: String((error && error.message) || error) };
    }

    assistant.streaming = false;
    assistant.ts = now();
    state.streaming = false;
    setStreamingUi(false);

    if (result && result.ok) {
      assistant.content = String(result.text || '').trim();
      assistant.engine = result.engine || 'Accio';
      if (assistant.engine !== 'Accio') {
        assistant.engineNote = 'Accio 网关未开放推理接口，本条由 DeepSeek 生成';
      }
    } else {
      assistant.error = (result && result.reason) || 'AI 通道没有返回内容';
      assistant.retryable = false;
      if (state.engine?.accio && !state.engine.accio.inference && !state.engine.deepseek?.hasKey) {
        assistant.error += '\\n在右上角设置里填 DeepSeek Key，或切到「网页版」继续问。';
      }
    }
    renderThread({ scroll: true, force: true });
    saveThread();
    refreshEngine();
  }

  function setStreamingUi(streaming) {""",
    'sendViaAccio')

# 8) 快捷提示事件改成单据按钮
sub(
"""    els.promptList.addEventListener('click', (event) => {
      const button = event.target.closest('[data-prompt]');
      if (!button) return;
      els.input.value = button.dataset.prompt;
      autoGrow();
      els.input.focus();
    });

    els.quoteContext.addEventListener('click', () => {
      const summary = quoteSummaryText();
      if (!summary) {
        window.showYanjieToast?.('报价单还没有内容，先填写客户与产品', { error: true });
        return;
      }
      state.quoteContext = !state.quoteContext;
      els.quoteContext.classList.toggle('is-on', state.quoteContext);
      els.hint.textContent = state.quoteContext ? '下一条消息会附带当前报价摘要' : els.hint.textContent;
      els.input.focus();
    });""",
"""    els.docContext?.addEventListener('click', (event) => {
      if (event.target.closest('#chatDocClear')) {
        event.stopPropagation();
        setDocContext('');
        return;
      }
      openDocMenu(els.docMenu ? els.docMenu.hidden : true);
    });

    els.docMenu?.addEventListener('click', (event) => {
      const item = event.target.closest('[data-doc]');
      if (!item) return;
      const id = item.dataset.doc;
      if (!docAvailability(id)) {
        window.showYanjieToast?.('这张单据还没有内容，先在对应页签填好再来', { error: true });
        return;
      }
      setDocContext(id);
      els.input.focus();
    });

    document.addEventListener('click', (event) => {
      if (els.docMenu && !els.docMenu.hidden && !event.target.closest('.chat-doc-wrap')) openDocMenu(false);
    });""",
    'doc events')

# 9) 缓存元素
sub(
"""      promptList: document.getElementById('chatPrompts'),""",
"""      promptList: document.getElementById('chatPrompts'),
      docContext: document.getElementById('chatDocContext'),
      docLabel: document.getElementById('chatDocLabel'),
      docClear: document.getElementById('chatDocClear'),
      docMenu: document.getElementById('chatDocMenu'),""",
    'cache elements')

sub(
"""      quoteContext: document.getElementById('chatQuoteContext'),""",
"""      quoteContext: null,""",
    'cache quote chip')

# 10) init 后探测引擎
sub(
"""    setMode(loadMode(), { start: false });
    await loadConfig();""",
"""    setMode(loadMode(), { start: false });
    await loadConfig();
    await refreshEngine();""",
    'init engine probe')

# 11) 暴露给测试
sub(
"""      quoteSummaryText,
      state,""",
"""      quoteSummaryText,
      docContextText,
      setDocContext,
      setMode,
      refreshEngine,
      state,""",
    'test hooks')

io.open(p, 'w', encoding='utf-8').write(s)
print('chat.js patched')
