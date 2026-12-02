# -*- coding: utf-8 -*-
import io, sys

p = 'src/app.js'
s = io.open(p, encoding='utf-8').read()

def sub(old, new, label):
    global s
    if old not in s:
        print('MISS:', label)
        sys.exit(1)
    s = s.replace(old, new, 1)
    print('ok  :', label)

sub(
"  settingsSellerEmail: document.getElementById('settingsSellerEmail'),",
"  settingsSellerEmail: document.getElementById('settingsSellerEmail'),\n  settingsSellerWebsite: document.getElementById('settingsSellerWebsite'),",
    'element cache')

sub(
"  elements.settingsSellerEmail.value = seller.email || '';",
"  elements.settingsSellerEmail.value = seller.email || '';\n  if (elements.settingsSellerWebsite) elements.settingsSellerWebsite.value = seller.website || '';",
    'fill website')

sub(
"    email: elements.settingsSellerEmail.value.trim(),",
"    email: elements.settingsSellerEmail.value.trim(),\n    website: elements.settingsSellerWebsite ? elements.settingsSellerWebsite.value.trim() : '',",
    'save website')

# 设置打开时重新绑定（设置页是后渲染的）
sub(
"function fillSellerForm() {",
"function fillSellerForm() {\n  window.YanJieValidate?.bindAll?.(document);",
    'bind on settings open')

io.open(p, 'w', encoding='utf-8').write(s)
print('app.js patched')
