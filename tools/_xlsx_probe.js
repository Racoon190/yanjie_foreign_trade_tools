const fs = require('fs');
const path = require('path');

const dir = process.argv[2];
const shared = fs.readFileSync(path.join(dir, 'xl', 'sharedStrings.xml'), 'utf8');
const sheet = fs.readFileSync(path.join(dir, 'xl', 'worksheets', 'sheet1.xml'), 'utf8');

const strings = [];
const si = /<si>([\s\S]*?)<\/si>/g;
let m;
while ((m = si.exec(shared)) !== null) {
  strings.push((m[1].match(/<t[^>]*>([\s\S]*?)<\/t>/g) || []).map((t) => t.replace(/<[^>]+>/g, '')).join(''));
}

const cells = [];
const cellRe = /<c[^>]*?(?:t="([^"]*)")?[^>]*>([\s\S]*?)<\/c>/g;
while ((m = cellRe.exec(sheet)) !== null) {
  const type = m[1];
  const inner = m[2] || '';
  const v = (inner.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
  if (v == null) {
    const inline = (inner.match(/<t[^>]*>([\s\S]*?)<\/t>/) || [])[1];
    if (inline) cells.push(inline);
    continue;
  }
  if (type === 's') cells.push(strings[Number(v)] || '');
  else cells.push(v);
}

console.log(JSON.stringify({
  sharedSize: shared.length,
  siCount: strings.length,
  firstStrings: strings.slice(0, 6),
  cells: cells.length,
  text: cells.join(' | ').slice(0, 400),
  total: cells.join(' | ').length,
}, null, 2));
