import io

root = 'C:/Users/Administrator/AccioWork/2026-12-02-11-17-52-734-121b6da7/repo/'

# ---------------- index.html ----------------
p = root + 'src/index.html'
s = io.open(p, encoding='utf-8').read()


def rep(old, new, label, target=None):
    global s
    if old not in s:
        raise SystemExit('missing: ' + label)
    s = s.replace(old, new, 1)


rep('    <link rel="stylesheet" href="./docs.css" />',
    '    <link rel="stylesheet" href="./docs.css" />\n    <link rel="stylesheet" href="./seals.css" />',
    'seals css link')

rep('    <script src="./docs.js"></script>',
    '    <script src="./seal-builtin.js"></script>\n    <script src="./seals.js"></script>\n    <script src="./docs.js"></script>',
    'seal scripts')

seal_section = """          <section class="settings-section">
            <header>
              <h3>印章</h3>
              <p>单据签字处自动盖章。不同公司或部门各存一枚，点「设为当前」即可切换，改完立刻生效。</p>
            </header>
            <div class="seal-grid" id="sealGrid"></div>
            <p class="settings-status" id="sealStatus">印章图片只存本机。</p>
            <div class="settings-actions">
              <input type="file" id="sealFile" accept="image/png,image/jpeg,image/webp" hidden />
              <button class="ghost-btn" id="sealUpload" type="button">上传新印章</button>
            </div>
          </section>

"""
rep('          <section class="settings-section">\n            <header>\n              <h3>导出目录</h3>',
    seal_section + '          <section class="settings-section">\n            <header>\n              <h3>导出目录</h3>',
    'seal section')

io.open(p, 'w', encoding='utf-8', newline='').write(s)

# ---------------- app.js ----------------
p = root + 'src/app.js'
s = io.open(p, encoding='utf-8').read()

rep("  settingsExportDir: document.getElementById('settingsExportDir'),",
    "  sealGrid: document.getElementById('sealGrid'),\n  sealFile: document.getElementById('sealFile'),\n  sealUpload: document.getElementById('sealUpload'),\n  sealStatus: document.getElementById('sealStatus'),\n  settingsExportDir: document.getElementById('settingsExportDir'),",
    'seal elements')

rep("  renderExportDir();",
    "  renderExportDir();\n  renderSeals();",
    'open settings renderSeals')

rep("  elements.settingsExportChoose?.addEventListener('click', chooseExportDir);",
    "  elements.settingsExportChoose?.addEventListener('click', chooseExportDir);\n  elements.sealUpload?.addEventListener('click', () => elements.sealFile?.click());\n  elements.sealFile?.addEventListener('change', uploadSeal);",
    'seal listeners')

seal_js = """
/* ---------------- 印章 ---------------- */

function renderSeals() {
  if (!elements.sealGrid) return;
  const lib = window.YanJieSeals;
  if (!lib) return;
  const activeId = lib.activeId();
  const list = lib.all();
  elements.sealGrid.innerHTML = list
    .map(
      (seal) => `<div class="seal-card${seal.id === activeId ? ' is-active' : ''}" data-seal-id="${escapeHtml(seal.id)}">
        <div class="seal-thumb"><img src="${seal.data}" alt="${escapeHtml(seal.name)}" /></div>
        <div class="seal-meta">
          <b>${escapeHtml(seal.name)}</b>
          <span>${seal.id === activeId ? '当前使用中' : '点下方按钮切换'}</span>
        </div>
        <div class="seal-actions">
          <button type="button" class="ghost-btn seal-use" data-seal-use="${escapeHtml(seal.id)}"${seal.id === activeId ? ' disabled' : ''}>设为当前</button>
          ${seal.builtin ? '' : `<button type="button" class="ghost-btn seal-del" data-seal-del="${escapeHtml(seal.id)}">删除</button>`}
        </div>
      </div>`
    )
    .join('');
  elements.sealGrid.onclick = async (event) => {
    const use = event.target.closest('[data-seal-use]');
    if (use) {
      lib.setActive(use.dataset.sealUse);
      renderSeals();
      refreshSealedPapers();
      setSettingsStatus(elements.sealStatus, '已切换印章，单据签字处立即生效。', 'ok');
      return;
    }
    const del = event.target.closest('[data-seal-del]');
    if (del) {
      lib.remove(del.dataset.sealDel);
      renderSeals();
      refreshSealedPapers();
      setSettingsStatus(elements.sealStatus, '已删除该印章。', 'ok');
    }
  };
}

/* 换章后把三种单据的预览重新渲染一遍，立刻能看到章 */
function refreshSealedPapers() {
  try {
    window.PIApp?.setData?.({});
  } catch {}
  try {
    const lang = window.QuoteApp?.getPreviewLanguage?.() || 'zh';
    window.QuoteApp?.setPreviewLanguage?.(lang);
  } catch {}
  try {
    window.DocApp?.render?.();
  } catch {}
}

async function uploadSeal(event) {
  const file = event?.target?.files?.[0];
  if (!file) return;
  try {
    const data = await shrinkImage(file, 420);
    const seal = window.YanJieSeals.add({ name: file.name.replace(/\\.[^.]+$/, ''), data });
    if (seal) {
      window.YanJieSeals.setActive(seal.id);
      renderSeals();
      refreshSealedPapers();
      setSettingsStatus(elements.sealStatus, '新印章已上传并设为当前。', 'ok');
    }
  } catch (error) {
    setSettingsStatus(elements.sealStatus, '上传失败：' + (error.message || error), 'error');
  } finally {
    if (elements.sealFile) elements.sealFile.value = '';
  }
}

/* 印章只用 400px 左右就够，压一下别把本地存储塞满 */
function shrinkImage(file, maxSize) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.onload = () => {
      const image = new Image();
      image.onerror = () => reject(new Error('图片格式不支持'));
      image.onload = () => {
        const scale = Math.min(1, maxSize / Math.max(image.width, image.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(image.width * scale));
        canvas.height = Math.max(1, Math.round(image.height * scale));
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/png'));
      };
      image.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

function setSettingsStatus(node, message, type = '') {"""

rep("function setSettingsStatus(node, message, type = '') {", seal_js, 'seal functions')

io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('ok')

