import io

p = 'electron/image-template.js'
s = io.open(p, encoding='utf-8').read()

old = """const FIELD_RULES = [
  [/\\b(reference|ref)\\b|quotation\\s*no|quote\\s*no|pi\\s*no|invoice\\s*no|单据号|报价单号|发票号/i, 'docNo'],
  [/(quotation|validity|valid\\s*until|有效期)/i, 'validity'],
  [/\\bdate\\b|日期/i, 'date'],"""

new = """const FIELD_RULES = [
  [/(reference|ref)\\s*(no|#)|quotation\\s*no|quote\\s*no|pi\\s*no|invoice\\s*no|单据号|报价单号|发票号/i, 'docNo'],
  [/(validity|valid\\s*until|有效期)/i, 'validity'],
  [/(quotation\\s*date|date\\b|日期)/i, 'date'],"""

assert old in s
s = s.replace(old, new, 1)

io.open(p, 'w', encoding='utf-8', newline='\n').write(s)
print('field rules patched')
