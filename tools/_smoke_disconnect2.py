# -*- coding: utf-8 -*-
"""断言改成「断开后 Key 仍在」，并验证重连。"""
import io, sys

p = 'electron/main.js'
s = io.open(p, encoding='utf-8').read()

start = s.index("    'deepseek-disconnect',")
end = s.index("    })()`", start) + len("    })()`")

new = """    'deepseek-disconnect',
    `(async function () {
      const api = window.deepseekApi;
      const hasApi = typeof api?.disconnectKey === 'function'
        && typeof api?.reconnectKey === 'function'
        && typeof api?.forgetKey === 'function';
      const btn = document.getElementById('settingsClearKey');
      const label = btn ? btn.textContent.trim() : '';
      const before = await api.getConfig();
      // 有 Key 才谈断开；独立测试 profile 里可能没 Key
      let kept = null;
      let reconnected = null;
      if (before.hasKey) {
        const off = await api.disconnectKey();
        kept = { hasKey: Boolean(off.hasKey), disconnected: Boolean(off.disconnected) };
        const back = await api.reconnectKey();
        reconnected = { hasKey: Boolean(back.hasKey), disconnected: Boolean(back.disconnected) };
      }
      return {
        ok: hasApi && Boolean(btn) && label.indexOf('断开') >= 0
          && (before.hasKey ? kept.hasKey && kept.disconnected && reconnected.hasKey && !reconnected.disconnected : true),
        hasApi: hasApi,
        label: label,
        hadKey: Boolean(before.hasKey),
        keptAfterDisconnect: kept,
        afterReconnect: reconnected,
      };
    })()`"""

s = s[:start] + new + s[end:]
io.open(p, 'w', encoding='utf-8').write(s)
print('deepseek-disconnect assertion rewritten')
