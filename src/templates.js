/* 单据模板：报价单 / PI 共用一套接口
 * 模板只改「外观」，不碰填写的数据；切换时只给 <article> 换 data-tpl。
 */
(function () {
  const KEY = 'yanjie:templates:v1';
  const ACTIVE_KEY = 'yanjie:template:active:v1';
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

  function all() {
    // 导出的单据（Quotation-… / PI-…）曾被当成模板混进来，这里排除掉
    const isExportedDoc = (tpl) =>
      tpl && typeof tpl.name === 'string' && /^(Quotation|PI|报价单|形式发票)[-_ ]/i.test(tpl.name);
    const custom = readCustom().filter(
      (tpl) => tpl && tpl.id && (tpl.css || tpl.layout) && !isExportedDoc(tpl)
    );
    return [...BUILTINS, ...custom];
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
      .map((tpl) => tpl.css || '')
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
    // 图片模板由 image-tpl.js 接管 paper 内容；普通模板交还原渲染器
    const tpl = byId(id);
    if (tpl && tpl.layout) window.YanJieImageTpl?.paint?.(kind);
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
    const list = readCustom();
    list.push({
      id,
      name,
      hint: input.hint || '由文件生成',
      css,
      source: input.source || 'file',
      sourceName: input.sourceName || '',
      createdAt: new Date().toISOString(),
      fields: input.fields || [],
    });
    writeCustom(list);
    injectStyle();
    return id;
  }

  function addImageTemplate(input) {
    const layout = input.layout || {};
    if (!layout.image || !Array.isArray(layout.blocks)) {
      throw new Error('图片模板缺少版式数据');
    }
    const list = readCustom();
    const existing = layout.hash
      ? list.find((tpl) => tpl.layout && tpl.layout.hash === layout.hash)
      : null;
    const id = existing ? existing.id : `tplimg-${Date.now().toString(36)}`;
    const record = {
      id,
      name: String(input.name || '图片模板').trim() || '图片模板',
      hint: `图片版式 · ${layout.blocks.length} 个文字块`,
      css: '',
      layout,
      source: 'image',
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
    addTemplate,
    addImageTemplate,
    activeTemplate,
    removeTemplate,
    readCustom,
  };
})();
