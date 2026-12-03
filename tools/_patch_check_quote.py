import io

# ---------- 1) quote.js：暴露数据与测算结果 ----------
p = 'src/quote.js'
s = io.open(p, encoding='utf-8').read()
old = """    getSellerProfile,"""
new = """    getSellerProfile,
    // 检查单据要用原始录入 + 测算结果；都不做引用外泄，返回深拷贝
    getData: () => JSON.parse(JSON.stringify(quoteState || {})),
    getComputed: () => computeQuote(),"""
assert old in s
s = s.replace(old, new, 1)
io.open(p, 'w', encoding='utf-8', newline='\n').write(s)

# ---------- 2) index.html：报价单预览下加检查单据 ----------
p = 'src/index.html'
s = io.open(p, encoding='utf-8').read()
old = """                     <div class="quote-paper-scroll">
                       <article class="quote-paper" id="quotePaper"></article>
                     </div>
                   </div>
                 </div>"""
new = """                     <div class="quote-paper-scroll">
                       <article class="quote-paper" id="quotePaper"></article>
                     </div>
                     <div class="doc-check-bar">
                       <button class="doc-check-btn" id="quoteCheckDoc" type="button">
                         <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M9 12.5l2.2 2.2L15.5 10" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" /><circle cx="12" cy="12" r="8.4" stroke="currentColor" stroke-width="1.6" /></svg>
                         检查报价单
                       </button>
                       <span class="doc-check-tip">本地规则打底：金额勾稽、条款口径、有效期与汇率；AI 复核需模型</span>
                     </div>
                     <div class="doc-check-result" id="quoteCheckResult" hidden></div>
                   </div>
                 </div>"""
assert old in s
s = s.replace(old, new, 1)
io.open(p, 'w', encoding='utf-8', newline='\n').write(s)
print('quote.js / index.html patched')
