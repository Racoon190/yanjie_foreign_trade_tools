/* 可搜索下拉：把普通 input / select 增强成「输入关键字就筛，列表里点，也能直接手填」。
 * 设计原则：
 *  1) 只是增强，不接管取值——原来的 input/select 仍然是真的数据源，原有事件照常触发；
 *  2) 直接手填永远允许，列表只是提示，选不到就自己打字；
 *  3) select 被增强时保留原元素（隐藏），所以读 .value 的旧代码不用改。
 */
(function () {
  'use strict';

  const MAX_ROWS = 60;

  function normalize(text) {
    return String(text || '').trim().toLowerCase();
  }

  function matches(item, q) {
    if (!q) return true;
    const hay = `${item.label} ${item.value || ''} ${item.hint || ''}`.toLowerCase();
    if (hay.includes(q)) return true;
    // 支持「尼日利亚」输入 `n` / `ng` 这类：再看一眼英文首字母串
    const initials = String(item.label)
      .split(/[\s()（）/]+/)
      .filter(Boolean)
      .map((word) => word[0])
      .join('')
      .toLowerCase();
    return initials.startsWith(q);
  }

  function createPopup(anchor) {
    const node = document.createElement('div');
    node.className = 'combo-pop';
    node.setAttribute('role', 'listbox');
    node.hidden = true;
    document.body.appendChild(node);
    return node;
  }

  function place(popup, anchor) {
    const rect = anchor.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom;
    const maxHeight = Math.min(280, Math.max(120, below - 16));
    popup.style.left = `${Math.max(8, rect.left)}px`;
    popup.style.width = `${Math.max(160, rect.width)}px`;
    popup.style.maxHeight = `${maxHeight}px`;
    popup.style.top = `${rect.bottom + 4}px`;
  }

  const handles = new WeakMap();
  let activePopup = null;

  // 滚动、点空白、窗口尺寸变化都要收起，否则 fixed 定位的弹层会「飘」在别的字段上
  function bindGlobalDismiss() {
    if (bindGlobalDismiss.done) return;
    bindGlobalDismiss.done = true;
    document.addEventListener(
      'mousedown',
      (event) => {
        if (!activePopup) return;
        const inside = activePopup.node.contains(event.target) || activePopup.surface.contains(event.target);
        if (!inside) activePopup.hide();
      },
      true
    );
    const hide = () => activePopup && activePopup.hide();
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    document.addEventListener('visibilitychange', hide);
  }

  /**
   * @param {HTMLInputElement|HTMLSelectElement} el
   * @param {{items:Function, allowFree?:boolean, placeholder?:string, onChange?:Function,
   *          emptyAction?:Function}} opts
   *
   * `emptyAction`（可选）：返回 `{ label }` 或 null。
   *   给返回值时，空态里除「没有匹配项，可直接填写」再多一枚可点按钮；
   *   点了**在同一个候选层里**把过滤撤掉、直接列出该项下全部候选（不开弹窗、不清空输入）。
   *   为什么要这个：目的港框里留着上一个国家的旧值时，候选会被旧值过滤成空，
   *   而数据表里其实有候选（例：刚果（金）有 Matadi / Kinshasa ICD），用户却无路可走。
   */
  function attach(el, opts) {
    if (!el) return null;
    if (handles.has(el)) return handles.get(el);
    const options = opts || {};
    const items = typeof options.items === 'function' ? options.items : () => options.items || [];
    const isSelect = el.tagName === 'SELECT';

    // select 被增强：拿一个 input 顶在上面，select 留作数据源
    let surface = el;
    if (isSelect) {
      surface = document.createElement('input');
      surface.type = 'text';
      surface.className = 'combo-input';
      surface.autocomplete = 'off';
      surface.value = el.selectedIndex >= 0 ? el.options[el.selectedIndex].text : '';
      surface.setAttribute('data-combo-for', el.id || '');
      if (options.placeholder) surface.placeholder = options.placeholder;
      el.hidden = true;
      el.parentNode.insertBefore(surface, el);
    }

    const popup = createPopup(surface);
    popup.setAttribute('data-combo-for', el.id || '');
    let rows = [];
    let active = -1;
    /* 用户点了「查看全部候选」之后为 true：后续 render 不再按输入值过滤。
     * 一旦重新打字、收起、或候选源被外部刷新（换国家），立刻回到正常过滤。 */
    let showAll = false;

    const readValue = () => (isSelect ? el.value : surface.value);

    function setValue(value, label) {
      if (isSelect) {
        const hit = Array.from(el.options).find((opt) => opt.value === value || opt.text === value);
        if (hit) {
          el.value = hit.value;
          surface.value = hit.text;
        } else {
          // 允许手填：select 里没有的值就补一个临时 option，保证 .value 读得到
          const opt = document.createElement('option');
          opt.value = value;
          opt.textContent = label || value;
          el.appendChild(opt);
          el.value = value;
          surface.value = label || value;
        }
      } else {
        surface.value = value;
      }
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      options.onChange && options.onChange(readValue());
    }

    /* 空态退路：只有真的「有候选但被筛空」时才给按钮（全部候选为 0 时给了也点不出东西）。
     * 调用方拿不准就返回 null，本层照旧只显示那句话。 */
    function emptyAction() {
      if (typeof options.emptyAction !== 'function') return null;
      let spec = null;
      try {
        spec = options.emptyAction();
      } catch (error) {
        try { console.error('[combo] emptyAction 失败', error); } catch { /* ignore */ }
        return null;
      }
      if (!spec || !spec.label) return null;
      let total = 0;
      try { total = (items() || []).length; } catch { total = 0; }
      return total > 0 ? { label: String(spec.label) } : null;
    }

    function render(q) {
      const list = items() || [];
      rows = (showAll ? list : list.filter((item) => matches(item, q))).slice(0, MAX_ROWS);
      if (!rows.length) {
        const action = emptyAction();
        popup.innerHTML =
          '<div class="combo-empty">没有匹配项，可直接填写</div>' +
          (action
            ? `<button type="button" class="combo-more" data-combo-more>${escapeHtml(action.label)}</button>`
            : '');
        active = -1;
        return;
      }
      popup.innerHTML = rows
        .map(
          (item, index) =>
            `<button type="button" class="combo-row${index === active ? ' is-active' : ''}" data-index="${index}">` +
            `<span>${escapeHtml(item.label)}</span>` +
            `${item.hint ? `<em>${escapeHtml(item.hint)}</em>` : ''}` +
            '</button>'
        )
        .join('');
    }

    function escapeHtml(text) {
      return String(text == null ? '' : text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }

    function open() {
      bindGlobalDismiss();
      if (activePopup && activePopup.node !== popup) activePopup.hide();
      showAll = false;
      render(normalize(surface.value));
      place(popup, surface);
      popup.hidden = false;
      activePopup = { node: popup, surface, hide: hideNow };
    }

    /* 点了「查看全部候选」：同一层里撤掉过滤重画，弹层保持打开、输入框一个字不动。
     * 重画后要重新 place()，否则内容变多、max-height 还是按旧内容算的。 */
    function showAllRows() {
      showAll = true;
      active = -1;
      render('');
      place(popup, surface);
      popup.hidden = false;
      activePopup = { node: popup, surface, hide: hideNow };
    }

    function hideNow() {
      popup.hidden = true;
      active = -1;
      showAll = false;
      if (activePopup && activePopup.node === popup) activePopup = null;
    }

    function close(delay = 0) {
      window.setTimeout(hideNow, delay);
    }

    surface.addEventListener('focus', open);
    surface.addEventListener('click', open);
    surface.addEventListener('input', () => {
      if (isSelect) {
        // 手打时先把 select 值同步过去，避免读到旧值
        const typed = surface.value;
        const hit = Array.from(el.options).find((opt) => opt.text === typed || opt.value === typed);
        if (hit) el.value = hit.value;
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
      active = -1;
      showAll = false; // 重新打字就回到按输入过滤
      if (activePopup && activePopup.node !== popup) activePopup.hide();
      render(normalize(surface.value));
      place(popup, surface);
      popup.hidden = false;
      activePopup = { node: popup, surface, hide: hideNow };
    });

    surface.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        if (popup.hidden) open();
        if (!rows.length) return;
        event.preventDefault();
        active = event.key === 'ArrowDown' ? (active + 1) % rows.length : (active - 1 + rows.length) % rows.length;
        Array.from(popup.querySelectorAll('.combo-row')).forEach((row, index) =>
          row.classList.toggle('is-active', index === active)
        );
        const node = popup.querySelector('.combo-row.is-active');
        node && node.scrollIntoView({ block: 'nearest' });
        return;
      }
      if (event.key === 'Enter' && active >= 0 && rows[active]) {
        event.preventDefault();
        const item = rows[active];
        setValue(item.value, item.label);
        hideNow();
        return;
      }
      if (event.key === 'Escape') hideNow();
    });

    surface.addEventListener('blur', () => close(120));

    popup.addEventListener('mousedown', (event) => {
      event.preventDefault(); // 别让输入框先失焦
      // 空态里的退路按钮：不选中任何值，只把过滤撤掉、在同一层列全
      const more = event.target.closest('.combo-more');
      if (more) {
        showAllRows();
        return;
      }
      const row = event.target.closest('.combo-row');
      if (!row) return;
      const item = rows[Number(row.dataset.index)];
      if (!item) return;
      setValue(item.value, item.label);
      hideNow();
      surface.focus();
    });

    // select 被外部改动（例如模板套用、语言切换）时同步显示值
    if (isSelect) {
      el.addEventListener('change', () => {
        const hit = el.options[el.selectedIndex];
        if (hit && surface.value !== hit.text) surface.value = hit.text;
      });
    }

    const handle = {
      /* 候选源变了（例如换了目的国）→ 撤掉「查看全部」状态，按当前输入重算；
       * 弹层开着就地重画，不让它停在旧国家的列表上。 */
      refresh: () => {
        showAll = false;
        active = -1;
        render(normalize(surface.value));
        if (!popup.hidden) {
          place(popup, surface);
          activePopup = { node: popup, surface, hide: hideNow };
        }
      },
      close: hideNow,
      surface,
      popup,
    };
    handles.set(el, handle);
    return handle;
  }

  window.YanJieCombo = { attach };
})();
