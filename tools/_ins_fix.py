# -*- coding: utf-8 -*-
import io, sys

p = 'src/pi.js'
s = io.open(p, encoding='utf-8').read()

def sub(old, new, label):
    global s
    if old not in s:
        print('MISS:', label)
        sys.exit(1)
    s = s.replace(old, new, 1)
    print('ok  :', label)

# 输入框保持可编辑：直接手打就自动切到「手填」
sub("      els.insurance.readOnly = auto;\n", "", 'drop readonly')

sub(
"    const numberBindings = [",
"""    // 直接改保险费数字就当作手填，避免和自动公式互相覆盖
    els.insurance?.addEventListener('input', () => {
      if (piState.insuranceMode !== 'manual') piState.insuranceMode = 'manual';
    });

    const numberBindings = [""",
    'auto to manual on typing')

io.open(p, 'w', encoding='utf-8').write(s)
print('insurance typing patched')
