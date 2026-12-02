# -*- coding: utf-8 -*-
import io

p = 'src/pi.js'
s = io.open(p, encoding='utf-8').read()

old = "      insurance: $('piInsurance'),"
new = ("      insurance: $('piInsurance'),\n"
       "      insuranceMode: $('piInsuranceMode'),\n"
       "      insuranceHint: $('piInsuranceHint'),")
assert old in s, 'elements anchor'
s = s.replace(old, new, 1)

old2 = "    if (els.insurance) els.insurance.value = piState.insurance || '';"
new2 = """    if (els.insurance) {
      const preview = computePi();
      els.insurance.value = piState.insuranceMode === 'manual' ? piState.insurance || '' : preview.insurance || '';
    }"""
assert old2 in s, 'fillForm anchor'
s = s.replace(old2, new2, 1)

old3 = """    if (els.insurance) {
      els.insurance.disabled = !inc.insurance;
      els.insurance.closest('.quote-field')?.classList.toggle('is-excluded', !inc.insurance);
      els.insurance.placeholder = inc.insurance ? '0.00' : '该术语不含保险';
    }"""
new3 = """    if (els.insurance) {
      const auto = piState.insuranceMode !== 'manual';
      els.insurance.disabled = !inc.insurance;
      els.insurance.readOnly = auto;
      els.insurance.classList.toggle('is-auto', auto && inc.insurance);
      els.insurance.closest('.quote-field')?.classList.toggle('is-excluded', !inc.insurance);
      els.insurance.placeholder = inc.insurance ? '0.00' : '该术语不含保险';
      if (inc.insurance && auto) els.insurance.value = model.insurance ? model.insurance : '';
      for (const btn of els.insuranceMode ? els.insuranceMode.querySelectorAll('[data-ins-mode]') : []) {
        const on = btn.dataset.insMode === (auto ? 'auto' : 'manual');
        btn.classList.toggle('is-active', on);
        btn.disabled = !inc.insurance;
      }
      if (els.insuranceHint) {
        els.insuranceHint.textContent = !inc.insurance
          ? '该术语由买方投保'
          : auto
            ? '货值 × 110% × 0.1% = ' + formatMoney(model.insurance, piState.currency)
            : '按保单实际金额填写';
        els.insuranceHint.classList.toggle('is-auto', auto && inc.insurance);
      }
    }"""
assert old3 in s, 'renderComputed anchor'
s = s.replace(old3, new3, 1)

old4 = "    els.addItem?.addEventListener('click', () => {"
new4 = """    document.addEventListener('click', (event) => {
      const btn = event.target && event.target.closest ? event.target.closest('[data-ins-mode]') : null;
      if (!btn || btn.disabled) return;
      event.preventDefault();
      event.stopPropagation();
      const mode = btn.dataset.insMode === 'manual' ? 'manual' : 'auto';
      if (mode === 'manual' && !numberOr(piState.insurance, 0)) {
        // 切到手工时用当前自动值做起点，避免输入框突然清空
        piState.insurance = computePi().insurance;
      }
      piState.insuranceMode = mode;
      renderComputed();
      scheduleSave();
    });

    els.addItem?.addEventListener('click', () => {"""
assert old4 in s, 'events anchor'
s = s.replace(old4, new4, 1)

io.open(p, 'w', encoding='utf-8').write(s)
print('pi.js insurance patched')
