# -*- coding: utf-8 -*-
"""去重样式/脚本引入，并追加新组件样式。"""
import io

# ---- 1. 去掉重复的 seals.css ----
p = 'src/index.html'
s = io.open(p, encoding='utf-8').read()
dup = '    <link rel="stylesheet" href="./seals.css" />\n    <link rel="stylesheet" href="./seals.css" />\n'
if dup in s:
    s = s.replace(dup, '    <link rel="stylesheet" href="./seals.css" />\n', 1)
    print('dedupe seals.css')
# ---- 2. 去掉重复的 seals.js ----
dupjs = '    <script src="./seals.js"></script>\n    <script src="./seal-builtin.js"></script>\n    <script src="./seals.js"></script>\n'
if dupjs in s:
    s = s.replace(
        dupjs,
        '    <script src="./seals.js"></script>\n    <script src="./seal-builtin.js"></script>\n',
        1,
    )
    print('dedupe seals.js')
io.open(p, 'w', encoding='utf-8').write(s)

# ---- 3. 聊天样式 ----
chat = """

/* ------------------------------------------------------------------ *
 * v1.12.0：Accio 模式、带入单据、引擎说明
 * ------------------------------------------------------------------ */

.chat-mode-btn[data-chat-mode="accio"] {
  color: #1f6b52;
}

.chat-panel.is-accio .chat-mode-btn[data-chat-mode="accio"] {
  color: var(--accent-deep);
}

.chat-doc-wrap {
  position: relative;
  display: inline-flex;
}

.chat-doc-clear {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 13px;
  height: 13px;
  margin-left: 2px;
  border-radius: 50%;
  background: rgba(var(--accent-rgb), 0.14);
  color: var(--accent-deep);
  font-size: 10px;
  font-weight: 700;
  line-height: 1;
}

.chat-doc-menu {
  position: absolute;
  bottom: calc(100% + 8px);
  left: 0;
  z-index: 40;
  width: 248px;
  padding: 6px;
  border: 1px solid #e3e9ef;
  border-radius: 12px;
  background: #fff;
  box-shadow: 0 18px 44px rgba(16, 38, 30, 0.16);
}

.chat-doc-menu[hidden] {
  display: none;
}

.chat-doc-group {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.chat-doc-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 7px 9px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: #24352d;
  font-family: inherit;
  font-size: 11.5px;
  text-align: left;
  cursor: pointer;
}

.chat-doc-item:hover {
  background: #f1f6f3;
}

.chat-doc-item.is-active {
  background: rgba(var(--accent-rgb), 0.12);
  color: var(--accent-deep);
  font-weight: 600;
}

.chat-doc-item em {
  font-style: normal;
  font-size: 10px;
  color: #9aa7a0;
}

.chat-doc-tip {
  margin: 6px 8px 3px;
  color: #a3aea8;
  font-size: 10px;
}

.chat-engine-note {
  margin-top: 7px;
  padding: 4px 9px;
  border-left: 2px solid #e0bd63;
  border-radius: 4px;
  background: #fdf8e8;
  color: #8a6a1f;
  font-size: 10.5px;
  line-height: 1.5;
}
"""
io.open('src/chat.css', 'a', encoding='utf-8').write(chat)
print('chat.css appended')

