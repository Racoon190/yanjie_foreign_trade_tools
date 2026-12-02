import io

p = 'src/app.js'
s = io.open(p, encoding='utf-8').read()


def rep(old, new):
    global s
    if old not in s:
        raise SystemExit('missing: ' + old[:60])
    s = s.replace(old, new, 1)


rep(
    """function tplPaper(kind) {
  return document.getElementById(kind === 'pi' ? 'piPaper' : 'quotePaper');
}""",
    """function tplPaper(kind) {
  if (kind === 'doc') return document.getElementById('docPaper');
  return document.getElementById(kind === 'pi' ? 'piPaper' : 'quotePaper');
}""",
)

rep(
    """function rerenderDoc(kind) {
  const App = kind === 'pi' ? window.PIApp : window.QuoteApp;""",
    """function rerenderDoc(kind) {
  if (kind === 'doc') {
    window.DocApp?.render?.();
    tplLib()?.apply('doc');
    return;
  }
  const App = kind === 'pi' ? window.PIApp : window.QuoteApp;""",
)

rep(
    """  const src = tplPaper(kind);
  if (src) {""",
    """  let src = tplPaper(kind);
  if (!src && kind === 'doc' && window.DocApp) {
    // 单据页签还没渲染过时，直接用生成器给一张缩略图
    const holder = document.createElement('div');
    holder.innerHTML = window.DocApp.build ? window.DocApp.build() : '';
    src = holder.firstElementChild;
  }
  if (src) {""",
)

rep(
    """    elements.tplModalTitle.textContent = kind === 'pi' ? '更换 PI 模板' : '更换报价单模板';""",
    """    elements.tplModalTitle.textContent =
      kind === 'pi' ? '更换 PI 模板' : kind === 'doc' ? '更换出口单据模板' : '更换报价单模板';""",
)

io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('ok')
