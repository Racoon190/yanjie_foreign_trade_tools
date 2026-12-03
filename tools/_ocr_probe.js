const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const script = path.join(os.tmpdir(), 'yanjie-ocr.ps1');
const out = path.join(os.tmpdir(), 'yj-ocr-test.json');
const r = spawnSync('powershell.exe', ['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script, path.resolve('screenshots/quote.png'), out], { encoding: 'utf8' });
console.log('status', r.status);
console.log('stdout', (r.stdout||'').slice(0,400));
console.log('stderr', (r.stderr||'').slice(0,800));
try { const j = JSON.parse(fs.readFileSync(out,'utf8')); console.log('words', j.length, JSON.stringify(j.slice(0,5))); } catch (e) { console.log('read err', e.message); }
