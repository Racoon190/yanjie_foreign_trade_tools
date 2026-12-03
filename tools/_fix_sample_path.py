import io
p = 'electron/main.js'
s = io.open(p, encoding='utf-8').read()
old = "path.join(__dirname, '..', 'tools', 'sample-quotation.png')"
new = "path.join(__dirname, '..', 'assets', 'templates', 'sample-quotation.png')"
assert old in s
s = s.replace(old, new, 1)
io.open(p, 'w', encoding='utf-8', newline='\n').write(s)
print('smoke sample path fixed')
