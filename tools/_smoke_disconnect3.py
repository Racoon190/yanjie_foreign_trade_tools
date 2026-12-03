# -*- coding: utf-8 -*-
"""在没有 Key 的测试 profile 里先写入一个假 Key，才能真正验证「断开后 Key 仍在」。"""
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
      let seeded = false;
      if (!(await api.getConfig()).hasKey) {
        await api.saveConfig({ apiKey: 'sk-smoke-0000000000000000' });
        seeded = true;
      }
      const before = await api.getConfig();
      const off = await api.disconnectKey();
      const kept = { hasKey: Boolean(off.hasKey), disconnected: Boolean(off.disconnected) };
      // 断开期间不能偷偷用 Key 回答
      const blocked = await window.desktop.aiAsk({ messages: [{ role: 'user', content: 'hi' }] });
      const back = await api.reconnectKey();
      const after = { hasKey: Boolean(back.hasKey), disconnected: Boolean(back.disconnected) };
      if (seeded) await api.forgetKey();
      return {
        ok: hasApi && Boolean(btn) && label.indexOf('断开') >= 0
          && before.hasKey && kept.hasKey && kept.disconnected
          && after.hasKey && !after.disconnected
          && !blocked.ok && /已断开/.test(String(blocked.reason || '')),
        hasApi: hasApi,
        label: label,
        seeded: seeded,
        keptAfterDisconnect: kept,
        afterReconnect: after,
        blockedReason: String(blocked.reason || '').slice(0, 60),
      };
    })()`"""

s = s[:start] + new + s[end:]
io.open(p, 'w', encoding='utf-8').write(s)
print('deepseek-disconnect now seeds a temp key and verifies persistence')
