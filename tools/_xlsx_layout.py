# -*- coding: utf-8 -*-
"""把 xlsx 的版式骨架抽出来：合并单元格、列宽、行高、单元格文本。"""
import sys, zipfile, re
import xml.etree.ElementTree as ET

NS = {'m': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
path = sys.argv[1]

z = zipfile.ZipFile(path)
shared = []
if 'xl/sharedStrings.xml' in z.namelist():
    root = ET.fromstring(z.read('xl/sharedStrings.xml'))
    for si in root.findall('m:si', NS):
        shared.append(''.join(t.text or '' for t in si.iter('{http://schemas.openxmlformats.org/spreadsheetml/2006/main}t')))

sheet = [n for n in z.namelist() if re.match(r'xl/worksheets/sheet\d+\.xml$', n)][0]
root = ET.fromstring(z.read(sheet))

cols = []
for col in root.iter('{http://schemas.openxmlformats.org/spreadsheetml/2006/main}col'):
    cols.append((col.get('min'), col.get('max'), col.get('width')))

merges = []
for mc in root.iter('{http://schemas.openxmlformats.org/spreadsheetml/2006/main}mergeCell'):
    merges.append(mc.get('ref'))

print('SHEET', sheet)
print('COLS', cols[:40])
print('MERGES', len(merges), merges[:60])

rows_out = []
for row in root.iter('{http://schemas.openxmlformats.org/spreadsheetml/2006/main}row'):
    r = row.get('r')
    h = row.get('ht')
    cells = []
    for c in row.findall('m:c', NS):
        ref = c.get('r')
        t = c.get('t')
        v = c.find('m:v', NS)
        isv = c.find('m:is', NS)
        text = ''
        if t == 's' and v is not None:
            text = shared[int(v.text)]
        elif isv is not None:
            text = ''.join(x.text or '' for x in isv.iter('{http://schemas.openxmlformats.org/spreadsheetml/2006/main}t'))
        elif v is not None:
            text = v.text or ''
        if text.strip():
            cells.append(f'{ref}={text.strip()[:40]}')
    if cells or h:
        rows_out.append((r, h, cells))

for r, h, cells in rows_out[:70]:
    print(f'R{r} h={h} :: ' + ' | '.join(cells))
print('TOTAL ROWS', len(rows_out))
