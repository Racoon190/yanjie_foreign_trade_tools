import io

p = 'src/index.html'
s = io.open(p, encoding='utf-8').read()

tab_old = '<button class="quote-tab" type="button" role="tab" data-quote-tab="pi" aria-selected="false">PI 形式发票</button>'
tab_new = tab_old + '\n                  <button class="quote-tab" type="button" role="tab" data-quote-tab="doc" aria-selected="false">出口单据</button>'
assert tab_old in s
s = s.replace(tab_old, tab_new, 1)

note_old = '<span class="quote-tab-note">报价单用于报价，PI 用于确认订单与收款，两者共用报价方与银行资料</span>'
note_new = '<span class="quote-tab-note">报价单用于报价，PI 用于确认订单与收款，出口单据按 POCIB 口径出全套单证；三者共用同一份成交数据</span>'
assert note_old in s
s = s.replace(note_old, note_new, 1)

anchor = """                     <div class="quote-paper-scroll">
                       <article class="quote-paper" id="piPaper"></article>
                     </div>
                   </div>
                 </div>
               </div>"""
assert anchor in s

pane = """                     <div class="quote-paper-scroll">
                       <article class="quote-paper" id="piPaper"></article>
                     </div>
                   </div>
                 </div>

                 <div class="quote-workspace" data-quote-pane="doc" hidden>
                   <div class="quote-form-pane">
                     <div class="quote-scroll">
                       <div class="quote-intro">
                         <div>
                           <span class="quote-kicker">EXPORT DOCUMENTS</span>
                           <h2>出口单据</h2>
                           <p>按 POCIB 实训单据口径整理出口方自己出具的单证：商业发票、装箱单、销售合同、订舱委托书、报关单、投保单、产地证、汇票。买家、货描、金额直接取 PI，只补单号与运输信息。</p>
                         </div>
                         <div class="quote-save-state" id="docSaveState">
                           <span></span>
                           已自动保存
                         </div>
                       </div>

                       <div class="quote-metrics">
                         <div class="quote-metric">
                           <span>成交金额</span>
                           <strong id="docMetricTotal">$0.00</strong>
                           <small id="docMetricItems">0 行货描</small>
                         </div>
                         <div class="quote-metric is-accent">
                           <span>可出单据</span>
                           <strong id="docMetricDocs">8 种</strong>
                           <small>均为出口方单据</small>
                         </div>
                         <div class="quote-metric">
                           <span>数据来源</span>
                           <strong>PI 页签</strong>
                           <small>改 PI 这里自动同步</small>
                         </div>
                       </div>

                       <section class="quote-section">
                         <div class="quote-section-head">
                           <span class="quote-section-index">01</span>
                           <div>
                             <h3>选择单据</h3>
                             <p>切换只换版式，已填数据不动</p>
                           </div>
                         </div>
                         <div class="doc-chips" id="docChips"></div>
                       </section>

                       <div id="docFormGrid"></div>
                     </div>
                   </div>

                   <div class="quote-preview-pane">
                     <div class="quote-preview-head">
                       <span><i></i><b id="docPreviewLabel">实时预览</b></span>
                       <div class="quote-preview-actions">
                         <button class="quote-tpl-btn" id="docTplChange" type="button" onclick="window.YanJieTplUI&&window.YanJieTplUI.open('doc')">更换模板</button>
                         <button class="quote-tpl-btn" id="docTplAdd" type="button" onclick="window.YanJieTplUI&&window.YanJieTplUI.add('doc')">添加模板</button>
                         <button class="quote-tpl-btn is-primary" id="docExport" type="button">导出 PDF</button>
                         <span>A4</span>
                       </div>
                     </div>
                     <div class="quote-paper-scroll">
                       <article class="quote-paper" id="docPaperHost"></article>
                     </div>
                   </div>
                 </div>
               </div>"""

s = s.replace(anchor, pane, 1)

script_old = '    <script src="./chat.js"></script>'
script_new = '    <script src="./chat.js"></script>\n    <script src="./docs.js"></script>'
assert script_old in s
s = s.replace(script_old, script_new, 1)

io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('ok')
