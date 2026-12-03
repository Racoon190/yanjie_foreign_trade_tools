# -*- coding: utf-8 -*-
"""模板文件路径：Electron 32+ 删掉了 File.path，必须走 webUtils.getPathForFile。"""
import io, sys

def sub(path, old, new, label):
    s = io.open(path, encoding='utf-8').read()
    if old not in s:
        print('MISS', path, label)
        sys.exit(1)
    io.open(path, 'w', encoding='utf-8').write(s.replace(old, new, 1))
    print('ok  ', path, label)

# 1) preload 暴露 pathForFile
sub('electron/preload.js',
    "const { contextBridge, ipcRenderer } = require('electron');",
    "const { contextBridge, ipcRenderer, webUtils } = require('electron');",
    'require webUtils')

sub('electron/preload.js',
    "  parseTemplateFile: (filePath) => ipcRenderer.invoke('template:parse', filePath),",
    """  parseTemplateFile: (filePath) => ipcRenderer.invoke('template:parse', filePath),
  // Electron 32 起 File.path 被移除，只能由主进程侧 webUtils 换回真实路径
  pathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file) || '';
    } catch {
      return (file && file.path) || '';
    }
  },""",
    'pathForFile bridge')

# 2) 渲染进程取路径
sub('src/app.js',
    "    const path = file.path || '';",
    "    // Electron 45 已经没有 File.path，先问 webUtils，再退回老字段\n    const path = (window.desktop && window.desktop.pathForFile ? window.desktop.pathForFile(file) : '') || file.path || '';",
    'resolve file path')

sub('src/app.js',
    "    const res = await window.desktop?.parseTemplateFile?.(path);",
    """    if (!path) {
      elements.tplParseNote.textContent = '解析失败：拿不到文件路径，请用安装版重新选择文件';
      return;
    }
    const res = await window.desktop?.parseTemplateFile?.(path);""",
    'guard empty path')

# 3) 暴露给冒烟
sub('src/app.js',
    "window.YanJieTplUI = { open: (kind) => openTplModal(kind), add: (kind) => openTplAdd(kind) };",
    "window.YanJieTplUI = { open: (kind) => openTplModal(kind), add: (kind) => openTplAdd(kind), handleFile: (file) => handleTplFile(file) };",
    'expose handleFile')
print('done')
