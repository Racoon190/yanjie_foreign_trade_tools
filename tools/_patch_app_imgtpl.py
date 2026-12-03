import io

p = 'src/app.js'
s = io.open(p, encoding='utf-8').read()

# 1) 图片模板的暂存状态
old = """let tplKind = 'quote';
let tplSourceName = '';"""
new = """let tplKind = 'quote';
let tplSourceName = '';
let pendingImageTpl = null;

const IMAGE_EXT = /\\.(jpe?g|png|webp|bmp|gif)$/i;

/* 图片模板的字段下拉项：跟 image-tpl.js 的 FIELD_LABELS 一一对应 */
const TPL_FIELDS = [
  ['', '不绑定（保留原图文字）'],
  ['docNo', '单号'],
  ['date', '日期'],
  ['validity', '有效期'],
  ['buyer', '买方 / 客户'],
  ['destination', '目的港'],
  ['portLoading', '启运港'],
  ['tradeTerm', '贸易术语'],
  ['payment', '付款方式'],
  ['delivery', '交货期'],
  ['currency', '币种'],
  ['total', '合计金额'],
  ['deposit', '定金'],
  ['balance', '余款'],
  ['items', '商品明细（多行）'],
  ['remarks', '备注'],
];

/* 画布缩图：模板要存进 localStorage，不能把原图直接塞进去 */
function imageToDataUrl(file, maxWidth = 1400, quality = 0.86) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const scale = Math.min(1, maxWidth / Math.max(img.naturalWidth, img.naturalHeight));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve({ dataUrl: canvas.toDataURL('image/jpeg', quality), width: canvas.width, height: canvas.height });
      } catch (error) {
        reject(error);
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('这张图片解不开，换一张 jpg / png'));
    };
    img.src = url;
  });
}

function tplMapRow(block) {
  const row = document.createElement('div');
  row.className = 'tpl-map-row';
  row.dataset.block = block.id;
  const options = TPL_FIELDS.map(
    ([value, label]) => `<option value="${value}"${block.field === value ? ' selected' : ''}>${label}</option>`
  ).join('');
  row.innerHTML = `
    <span class="tpl-map-pos">${block.y.toFixed(0)}%</span>
    <input class="tpl-map-label" value="${escapeAttribute(block.label || '')}" placeholder="这块是什么？例如 Reference No" />
    <select class="tpl-map-field">${options}</select>
  `;
  return row;
}

function renderTplMap() {
  const list = document.getElementById('tplMapList');
  const preview = document.getElementById('tplMapPreview');
  if (!list || !pendingImageTpl) return;
  const blocks = pendingImageTpl.blocks || [];
  list.innerHTML = '';
  blocks.forEach((block) => list.appendChild(tplMapRow(block)));

  if (preview) {
    preview.style.backgroundImage = `url('${pendingImageTpl.image}')`;
    preview.innerHTML = blocks
      .map(
        (block) =>
          `<i class="tpl-map-box${block.field ? ' is-bound' : ''}" data-block="${block.id}" style="left:${block.x}%;top:${block.y}%;width:${block.w}%;height:${block.h}%"></i>`
      )
      .join('');
  }
}

async function handleImageTpl(file, path) {
  elements.tplForm.hidden = false;
  elements.tplName.value = (file.name || '图片模板').replace(/\\.[^.]+$/, '');
  elements.tplParseNote.textContent = '正在拆版式并识别文字…（首次约 2 秒）';
  try {
    const shot = await imageToDataUrl(file);
    const res = await window.desktop?.parseTemplateFile?.(path);
    if (!res || !res.ok) {
      elements.tplParseNote.textContent = '解析失败：' + ((res && res.message) || '未知原因');
      return;
    }
    const blocks = (res.blocks || []).map((block) => ({ ...block }));
    if (!blocks.length) {
      elements.tplParseNote.textContent = '没找到文字块，可能图片太糊或全是色块；换一张清晰的扫描件';
      return;
    }
    pendingImageTpl = {
      image: shot.dataUrl,
      width: shot.width,
      height: shot.height,
      accent: res.accent || '#ffffff',
      blocks,
      hash: `${file.name}-${file.size}-${blocks.length}`,
    };
    const matched = blocks.filter((block) => block.field).length;
    elements.tplParseNote.textContent = `识别出 ${blocks.length} 个文字块${
      matched ? `，自动匹配了 ${matched} 个字段` : ''
    }；下面逐个确认要往哪块盖字段即可。`;
    renderTplMap();
  } catch (error) {
    elements.tplParseNote.textContent = '解析失败：' + ((error && error.message) || error);
  }
}

function bindTplMap() {
  const list = document.getElementById('tplMapList');
  if (!list || list.dataset.bound === '1') return;
  list.dataset.bound = '1';
  list.addEventListener('input', (event) => {
    const row = event.target.closest('.tpl-map-row');
    if (!row || !pendingImageTpl) return;
    const block = pendingImageTpl.blocks.find((item) => item.id === row.dataset.block);
    if (!block) return;
    if (event.target.classList.contains('tpl-map-label')) block.label = event.target.value;
  });
  list.addEventListener('change', (event) => {
    const row = event.target.closest('.tpl-map-row');
    if (!row || !pendingImageTpl) return;
    const block = pendingImageTpl.blocks.find((item) => item.id === row.dataset.block);
    if (!block || !event.target.classList.contains('tpl-map-field')) return;
    block.field = event.target.value;
    const box = document.querySelector(`.tpl-map-box[data-block="${block.id}"]`);
    if (box) box.classList.toggle('is-bound', Boolean(block.field));
  });
  list.addEventListener('click', (event) => {
    const row = event.target.closest('.tpl-map-row');
    if (!row) return;
    document.querySelectorAll('.tpl-map-box.is-active').forEach((box) => box.classList.remove('is-active'));
    document.querySelector(`.tpl-map-box[data-block="${row.dataset.block}"]`)?.classList.add('is-active');
  });
}"""

