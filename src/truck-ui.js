/* 卡车 / 工程机械部分层报价面板（#108）。
 *
 * 分工与运费/保险费/费用单列一致：**界面只递交输入，绝不自己算钱**。
 * 六层金额全部来自 `window.QuoteApp.getTruckPrice()`（引擎 src/truck-price.js），
 * 这里只负责把它们摆出来；两边公式一旦各写一份，必然分叉（历史上已踩过）。
 *
 * 三条硬约束：
 *   1. **只在卡车版出现**。trade 版连按钮都不渲染（`applicable=false` → hidden），
 *      按派单要求「trade 版界面一个像素都不许变」。
 *   2. **FOB 价模式下四项费用整块隐藏**（陆运/报关/许可证/港杂）——它们已含在 FOB 价里，
 *      显示出来会让填单人以为还要再加一遍。
 *   3. 含证书时许可证费置灰且不计入：置灰由本文件做，不计入由引擎做（含证书 → 不加许可证）。
 */
(function () {
  'use strict';

  const q = (id) => document.getElementById(id);
  const api = () => window.QuoteApp;

  let els = null;

  /* 界面文案走 #109 的词条（键名与口径一致，未来切界面语言可复用）；
   * 词条取不到时用中文兜底，并记一次缺键，不静默。 */
  const gap = new Set();
  function T(key, fallback) {
    try {
      const dict = window.YanJieI18n && window.YanJieI18n.labels
        ? window.YanJieI18n.labels('quote', 'zh') || {}
        : {};
      const v = dict[key];
      if (typeof v === 'string' && v.trim()) return v.trim();
    } catch (e) {
      /* 取不到就走兜底 */
    }
    if (fallback) gap.add(key);
    return fallback || key;
  }

  const money = (value) => {
    const n = Number(value);
    const safe = Number.isFinite(n) ? n : 0;
    return safe.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  };

  function currencyText(value) {
    const code = (api() && api().getData ? String(api().getData().currency || '') : '').trim();
    return code ? `${code} ${money(value)}` : money(value);
  }

  function num(id) {
    const el = q(id);
    if (!el) return 0;
    const n = Number(el.value);
    return Number.isFinite(n) ? Math.max(0, n) : 0;
  }

  function setNum(id, value) {
    const el = q(id);
    if (!el) return;
    const next = value == null ? '' : String(value);
    if (el.value !== next) el.value = next;
  }

  function checked(id) {
    const el = q(id);
    return Boolean(el && el.checked);
  }

  /* ---------- 静态文案 ---------- */
  function paintLabels() {
    const set = (id, text) => {
      const el = q(id);
      if (el) el.textContent = text;
    };
    set('quoteTruckToggleLabel', T('truckPanelOpen', '分层报价'));
    set('truckTitle', T('truckPanelTitle', '分层报价（卡车 / 工程机械部）'));
    set('truckDisclaimer', T('truckDisclaimer', '本计算口径仅适用于卡车 / 工程机械部'));
    set('truckSrcLabel', T('truckSrcLabel', '采购价来源'));
    set('truckSrcFactory', T('truckSrcWorks', '工厂价 / 出厂价'));
    set('truckSrcFob', T('truckSrcFob', 'FOB 价'));
    set('truckSrcNote', T('truckSrcNote', '选 FOB 价时，陆运 / 报关 / 许可证 / 港杂已含在价里，不重复计'));
    set('truckPriceLabel', T('truckFactoryPrice', '工厂价 / 出厂价 RMB'));
    set('truckTaxLabel', T('truckTaxIncluded', '含税'));
    set('truckCertLabel', T('truckCertIncluded', '含证书'));
    set('truckInlandLabel', T('truckInland', '国内陆地运输 RMB'));
    set('truckCustomsLabel', T('truckCustoms', '出口报关费 RMB'));
    set('truckLicenceLabel', T('truckLicence', '许可证费 RMB'));
    set('truckLocalLabel', T('truckLocalCharges', '港杂 RMB'));
    set('truckLcThcLabel', T('truckLcThc', '码头作业费 / RT'));
    set('truckLcHandlingLabel', T('truckLcHandling', '递载费 / BL'));
    set('truckLcCustomsLabel', T('truckLcCustoms', '报关费 / 票'));
    set('truckInsLabel', T('truckInsurance', '保险费'));
    set('truckDdpLabel', T('truckDdpLabel', 'DDP 目的端费用（按报价币种填）'));
    set('truckDestPortLabel', T('truckDestPort', '目的港杂费'));
    set('truckDestClearLabel', T('truckDestClear', '进口清关费'));
    set('truckDestTaxLabel', T('truckDestTax', '目的国关税及税费'));
    set('truckDestTruckLabel', T('truckDestTruck', '目的国内陆运费'));
    set('truckInsBasis', T('truckInsRate11', '货值 × 1.1 / 1000'));
    set('truckIns10', T('truckInsRate10', '货值 × 千分之十'));
    set('truckGlueDetailBtn', '');
  }

  function paintGlueBtn(expanded) {
    const btn = q('truckGlueDetailBtn');
    if (!btn) return;
    btn.textContent = expanded ? '收起港杂明细' : '展开港杂明细（30/RT + 550/BL + 100/票）';
    btn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
  }

  /* ---------- 从引擎拉数据并刷新界面 ---------- */
  function sync() {
    if (!els || !els.panel) return;
    const app = api();
    if (!app || typeof app.getTruckPrice !== 'function') return;

    const pricing = app.getTruckPricing ? app.getTruckPricing() : {};
    const result = app.getTruckPrice();

    /* 只在卡车版可用：非卡车版把按钮与面板都藏掉，trade 版界面保持原样 */
    const applicable = Boolean(result && result.applicable);
    els.toggle.hidden = !applicable;
    if (!applicable) {
      els.panel.hidden = true;
      return;
    }

    const cfg = (result && result.config) || pricing || {};
    const fobOnly = cfg.priceSource === 'fob';

    // 回填输入（只在用户没在编辑时写，避免打断输入）
    const active = document.activeElement;
    const isEditing = (id) => active && active.id === id;
    const fill = (id, value) => {
      if (!isEditing(id)) setNum(id, value);
    };
    fill('truckPrice', cfg.priceCny);
    fill('truckInland', cfg.inlandFreightCny);
    fill('truckCustoms', cfg.exportCustomsCny);
    fill('truckLicence', cfg.licenseCny);
    fill('truckPortGlue', cfg.portGlueManualCny);
    fill('truckRateRt', cfg.portGlueRateRt);
    fill('truckRateBl', cfg.portGlueRateBl);
    fill('truckRateTicket', cfg.portGlueRateTicket);
    fill('truckGlueRt', cfg.portGlueRt);
    fill('truckGlueBl', cfg.portGlueBl);
    fill('truckGlueTicket', cfg.portGlueTicket);
    fill('truckVolume', cfg.volumeCbm);
    fill('truckWeight', cfg.weightTon);
    fill('truckUnitFreight', cfg.unitFreightUsd);
    fill('truckFreightQty', cfg.freightQty);
    fill('truckDestPort', cfg.destPortCharges);
    fill('truckDestClear', cfg.importClearance);
    fill('truckDestTax', cfg.destTax);
    fill('truckDestTruck', cfg.destTrucking);

    const tax = q('truckTaxIncluded');
    if (tax && !isEditing('truckTaxIncluded')) tax.checked = Boolean(cfg.priceIncludesTax);
    const cert = q('truckCertIncluded');
    if (cert && !isEditing('truckCertIncluded')) cert.checked = Boolean(cfg.priceIncludesCert);

    /* 采购价标签随来源变：选 FOB 价时还写「工厂价 / 出厂价」会让人以为要填两个价 */
    const priceLabel = q('truckPriceLabel');
    if (priceLabel) {
      priceLabel.textContent = fobOnly
        ? T('truckFobPrice', 'FOB 价 RMB')
        : T('truckFactoryPrice', '工厂价 / 出厂价 RMB');
    }

    // 采购价来源
    [[q('truckSrcFactory'), 'factory'], [q('truckSrcFob'), 'fob']].forEach(([btn, key]) => {
      if (!btn) return;
      const on = cfg.priceSource === key;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });

    // 保险档位
    [[q('truckInsBasis'), 'basis1100'], [q('truckIns10'), 'perMille10']].forEach(([btn, key]) => {
      if (!btn) return;
      const on = cfg.insuranceMode === key;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });

    // FOB 价：四项费用整块隐藏（已含在价里）
    if (els.feeBlock) els.feeBlock.hidden = fobOnly;

    // 含证书 → 许可证置灰；金额是否计入由引擎决定（含证书不加）
    const licenceField = q('truckLicenceField');
    const licenceInput = q('truckLicence');
    const certOn = Boolean(cfg.priceIncludesCert);
    if (licenceField) licenceField.classList.toggle('is-disabled', certOn);
    if (licenceInput) {
      licenceInput.disabled = certOn;
      licenceInput.title = certOn ? '价格含证书：许可证费不再计入' : '';
    }

    // 港杂明细
    const detailOpen = Boolean(cfg.portGlueUseDetail);
    if (els.glueDetail) els.glueDetail.hidden = !detailOpen;
    paintGlueBtn(detailOpen);
    const glueSum = q('truckGlueSum');
    if (glueSum) {
      const total = result && result.portGlue ? result.portGlue.total : 0;
      glueSum.textContent = `明细合计 ${money(total)} RMB（${cfg.portGlueRt || 0} RT × ${cfg.portGlueRateRt || 0} + ${
        cfg.portGlueBl || 0
      } BL × ${cfg.portGlueRateBl || 0} + ${cfg.portGlueTicket || 0} 票 × ${cfg.portGlueRateTicket || 0}）`;
    }

    // 海运费提示
    const seaHint = q('truckSeaHint');
    if (seaHint) {
      const sea = (result && result.sea) || {};
      const basisText = sea.basis === 'volume' ? '按体积' : sea.basis === 'weight' ? '按重量' : '体积/重量取大';
      seaHint.textContent = sea.chargeable > 0
        ? `海运费：${basisText} → 计费 ${money(sea.chargeable)} RT × ${money(sea.unitFreightUsd)} USD × ${sea.qty || 1} = USD ${money(sea.usd)}（已按美元汇率折进下方 CIF 行）`
        : '海运费未填：体积/重量或单位运价为 0，需确认港口后带入或手填';
    }

    // 保险金额
    const insAmount = q('truckInsAmount');
    if (insAmount) {
      const ins = (result && result.insurance) || {};
      insAmount.textContent = ins.amount != null
        ? `= ${currencyText(ins.amount)}（基数 ${money(ins.baseCny)} RMB）`
        : '';
    }

    // 六层结果
    const list = q('truckLayers');
    if (list) {
      const term = (app.getData ? String(app.getData().tradeTerm || '') : '').toUpperCase();
      const layers = (result && result.layers) || [];
      list.innerHTML = layers
        .map((layer) => {
          const on = layer.key === term ? ' is-current' : '';
          const amount = layer.amount == null ? '—' : currencyText(layer.amount);
          const note = layer.note ? `<em class="truck-layer-note">${layer.note}</em>` : '';
          return `<li class="truck-layer${on}"><span class="truck-layer-key">${layer.key}</span><b class="truck-layer-amount">${amount}</b>${note}</li>`;
        })
        .join('');
    }

    // 提示
    const warnings = q('truckWarnings');
    if (warnings) {
      const list2 = (result && result.warnings) || [];
      warnings.textContent = list2.length ? list2.join('；') : '';
      warnings.hidden = !list2.length;
    }

    if (gap.size) {
      const keys = Array.from(gap).sort().join(',');
      if (keys !== sync._gapSig) {
        sync._gapSig = keys;
        console.warn('[truck-ui] 词条缺键（已用中文兜底）:', keys);
      }
    }
  }

  /* ---------- 提交 ---------- */
  function push(patch) {
    const app = api();
    if (!app || typeof app.setTruckPricing !== 'function') return;
    app.setTruckPricing(patch);
    sync();
  }

  const NUMBER_FIELDS = {
    truckPrice: 'priceCny',
    truckInland: 'inlandFreightCny',
    truckCustoms: 'exportCustomsCny',
    truckLicence: 'licenseCny',
    truckPortGlue: 'portGlueManualCny',
    truckRateRt: 'portGlueRateRt',
    truckRateBl: 'portGlueRateBl',
    truckRateTicket: 'portGlueRateTicket',
    truckGlueRt: 'portGlueRt',
    truckGlueBl: 'portGlueBl',
    truckGlueTicket: 'portGlueTicket',
    truckVolume: 'volumeCbm',
    truckWeight: 'weightTon',
    truckUnitFreight: 'unitFreightUsd',
    truckFreightQty: 'freightQty',
    truckDestPort: 'destPortCharges',
    truckDestClear: 'importClearance',
    truckDestTax: 'destTax',
    truckDestTruck: 'destTrucking',
  };

  function bind() {
    Object.keys(NUMBER_FIELDS).forEach((id) => {
      const el = q(id);
      if (!el) return;
      el.addEventListener('input', () => {
        /* 明细里填了数量 → 视为「用明细」，港杂总额以明细为准（口径待审定，按引擎当前行为） */
        const patch = { [NUMBER_FIELDS[id]]: num(id) };
        if (/^truckGlue/.test(id)) patch.portGlueUseDetail = true;
        push(patch);
      });
    });

    ['truckTaxIncluded', 'truckCertIncluded'].forEach((id) => {
      const el = q(id);
      if (!el) return;
      el.addEventListener('change', () => {
        push(id === 'truckTaxIncluded'
          ? { priceIncludesTax: el.checked }
          : { priceIncludesCert: el.checked });
      });
    });

    const srcFactory = q('truckSrcFactory');
    const srcFob = q('truckSrcFob');
    if (srcFactory) srcFactory.addEventListener('click', () => push({ priceSource: 'factory' }));
    if (srcFob) srcFob.addEventListener('click', () => push({ priceSource: 'fob' }));

    const insBasis = q('truckInsBasis');
    const ins10 = q('truckIns10');
    if (insBasis) insBasis.addEventListener('click', () => push({ insuranceMode: 'basis1100' }));
    if (ins10) ins10.addEventListener('click', () => push({ insuranceMode: 'perMille10' }));

    const detailBtn = q('truckGlueDetailBtn');
    if (detailBtn) {
      detailBtn.addEventListener('click', () => {
        const pricing = api().getTruckPricing();
        push({ portGlueUseDetail: !pricing.portGlueUseDetail });
      });
    }

    if (els.toggle) {
      els.toggle.addEventListener('click', () => {
        const open = els.panel.hidden;
        els.panel.hidden = !open;
        els.toggle.setAttribute('aria-pressed', open ? 'true' : 'false');
        els.toggle.classList.toggle('is-on', open);
        if (open) {
          els.panel.scrollIntoView({ block: 'nearest' });
          sync();
        }
      });
    }
    if (els.close) {
      els.close.addEventListener('click', () => {
        els.panel.hidden = true;
        els.toggle.setAttribute('aria-pressed', 'false');
        els.toggle.classList.remove('is-on');
      });
    }
  }

  function init() {
    els = {
      toggle: q('quoteTruckToggle'),
      panel: q('quoteTruckPanel'),
      close: q('quoteTruckClose'),
      feeBlock: q('truckFeeBlock'),
      glueDetail: q('truckGlueDetail'),
    };
    if (!els.toggle || !els.panel) return;
    paintLabels();
    bind();
    // 每次报价重绘都同步一次：汇率、术语、商品变化都会影响六层金额
    window.addEventListener('yanjie:quote-rendered', sync);
    sync();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  window.YanJieTruckUI = { sync };
})();
