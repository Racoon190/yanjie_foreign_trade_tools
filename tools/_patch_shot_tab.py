import io
p = 'electron/main.js'
s = io.open(p, encoding='utf-8').read()
old = """              const lib = window.YanJieTemplates;
              const id = lib.addImageTemplate(${JSON.stringify(payload)});
              lib.setActive('quote', id);
              window.YanJieImageTpl.paint('quote');
              return true;"""
new = """              const lib = window.YanJieTemplates;
              if (window.PIApp && window.PIApp.setTab) window.PIApp.setTab('quote');
              const id = lib.addImageTemplate(${JSON.stringify(payload)});
              lib.setActive('quote', id);
              window.YanJieImageTpl.paint('quote');
              return true;"""
assert old in s
s = s.replace(old, new, 1)
io.open(p, 'w', encoding='utf-8', newline='\n').write(s)
print('ok')
