import io

root = 'C:/Users/Administrator/AccioWork/2026-12-02-11-17-52-734-121b6da7/repo/'

# ---------- index.html ----------
p = root + 'src/index.html'
s = io.open(p, encoding='utf-8').read()

anchor = '              <label class="quote-field quote-span-2">\n                <span>收款人 Beneficiary'
if anchor not in s:
    # 退化为按 settingsBankBeneficiary 定位
    idx = s.find('id="settingsBankBeneficiary"')
    if idx < 0:
        raise SystemExit('bank beneficiary input missing')
    start = s.rfind('<label class="quote-field quote-span-2">', 0, idx)
    if start < 0:
        raise SystemExit('label start missing')
    anchor = s[start:start + len('<label class="quote-field quote-span-2">')]

paste_block = '''              <label class="quote-field quote-span-2">
                <span>粘贴银行信息自动解析 <small>整段账户资料贴进来即可</small></span>
                <textarea id="bankPaste" rows="4" placeholder="Beneficiary Number: ...&#10;Beneficiary Name: ...&#10;Bank Name: ...&#10;SWIFT/BIC Code: ...&#10;Bank Address: ..."></textarea>
              </label>
              <div class="settings-actions" style="margin-bottom:12px">
                <button class="ghost-btn" id="bankParse" type="button">解析并填入</button>
                <span class="settings-status" id="bankParseStatus"></span>
              </div>
'''

s = s.replace(anchor, paste_block + anchor, 1)
s = s.replace('    <script src="./logos.js"></script>',
              '    <script src="./bank-parse.js"></script>\n    <script src="./logos.js"></script>', 1)
io.open(p, 'w', encoding='utf-8', newline='').write(s)

# ---------- app.js ----------
p = root + 'src/app.js'
s = io.open(p, encoding='utf-8').read()


def rep(old, new, label):
    global s
    if old not in s:
        raise SystemExit('missing: ' + label)
    s = s.replace(old, new, 1)


rep("  settingsBankAddress: document.getElementById('settingsBankAddress'),",
    "  settingsBankAddress: document.getElementById('settingsBankAddress'),\n  bankPaste: document.getElementById('bankPaste'),\n  bankParse: document.getElementById('bankParse'),\n  bankParseStatus: document.getElementById('bankParseStatus'),",
    'bank elements')

rep("  elements.settingsSaveSeller?.addEventListener('click', saveSellerSettings);",
    "  elements.settingsSaveSeller?.addEventListener('click', saveSellerSettings);\n  elements.bankParse?.addEventListener('click', parseBankIntoForm);",
    'bank listener')

fn = '''
/* 粘贴整段银行资料 → 拆成收款行字段 */
function parseBankIntoForm() {
  const text = elements.bankPaste?.value || '';
  if (!text.trim()) {
    setSettingsStatus(elements.bankParseStatus, '先把银行给的那段账户信息粘进来。', 'error');
    return;
  }
  const parsed = window.parseBankText ? window.parseBankText(text) : null;
  if (!parsed) {
    setSettingsStatus(elements.bankParseStatus, '解析器没加载成功，请重启言界。', 'error');
    return;
  }
  const filled = [];
  const map = [
    ['beneficiary', elements.settingsBankBeneficiary, '收款人'],
    ['bankName', elements.settingsBankName, '开户行'],
    ['accountNo', elements.settingsBankAccount, '账号'],
    ['swift', elements.settingsBankSwift, 'SWIFT'],
    ['bankAddress', elements.settingsBankAddress, '银行地址'],
  ];
  for (const [key, node, label] of map) {
    if (parsed[key] && node) {
      node.value = parsed[key];
      filled.push(label);
    }
  }
  const missing = map.filter(([key, , label]) => !(parsed[key])).map(([, , label]) => label);
  const extra = [parsed.country && '国家 ' + parsed.country, parsed.bankCode && '银行码 ' + parsed.bankCode, parsed.branchCode && '分行码 ' + parsed.branchCode]
    .filter(Boolean)
    .join('；');
  setSettingsStatus(
    elements.bankParseStatus,
    `已识别并填入：${filled.join('、') || '无'}${missing.length ? '；未识别：' + missing.join('、') : ''}${extra ? '；' + extra : ''}。核对无误后点下面的「保存并应用到报价单」。`,
    missing.length ? 'error' : 'ok'
  );
}
'''

rep('function saveSellerSettings() {', fn + '\nfunction saveSellerSettings() {', 'bank parse fn')

io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('ok')

