import io

p = 'src/doc-check.js'
s = io.open(p, encoding='utf-8').read()

old = """    const aiBlock = () => {
      if (!ai) return '';"""
new = """    // 这一轮 AI 复核到底花了多少，按 Accio 回读的 Credit 如实写出来
    const creditText = () => {
      if (!ai) return '';
      const credit = ai.credit || null;
      const usage = ai.usage || null;
      const parts = [];
      if (credit && (credit.net || credit.consumed)) {
        const value = Number.isFinite(credit.net) && credit.net ? credit.net : credit.consumed;
        parts.push(`消耗 ${formatCredit(value)} 积分`);
        if (credit.refunded) parts.push(`已退 ${formatCredit(credit.refunded)}`);
      }
      if (usage) {
        const input = usage.promptTokens ?? usage.prompt_tokens;
        const output = usage.completionTokens ?? usage.completion_tokens;
        if (Number.isFinite(Number(input)) || Number.isFinite(Number(output))) {
          parts.push(`输入 ${formatCredit(input || 0)} / 输出 ${formatCredit(output || 0)} tokens`);
        }
      }
      return parts.length ? parts.join(' · ') : '';
    };

    const aiBlock = () => {
      if (!ai) return '';"""
assert old in s
s = s.replace(old, new, 1)

old = """      if (!list.length) {
        return `<p class="doc-check-ai is-ok">AI 复核（${escapeHtml(engine) }）：没有补充意见，与本地规则一致。</p>`;
      }"""
new = """      if (!list.length) {
        return `<p class="doc-check-ai is-ok">AI 复核（${escapeHtml(engine)}）：没有补充意见，与本地规则一致。${
          creditText() ? `<span class="doc-check-cost">${escapeHtml(creditText())}</span>` : ''
        }</p>`;
      }"""
assert old in s
s = s.replace(old, new, 1)

old = """      return `<div class="doc-check-ai"><b>AI 复核（${escapeHtml(engine)}）补充 ${list.length} 条</b>"""
new = """      return `<div class="doc-check-ai"><b>AI 复核（${escapeHtml(engine)}）补充 ${list.length} 条</b>${
        creditText() ? `<span class="doc-check-cost">${escapeHtml(creditText())}</span>` : ''
      }"""
assert old in s
s = s.replace(old, new, 1)

# 数字格式化小工具
old = """  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>\"']/g, (c) => {"""
new = """  function formatCredit(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return '0';
    return Number.isInteger(number) ? String(number) : number.toFixed(2);
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>\"']/g, (c) => {"""
assert old in s
s = s.replace(old, new, 1)
io.open(p, 'w', encoding='utf-8', newline='\n').write(s)

# 样式
p = 'src/quote.css'
s = io.open(p, encoding='utf-8').read()
s += """
/* AI 复核的积分消耗：跟结论同一行，但不抢眼 */
.doc-check-cost {
  display: inline-block;
  margin-left: 8px;
  padding: 1px 7px;
  border-radius: 999px;
  background: rgba(18, 53, 44, 0.06);
  color: #4a5b53;
  font-size: 10.5px;
  font-weight: 400;
  white-space: nowrap;
}
"""
io.open(p, 'w', encoding='utf-8', newline='\n').write(s)
print('credit ui done')
