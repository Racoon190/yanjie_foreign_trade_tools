/* 银行信息粘贴解析：客户或银行常把整段账户资料发过来（Beneficiary Number / Bank Name / SWIFT…），
 * 直接粘进去就能拆成收款行字段，不用逐行手抄。中英标签、全角冒号、多行地址都能认。 */
(function () {
  'use strict';

  const KEYS = [
    { field: 'accountNo', labels: ['beneficiarynumber', 'accountnumber', 'accountno', 'account', 'iban', '银行账号', '账号', '帐号', '收款账号'] },
    { field: 'beneficiary', labels: ['beneficiaryname', 'accountname', 'beneficiary', 'accountholder', '户名', '收款人', '受益人', '账户名称'] },
    { field: 'bankName', labels: ['bankname', 'bank', '开户行', '银行名称', '收款银行'] },
    { field: 'swift', labels: ['swiftbiccode', 'swiftcode', 'swift', 'bic', 'swift/bic', '银行代码'] },
    { field: 'bankAddress', labels: ['bankaddress', 'address', '银行地址', '地址'] },
    { field: 'country', labels: ['countryregion', 'country', '国家', '国家地区'] },
    { field: 'accountType', labels: ['typeofaccount', 'accounttype', '账户类型'] },
    { field: 'bankCode', labels: ['bankcode', '银行代码'] },
    { field: 'branchCode', labels: ['branchcode', '分行代码', '支行代码'] },
    { field: 'memo', labels: ['note', 'notes', 'memo', 'message', '附言', '备注'] },
  ];

  function normalizeKey(raw) {
    return String(raw || '')
      .toLowerCase()
      .replace(/[\s._\-:：]/g, '')
      .trim();
  }

  function matchField(label) {
    const key = normalizeKey(label);
    if (!key) return null;
    for (const entry of KEYS) {
      if (entry.labels.some((alias) => normalizeKey(alias) === key)) return entry.field;
    }
    // 允许 "Beneficiary Number" 这类前缀命中
    for (const entry of KEYS) {
      if (entry.labels.some((alias) => key.indexOf(normalizeKey(alias)) === 0)) return entry.field;
    }
    return null;
  }

  function cleanSwift(raw) {
    const text = String(raw || '').trim();
    const token = text.split(/[\s(（,，;；]/)[0] || '';
    return token.toUpperCase().replace(/[^A-Z0-9]/g, '');
  }

  /* 返回第一个账户块；同时给出没认出来的行，方便用户核对 */
  function parseBankText(text) {
    const blocks = String(text || '').split(/\n\s*\n/);
    const result = { beneficiary: '', bankName: '', accountNo: '', swift: '', bankAddress: '', country: '', accountType: '', bankCode: '', branchCode: '', memo: '', unknown: [] };

    for (const block of blocks) {
      const lines = block.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
      if (!lines.length) continue;
      let current = null;
      const local = {};
      for (const line of lines) {
        const m = line.match(/^([^:：]{1,40})[:：]\s*(.*)$/);
        if (m && matchField(m[1])) {
          current = matchField(m[1]);
          local[current] = m[2].trim();
          continue;
        }
        if (m && !matchField(m[1]) && current) {
          // 冒号但键不认识：当作上一字段的续行
          local[current] = (local[current] ? local[current] + ' ' : '') + line;
          continue;
        }
        if (current) {
          local[current] = (local[current] ? local[current] + ' ' : '') + line;
        } else {
          result.unknown.push(line);
        }
      }
      if (Object.keys(local).length >= 2) {
        return Object.assign(result, local, { swift: cleanSwift(local.swift || '') });
      }
    }
    return result;
  }

  window.parseBankText = parseBankText;
  window.YanJieBankParser = { parse: parseBankText };
})();
