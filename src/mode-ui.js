/*
 * 双版本切换界面：设置里的版本开关 + 顶栏适用范围提示。
 *
 * 刻意做成独立文件、不塞进 app.js：
 *   - 不碰别人的设置保存逻辑，减少并发编辑冲突；
 *   - 切版本要整页重载，与"保存设置"那种即时生效的语义本来就不同。
 */
(function () {
  'use strict';

  const M = window.YanJieMode;
  if (!M) return;

  const SELECT_ID = 'settingsMode';
  const STATUS_ID = 'modeStatus';
  const PILL_ID = 'modePill';

  function $(id) {
    return document.getElementById(id);
  }

  /* 顶栏一直挂一条适用范围提示，只在有 notice 的版本显示 */
  function renderPill() {
    let pill = $(PILL_ID);
    const notice = M.notice();
    if (!notice) {
      if (pill) pill.hidden = true;
      return;
    }
    if (!pill) {
      const toolbar = document.querySelector('.toolbar');
      if (!toolbar) return;
      pill = document.createElement('div');
      pill.id = PILL_ID;
      pill.className = 'native-pill mode-pill';
      toolbar.insertBefore(pill, toolbar.firstChild);
    }
    pill.hidden = false;
    pill.textContent = M.cfg().short + '版 · ' + notice;
    pill.title = notice;
  }

  function renderSelect() {
    const select = $(SELECT_ID);
    if (!select) return;
    select.value = M.mode();
    const status = $(STATUS_ID);
    if (status) {
      const row = M.cfg();
      status.textContent = `当前：${row.label}｜计价口径：${row.formula}｜单据前缀：${row.docNoPrefix}`;
    }
  }

  function applyMode(select) {
    const next = select.value;
    const from = M.mode();
    if (next === from) return;
    const target = M.PLAN[next];
    if (!target) {
      select.value = from;
      return;
    }
    const warning = [
      `切换到「${target.label}」？`,
      '',
      '当前版本的数据不会带过去：',
      '· 草稿、报价库、模板、单号计数器都各存一份，切换后看不到对方的内容；',
      '· 切回原版本时，原数据会原样恢复，不会丢失；',
      '· 界面会重新加载一次。',
      '',
      target.notice ? '注意：' + target.notice : '',
    ]
      .filter(Boolean)
      .join('\n');

    if (!window.confirm(warning)) {
      select.value = from; // 取消就退回原值，别让下拉显示成"已切换"
      return;
    }

    const result = M.set(next);
    if (!result.ok) {
      select.value = from;
      const status = $(STATUS_ID);
      if (status) status.textContent = '切换失败：' + (result.message || '未知原因');
      return;
    }
    // 切版本必须重载：所有模块在加载时取一次键，不重载就会继续读写旧命名空间
    window.location.reload();
  }

  function init() {
    renderPill();
    renderSelect();
    const select = $(SELECT_ID);
    if (select) {
      select.addEventListener('change', () => applyMode(select));
    } else {
      // 设置面板是懒加载的话，等它出现再绑
      const observer = new MutationObserver(() => {
        const found = $(SELECT_ID);
        if (found) {
          observer.disconnect();
          renderSelect();
          found.addEventListener('change', () => applyMode(found));
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  window.YanJieModeUI = { refresh: () => { renderPill(); renderSelect(); } };
})();
