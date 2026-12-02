import io

p = 'C:/Users/Administrator/AccioWork/2026-12-02-11-17-52-734-121b6da7/repo/src/app.js'
s = io.open(p, encoding='utf-8').read()

old = """function renderLogos() {
  const grid = document.getElementById('logoGrid');
  if (!grid) return;
  elements.logoGrid = grid;
  const lib = window.YanJieLogos;
  if (!lib) return;
  const activeId = lib.activeId();"""
new = """function renderLogos() {
  try {
  const grid = document.getElementById('logoGrid');
  if (!grid) return;
  elements.logoGrid = grid;
  const lib = window.YanJieLogos;
  if (!lib) return;
  const activeId = lib.activeId();"""
if old not in s:
    raise SystemExit('renderLogos head missing')
s = s.replace(old, new, 1)

old_tail = """    const del = event.target.closest('[data-logo-del]');
    if (del) {
      lib.remove(del.dataset.logoDel);
      renderLogos();
      refreshSealedPapers();
      setSettingsStatus(elements.logoStatus, '已删除该 LOGO。', 'ok');
    }
  };
}"""
new_tail = """    const del = event.target.closest('[data-logo-del]');
    if (del) {
      lib.remove(del.dataset.logoDel);
      renderLogos();
      refreshSealedPapers();
      setSettingsStatus(elements.logoStatus, '已删除该 LOGO。', 'ok');
    }
  };
  } catch (error) {
    console.error('renderLogos failed: ' + (error && error.message) + ' / ' + (error && error.stack || '').slice(0, 300));
  }
}"""
if old_tail not in s:
    raise SystemExit('renderLogos tail missing')
s = s.replace(old_tail, new_tail, 1)

io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('ok')
