import io

p = 'src/index.html'
s = io.open(p, encoding='utf-8').read()

old = """            <h3>添加模板</h3>
            <p>投喂 PDF / Excel / CSV，已填写的单据也能用；解析出字段后存成言界模板。</p>"""
new = """            <h3>添加模板</h3>
            <p>投喂 PDF / Excel / CSV，或直接把单据照片（jpg / png）丢进来；图片会拆成版式模板，字段可逐块指定。</p>"""
assert old in s
s = s.replace(old, new, 1)

old = """          <span class="tpl-plus">+</span>
          <b>点击选择，或把文件拖到这里</b>
          <small>支持 .pdf .xlsx .xls .csv .txt</small>
          <input type="file" id="tplFile" accept=".pdf,.xlsx,.xls,.csv,.txt" hidden />"""
new = """          <span class="tpl-plus">+</span>
          <b>点击选择，或把文件拖到这里</b>
          <small>支持 .pdf .xlsx .xls .csv .txt .jpg .jpeg .png .webp .bmp</small>
          <input type="file" id="tplFile" accept=".pdf,.xlsx,.xls,.csv,.txt,.jpg,.jpeg,.png,.webp,.bmp" hidden />"""
assert old in s
s = s.replace(old, new, 1)

old = """          <p class="tpl-note" id="tplParseNote"></p>
          <div class="tpl-form-actions">"""
new = """          <p class="tpl-note" id="tplParseNote"></p>
          <div class="tpl-map" id="tplMap" hidden>
            <div class="tpl-map-preview" id="tplMapPreview"></div>
            <div class="tpl-map-list" id="tplMapList"></div>
          </div>
          <div class="tpl-form-actions">"""
assert old in s
s = s.replace(old, new, 1)

old = """    <script src="./templates.js"></script>"""
new = """    <script src="./templates.js"></script>
    <script src="./image-tpl.js"></script>"""
assert old in s
s = s.replace(old, new, 1)

io.open(p, 'w', encoding='utf-8', newline='\n').write(s)
print('index.html patched')
