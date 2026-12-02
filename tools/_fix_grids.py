import io

p = 'C:/Users/Administrator/AccioWork/2026-12-02-11-17-52-734-121b6da7/repo/src/app.js'
s = io.open(p, encoding='utf-8').read()


def rep(old, new, label):
    global s
    if old not in s:
        raise SystemExit('missing: ' + label)
    s = s.replace(old, new, 1)


# 渲染时重新取节点：设置页可能被重排/重复插入，缓存引用不可靠
rep("""function renderLogos() {
  if (!elements.logoGrid) return;""",
    """function renderLogos() {
  const grid = document.getElementById('logoGrid');
  if (!grid) return;
  elements.logoGrid = grid;""",
    'renderLogos resolve')

rep("  elements.logoGrid.innerHTML = lib", "  grid.innerHTML = lib", 'renderLogos innerHTML')
rep("  elements.logoGrid.onclick = (event) => {", "  grid.onclick = (event) => {", 'renderLogos click')

rep("""function renderSeals() {
  if (!elements.sealGrid) return;""",
    """function renderSeals() {
  const grid = document.getElementById('sealGrid');
  if (!grid) return;
  elements.sealGrid = grid;""",
    'renderSeals resolve')
rep("  elements.sealGrid.innerHTML = list", "  grid.innerHTML = list", 'renderSeals innerHTML')
rep("  elements.sealGrid.onclick = async (event) => {", "  grid.onclick = async (event) => {", 'renderSeals click')

io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('ok')