assert old in s
s = s.replace(old, new, 1)

# 2) 打开弹窗时清掉上一次的临时状态
old = """function openTplAdd(kind) {
  tplKind = kind;
  resolveTplDom();
  tplSourceName = '';
  if (elements.tplForm) elements.tplForm.hidden = true;
  if (elements.tplParseNote) elements.tplParseNote.textContent = '';
  if (elements.tplName) elements.tplName.value = '';
  if (elements.tplAddModal) elements.tplAddModal.hidden = false;
}"""
new = """function openTplAdd(kind) {
  tplKind = kind;
  resolveTplDom();
  tplSourceName = '';
  pendingImageTpl = null;
  if (elements.tplForm) elements.tplForm.hidden = true;
  if (elements.tplParseNote) elements.tplParseNote.textContent = '';
  if (elements.tplName) elements.tplName.value = '';
  const list = document.getElementById('tplMapList');
  if (list) list.innerHTML = '';
  const preview = document.getElementById('tplMapPreview');
  if (preview) {
    preview.innerHTML = '';
    preview.style.backgroundImage = '';
  }
  bindTplMap();
  if (elements.tplAddModal) elements.tplAddModal.hidden = false;
}"""
assert old in s
s = s.replace(old, new, 1)

# 3) 文件进来先分流：图片走图生模板
old = """async function handleTplFile(file) {
  if (!file) return;
  tplSourceName = file.name || '';
  elements.tplForm.hidden = false;
  elements.tplName.value = tplSourceName.replace(/\\.[^.]+$/, '');
  elements.tplParseNote.textContent = '正在解析文件…';
  try {"""
new = """async function handleTplFile(file) {
  if (!file) return;
  tplSourceName = file.name || '';
  elements.tplForm.hidden = false;
  elements.tplName.value = tplSourceName.replace(/\\.[^.]+$/, '');
  const path = (window.desktop && window.desktop.pathForFile ? window.desktop.pathForFile(file) : '') || file.path || '';
  if (IMAGE_EXT.test(file.name || '')) {
    if (!path) {
      elements.tplParseNote.textContent = '解析失败：拿不到文件路径，请用安装版重新选择图片';
      return;
    }
    await handleImageTpl(file, path);
    return;
  }
  elements.tplParseNote.textContent = '正在解析文件…';
  try {"""
assert old in s
s = s.replace(old, new, 1)

# 4) 保存：图片模板走 addImageTemplate
old = """function saveTplFromForm() {
  const lib = tplLib();
  if (!lib) return;
  const id = lib.addTemplate({"""
new = """function saveTplFromForm() {
  const lib = tplLib();
  if (!lib) return;
  if (pendingImageTpl) {
    const id = lib.addImageTemplate({
      name: elements.tplName.value.trim() || '图片模板',
      layout: pendingImageTpl,
      sourceName: tplSourceName,
    });
    lib.setActive(tplKind, id);
    rerenderDoc(tplKind);
    window.YanJieImageTpl?.paint?.(tplKind);
    elements.tplAddModal.hidden = true;
    pendingImageTpl = null;
    window.showYanjieToast?.('图片模板已保存并应用');
    return;
  }
  const id = lib.addTemplate({"""
assert old in s
s = s.replace(old, new, 1)

io.open(p, 'w', encoding='utf-8', newline='\n').write(s)
print('app.js patched')
