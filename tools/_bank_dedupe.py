import io
import re

p = 'C:/Users/Administrator/AccioWork/2026-12-02-11-17-52-734-121b6da7/repo/src/index.html'
s = io.open(p, encoding='utf-8').read()

# 1) 把所有「粘贴银行信息自动解析」块（含按钮行）全部删掉
pattern = re.compile(
    r'[ \t]*<label class="quote-field quote-span-2">\s*'
    r'<span>粘贴银行信息自动解析[\s\S]*?<span class="settings-status" id="bankParseStatus"></span>\s*</div>\s*',
    re.M,
)
removed = len(pattern.findall(s))
s = pattern.sub('', s)
print('removed blocks:', removed)

# 2) 在设置的银行区里插回唯一的一块（收款人字段之前）
anchor = '<label class="quote-field quote-span-2">\n                <span>收款人 Beneficiary'
idx = s.find(anchor)
if idx < 0:
    # 退化：按 settingsBankBeneficiary 找所在 label
    bi = s.find('id="settingsBankBeneficiary"')
    if bi < 0:
        raise SystemExit('settings bank field missing')
    start = s.rfind('<label class="quote-field quote-span-2">', 0, bi)
    idx = start if start >= 0 else -1
if idx < 0:
    raise SystemExit('bank section anchor missing')

block = '''<label class="quote-field quote-span-2">
                <span>粘贴银行信息自动解析 <small>把整段账户资料贴进来，识别后点右侧保存</small></span>
                <textarea id="bankPaste" rows="4" placeholder="Beneficiary Number: ...&#10;Beneficiary Name: ...&#10;Bank Name: ...&#10;SWIFT/BIC Code: ...&#10;Bank Address: ..."></textarea>
              </label>
              <div class="settings-actions" style="margin-bottom:12px">
                <button class="ghost-btn" id="bankParse" type="button">解析并保存</button>
                <span class="settings-status" id="bankParseStatus"></span>
              </div>
              '''
s = s[:idx] + block + s[idx:]
io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('remaining bankPaste:', s.count('id="bankPaste"'), 'bankParse:', s.count('id="bankParse"'))

# 3) app.js：解析后直接保存
p = 'C:/Users/Administrator/AccioWork/2026-12-02-11-17-52-734-121b6da7/repo/src/app.js'
s = io.open(p, encoding='utf-8').read()

old_tail = """  setSettingsStatus(
    elements.bankParseStatus,
    `已识别并填入：${filled.join('、') || '无'}${missing.length ? '；未识别：' + missing.join('、') : ''}${extra ? '；' + extra : ''}。核对无误后点下面的「保存并应用到报价单」。`,
    missing.length ? 'error' : 'ok'
  );
}"""
new_tail = """  // 设置页里解析完直接落盘，不用再点一次保存
  saveSellerSettings();
  setSettingsStatus(
    elements.bankParseStatus,
    `已识别并保存：${filled.join('、') || '无'}${missing.length ? '；未识别：' + missing.join('、') : ''}${extra ? '；' + extra : ''}。`,
    missing.length ? 'error' : 'ok'
  );
}"""
if old_tail not in s:
    raise SystemExit('parse handler tail missing')
s = s.replace(old_tail, new_tail, 1)
io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('app patched')
