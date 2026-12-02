import io

p = 'src/index.html'
s = io.open(p, encoding='utf-8').read()

old = '<button class="quote-tpl-btn" id="docBrief" type="button">复制交接资料</button>'
new = '<button class="quote-tpl-btn" id="docRegen" type="button">从上游带出</button>\n                         ' + old
if old not in s:
    raise SystemExit('missing brief button')
s = s.replace(old, new, 1)
io.open(p, 'w', encoding='utf-8', newline='').write(s)

p = 'src/docs.css'
s = io.open(p, encoding='utf-8').read()
s += """
/* 单据字段的来源标记与「恢复继承」 */
.doc-field {
  position: relative;
}

.doc-flag {
  margin-left: 6px;
  font-style: normal;
  font-size: 10px;
  color: #8aa196;
  letter-spacing: 0;
}

.doc-flag.is-manual {
  color: #b4690e;
  font-weight: 600;
}

.doc-reset {
  position: absolute;
  right: 0;
  top: -2px;
  border: 0;
  background: none;
  padding: 0;
  font-size: 10px;
  color: #0f6b4f;
  cursor: pointer;
  text-decoration: underline;
}

.doc-reset:hover {
  color: #0c5740;
}
"""
io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('ok')
