# -*- coding: utf-8 -*-
import io, sys

p = 'electron/main.js'
s = io.open(p, encoding='utf-8').read()

def sub(old, new, label):
    global s
    if old not in s:
        print('MISS:', label)
        sys.exit(1)
    s = s.replace(old, new, 1)
    print('ok  :', label)

# 保存配置时顺手恢复正常连接态
sub(
"""    const config = readDeepseekConfig();

    if (payload.clearKey === true) {""",
"""    const config = readDeepseekConfig();
    // 手动保存过设置就当作重新连接
    config.disconnected = false;

    if (payload.clearKey === true) {""",
    'save-config resets disconnected')

sub(
"""function registerDeepseekIpc() {""",
"""function abortAllDeepseek() {
  for (const controller of deepseekRequests.values()) {
    try {
      controller.abort();
    } catch {
      /* 忽略 */
    }
  }
  deepseekRequests.clear();
}

function registerDeepseekIpc() {""",
    'abortAllDeepseek helper')

sub(
"""      const config = readDeepseekConfig();
      const apiKey = decryptSecret(config.apiKey);
      if (!apiKey) return { ok: false, reason: 'Accio 网关没有推理接口，且未配置 DeepSeek Key', engine: 'none' };""",
"""      const config = readDeepseekConfig();
      const apiKey = config.disconnected ? '' : decryptSecret(config.apiKey);
      if (config.disconnected) {
        return { ok: false, reason: '已断开 DeepSeek 连接（Key 仍保存在本机，可点「重新连接」）', engine: 'none' };
      }
      if (!apiKey) return { ok: false, reason: 'Accio 网关没有推理接口，且未配置 DeepSeek Key', engine: 'none' };""",
    'ai:ask gate')

io.open(p, 'w', encoding='utf-8').write(s)
print('done')