# ---- 4. 单据/表单样式 ----
quote = """

/* ------------------------------------------------------------------ *
 * v1.12.0：保险费自动计算、字段格式提示、检查单据面板
 * ------------------------------------------------------------------ */

.ins-toggle {
  display: inline-flex;
  gap: 2px;
  margin: 4px 0 6px;
  padding: 2px;
  border-radius: 7px;
  background: #eef2f0;
  width: fit-content;
}

.ins-toggle button {
  padding: 3px 9px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: #6c7a74;
  font-family: inherit;
  font-size: 10.5px;
  font-weight: 600;
  cursor: pointer;
}

.ins-toggle button.is-active {
  background: #fff;
  color: #1f5d47;
  box-shadow: 0 1px 3px rgba(24, 52, 40, 0.16);
}

.ins-toggle button:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.quote-field input.is-auto {
  background: #f3f8f5;
  color: #1f5d47;
  font-weight: 600;
}

.quote-field .field-note {
  margin-top: 4px;
  color: #94a29b;
  font-size: 10px;
  font-style: normal;
}

.quote-field .field-note.is-auto {
  color: #2c7a5c;
}

.quote-field .field-warn {
  margin-top: 4px;
  color: #b3541e;
  font-size: 10.5px;
  font-style: normal;
  line-height: 1.45;
}

.quote-field.is-invalid input,
.quote-field.is-invalid textarea {
  border-color: #e0a06a;
  background: #fff9f4;
}

input.is-flash,
textarea.is-flash {
  animation: yj-flash 1.5s ease;
}

@keyframes yj-flash {
  0%,
  100% {
    box-shadow: none;
  }
  30% {
    box-shadow: 0 0 0 3px rgba(224, 160, 106, 0.45);
  }
}

.doc-check-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-top: 10px;
}

.doc-check-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 14px;
  border: 1px solid rgba(var(--accent-rgb), 0.45);
  border-radius: 8px;
  background: #fff;
  color: var(--accent-deep);
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
}

.doc-check-btn svg {
  width: 14px;
  height: 14px;
}

.doc-check-btn:hover {
  background: rgba(var(--accent-rgb), 0.08);
}

.doc-check-btn:disabled {
  opacity: 0.6;
  cursor: progress;
}

.doc-check-tip {
  color: #9aa7a1;
  font-size: 10.5px;
}

.doc-check-result {
  margin-top: 10px;
  padding: 12px 14px;
  border: 1px solid #e6ece8;
  border-radius: 10px;
  background: #fbfdfc;
  max-height: 320px;
  overflow: auto;
}

.doc-check-result[hidden] {
  display: none;
}

.doc-check-head {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 8px;
}

.doc-check-badge {
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 700;
}

.doc-check-badge.is-error {
  background: #fdecec;
  color: #b23b3b;
}

.doc-check-badge.is-warn {
  background: #fdf6e6;
  color: #96701c;
}

.doc-check-badge.is-ok {
  background: #e9f5ee;
  color: #22714f;
}

.doc-check-meta {
  color: #9aa7a1;
  font-size: 10.5px;
}

.doc-check-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.doc-check-item {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 8px;
  background: #fff;
  border: 1px solid #eef2f0;
  cursor: pointer;
}

.doc-check-item:hover {
  border-color: rgba(var(--accent-rgb), 0.4);
}

.doc-check-level {
  flex: 0 0 auto;
  padding: 1px 7px;
  border-radius: 5px;
  font-size: 10px;
  font-weight: 700;
}

.doc-check-item.is-error .doc-check-level {
  background: #fdecec;
  color: #b23b3b;
}

.doc-check-item.is-warn .doc-check-level {
  background: #fdf6e6;
  color: #96701c;
}

.doc-check-item b {
  font-size: 11.5px;
  color: #22322b;
}

.doc-check-item p {
  margin: 2px 0 0;
  color: #7b8a83;
  font-size: 10.5px;
  line-height: 1.5;
}

.doc-check-empty {
  margin: 0;
  color: #58806c;
  font-size: 11.5px;
}

.doc-check-ai {
  margin-top: 10px;
  padding-top: 9px;
  border-top: 1px dashed #e4ebe7;
  font-size: 11px;
  color: #4a5c54;
}

.doc-check-ai.is-muted {
  color: #9a8a6a;
}

.doc-check-ai.is-ok {
  color: #2c7a5c;
}

.doc-check-ai ul {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 7px 0 0;
  padding: 0;
  list-style: none;
}

.doc-check-busy {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  color: #6d7f77;
  font-size: 11.5px;
}

.doc-check-busy i {
  width: 12px;
  height: 12px;
  border: 2px solid rgba(var(--accent-rgb), 0.25);
  border-top-color: var(--accent-deep);
  border-radius: 50%;
  animation: yj-spin 0.8s linear infinite;
}

@keyframes yj-spin {
  to {
    transform: rotate(360deg);
  }
}
"""
io.open('src/quote.css', 'a', encoding='utf-8').write(quote)
print('quote.css appended')
