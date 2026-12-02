import io

p = 'src/docs.js'
s = io.open(p, encoding='utf-8').read()


def rep(old, new, label):
    global s
    if old not in s:
        raise SystemExit('missing: ' + label)
    s = s.replace(old, new, 1)


rep(
    """  const state = {
    docId: 'ci',
    language: 'en',
    x: {},
    ready: false,
  };""",
    """  /* 单据链：SC 取 PI，CI 取 SC，PL / SA / 汇票取 CI。
     后面的单据默认继承前面已填的字段，只有手工改过的才单独存，
     所以「先做 PI，再出后面的单据」时不用从头再填一遍。 */
  const CHAIN = {
    sc: ['pi'],
    ci: ['sc', 'pi'],
    pl: ['ci', 'sc', 'pi'],
    sa: ['ci', 'sc', 'pi'],
    draft: ['ci', 'sc', 'pi'],
  };
  const FIELD_KEYS = FIELDS.reduce((list, group) => list.concat(group.fields.map((f) => f.key)), []);
  const CHAIN_LABEL = { pi: 'PI', sc: '商业合同', ci: '商业发票', pl: '装箱单', sa: '装船通知' };

  const state = {
    docId: 'ci',
    language: 'en',
    base: {},
    docs: {},
    ready: false,
  };""",
    'state',
)

rep(
    """  function loadState() {
    let saved = {};
    try {
      const raw = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || 'null');
      if (raw && typeof raw === 'object') saved = raw;
    } catch {
      saved = {};
    }
    state.x = { ...saved };
    state.docId = DOCS.some((d) => d.id === saved._docId) ? saved._docId : 'ci';
    state.language = saved._lang === 'zh' ? 'zh' : 'en';
  }

  function saveState() {
    try {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ ...state.x, _docId: state.docId, _lang: state.language })
      );
    } catch {
      /* 存不下只丢草稿 */
    }
  }""",
    """  function loadState() {
    let saved = {};
    try {
      const raw = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || 'null');
      if (raw && typeof raw === 'object') saved = raw;
    } catch {
      saved = {};
    }
    // 兼容旧版：扁平字段并进 base，之后的覆盖值放 docs[单据id]
    const flat = {};
    for (const key of Object.keys(saved)) {
      if (key === 'base' || key === 'docs' || key.startsWith('_')) continue;
      flat[key] = saved[key];
    }
    state.base = { ...flat, ...(saved.base && typeof saved.base === 'object' ? saved.base : {}) };
    state.docs = saved.docs && typeof saved.docs === 'object' ? saved.docs : {};
    state.docId = DOCS.some((d) => d.id === saved._docId) ? saved._docId : 'ci';
    state.language = saved._lang === 'zh' ? 'zh' : 'en';
  }

  function saveState() {
    try {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ base: state.base, docs: state.docs, _docId: state.docId, _lang: state.language })
      );
    } catch {
      /* 存不下只丢草稿 */
    }
  }

  function piSnap() {
    try {
      return (window.PIApp && window.PIApp.getData && window.PIApp.getData()) || {};
    } catch {
      return {};
    }
  }

  /* 没填过时按 PI 推出来的值 */
  function fallback(key) {
    const pi = piSnap();
    switch (key) {
      case 'invoiceNo':
        return pi.piNo || '';
      case 'invoiceDate':
        return pi.date || today();
      case 'contractNo':
        return pi.piNo ? String(pi.piNo).replace(/^PI/i, 'SC') : '';
      case 'packageCount':
        return pi.packages ? String(pi.packages) : '';
      case 'grossWeight':
        return pi.grossWeight ? String(pi.grossWeight) : '';
      case 'measurement':
        return pi.volume ? String(pi.volume) : '';
      case 'draftTenor':
        return 'AT SIGHT';
      case 'originCountry':
        return 'CHINA';
      case 'insuranceRate':
        return '110';
      default:
        return '';
    }
  }

  function ownValue(docId, key) {
    const bag = state.docs[docId];
    if (!bag) return '';
    const value = bag[key];
    return value == null ? '' : String(value);
  }

  /* 当前单据某字段的生效值：本单改过 → 上游改过 → 全局补录 → PI 推导 */
  function effective(docId, key) {
    const own = ownValue(docId, key);
    if (own.trim() !== '') return own;
    for (const up of CHAIN[docId] || []) {
      const upstream = ownValue(up, key);
      if (upstream.trim() !== '') return upstream;
    }
    const base = state.base[key];
    if (base != null && String(base).trim() !== '') return String(base);
    return fallback(key);
  }

  /* 该字段是从哪来的：manual / 上游单据名 / 全局 / PI */
  function sourceOf(docId, key) {
    if (ownValue(docId, key).trim() !== '') return 'manual';
    for (const up of CHAIN[docId] || []) {
      if (ownValue(up, key).trim() !== '') return CHAIN_LABEL[up] || up;
    }
    const base = state.base[key];
    if (base != null && String(base).trim() !== '') return '补录';
    return 'PI';
  }

  function setField(docId, key, value) {
    const inherited = (function () {
      const own = ownValue(docId, key);
      if (own !== '') {
        const keep = own;
        delete state.docs[docId][key];
        const restored = effectiveLocal(docId, key);
        state.docs[docId][key] = keep;
        return restored;
      }
      return effectiveLocal(docId, key);
    })();
    if (String(value) === inherited) {
      if (state.docs[docId]) delete state.docs[docId][key];
      return;
    }
    if (!state.docs[docId]) state.docs[docId] = {};
    state.docs[docId][key] = value;
  }

  function effectiveLocal(docId, key) {
    for (const up of CHAIN[docId] || []) {
      const upstream = ownValue(up, key);
      if (upstream.trim() !== '') return upstream;
    }
    const base = state.base[key];
    if (base != null && String(base).trim() !== '') return String(base);
    return fallback(key);
  }

  function regenerate(docId) {
    if (state.docs[docId]) delete state.docs[docId];
    saveState();
    fillForm();
    renderPreview();
    renderMetrics();
  }""",
    'loadState',
)

