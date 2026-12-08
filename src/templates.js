/* 单据模板：报价单 / PI 共用一套接口
 * 模板只改「外观」，不碰填写的数据；切换时只给 <article> 换 data-tpl。
 */
(function () {
  // 模板库与"当前模板"按版本分开：卡车版导入的模板不会出现在通用版列表里
  const KEY = window.YanJieMode.key('templates:list');
  const ACTIVE_KEY = window.YanJieMode.key('templates:active');
  const STYLE_ID = 'yanjieTemplateStyle';

  const BUILTINS = [
    {
      id: 'classic',
      name: '经典商务',
      hint: '当前默认，深绿字标 + 细线表格',
      css: `
        .quote-paper[data-tpl="classic"] { --tpl-accent: #12352c; --tpl-soft: #f3f7f5; }
      `,
    },
    {
      id: 'graphite',
      name: '石墨极简',
      hint: '黑白、无底色、表头细线，适合正式合同附件',
      css: `
        .quote-paper[data-tpl="graphite"] { --tpl-accent: #1b1b1b; --tpl-soft: #fafafa; }
        .quote-paper[data-tpl="graphite"] .paper-title h4,
        .quote-paper[data-tpl="graphite"] .paper-brand strong { letter-spacing: 0.04em; }
        .quote-paper[data-tpl="graphite"] .paper-table thead th { background: transparent; border-bottom: 1.5px solid #1b1b1b; }
        .quote-paper[data-tpl="graphite"] .paper-table tbody tr { border-bottom: 1px solid #e5e5e5; }
        .quote-paper[data-tpl="graphite"] .paper-table tbody tr:nth-child(even) { background: transparent; }
        .quote-paper[data-tpl="graphite"] .paper-total-box { border-top: 1.5px solid #1b1b1b; }
        .quote-paper[data-tpl="graphite"] .paper-mark { background: #1b1b1b; color: #fff; }
      `,
    },
    {
      id: 'ocean',
      name: '深海蓝',
      hint: '深蓝表头白字，适合发给中东、非洲买家',
      css: `
        .quote-paper[data-tpl="ocean"] { --tpl-accent: #123a67; --tpl-soft: #eef4fb; }
        .quote-paper[data-tpl="ocean"] .paper-table thead th { background: #123a67; color: #fff; }
        .quote-paper[data-tpl="ocean"] .paper-table tbody tr:nth-child(even) { background: #f4f8fd; }
        .quote-paper[data-tpl="ocean"] .paper-mark { background: #123a67; }
        .quote-paper[data-tpl="ocean"] .paper-title h4 { color: #123a67; }
        .quote-paper[data-tpl="ocean"] .paper-words { background: #eef4fb; border-color: #cfdcf0; }
      `,
    },
    {
      id: 'amber',
      name: '琥珀清关',
      hint: '高对比网格表，字段密，适合报关与信用证',
      css: `
        .quote-paper[data-tpl="amber"] { --tpl-accent: #8a4b12; --tpl-soft: #fdf6ec; }
        .quote-paper[data-tpl="amber"] .paper-table th,
        .quote-paper[data-tpl="amber"] .paper-table td { border: 1px solid #e3d5c2; }
        .quote-paper[data-tpl="amber"] .paper-table thead th { background: #f6e6cf; color: #5a3208; }
        .quote-paper[data-tpl="amber"] .paper-mark { background: #b45309; }
        .quote-paper[data-tpl="amber"] .paper-title h4 { color: #8a4b12; }
        .quote-paper[data-tpl="amber"] .paper-total-box { background: #fdf6ec; border: 1px solid #ead9c2; }
      `,
    },
  ];

  function readCustom() {
    try {
      const raw = JSON.parse(localStorage.getItem(KEY) || '[]');
      return Array.isArray(raw) ? raw : [];
    } catch {
      return [];
    }
  }

  function writeCustom(list) {
    localStorage.setItem(KEY, JSON.stringify(list.slice(-40)));
  }

  /*
   * 导出的单据（Quotation-… / PI-…）曾被当成模板混进来，这里排除掉。
   *
   * #127：这条判据原来只看名字，于是**用户自己从文件导入的真模板被一起吃掉**——
   * 选文件时名称是自动填的 `PI_G20261125_….xlsx`，一保存就命中 `^PI[-_ ]`，
   * 记录确实写进了 localStorage，却从列表里消失、也不能被应用（byId 静默退回 classic）。
   * 现在加一条：已经带版式 / 字段 / 结构的记录是模板资产，不再当导出垃圾过滤。
   * 当年混进来的那批是「把导出的 PDF 当模板导入」，它们没有版式数据，仍会被挡住。
   */
  function isExportedDoc(tpl) {
    if (!tpl || typeof tpl.name !== 'string') return false;
    if (!/^(Quotation|PI|报价单|形式发票)[-_ ]/i.test(tpl.name)) return false;
    const hasAsset = Boolean(tpl.layout || tpl.structure || (Array.isArray(tpl.fields) && tpl.fields.length));
    return !hasAsset;
  }

  /*
   * 一个记录能不能当模板用。
   * 三种载体并存：css（纯配色）、layout（原图+覆盖）、structure（结构生成，待做）。
   * 早先这里只认 `tpl.css || tpl.layout`，于是**只带 structure 的模板会被静默过滤掉**——
   * 用户在列表里看不到自己刚导入的模板，以为丢了，其实是被这条判据吃掉。
   */
  function isUsable(tpl) {
    if (!tpl || !tpl.id) return false;
    if (isExportedDoc(tpl)) return false;
    return Boolean(tpl.css || tpl.layout || tpl.structure);
  }

  function all() {
    const custom = readCustom().filter(isUsable);
    return [...BUILTINS, ...custom];
  }

  /*
   * 这个模板允许往 <style> 里注入哪些 CSS。
   * 结构模板只许用 paper-css 的既有 class，**即便记录里带了 css 也不注入**——
   * 否则 AI 文本里的 CSS 会绕开「唯一 CSS 来源」这条线。
   */
  function cssOf(tpl) {
    if (!tpl || tpl.structure) return '';
    return typeof tpl.css === 'string' ? tpl.css : '';
  }

  /*
   * 谁负责把这个模板画到纸面上。
   *   structure → 结构渲染器   image → 原图覆盖   app → 单据模块自己的渲染器
   */
  /*
   * #127：`layout` 现在有两种载体，不能再一律当图片模板。
   *   图片模板 → layout.image 有底图，交给 image-tpl 铺底 + 覆盖文字块；
   *   表格模板 → layout.kind==='sheet'，没有底图，blocks 只是坐标与分区数据。
   * 只判 `tpl.layout` 会把 sheet 记录也塞给 image-tpl，那边 build() 会拿
   * url('undefined') 铺底并整块替换 paper.innerHTML —— 等于把单据纸面擦掉。
   */
  function rendererOf(tpl) {
    if (tpl && tpl.structure) return 'structure';
    if (tpl && tpl.layout && tpl.layout.image) return 'image';
    if (tpl && tpl.layout && tpl.layout.kind === 'sheet') return 'sheet';
    return 'app';
  }

  function byId(id) {
    return all().find((tpl) => tpl.id === id) || BUILTINS[0];
  }

  function activeFor(kind) {
    try {
      const map = JSON.parse(localStorage.getItem(ACTIVE_KEY) || '{}');
      return byId(map[kind] || 'classic').id;
    } catch {
      return 'classic';
    }
  }

  function setActive(kind, id) {
    let map = {};
    try {
      map = JSON.parse(localStorage.getItem(ACTIVE_KEY) || '{}');
    } catch {
      map = {};
    }
    map[kind] = byId(id).id;
    localStorage.setItem(ACTIVE_KEY, JSON.stringify(map));
    apply(kind);
  }

  function injectStyle() {
    let style = document.getElementById(STYLE_ID);
    if (!style) {
      style = document.createElement('style');
      style.id = STYLE_ID;
      document.head.appendChild(style);
    }
    style.textContent = all()
      .map((tpl) => cssOf(tpl))
      .filter(Boolean)
      .join('\n');
  }

  function paperFor(kind) {
    if (kind === 'doc') return document.getElementById('docPaper');
    return document.getElementById(kind === 'pi' ? 'piPaper' : 'quotePaper');
  }

  function apply(kind) {
    injectStyle();
    const paper = paperFor(kind);
    const id = activeFor(kind);
    if (!paper) return id;
    paper.setAttribute('data-tpl', id);

    const tpl = byId(id);
    const mode = rendererOf(tpl);

    // 切走结构模板时先把它的 DOM 收掉，否则会残留一张结构纸面
    if (mode !== 'structure') window.YanJieTplStructure?.clear?.(kind);

    if (mode === 'structure') {
      window.YanJieTplStructure?.paint?.(kind);
      return id;
    }

    /*
     * image 与 app 两种都交给 image-tpl：它的 paint 自带「没有 layout 就清理并交还原渲染器」。
     * 早先这里是 `if (tpl && tpl.layout) paint()`，于是从图片模板切回 classic 时 paint 不被调用，
     * 图片纸面**留在屏幕上不消失**。现在无条件调用，切回普通模板才会真的清干净。
     */
    /* 图片模板：交给 image-tpl 铺底 + 覆盖文字块 */
    if (mode === 'image') {
      window.YanJieImageTpl?.paint?.(kind);
      return id;
    }

    /*
     * sheet / app：纸面仍由单据模块自己画（sheet 模板只承载版式数据，不接管绘制）。
     * 但上一张可能是图片模板，得先把它的舞台收掉，否则图片纸面会留在屏幕上。
     * 这里不能调 YanJieImageTpl.paint 去清：它的 activeTpl() 只判 `tpl.layout`，
     * sheet 记录同样非空，会被它当成图片模板再画一次（且没有底图）。
     */
    if (paper.dataset && paper.dataset.imgtpl === '1') {
      paper.dataset.imgtpl = '';
      paper.classList.remove('is-imgtpl');
      paper.innerHTML = '';
      const App = kind === 'pi' ? window.PIApp : window.QuoteApp;
      const lang = App && App.getPreviewLanguage ? App.getPreviewLanguage() : 'zh';
      App?.setPreviewLanguage?.(lang);
    }
    return id;
  }

  function applyAll() {
    injectStyle();
    apply('quote');
    apply('pi');
    apply('doc');
  }

  /* ---------------- 新增模板 ---------------- */

  function addTemplate(input) {
    const name = String(input.name || '').trim() || '未命名模板';
    const id = `tpl-${Date.now().toString(36)}`;
    const accent = input.accent || '#12352c';
    const table = input.table || 'rule';
    const css = `
      .quote-paper[data-tpl="${id}"] { --tpl-accent: ${accent}; --tpl-soft: ${input.soft || '#f5f7f6'}; }
      .quote-paper[data-tpl="${id}"] .paper-title h4 { color: ${accent}; }
      .quote-paper[data-tpl="${id}"] .paper-mark { background: ${accent}; }
      ${
        table === 'grid'
          ? `.quote-paper[data-tpl="${id}"] .paper-table th,
             .quote-paper[data-tpl="${id}"] .paper-table td { border: 1px solid ${accent}22; }`
          : table === 'line'
            ? `.quote-paper[data-tpl="${id}"] .paper-table thead th { background: transparent; border-bottom: 1.5px solid ${accent}; }`
            : `.quote-paper[data-tpl="${id}"] .paper-table thead th { background: ${accent}; color: #fff; }`
      }
    `;
    /*
     * #127：记录里必须同时带上 fields 与 layout。
     * 原来只有 fields，layout 连收都没收 —— 读回来自然只剩 css（三类颜色变量），
     * 这就是 Racyn 说的「模板不是只有颜色样式的格式，还有字段和排版」。
     * 只认真实 block 数组：形状不对的 layout 一律不入库，避免存个空壳。
     */
    const layout = input.layout && Array.isArray(input.layout.blocks) && input.layout.blocks.length
      ? input.layout
      : null;
    const fields = Array.isArray(input.fields) ? input.fields : [];
    const list = readCustom();
    list.push({
      id,
      name,
      hint:
        input.hint ||
        (layout ? `表格版式 · ${layout.blocks.length} 块 · 字段 ${fields.length} 项` : '由文件生成'),
      css,
      ...(layout ? { layout } : {}),
      source: input.source || 'file',
      sourceName: input.sourceName || '',
      createdAt: new Date().toISOString(),
      fields,
    });
    writeCustom(list);
    injectStyle();
    return id;
  }

  /*
   * #127：闸门按载体分开判。
   *   图片模板（有底图）→ 仍然必须有 image 且 blocks 是数组，行为一字不变；
   *   表格模板（kind==='sheet'）→ 允许没有 image，但 blocks 仍必须是数组：
   *     没有 blocks 等于什么都没存，不能放过去（AC4 的另一半）。
   */
  function addImageTemplate(input) {
    const layout = input.layout || {};
    const isSheet = layout.kind === 'sheet';
    if (isSheet && !(Array.isArray(layout.blocks) && layout.blocks.length)) {
      throw new Error('表格模板缺少版式块');
    }
    if (!isSheet && !Array.isArray(layout.blocks)) {
      throw new Error('图片模板缺少版式数据');
    }
    if (!isSheet && !layout.image) {
      throw new Error('图片模板缺少版式数据');
    }
    const list = readCustom();
    const existing = layout.hash
      ? list.find((tpl) => tpl.layout && tpl.layout.hash === layout.hash)
      : null;
    const id = existing ? existing.id : `tplimg-${Date.now().toString(36)}`;
    const record = {
      id,
      name: String(input.name || (isSheet ? '表格模板' : '图片模板')).trim()
        || (isSheet ? '表格模板' : '图片模板'),
      hint: isSheet
        ? `表格版式 · ${layout.blocks.length} 块`
        : `图片版式 · ${layout.blocks.length} 个文字块`,
      css: '',
      layout,
      source: isSheet ? 'file' : 'image',
      sourceName: input.sourceName || '',
      createdAt: new Date().toISOString(),
    };
    if (existing) list[list.indexOf(existing)] = record;
    else list.push(record);
    writeCustom(list);
    injectStyle();
    return id;
  }

  function activeTemplate(kind) {
    return byId(activeFor(kind));
  }

  function removeTemplate(id) {
    writeCustom(readCustom().filter((tpl) => tpl.id !== id));
    injectStyle();
    ['quote', 'pi'].forEach((kind) => {
      if (activeFor(kind) === id) {
        setActive(kind, 'classic');
        window.YanJieImageTpl?.paint?.(kind);
      } else apply(kind);
    });
  }

  window.YanJieTemplates = {
    BUILTINS,
    all,
    byId,
    activeFor,
    setActive,
    apply,
    applyAll,
    isUsable,
    cssOf,
    rendererOf,
    addTemplate,
    addImageTemplate,
    activeTemplate,
    removeTemplate,
    readCustom,
  };
})();
