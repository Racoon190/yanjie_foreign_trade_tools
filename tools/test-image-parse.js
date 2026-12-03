'use strict';

// 用 Electron 主进程跑一遍图生模板解析，验证版式块与 OCR 是否可用。
// 用法：npx electron tools/test-image-parse.js <图片路径>

const { app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { parseImageTemplate } = require('../electron/image-template');

app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  const target = process.argv.find((arg) => /\.(jpe?g|png|webp|bmp)$/i.test(arg));
  if (!target) {
    console.log('用法: electron tools/test-image-parse.js <图片路径>');
    app.exit(2);
    return;
  }
  const started = Date.now();
  const result = await parseImageTemplate(path.resolve(target));
  const cost = Date.now() - started;
  console.log(
    JSON.stringify(
      {
        ok: result.ok,
        message: result.message,
        width: result.width,
        height: result.height,
        accent: result.accent,
        ocrWords: result.ocr,
        blocks: result.blocks ? result.blocks.length : 0,
        recognised: result.recognised,
        costMs: cost,
      },
      null,
      2
    )
  );
  if (result.blocks) {
    console.log('--- 前 20 个块 ---');
    for (const block of result.blocks.slice(0, 20)) {
      console.log(
        `${block.id}  x=${String(block.x).padStart(6)}% y=${String(block.y).padStart(6)}% w=${String(
          block.w
        ).padStart(5)}% h=${String(block.h).padStart(5)}%  field=${block.field || '-'}  label="${block.label}"`
      );
    }
    fs.writeFileSync(
      path.join(path.dirname(path.resolve(target)), 'image-template.json'),
      JSON.stringify(result, null, 2),
      'utf8'
    );
  }
  app.exit(result.ok ? 0 : 1);
});
