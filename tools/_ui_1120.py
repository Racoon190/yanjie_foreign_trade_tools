# -*- coding: utf-8 -*-
"""index.html 一次性改动；用「空白宽容」匹配，避免缩进差异把补丁打歪。"""
import io, re, sys

p = 'src/index.html'
s = io.open(p, encoding='utf-8').read()
orig = s
misses = []

def flex(old, new, label):
    """按空白宽容方式替换一次"""
    global s
    pattern = re.escape(old.strip())
    pattern = re.sub(r'(\\\s)+|(\\\n)', r'\\s+', pattern)
    pattern = re.sub(r'\s+', r'\\s+', pattern)
    m = re.search(pattern, s)
    if not m:
        misses.append(label)
        return
    s = s[:m.start()] + new + s[m.end():]
    print('ok  :', label)

def region(start, end, new, label, include_end=True):
    """从 start 标记到 end 标记（含）整段替换"""
    global s
    i = s.find(start)
    if i < 0:
        misses.append(label + ' (start)')
        return
    j = s.find(end, i)
    if j < 0:
        misses.append(label + ' (end)')
        return
    j = j + len(end) if include_end else j
    s = s[:i] + new + s[j:]
    print('ok  :', label)

# ---------- 1. 对话模式 ----------
region(
    '<div class="chat-mode" role="tablist" aria-label="对话模式">',
    '</div>',
    '''<div class="chat-mode" role="tablist" aria-label="对话模式">
                         <button class="chat-mode-btn is-active" type="button" data-chat-mode="accio" role="tab">
                           <span class="chat-mode-dot"></span>Accio
                         </button>
                         <button class="chat-mode-btn" type="button" data-chat-mode="api" role="tab">
                           DeepSeek API
                         </button>
                         <button class="chat-mode-btn" type="button" data-chat-mode="web" role="tab">
                           网页版
                         </button>
                       </div>''',
    'chat mode tabs')

flex(
    '<span class="chat-key-state" id="chatKeyState"><i></i>未配置 API Key</span>',
    '<span class="chat-key-state" id="chatKeyState"><i></i>正在检测 Accio 通道…</span>',
    'chat key state')

# ---------- 2. 去掉快捷提示框 ----------
region(
    '<div class="chat-prompts" id="chatPrompts">',
    '</div>',
    '',
    'chat prompts removed')

flex(
    '<p>已接入 DeepSeek 官方 API，回复更快、无需登录，可结合当前报价单一起分析。</p>',
    '<p>默认走本机 Accio 通道；需要时可以把报价单或某张单据带进来一起问。</p>',
    'chat intro copy')

# ---------- 3. 带入单据 ----------
region(
    '<button type="button" class="chat-chip" id="chatQuoteContext">',
    '</button>',
    '''<div class="chat-doc-wrap">
                              <button type="button" class="chat-chip" id="chatDocContext" aria-haspopup="listbox" aria-expanded="false">
                                <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M6.2 3.8h7.4l4.2 4.2V20H6.2V3.8z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" /><path d="M13.6 3.8V8h4.2M9 12h6M9 15.2h4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" /></svg>
                                <span id="chatDocLabel">带入单据</span>
                                <b class="chat-doc-clear" id="chatDocClear" hidden aria-label="取消带入">×</b>
                              </button>
                              <div class="chat-doc-menu" id="chatDocMenu" role="listbox" hidden></div>
                            </div>''',
    'chat doc context')

# ---------- 4. 保险费 ----------
region(
    '<input id="piInsurance"',
    '/>',
    '''<input id="piInsurance" type="number" min="0" step="0.01" inputmode="decimal" placeholder="0.00" />
                            <em class="field-note" id="piInsuranceHint">货值 × 110% × 0.1%</em>''',
    'insurance input hint')

flex(
    '''<span>保险费 INSURANCE</span>''',
    '''<span>保险费 INSURANCE</span>
                            <div class="ins-toggle" id="piInsuranceMode" role="group" aria-label="保险费计算方式">
                              <button type="button" data-ins-mode="auto" class="is-active" title="货值 × 110% × 0.1%">自动 0.11%</button>
                              <button type="button" data-ins-mode="manual">手填</button>
                            </div>''',
    'insurance toggle')

