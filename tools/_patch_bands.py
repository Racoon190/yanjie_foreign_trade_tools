import io

p = 'electron/image-template.js'
s = io.open(p, encoding='utf-8').read()

start = s.index("  // 行投影 → 文字行带")
end = s.index("  // 太扁太长、四周几乎没墨的块扔掉（表格框线残留）")
new_block = '''  // 行投影：先按「零间隙」切出最细的墨迹行，再用中位行高决定合并阈值。
  // 直接拿行带自身高度当阈值会越吞越大（整页最后并成一块），所以必须两遍。
  const rowOn = new Uint8Array(ah);
  for (let y = 0; y < ah; y += 1) {
    let count = 0;
    for (let x = 0; x < aw; x += 1) count += ink[y * aw + x];
    rowOn[y] = count >= 2 ? 1 : 0;
  }

  const runs = [];
  let y = 0;
  while (y < ah) {
    if (!rowOn[y]) {
      y += 1;
      continue;
    }
    const start = y;
    while (y < ah && rowOn[y]) y += 1;
    runs.push({ y0: start, y1: y });
  }
  if (!runs.length) return [];
  const runHeights = runs.map((run) => run.y1 - run.y0).sort((a, b) => a - b);
  const lineHeight = runHeights[Math.floor(runHeights.length / 2)] || 6;
  const gapTolerance = Math.max(1, Math.round(lineHeight * 0.55));

  const bands = [];
  for (const run of runs) {
    const last = bands[bands.length - 1];
    if (last && run.y0 - last.y1 <= gapTolerance && run.y1 - last.y0 <= lineHeight * 2.2) {
      last.y1 = run.y1;
    } else {
      bands.push({ y0: run.y0, y1: run.y1 });
    }
  }

  const boxes = [];
  for (const band of bands) {
    const height = band.y1 - band.y0;
    if (height < 2) continue;
    // 行带内找墨迹列：列间隙超过 1.4 倍行高才当成「另一格」
    const active = new Uint8Array(aw);
    for (let x = 0; x < aw; x += 1) {
      let hit = 0;
      for (let yy = band.y0; yy < band.y1; yy += 1) hit += ink[yy * aw + x];
      active[x] = hit > 0 ? 1 : 0;
    }
    const minGap = Math.max(4, Math.round(lineHeight * 1.1));
    let x = 0;
    while (x < aw) {
      if (!active[x]) {
        x += 1;
        continue;
      }
      const x0 = x;
      let lastInk = x;
      let gap = 0;
      while (x < aw) {
        if (active[x]) {
          lastInk = x;
          gap = 0;
        } else {
          gap += 1;
          if (gap > minGap) break;
        }
        x += 1;
      }
      const x1 = lastInk + 1;
      if (x1 - x0 >= 4) boxes.push({ x0, x1, y0: band.y0, y1: band.y1 });
    }
  }

'''

s = s[:start] + new_block + s[end:]
io.open(p, 'w', encoding='utf-8', newline='\n').write(s)
print('bands rewritten')
