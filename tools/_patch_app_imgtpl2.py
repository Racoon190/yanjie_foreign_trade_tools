import io

p = 'src/app.js'
s = io.open(p, encoding='utf-8').read()

old = """function renderTplMap() {
  const list = document.getElementById('tplMapList');
  const preview = document.getElementById('tplMapPreview');
  if (!list || !pendingImageTpl) return;
  const blocks = pendingImageTpl.blocks || [];"""
new = """function renderTplMap() {
  const list = document.getElementById('tplMapList');
  const preview = document.getElementById('tplMapPreview');
  const wrap = document.getElementById('tplMap');
  if (!list || !pendingImageTpl) return;
  if (wrap) wrap.hidden = false;
  const blocks = pendingImageTpl.blocks || [];"""
assert old in s
s = s.replace(old, new, 1)

old = """  const preview = document.getElementById('tplMapPreview');
  if (preview) {
    preview.innerHTML = '';
    preview.style.backgroundImage = '';
  }"""
new = """  const preview = document.getElementById('tplMapPreview');
  if (preview) {
    preview.innerHTML = '';
    preview.style.backgroundImage = '';
  }
  const mapWrap = document.getElementById('tplMap');
  if (mapWrap) mapWrap.hidden = true;"""
assert old in s
s = s.replace(old, new, 1)

io.open(p, 'w', encoding='utf-8', newline='\n').write(s)
print('app.js patched 2')
