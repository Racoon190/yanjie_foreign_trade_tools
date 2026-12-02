/* 把猫头鹰扩展整理成可直接装进 Chrome 的目录 + zip，并生成一键打开安装页的 bat */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
const src = path.join(root, 'extensions', 'owl-translate');
const dist = path.join(root, 'dist');
const outDir = path.join(dist, 'owl-translate');

function rimraf(target) {
  if (fs.existsSync(target)) fs.rmSync(target, { recursive: true, force: true });
}

rimraf(outDir);
fs.mkdirSync(dist, { recursive: true });
fs.cpSync(src, outDir, { recursive: true });

const pkg = JSON.parse(fs.readFileSync(path.join(src, 'manifest.json'), 'utf8'));

// bat 一律用 ASCII，避免 cmd 的代码页把中文变成乱码
const bat = [
  '@echo off',
  'setlocal',
  'set "EXT=%~dp0owl-translate"',
  'echo.',
  'echo   Owl Live Translate / owl-translate',
  'echo   ---------------------------------',
  'echo   Step 1: Chrome opens chrome://extensions',
  'echo   Step 2: turn on "Developer mode" (top right)',
  'echo   Step 3: click "Load unpacked" and pick this folder:',
  'echo          %EXT%',
  'echo   Step 4: open web.whatsapp.com - the owl bar shows above the composer',
  'echo.',
  'start "" "%EXT%"',
  'start "" chrome.exe "chrome://extensions"',
  'pause',
  ''
].join('\r\n');

fs.writeFileSync(path.join(dist, 'install-owl-to-chrome.bat'), bat, 'ascii');

// zip 供发给别人或备份
const zipPath = path.join(dist, `owl-translate-${pkg.version}.zip`);
rimraf(zipPath);
try {
  execFileSync(
    'powershell',
    ['-NoProfile', '-Command', `Compress-Archive -Path "${outDir}" -DestinationPath "${zipPath}" -Force`],
    { stdio: 'ignore' }
  );
} catch (error) {
  console.log('zip skipped:', error.message);
}

console.log('owl extension packaged:', outDir);
console.log('installer:', path.join(dist, 'install-owl-to-chrome.bat'));
if (fs.existsSync(zipPath)) console.log('zip:', zipPath);
