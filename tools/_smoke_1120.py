# -*- coding: utf-8 -*-
"""给 v1.12.0 的新功能补冒烟断言。"""
import io, sys

p = 'electron/main.js'
s = io.open(p, encoding='utf-8').read()
anchor = "  // Accio 通道桥接必须起来；HTTP 从主进程直接打，避免渲染进程 CSP 干扰"
if anchor not in s:
    print('MISS anchor')
    sys.exit(1)

block = r'''  // ---- v1.12.0：Accio 默认引擎、带入单据、保险费自动算、字段校验、检查单据 ----

  await runCheck(
    'chat-accio-default',
    `(function () {
      const tabs = Array.from(document.querySelectorAll('[data-chat-mode]')).map(function (b) { return b.dataset.chatMode; });
      const prompts = document.getElementById('chatPrompts');
      window.ChatApp.setMode('accio');
      const active = document.querySelector('[data-chat-mode].is-active');
      const menu = document.getElementById('chatDocMenu');
      return {
        ok: tabs[0] === 'accio' && tabs.length === 3 && !prompts && Boolean(active && active.dataset.chatMode === 'accio') && Boolean(menu),
        tabs: tabs,
        active: active ? active.dataset.chatMode : '',
        hasPrompts: Boolean(prompts),
      };
    })()`
  );

  // Accio 在言界里到底能不能用：状态、工具数、有没有推理路由，全部拿真实探测结果
  await runCheck(
    'chat-accio-engine',
    `(async function () {
      const info = await window.desktop.aiEngine();
      await window.ChatApp.__test.refreshEngine();
      await new Promise(function (r) { setTimeout(r, 300); });
      const badge = document.getElementById('chatKeyState').textContent.trim();
      const accio = (info && info.accio) || {};
      return {
        ok: Boolean(info && typeof accio.inference === 'boolean' && info.deepseek),
        accio: accio,
        deepseek: info ? info.deepseek : null,
        badge: badge,
      };
    })()`
  );

  await runCheck(
    'chat-doc-context',
    `(async function () {
      const wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
      window.PIApp.setData({
        buyer: 'Al Noor Trading LLC',
        buyerAddress: 'Plot 12, Jebel Ali Free Zone, Dubai, UAE',
        piNo: 'PI-20261202-229',
        date: '2026-12-02',
        tradeTerm: 'CIF',
        currency: 'USD',
        portLoading: 'Qingdao, China',
        portDestination: 'Lagos, Nigeria',
        payment: '30% T/T deposit, balance before shipment',
        delivery: 'Within 30 days after deposit',
        packages: 2,
        grossWeight: 24000,
        volume: 96,
        freight: 2600,
        insuranceMode: 'auto',
        items: [{ description: 'HOWO 6x4 Dump Truck', spec: '371hp / 20CBM', hsCode: '8704.23', qty: 2, unit: 'UNIT', unitPrice: 52000 }],
      });
      await wait(350);
      const ci = window.ChatApp.__test.docContextText('ci');
      const pi = window.ChatApp.__test.docContextText('pi');
      const quote = window.ChatApp.__test.docContextText('quote');
      window.ChatApp.__test.setDocContext('ci');
      const label = document.getElementById('chatDocLabel').textContent;
      const opts = document.querySelectorAll('#chatDocMenu [data-doc]');
      return {
        ok: /商业发票/.test(ci) && /Al Noor Trading/.test(ci) && /106714\.4|106,714\.40/.test(ci)
          && /PI 形式发票/.test(pi) && label.indexOf('商业发票') >= 0 && opts.length === 7,
        label: label,
        options: opts.length,
        hasQuote: Boolean(quote),
        ciHead: ci.slice(0, 160),
      };
    })()`
  );

  await runCheck(
    'pi-insurance-auto',
    `(async function () {
      const wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
      window.__YJ_TEST__.activate('quote');
      window.PIApp.setTab('pi');
      window.PIApp.setData({
        tradeTerm: 'CIF',
        currency: 'USD',
        freight: 2600,
        insuranceMode: 'auto',
        items: [{ description: 'HOWO 6x4 Dump Truck', qty: 2, unit: 'UNIT', unitPrice: 52000 }],
      });
      await wait(350);
      const autoModel = window.PIApp.getComputed();
      const shown = document.getElementById('piInsurance').value;
      const hint = (document.getElementById('piInsuranceHint') || {}).textContent || '';
      const autoActive = document.querySelector('[data-ins-mode="auto"]').classList.contains('is-active');

      document.querySelector('[data-ins-mode="manual"]').click();
      await wait(200);
      const box = document.getElementById('piInsurance');
      box.value = '120';
      box.dispatchEvent(new Event('input', { bubbles: true }));
      await wait(300);
      const manualModel = window.PIApp.getComputed();
      const manualActive = document.querySelector('[data-ins-mode="manual"]').classList.contains('is-active');

      return {
        ok: autoModel.insurance === 114.4 && autoModel.total === 106714.4 && shown === '114.4'
          && autoActive && /0\.1%/.test(hint)
          && manualModel.insurance === 120 && manualModel.total === 106720 && manualActive,
        autoInsurance: autoModel.insurance,
        autoTotal: autoModel.total,
        shown: shown,
        hint: hint,
        manualInsurance: manualModel.insurance,
        manualTotal: manualModel.total,
      };
    })()`
  );

  await runCheck(
    'field-format-validation',
    `(function () {
      function fire(node, type) { node.dispatchEvent(new Event(type, { bubbles: true })); }
      const email = document.getElementById('piBuyerEmail');
      const field = email.closest('.quote-field');
      email.value = 'al noor@@example';
      fire(email, 'input');
      fire(email, 'blur');
      const badEmail = {
        invalid: field.classList.contains('is-invalid'),
        warn: (field.querySelector('.field-warn') || {}).textContent || '',
      };
      email.value = 'ahmed@alnoor.example';
      fire(email, 'input');
      fire(email, 'blur');
      const goodEmail = { invalid: field.classList.contains('is-invalid') };

      const phone = document.getElementById('piBuyerPhone');
      const phoneField = phone.closest('.quote-field');
      phone.value = '12';
      fire(phone, 'blur');
      const badPhone = phoneField.classList.contains('is-invalid');
      phone.value = '+971 50 123 4567';
      fire(phone, 'blur');
      const goodPhone = phoneField.classList.contains('is-invalid');

      return {
        ok: badEmail.invalid && /邮箱/.test(badEmail.warn) && !goodEmail.invalid && badPhone && !goodPhone,
        badEmail: badEmail,
        goodEmailInvalid: goodEmail.invalid,
        badPhone: badPhone,
        goodPhoneInvalid: goodPhone,
      };
    })()`
  );

  await runCheck(
    'doc-check-rules',
    `(async function () {
      const wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
      window.PIApp.setData({
        buyer: 'Al Noor Trading LLC',
        buyerAddress: 'Plot 12, Jebel Ali Free Zone, Dubai, UAE',
        buyerContact: 'Ahmed Al Noor',
        buyerPhone: '+971 50 123 4567',
        buyerEmail: 'ahmed@alnoor.example',
        piNo: 'PI-20261202-229',
        date: '2026-12-02',
        validityDays: 15,
        tradeTerm: 'CIF',
        currency: 'USD',
        portLoading: 'Qingdao, China',
        portDestination: 'Lagos, Nigeria',
        payment: '30% T/T deposit, balance before shipment',
        delivery: 'Within 30 days after deposit',
        packages: 2,
        grossWeight: 24000,
        volume: 96,
        freight: 2600,
        insuranceMode: 'auto',
        items: [{ description: 'HOWO 6x4 Dump Truck', spec: '371hp / 20CBM', hsCode: '8704.23', qty: 2, unit: 'UNIT', unitPrice: 52000 }],
      });
      window.PIApp.setTab('doc');
      await wait(600);
      window.DocApp.setDoc('ci');
      window.DocApp.regenerate('ci');
      await wait(300);
      const result = await window.DocCheck.run('doc');
      const titles = result.issues.map(function (row) { return row.title; });
      const panel = document.getElementById('docCheckResult');
      return {
        ok: Array.isArray(result.issues) && result.issues.length > 0
          && titles.some(function (t) { return /收货人|通知人|船名|开船日|件数/.test(t); })
          && !panel.hidden && Boolean(panel.querySelector('.doc-check-badge')),
        count: result.issues.length,
        titles: titles.slice(0, 8),
        aiOk: result.ai ? result.ai.ok : null,
        engine: result.ai ? result.ai.engine : '',
        reason: result.ai ? String(result.ai.reason || '').slice(0, 120) : '',
      };
    })()`
  );

  await runCheck(
    'doc-check-ai-fallback',
    `(async function () {
      const result = await window.DocCheck.run('pi');
      const panel = document.getElementById('piCheckResult');
      const badge = (panel.querySelector('.doc-check-badge') || {}).textContent || '';
      return {
        ok: Boolean(result.ai && typeof result.ai.ok === 'boolean') && !panel.hidden && Boolean(badge),
        aiOk: result.ai ? result.ai.ok : null,
        engine: result.ai ? result.ai.engine : '',
        reason: result.ai ? String(result.ai.reason || '').slice(0, 160) : '',
        badge: badge,
        issues: result.issues.length,
      };
    })()`
  );

'''

s = s.replace(anchor, block + anchor, 1)
io.open(p, 'w', encoding='utf-8').write(s)
print('smoke assertions inserted')
