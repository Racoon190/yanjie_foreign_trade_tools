import io

p = 'src/templates.js'
s = io.open(p, encoding='utf-8').read()

pairs = []

pairs.append((
"""  function all() {
    const custom = readCustom().filter((tpl) => tpl && tpl.id && tpl.css);
    return [...BUILTINS, ...custom];
  }""",
"""  function all() {
    const custom = readCustom().filter((tpl) => tpl && tpl.id && (tpl.css || tpl.layout));
    return [...BUILTINS, ...custom];
  }"""))

pairs.append((
"""  function apply(kind) {
    injectStyle();
    const paper = paperFor(kind);
    if (!paper) return activeFor(kind);
    const id = activeFor(kind);
    paper.setAttribute('data-tpl', id);
    return id;
  }""",
"""  function apply(kind) {
    injectStyle();
    const paper = paperFor(kind);
    const id = activeFor(kind);
    if (!paper) return id;
    paper.setAttribute('data-tpl', id);
    // 图片模板由 image-tpl.js 接管 paper 内容；普通模板交还原渲染器
    const tpl = byId(id);
    if (tpl && tpl.layout) window.YanJieImageTpl?.paint?.(kind);
    return id;
  }"""))

pairs.append((
"""  function removeTemplate(id) {""",
"""  function addImageTemplate(input) {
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

  function removeTemplate(id) {"""))

pairs.append((
"""    ['quote', 'pi'].forEach((kind) => {
      if (activeFor(kind) === id) setActive(kind, 'classic');
      else apply(kind);
    });""",
"""    ['quote', 'pi'].forEach((kind) => {
      if (activeFor(kind) === id) {
        setActive(kind, 'classic');
        window.YanJieImageTpl?.paint?.(kind);
      } else apply(kind);
    });"""))

pairs.append((
"""    addTemplate,
    removeTemplate,""",
"""    addTemplate,
    addImageTemplate,
    activeTemplate,
    removeTemplate,"""))

for old, new in pairs:
    assert old in s, old[:60]
    s = s.replace(old, new, 1)

io.open(p, 'w', encoding='utf-8', newline='\n').write(s)
print('templates.js patched')
