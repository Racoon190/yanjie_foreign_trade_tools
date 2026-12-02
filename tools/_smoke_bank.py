import io

p = 'C:/Users/Administrator/AccioWork/2026-12-02-11-17-52-734-121b6da7/repo/electron/main.js'
s = io.open(p, encoding='utf-8').read()

anchor = "  // 导出目录必须默认就绪"
if anchor not in s:
    raise SystemExit('anchor missing')

block = r'''  // 银行信息粘贴解析：万驰农商行 + 摩根大通香港两段真实资料都要能拆对
  await runCheck(
    'bank-paste-parse',
    `(async function () {
      const wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
      window.__YJ_TEST__.openSettings();
      await wait(500);
      const read = function () {
        return {
          beneficiary: document.getElementById('settingsBankBeneficiary').value,
          bankName: document.getElementById('settingsBankName').value,
          accountNo: document.getElementById('settingsBankAccount').value,
          swift: document.getElementById('settingsBankSwift').value,
          bankAddress: document.getElementById('settingsBankAddress').value,
        };
      };
      const before = read();
      const rc = [
        'Beneficiary Number:6812000011808',
        'Beneficiary Name:Shandong Wanchi Group Co., Ltd.',
        'Bank Name:Shanghai Rural Commercial Bank Co., Ltd.',
        'SWIFT/BIC Code:SHRCCNSHXXX',
        'Bank Address:No. 70, ZHONGSHAN Road(East-2), Huangpu District, Shanghai, China',
        'Country/Region:China',
      ].join('\\n');
      const jp = [
        'SWIFT/BIC Code: CHASHKHH (CHASHKHHXXX * If 11 characters are required)',
        'Account Number: 63007971917',
        'Account Name:Shandong Wanchi Group Co., Ltd.',
        'Bank Name: JPMorgan Chase Bank N.A., Hong Kong Branch',
        'Bank Address: 18/F, 20/F, 22-29/F, CHATER HOUSE, 8 CONNAUGHT ROAD CENTRAL, HONG KONG',
        'Country/Region: Hong Kong',
        'Type of Account: Business Account',
        'Bank Code: 007',
        'Branch Code: 863* If paying from Hong Kong banks',
      ].join('\\n');

      const paste = document.getElementById('bankPaste');
      const btn = document.getElementById('bankParse');
      paste.value = rc;
      btn.click();
      await wait(200);
      const a = read();
      paste.value = jp;
      btn.click();
      await wait(200);
      const b = read();

      const okA = a.accountNo === '6812000011808'
        && a.beneficiary.indexOf('Shandong Wanchi Group') === 0
        && a.bankName.indexOf('Shanghai Rural Commercial') === 0
        && a.swift === 'SHRCCNSHXXX'
        && a.bankAddress.indexOf('ZHONGSHAN') >= 0;
      const okB = b.accountNo === '63007971917'
        && b.beneficiary.indexOf('Shandong Wanchi Group') === 0
        && b.bankName.indexOf('JPMorgan') === 0
        && b.swift === 'CHASHKHH'
        && b.bankAddress.indexOf('CHATER HOUSE') >= 0;

      // 还原测试前填的内容
      const set = function (id, value) { const el = document.getElementById(id); if (el) el.value = value || ''; };
      set('settingsBankBeneficiary', before.beneficiary);
      set('settingsBankName', before.bankName);
      set('settingsBankAccount', before.accountNo);
      set('settingsBankSwift', before.swift);
      set('settingsBankAddress', before.bankAddress);

      return { ok: okA && okB, rc: a, jp: b };
    })()`
  );

'''

s = s.replace(anchor, block + anchor, 1)
io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('ok')
