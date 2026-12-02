/* 猫头鹰实时翻译 · WhatsApp Web 内容脚本 🦉
 * 1) 收到的消息自动出双语译文（可关）
 * 2) 每条消息一个 🦉 按钮，按需翻译
 * 3) 输入框上方一条状态栏：目标语言 / 自动开关 / 先译后发
 * 4) 选中文本即时翻译
 */
(function () {
  if (window.__OWL_LOADED__) return;
  window.__OWL_LOADED__ = true;

  const G = globalThis.__OWL_GLOSSARY__ || { protect: (t) => ({ text: t, slots: [] }), restore: (t) => t, pinChinese: (t) => t };

  const LANGS = [
    ['zh-CN', '中文（简体）'],
    ['zh-TW', '中文（繁體）'],
    ['en', 'English'],
    ['es', 'Español'],
    ['fr', 'Français'],
    ['ru', 'Русский'],
    ['ar', 'العربية'],
    ['pt', 'Português'],
    ['id', 'Bahasa Indonesia'],
    ['tr', 'Türkçe'],
    ['vi', 'Tiếng Việt'],
    ['ja', '日本語'],
    ['ko', '한국어'],
    ['th', 'ไทย'],
    ['hi', 'हिन्दी'],
    ['fa', 'فارسی']
  ];

  const SEL_MSG = '#main div.message-in, #main div.message-out';
  const SEL_TEXT = 'span.selectable-text';

  let settings = {
    enabled: true,
    autoIncoming: true,
    target: 'zh-CN',
    engine: 'google',
    bridgeUrl: 'http://127.0.0.1:47821',
    showOriginal: true,
    outgoingAuto: false
  };

  const stats = { translated: 0, failed: 0, lastError: '', engine: 'google' };
  const inflight = new Set();

  /* ---------------- 基础工具 ---------------- */

  function hasCjk(s) {
    return /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/.test(s);
  }

  function normalizeLang(target) {
    return target.startsWith('zh') ? 'zh' : target.split('-')[0];
  }

  function alreadyTarget(text, target) {
    const lang = normalizeLang(target);
    if (lang === 'zh') return hasCjk(text);
    if (lang === 'en') {
      // 无中文、无重音字符、字母占比高 → 认为已经是英文，不必再译
      if (hasCjk(text)) return false;
      if (/[À-ÿĀ-ſ\u0400-\u04ff\u0600-\u06ff]/.test(text)) return false;
      return /[A-Za-z]{2,}/.test(text);
    }
    return false;
  }

  function shouldSkip(text, target) {
    const t = (text || '').trim();
    if (!t) return true;
    if (t.length < 2) return true;
    if (/^[\d\s.,:%+\-()/]+$/.test(t)) return true; // 纯数字/单号
    if (/^https?:\/\//i.test(t)) return true;
    return alreadyTarget(t, target);
  }

  function messageText(node) {
    const spans = Array.from(node.querySelectorAll(SEL_TEXT));
    const usable = spans.filter((s) => !s.closest('[data-owl]'));
    if (!usable.length) return '';
    // WhatsApp 把一段消息拆成多个 span，按出现顺序拼接
    return usable.map((s) => s.innerText || '').join('\n').trim();
  }

  function bubbleOf(node) {
    return node.querySelector('.copyable-text') || node;
  }

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    node.setAttribute('data-owl', '1');
    return node;
  }

  /* ---------------- 翻译调用 ---------------- */

  function prepare(text, target) {
    if (normalizeLang(target) === 'en') {
      // 中→英：先把行业术语钉成英文，机器翻译只处理剩下的口语部分
      const pinned = G.pinChinese(text);
      const p = G.protect(pinned);
      return p;
    }
    return G.protect(text);
  }

  async function requestTranslate(texts, target) {
    const payloads = texts.map((t) => prepare(t, target));
    const res = await chrome.runtime.sendMessage({
      type: 'owl:translate',
      texts: payloads.map((p) => p.text),
      target,
      source: 'auto',
      engine: settings.engine,
      bridgeUrl: settings.bridgeUrl
    });
    if (!res || !res.ok) throw new Error((res && res.error) || 'translate_failed');
    stats.engine = res.engine || stats.engine;
    if (res.note) stats.lastError = res.note;
    return res.results.map((out, i) => G.restore(out, payloads[i].slots || []));
  }

  function renderStatus() {
    const node = document.querySelector('.owl-bar-note');
    if (!node) return;
    if (stats.lastError && stats.engine !== 'google') {
      node.textContent = `已回退 Google 翻译 · ${stats.lastError}`;
      node.classList.add('is-warn');
    } else {
      node.textContent = `引擎：${stats.engine === 'google' ? 'Google 翻译（免费）' : stats.engine} · 已译 ${stats.translated}`;
      node.classList.remove('is-warn');
    }
  }

  /* ---------------- 消息装饰 ---------------- */

  function ensureButton(node) {
    if (node.querySelector(':scope > .owl-tr')) return;
    const btn = el('button', 'owl-tr', '🦉');
    btn.type = 'button';
    btn.title = '猫头鹰翻译这条消息';
    btn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      translateNode(node, true);
    });
    node.appendChild(btn);
  }

  async function translateNode(node, manual) {
    if (!settings.enabled) return;
    const text = messageText(node);
    if (!text) return;
    if (shouldSkip(text, settings.target)) return;
    const key = `${settings.target}|${text}`;
    if (node.dataset.owlKey === key && node.querySelector('.owl-block')) return;
    if (inflight.has(node)) return;
    inflight.add(node);
    node.classList.add('owl-busy');
    try {
      const [out] = await requestTranslate([text], settings.target);
      if (!out || out === text) return;
      let block = node.querySelector('.owl-block');
      if (!block) {
        block = el('div', 'owl-block');
        block.appendChild(el('div', 'owl-text', out));
        const meta = el('div', 'owl-meta');
        const tag = el('span', 'owl-tag', settings.engine === 'google' ? 'Google' : settings.engine);
        const toggle = el('button', 'owl-mini', '原文');
        toggle.type = 'button';
        toggle.addEventListener('click', (event) => {
          event.preventDefault();
          event.stopPropagation();
          const folded = node.classList.toggle('owl-fold');
          toggle.textContent = folded ? '看原文' : '收起原文';
        });
        meta.appendChild(tag);
        meta.appendChild(toggle);
        block.appendChild(meta);
        bubbleOf(node).appendChild(block);
      } else {
        block.querySelector('.owl-text').textContent = out;
      }
      node.dataset.owlKey = key;
      stats.translated += 1;
      stats.lastError = '';
      renderStatus();
    } catch (err) {
      stats.failed += 1;
      stats.lastError = String((err && err.message) || err);
      renderStatus();
      if (manual) {
        const block = node.querySelector('.owl-block') || el('div', 'owl-block');
        block.textContent = `翻译失败：${stats.lastError}`;
        block.classList.add('is-error');
        bubbleOf(node).appendChild(block);
      }
    } finally {
      inflight.delete(node);
      node.classList.remove('owl-busy');
    }
  }

  function decorate(node) {
    if (!settings.enabled) return;
    ensureButton(node);
    if (node.querySelector('.owl-block')) return;
    if (settings.autoIncoming && node.classList.contains('message-in')) {
      translateNode(node, false);
    }
  }

  function scan(root) {
    if (!settings.enabled) return;
    const scope = root && root.querySelectorAll ? root : document;
    scope.querySelectorAll(SEL_MSG).forEach(decorate);
    if (root && root.matches && root.matches(SEL_MSG)) decorate(root);
  }

  /* ---------------- 输入框 ---------------- */

  function composer() {
    return document.querySelector('#main footer div[contenteditable="true"]');
  }

  function buildBar() {
    if (document.querySelector('.owl-bar')) return;
    const footer = document.querySelector('#main footer');
    if (!footer) return;
    const bar = el('div', 'owl-bar');
    bar.innerHTML = `
      <span class="owl-brand">🦉 猫头鹰</span>
      <label class="owl-field"><span>译成</span><select class="owl-lang"></select></label>
      <label class="owl-switch"><input type="checkbox" class="owl-auto"><i></i><span>自动翻译</span></label>
      <button type="button" class="owl-act owl-send-tr">译输入框</button>
      <button type="button" class="owl-act owl-gear" title="设置">⚙</button>
      <span class="owl-bar-note"></span>
    `;
    const select = bar.querySelector('.owl-lang');
    select.innerHTML = LANGS.map(
      ([code, name]) => `<option value="${code}">${name}</option>`
    ).join('');
    select.value = settings.target;
    select.addEventListener('change', () => {
      patchSettings({ target: select.value });
    });
    const auto = bar.querySelector('.owl-auto');
    auto.checked = settings.autoIncoming;
    auto.addEventListener('change', () => patchSettings({ autoIncoming: auto.checked }));
    bar.querySelector('.owl-send-tr').addEventListener('click', translateComposer);
    bar.querySelector('.owl-gear').addEventListener('click', toggleMenu);
    footer.appendChild(bar);
    renderStatus();
  }

  async function translateComposer() {
    const box = composer();
    if (!box) return;
    const text = box.innerText.trim();
    if (!text) return;
    const btn = document.querySelector('.owl-send-tr');
    if (btn) {
      btn.disabled = true;
      btn.textContent = '翻译中…';
    }
    try {
      const [out] = await requestTranslate([text], settings.target);
      if (out) {
        box.focus();
        const sel = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(box);
        sel.removeAllRanges();
        sel.addRange(range);
        document.execCommand('insertText', false, out);
        box.dispatchEvent(new InputEvent('input', { bubbles: true }));
        stats.translated += 1;
        renderStatus();
      }
    } catch (err) {
      stats.lastError = String((err && err.message) || err);
      renderStatus();
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = '译输入框';
      }
    }
  }

  /* ---------------- 设置面板 ---------------- */

  function toggleMenu() {
    const exist = document.querySelector('.owl-menu');
    if (exist) {
      exist.remove();
      return;
    }
    const menu = el('div', 'owl-menu');
    menu.innerHTML = `
      <div class="owl-menu-head">猫头鹰实时翻译 <span class="owl-ver">v1.0.0</span></div>
      <label class="owl-row"><span>翻译引擎</span>
        <select class="owl-engine">
          <option value="google">Google 翻译（免费）</option>
          <option value="accio">本地桥接（言界 / Accio 通道）</option>
        </select>
      </label>
      <label class="owl-row"><span>桥接地址</span><input class="owl-bridge" type="text" spellcheck="false"></label>
      <div class="owl-row owl-row-actions">
        <button type="button" class="owl-act owl-ping">测试桥接</button>
        <button type="button" class="owl-act owl-clear">清空翻译缓存</button>
      </div>
      <label class="owl-row owl-row-check"><input type="checkbox" class="owl-orig"><span>保留原文（可折叠）</span></label>
      <div class="owl-menu-foot">术语保护：HOWO / SHACMAN / CIF / FOB / 6x4 等不被意译</div>
    `;
    document.body.appendChild(menu);
    const engine = menu.querySelector('.owl-engine');
    engine.value = settings.engine;
    engine.addEventListener('change', () => patchSettings({ engine: engine.value }));
    const bridge = menu.querySelector('.owl-bridge');
    bridge.value = settings.bridgeUrl;
    bridge.addEventListener('change', () => patchSettings({ bridgeUrl: bridge.value.trim() }));
    const orig = menu.querySelector('.owl-orig');
    orig.checked = settings.showOriginal;
    orig.addEventListener('change', () => patchSettings({ showOriginal: orig.checked }));
    menu.querySelector('.owl-ping').addEventListener('click', async () => {
      const note = menu.querySelector('.owl-menu-foot');
      note.textContent = '测试中…';
      const res = await chrome.runtime.sendMessage({ type: 'owl:bridgeHealth', bridgeUrl: settings.bridgeUrl });
      if (res && res.ok) {
        const tools = res.data && res.data.gateway && res.data.gateway.tools;
        note.textContent = `桥接可用${tools ? ` · 工具 ${tools}` : ''}`;
      } else {
        note.textContent = '桥接未启动（在言界里打开即可）';
      }
    });
    menu.querySelector('.owl-clear').addEventListener('click', async () => {
      const res = await chrome.runtime.sendMessage({ type: 'owl:clearCache' });
      const note = menu.querySelector('.owl-menu-foot');
      note.textContent = `已清空 ${res && res.removed ? res.removed : 0} 条缓存`;
    });
  }

  async function patchSettings(patch) {
    const res = await chrome.runtime.sendMessage({ type: 'owl:setSettings', patch });
    if (res && res.ok) {
      settings = res.settings;
      applySettings();
    }
  }

  function applySettings() {
    document.documentElement.classList.toggle('owl-off', !settings.enabled);
    const bar = document.querySelector('.owl-bar');
    if (bar) {
      const select = bar.querySelector('.owl-lang');
      if (select && select.value !== settings.target) select.value = settings.target;
      const auto = bar.querySelector('.owl-auto');
      if (auto) auto.checked = settings.autoIncoming;
    }
    if (settings.enabled) scan(document);
  }

  /* ---------------- 划词翻译 ---------------- */

  let popover = null;

  function removePopover() {
    if (popover) {
      popover.remove();
      popover = null;
    }
  }

  document.addEventListener('mouseup', async () => {
    if (!settings.enabled) return;
    const sel = window.getSelection();
    const text = sel ? sel.toString().trim() : '';
    if (!text || text.length < 2 || text.length > 400) {
      removePopover();
      return;
    }
    const anchor = sel.anchorNode;
    if (!anchor || !document.querySelector('#main') || !document.querySelector('#main').contains(anchor)) {
      removePopover();
      return;
    }
    const range = sel.getRangeAt(0).getBoundingClientRect();
    if (!range || (!range.width && !range.height)) return;
    removePopover();
    popover = el('div', 'owl-pop');
    popover.textContent = '翻译中…';
    popover.style.left = `${Math.max(12, Math.min(window.innerWidth - 260, range.left))}px`;
    popover.style.top = `${Math.min(window.innerHeight - 120, range.bottom + 8)}px`;
    document.body.appendChild(popover);
    try {
      const [out] = await requestTranslate([text], settings.target);
      if (popover) popover.textContent = out;
    } catch (err) {
      if (popover) popover.textContent = '翻译失败';
    }
  });

  document.addEventListener('mousedown', (event) => {
    if (popover && !popover.contains(event.target)) removePopover();
  });

  /* ---------------- 启动 ---------------- */

  function observe() {
    const root = document.querySelector('#main') || document.body;
    const mo = new MutationObserver((records) => {
      let touched = false;
      for (const rec of records) {
        const t = rec.target;
        if (t && t.closest && t.closest('[data-owl]')) continue;
        for (const node of rec.addedNodes || []) {
          if (node.nodeType === 1 && !node.closest('[data-owl]')) touched = true;
        }
      }
      if (!touched) return;
      clearTimeout(mo._t);
      mo._t = setTimeout(() => {
        scan(root);
        buildBar();
      }, 450);
    });
    mo.observe(root, { childList: true, subtree: true });
  }

  async function boot() {
    try {
      const res = await chrome.runtime.sendMessage({ type: 'owl:getSettings' });
      if (res && res.ok) settings = res.settings;
    } catch (err) {
      /* 后台未就绪时用默认值 */
    }
    applySettings();
    buildBar();
    scan(document);
    observe();
    // 给外部（言界冒烟测试 / 排查）一个可见标记：内容脚本已注入
    document.documentElement.dataset.owl = 'ready';
    // WhatsApp 是长驻 SPA，定时兜底扫一遍新消息
    setInterval(() => {
      if (!settings.enabled) return;
      buildBar();
      scan(document);
    }, 4000);
    window.__OWL__ = { settings, stats, scan, translateNode, translateComposer };
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
