import io

p = 'C:/Users/Administrator/AccioWork/2026-12-02-11-17-52-734-121b6da7/repo/src/app.js'
s = io.open(p, encoding='utf-8').read()


def rep(old, new, label):
    global s
    if old not in s:
        raise SystemExit('missing: ' + label)
    s = s.replace(old, new, 1)


rep("  sealGrid: document.getElementById('sealGrid'),",
    "  logoGrid: document.getElementById('logoGrid'),\n  logoFile: document.getElementById('logoFile'),\n  logoUpload: document.getElementById('logoUpload'),\n  logoStatus: document.getElementById('logoStatus'),\n  sealGrid: document.getElementById('sealGrid'),",
    'logo elements')

rep("  renderSeals();", "  renderSeals();\n  renderLogos();", 'open settings logos')

rep("  elements.sealUpload?.addEventListener('click', () => elements.sealFile?.click());",
    "  elements.logoUpload?.addEventListener('click', () => elements.logoFile?.click());\n  elements.logoFile?.addEventListener('change', uploadLogo);\n  elements.sealUpload?.addEventListener('click', () => elements.sealFile?.click());",
    'logo listeners')

rep("  elements.tplAddInline?.addEventListener('click', () => {",
    "  elements.tplExportPack?.addEventListener('click', exportTplPack);\n  elements.tplImportPack?.addEventListener('click', importTplPack);\n  elements.tplAddInline?.addEventListener('click', () => {",
    'pack listeners')

rep("  tplCancel: document.getElementById('tplCancel'),",
    "  tplCancel: document.getElementById('tplCancel'),\n  tplExportPack: document.getElementById('tplExportPack'),\n  tplImportPack: document.getElementById('tplImportPack'),",
    'pack elements')

brand = """
/* ---------------- 公司标识 LOGO ---------------- */

function renderLogos() {
  if (!elements.logoGrid) return;
  const lib = window.YanJieLogos;
  if (!lib) return;
  const activeId = lib.activeId();
  elements.logoGrid.innerHTML = lib
    .all()
    .map(
      (logo) => `<div class="seal-card${logo.id === activeId ? ' is-active' : ''}">
        <div class="seal-thumb"><img src="${logo.data}" alt="${escapeHtml(logo.name)}" style="max-width:120px" /></div>
        <div class="seal-meta">
          <b>${escapeHtml(logo.name)}</b>
          <span>${logo.id === activeId ? '当前使用中' : '点下方按钮切换'}</span>
        </div>
        <div class="seal-actions">
          <button type="button" class="ghost-btn" data-logo-use="${escapeHtml(logo.id)}"${logo.id === activeId ? ' disabled' : ''}>设为当前</button>
          ${logo.builtin ? '' : `<button type="button" class="ghost-btn" data-logo-del="${escapeHtml(logo.id)}">删除</button>`}
        </div>
      </div>`
    )
    .join('');

  elements.logoGrid.onclick = (event) => {
    const use = event.target.closest('[data-logo-use]');
    if (use) {
      lib.setActive(use.dataset.logoUse);
      renderLogos();
      refreshSealedPapers();
      setSettingsStatus(elements.logoStatus, '已切换 LOGO，单据抬头立即生效。', 'ok');
      return;
    }
    const del = event.target.closest('[data-logo-del]');
    if (del) {
      lib.remove(del.dataset.logoDel);
      renderLogos();
      refreshSealedPapers();
      setSettingsStatus(elements.logoStatus, '已删除该 LOGO。', 'ok');
    }
  };
}

async function uploadLogo(event) {
  const file = event?.target?.files?.[0];
  if (!file) return;
  try {
    const data = await shrinkImage(file, 480);
    const logo = window.YanJieLogos.add({ name: file.name.replace(/\\.[^.]+$/, ''), data });
    if (logo) {
      window.YanJieLogos.setActive(logo.id);
      renderLogos();
      refreshSealedPapers();
      setSettingsStatus(elements.logoStatus, '新 LOGO 已上传并设为当前。', 'ok');
    }
  } catch (error) {
    setSettingsStatus(elements.logoStatus, '上传失败：' + (error.message || error), 'error');
  } finally {
    if (elements.logoFile) elements.logoFile.value = '';
  }
}

/* ---------------- 模板包（给同事用） ---------------- */

function templatePack() {
  const lib = window.YanJieTemplates;
  return {
    app: 'YanJieDesk',
    kind: 'template-pack',
    version: 1,
    exportedAt: new Date().toISOString(),
    templates: (lib?.readCustom?.() || []).map((tpl) => ({
      name: tpl.name,
      accent: tpl.accent,
      table: tpl.table,
      soft: tpl.soft,
      source: tpl.source,
    })),
    seals: (window.YanJieSeals?.all?.() || []).filter((seal) => !seal.builtin),
    logos: (window.YanJieLogos?.all?.() || []).filter((logo) => !logo.builtin),
  };
}

async function exportTplPack() {
  const pack = templatePack();
  if (!pack.templates.length && !pack.seals.length && !pack.logos.length) {
    notify('还没有自制模板或印章可导出', { error: true });
    return;
  }
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const res = await window.desktop?.savePack?.({
    name: `言界模板包-${stamp}.json`,
    text: JSON.stringify(pack, null, 2),
  });
  if (res && res.ok) notify(`模板包已导出：${res.path}`, { duration: 5200 });
  else notify('导出失败：' + ((res && res.message) || '未知错误'), { error: true });
}

async function importTplPack() {
  const res = await window.desktop?.openPack?.();
  if (!res || res.canceled) return;
  if (!res.ok) {
    notify('读取失败：' + (res.message || '文件不可读'), { error: true });
    return;
  }
  let pack = null;
  try {
    pack = JSON.parse(res.text);
  } catch {
    notify('不是有效的模板包（JSON 解析失败）', { error: true });
    return;
  }
  if (!pack || pack.kind !== 'template-pack') {
    notify('这不是言界的模板包文件', { error: true });
    return;
  }
  let count = 0;
  for (const tpl of pack.templates || []) {
    if (!tpl || !tpl.name) continue;
    window.YanJieTemplates.addTemplate(tpl);
    count += 1;
  }
  for (const seal of pack.seals || []) {
    if (seal && seal.data) window.YanJieSeals.add({ name: seal.name, data: seal.data });
  }
  for (const logo of pack.logos || []) {
    if (logo && logo.data) window.YanJieLogos.add({ name: logo.name, data: logo.data });
  }
  renderTplGrid(tplKind);
  renderLogos();
  renderSeals();
  notify(`已导入 ${count} 个模板${(pack.seals || []).length ? '、' + pack.seals.length + ' 枚印章' : ''}`);
}
"""

rep("/* ---------------- 印章 ---------------- */", brand + "\n/* ---------------- 印章 ---------------- */", 'brand block')

io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('ok')
