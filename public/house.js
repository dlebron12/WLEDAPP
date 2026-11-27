// Placing preview lights along lines: used by the house preview on Controls and the
// "My House" editor in Settings. A line is a list of points [[x, y], …]; lights are shared
// between lines by length and spaced evenly along each, with the first and last light on the ends.
const HouseGeo = (() => {
  const lineLength = (line) => line.slice(1).reduce((sum, p, i) => sum + Math.hypot(p[0] - line[i][0], p[1] - line[i][1]), 0);

  function pointsAlong(line, count) {
    if (line.length === 1) return Array.from({ length: count }, () => [...line[0]]);
    const segs = line.slice(1).map((p, i) => ({ a: line[i], b: p, len: Math.hypot(p[0] - line[i][0], p[1] - line[i][1]) }));
    const total = segs.reduce((sum, sg) => sum + sg.len, 0);
    return Array.from({ length: count }, (_, k) => {
      let d = count === 1 ? total / 2 : (total * k) / (count - 1);
      let sg = null;
      for (const x of segs) { if (d <= x.len) { sg = x; break; } d -= x.len; }
      if (!sg) { sg = segs[segs.length - 1]; d = sg.len; } // rounding left us just past the end: use the end
      const t = sg.len ? Math.min(1, d / sg.len) : 0;
      return [sg.a[0] + (sg.b[0] - sg.a[0]) * t, sg.a[1] + (sg.b[1] - sg.a[1]) * t];
    });
  }

  // `count` points spread over all the lines (lines with fewer than 2 points are skipped).
  function distribute(lines, count) {
    const usable = lines.filter((l) => l.length >= 2 && lineLength(l) > 0);
    if (!usable.length) return [];
    const lens = usable.map(lineLength);
    const total = lens.reduce((a, b) => a + b, 0);
    const counts = lens.map((l) => Math.round((count * l) / total));
    // Make them add up to exactly `count`: adjust the longest line.
    const longest = lens.indexOf(Math.max(...lens));
    counts[longest] += count - counts.reduce((a, b) => a + b, 0);
    return usable.flatMap((line, i) => pointsAlong(line, Math.max(0, counts[i])));
  }

  return { lineLength, pointsAlong, distribute };
})();