# ---------- 5. PI 检查栏 ----------
flex(
    '''<article class="quote-paper" id="piPaper"></article>
                      </div>''',
    '''<article class="quote-paper" id="piPaper"></article>
                      </div>
                      <div class="doc-check-bar">
                        <button class="doc-check-btn" id="piCheckDoc" type="button">
                          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M9 12.5l2.2 2.2L15.5 10" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" /><circle cx="12" cy="12" r="8.4" stroke="currentColor" stroke-width="1.6" /></svg>
                          检查单据
                        </button>
                        <span class="doc-check-tip">本地规则打底，AI 复核默认走 Accio 通道</span>
                      </div>
                      <div class="doc-check-result" id="piCheckResult" hidden></div>''',
    'pi check bar')

# ---------- 6. 单据检查栏 ----------
flex(
    '''<article class="quote-paper" id="docPaperHost"></article>
                    </div>''',
    '''<article class="quote-paper" id="docPaperHost"></article>
                    </div>
                    <div class="doc-check-bar">
                      <button class="doc-check-btn" id="docCheck" type="button">
                        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M9 12.5l2.2 2.2L15.5 10" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" /><circle cx="12" cy="12" r="8.4" stroke="currentColor" stroke-width="1.6" /></svg>
                        检查单据
                      </button>
                      <span class="doc-check-tip">按当前这张单据检查，规则 + AI 双查</span>
                    </div>
                    <div class="doc-check-result" id="docCheckResult" hidden></div>''',
    'doc check bar')

# ---------- 7. 设置页网址与格式校验 ----------
region(
    '<label class="quote-field quote-span-2">\n                <span>邮箱</span>',
    '</label>',
    '''<label class="quote-field">
                <span>邮箱</span>
                <input id="settingsSellerEmail" type="email" autocomplete="off" placeholder="info@wanchigroup.com" data-validate="email" />
              </label>
              <label class="quote-field">
                <span>公司网址 <small>可留空</small></span>
                <input id="settingsSellerWebsite" type="url" autocomplete="off" placeholder="https://www.wanchigroup.com" data-validate="url" />
              </label>''',
    'settings website')

flex(
    '<input id="settingsSellerPhone" type="text" autocomplete="off" placeholder="+86 133 2511 9370" />',
    '<input id="settingsSellerPhone" type="text" autocomplete="off" placeholder="+86 133 2511 9370" data-validate="phone" />',
    'settings phone validate')

flex(
    '<input id="settingsBankSwift" type="text" autocomplete="off" placeholder="CHASHKHH" />',
    '<input id="settingsBankSwift" type="text" autocomplete="off" placeholder="CHASHKHH" data-validate="swift" />',
    'settings swift validate')

flex(
    '<input id="piBuyerPhone" type="text" placeholder="+971 50 000 0000" autocomplete="off" />',
    '<input id="piBuyerPhone" type="text" placeholder="+971 50 000 0000" autocomplete="off" data-validate="phone" />',
    'pi buyer phone validate')

flex(
    '<input id="piBuyerEmail" type="email" placeholder="buyer@example.com" autocomplete="off" />',
    '<input id="piBuyerEmail" type="email" placeholder="buyer@example.com" autocomplete="off" data-validate="email" />',
    'pi buyer email validate')

# ---------- 8. 脚本引入 ----------
flex('<script src="./seals.js"></script>',
     '<script src="./validate.js"></script>\n    <script src="./seals.js"></script>',
     'validate script')
flex('<script src="./app.js"></script>',
     '<script src="./doc-check.js"></script>\n    <script src="./app.js"></script>',
     'doc-check script')

if misses:
    print('MISSES:', misses)
    sys.exit(1)

io.open(p, 'w', encoding='utf-8').write(s)
print('index.html patched, delta', len(s) - len(orig))