rep("    const x = state.x;", "    const x = {};\n    for (const key of FIELD_KEYS) x[key] = effective(state.docId, key);", 'deal x')

rep(
    """            (field) => `<label class="quote-field">
              <span>${esc(field.label)}</span>
              <input type="${field.type || 'text'}" data-doc-field="${field.key}" placeholder="${esc(field.ph || '')}" autocomplete="off" />
            </label>`""",
    """            (field) => `<label class="quote-field doc-field" data-doc-key="${field.key}">
              <span>${esc(field.label)}<em class="doc-flag" data-doc-flag="${field.key}"></em></span>
              <input type="${field.type || 'text'}" data-doc-field="${field.key}" placeholder="${esc(field.ph || '')}" autocomplete="off" />
              <button type="button" class="doc-reset" data-doc-reset="${field.key}" hidden>恢复继承</button>
            </label>`""",
    'renderForm',
)

rep(
    """  function fillForm() {
    if (!els?.form) return;
    for (const input of els.form.querySelectorAll('[data-doc-field]')) {
      const key = input.dataset.docField;
      input.value = state.x[key] == null ? '' : state.x[key];
    }
  }""",
    """  function fillForm() {
    if (!els?.form) return;
    for (const input of els.form.querySelectorAll('[data-doc-field]')) {
      const key = input.dataset.docField;
      const value = effective(state.docId, key);
      input.value = value;
      paintFlag(key, value);
    }
  }

  /* 字段来源标记：手工改过的显示「已改」，其余显示来自哪张单据 */
  function paintFlag(key, value) {
    if (!els?.form) return;
    const flag = els.form.querySelector('[data-doc-flag="' + key + '"]');
    const reset = els.form.querySelector('[data-doc-reset="' + key + '"]');
    const source = sourceOf(state.docId, key);
    if (flag) {
      flag.textContent = source === 'manual' ? '已改' : '继承 ' + source;
      flag.className = 'doc-flag' + (source === 'manual' ? ' is-manual' : '');
      flag.title =
        source === 'manual'
          ? '这一项在本单据里手工改过，不随上游变化'
          : '这一项来自 ' + source + '，点输入框改成别的值就固定在本单据';
    }
    if (reset) {
      reset.hidden = source !== 'manual';
      if (value === '' && source === 'manual') reset.hidden = true;
    }
  }""",
    'fillForm',
)

rep(
    """    els.form?.addEventListener('input', (event) => {
      const input = event.target.closest('[data-doc-field]');
      if (!input) return;
      state.x[input.dataset.docField] = input.value;
      saveState();
      renderPreview();
      renderMetrics();
    });""",
    """    els.form?.addEventListener('input', (event) => {
      const input = event.target.closest('[data-doc-field]');
      if (!input) return;
      const key = input.dataset.docField;
      setField(state.docId, key, input.value);
      saveState();
      paintFlag(key, input.value);
      renderPreview();
      renderMetrics();
    });

    els.form?.addEventListener('click', (event) => {
      const reset = event.target.closest('[data-doc-reset]');
      if (!reset) return;
      event.preventDefault();
      const key = reset.dataset.docReset;
      if (state.docs[state.docId]) delete state.docs[state.docId][key];
      saveState();
      fillForm();
      renderPreview();
      notify('已恢复为继承值', { duration: 2000 });
    });""",
    'form listeners',
)

rep(
    """    els.briefBtn?.addEventListener('click', () => {
      copyBrief();
    });""",
    """    els.briefBtn?.addEventListener('click', () => {
      copyBrief();
    });

    els.regenBtn?.addEventListener('click', () => {
      const upstream = (CHAIN[state.docId] || []).map((id) => CHAIN_LABEL[id] || id).join(' / ') || 'PI';
      regenerate(state.docId);
      notify('已按 ' + upstream + ' 重新带出本单据，改动都清空了', { duration: 3600 });
    });""",
    'regen listener',
)

rep(
    "      briefBtn: document.getElementById('docBrief'),",
    "      briefBtn: document.getElementById('docBrief'),\n      regenBtn: document.getElementById('docRegen'),",
    'els regen',
)

rep(
    """    getState: () => JSON.parse(JSON.stringify(state.x)),
    setState: (patch = {}) => {
      state.x = { ...state.x, ...patch };
      saveState();
      render();
      return state.x;
    },""",
    """    getState: () => JSON.parse(JSON.stringify(state.docs[state.docId] || {})),
    getEffective: () => {
      const out = {};
      for (const key of FIELD_KEYS) out[key] = effective(state.docId, key);
      return out;
    },
    getSource: (key) => sourceOf(state.docId, key),
    setState: (patch = {}) => {
      state.base = { ...state.base, ...patch };
      saveState();
      render();
      return state.base;
    },
    /* 给测试与「从上游生成」用 */
    setField: (docId, key, value) => {
      setField(docId, key, value);
      saveState();
      fillForm();
      renderPreview();
      return effective(docId, key);
    },
    regenerate,
    chain: CHAIN,""",
    'api state',
)

io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('ok')
