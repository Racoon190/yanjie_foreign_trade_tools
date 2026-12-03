import io
import json

p = 'package.json'
s = io.open(p, encoding='utf-8').read()
old = '"files": [\n    "electron/**/*",\n    "src/**/*",\n    "assets/**/*",\n    "package.json"\n  ]'
new = '"files": [\n    "electron/**/*",\n    "src/**/*",\n    "assets/**/*",\n    "tools/sample-quotation.png",\n    "package.json"\n  ]'
assert old in s, s[:200]
s = s.replace(old, new, 1)
io.open(p, 'w', encoding='utf-8', newline='\n').write(s)
json.loads(io.open(p, encoding='utf-8').read())
print('package.json files patched')
