/* 定金「可退 / 不可退」开关：只做表单这一层。
 *
 * 状态与纸面分支在 pi.js（#40）：setDepositRefundable / getDepositRefundable。
 * 这里不建 state、不拼纸面文案，只负责：
 *   1. 点开关 → 调接口 → 立刻刷新预览（接口内部已重渲染）；
 *   2. 开关旁的灰字按当前法律性质切换；
 *   3. 顶部「定金」指标跟着换成「订金」，避免与纸面名词分叉。
 *
 * 名词一律用中文短标签（定金 / 订金），不写死英文——英文纸面用哪套词由词表决定，
 * 界面写死就会在换词后和纸面打架。
 */
(function () {
  'use strict';

  const HINT = {
    false: '买方违约无权请求返还；卖方违约双倍返还；履约时抵作货款',
    true: '不适用定金罚则；买方取消或未订正式合同时全额返还',
  };
  const NAME = { false: '定金', true: '订金' };

  const q = (id) => document.getElementById(id);
  let els = null;

  function sync() {
    if (!els || !els.toggle) return;
    const api = window.PIApp;
    if (!api || typeof api.getDepositRefundable !== 'function') return;

    const refundable = api.getDepositRefundable() === true;
    const mode = refundable ? 'true' : 'false';

    els.toggle.setAttribute('aria-pressed', mode);
    els.toggle.classList.toggle('is-on', refundable);
    els.toggle.title = refundable
      ? '当前为可退：纸面为「订金（预付款）」，不适用定金罚则'
      : '当前为不可退：纸面为「定金」，买方违约无权请求返还、卖方违约双倍返还';

    /* 20% 上限告警：《民法典》586 条只约束「定金」，pi.js 在可退模式下返回空串。
     * 有告警时顶掉性质说明并转橙字，没有就退回灰字——两句话不并排，避免一行挤两个语义。 */
    const capWarn = typeof api.getDepositCapWarn === 'function' ? String(api.getDepositCapWarn() || '').trim() : '';
    if (els.hint) {
      els.hint.textContent = capWarn || HINT[refundable];
      els.hint.classList.toggle('is-warn', Boolean(capWarn));
    }
    if (els.metricLabel) els.metricLabel.textContent = NAME[refundable];

    /* 返还期限只在可退模式出现；不可退时 hidden，不占位。
     * #46 已补上对称的 getDepositReturnDays()，拿不到时退回读草稿副本。 */
    const data = typeof api.getData === 'function' ? api.getData() : null;
    const days =
      typeof api.getDepositReturnDays === 'function'
        ? Number(api.getDepositReturnDays()) || 0
        : data && data.depositReturnDays != null
          ? Number(data.depositReturnDays) || 0
          : 0;
    if (els.daysWrap) els.daysWrap.hidden = !refundable;
    if (els.days && refundable && document.activeElement !== els.days) {
      const next = days > 0 ? String(days) : '';
      if (els.days.value !== next) els.days.value = next;
    }
    if (els.daysWarn) els.daysWarn.hidden = !(refundable && days <= 0);
  }

  function start() {
    els = {
      toggle: q('piDepositRefundable'),
      hint: q('piDepositHint'),
      metricLabel: q('piMetricDepositLabel'),
      pct: q('piDepositPct'),
      daysWrap: q('piDepositDaysWrap'),
      days: q('piDepositDays'),
      daysWarn: q('piDepositDaysWarn'),
    };
    if (!els.toggle) return;

    els.toggle.addEventListener('click', () => {
      const api = window.PIApp;
      if (!api || typeof api.setDepositRefundable !== 'function') return;
      api.setDepositRefundable(!(api.getDepositRefundable() === true));
      sync();
    });

    /* 返还期限：写状态即可。#46 已让 setDepositReturnDays() 内部自己 renderComputed + renderPreview，
     * 之前「借 setDepositRefundable 触发重绘」的绕路已删除。 */
    if (els.days) {
      const push = () => {
        const api = window.PIApp;
        if (!api || typeof api.setDepositReturnDays !== 'function') return;
        api.setDepositReturnDays(els.days.value);
        sync();
      };
      els.days.addEventListener('input', push);
      els.days.addEventListener('change', push);
    }

    // 定金比例改成 0% / 100% 时纸面会少打一行，开关本身不变，但要让界面状态与预览保持一致
    if (els.pct) {
      els.pct.addEventListener('input', () => setTimeout(sync, 0));
      els.pct.addEventListener('change', () => setTimeout(sync, 0));
    }

    sync();
  }

  window.YanJieDepositUI = { sync };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
