import io

root = 'C:/Users/Administrator/AccioWork/2026-12-02-11-17-52-734-121b6da7/repo/'


def patch(path, pairs):
    p = root + path
    s = io.open(p, encoding='utf-8').read()
    for old, new, label in pairs:
        if old not in s:
            raise SystemExit('missing in %s: %s' % (path, label))
        s = s.replace(old, new, 1)
    io.open(p, 'w', encoding='utf-8', newline='').write(s)
    print('patched', path)


# 1) 设置页：加「在单据上显示收款账户」开关
patch('src/index.html', [
    ("""                <input id="settingsBankAddress" type="text" autocomplete="off" placeholder="Bank address" />""",
     """                <input id="settingsBankAddress" type="text" autocomplete="off" placeholder="Bank address" />
              </label>
              <label class="quote-check quote-span-2">
                <input id="settingsBankShow" type="checkbox" checked />
                <span>在单据上显示收款账户（关掉后 PI / 商业发票不再打印银行信息，发给不想先看账户的客户时用）</span>""",
     'bank show checkbox'),
])

# 2) app.js：回填 + 保存
patch('src/app.js', [
    ("  settingsBankAddress: document.getElementById('settingsBankAddress'),",
     "  settingsBankAddress: document.getElementById('settingsBankAddress'),\n  settingsBankShow: document.getElementById('settingsBankShow'),",
     'element'),
    ("""      swift: elements.settingsBankSwift.value.trim(),
      bankAddress: elements.settingsBankAddress.value.trim(),
    },""",
     """      swift: elements.settingsBankSwift.value.trim(),
      bankAddress: elements.settingsBankAddress.value.trim(),
      show: elements.settingsBankShow ? Boolean(elements.settingsBankShow.checked) : true,
    },""",
     'save show'),
])

# 3) pi.js：按开关决定是否出银行块
patch('src/pi.js', [
    ("""      <section class="paper-bank">
        <b>${escapeHtml(L.bank)}</b>
        ${bankRows || `<p>${escapeHtml(L.toBeAdvised)}</p>`}
      </section>""",
     """      ${bank.show === false ? '' : `<section class="paper-bank">
        <b>${escapeHtml(L.bank)}</b>
        ${bankRows || `<p>${escapeHtml(L.toBeAdvised)}</p>`}
      </section>`}""",
     'pi bank block'),
])

# 4) 出口单据：商业发票的 Bank 行、汇票收款人跟随开关
patch('src/docs.js', [
    ("""        ['Bank', [d.bank.beneficiary, d.bank.bankName, d.bank.accountNo, d.bank.swift].filter(Boolean).join(' · ')],""",
     """        d.bank.show === false ? null : ['Bank', [d.bank.beneficiary, d.bank.bankName, d.bank.accountNo, d.bank.swift].filter(Boolean).join(' · ')],""",
     'ci bank row'),
    ("""    const payee = d.draftPayee || d.bank.beneficiary || d.seller.companyEn || d.seller.company || '—';""",
     """    const payee = d.draftPayee || (d.bank.show === false ? '' : d.bank.beneficiary) || d.seller.companyEn || d.seller.company || '—';""",
     'draft payee'),
])
