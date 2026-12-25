// One pen stroke bends one way only: a hand draws a line in one sweep, and a line that bends back the other way (an S)
// or turns sharply is two strokes. So each traced line is cut into the fewest sweeps, and every sweep is redrawn so
// that its heading only ever turns to one side: small wobbles go, the shape stays within tol px.
//   sweeps(pts, tol) -> [{ pts, from, to }]   (pts about 1 px apart; from / to: indices in the input's own arc length)

/** Points 1 px apart (nearly: an even division of the length). */
function evenly(p) {
  const s = [0];
  for (let i = 1; i < p.length; i++) s.push(s[i - 1] + Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]));
  const L = s[s.length - 1], n = Math.max(1, Math.round(L)), out = [];
  for (let k = 0, j = 0; k <= n; k++) { const t = (L * k) / n; while (j + 2 < s.length && s[j + 1] < t) j++; const f = (t - s[j]) / (s[j + 1] - s[j] || 1); out.push([p[j][0] + (p[j + 1][0] - p[j][0]) * f, p[j][1] + (p[j + 1][1] - p[j][1]) * f]); }
  return out;
}

/** The nearest never-falling sequence (least squares; pool adjacent violators). */
function rising(v) {
  const m = [], c = [];
  for (const x of v) { let a = x, k = 1; while (m.length && m[m.length - 1] > a) { a = (a * k + m[m.length - 1] * c[c.length - 1]) / (k + c[c.length - 1]); k += c.pop(); m.pop(); } m.push(a); c.push(k); }
  return m.flatMap((a, i) => new Array(c[i]).fill(a));
}

/** A running mean over 2r + 1 values: a rising sequence stays rising. */
function mean(v, r) {
  const n = v.length, s = [0];
  for (const x of v) s.push(s[s.length - 1] + x);
  return v.map((_, i) => { const k = Math.min(r, i, n - 1 - i); return (s[i + k + 1] - s[i - k]) / (2 * k + 1); });
}

/** pts redrawn as one sweep to the left or the right, whichever is nearer: { pts, dev (px, the most any point moved) }. */
export function oneSweep(p) {
  const n = p.length - 1;
  if (n < 3) return { pts: p, dev: 0 };
  const a = [];
  for (let i = 0; i < n; i++) { let t = Math.atan2(p[i + 1][1] - p[i][1], p[i + 1][0] - p[i][0]); if (i) t = a[i - 1] + Math.atan2(Math.sin(t - a[i - 1]), Math.cos(t - a[i - 1])); a.push(t); }
  const step = p.slice(1).reduce((s, q, i) => s + Math.hypot(q[0] - p[i][0], q[1] - p[i][1]), 0) / n, soft = Math.max(2, Math.round(n / 10));
  let best = null;
  for (const side of [1, -1]) {
    const h = mean(mean(rising(mean(a, 2).map((t) => side * t)), soft), Math.max(1, soft >> 1)), q = [p[0].slice()];
    for (let i = 0; i < n; i++) q.push([q[i][0] + step * Math.cos(side * h[i]), q[i][1] + step * Math.sin(side * h[i])]);
    // turned and scaled to end where the line ends (this keeps it a sweep to one side)
    const u = [q[n][0] - q[0][0], q[n][1] - q[0][1]], v = [p[n][0] - p[0][0], p[n][1] - p[0][1]], uu = u[0] ** 2 + u[1] ** 2, vv = v[0] ** 2 + v[1] ** 2;
    let r;
    if (uu > 16 && vv > 16) { const c = (u[0] * v[0] + u[1] * v[1]) / uu, s = (u[0] * v[1] - u[1] * v[0]) / uu; r = q.map(([x, y]) => { const X = x - p[0][0], Y = y - p[0][1]; return [p[0][0] + c * X - s * Y, p[0][1] + s * X + c * Y]; }); }
    else r = q.map(([x, y], i) => [x + ((v[0] - u[0]) * i) / n, y + ((v[1] - u[1]) * i) / n]); // a closed line
    let dev = 0;
    for (let i = 0; i <= n; i++) dev = Math.max(dev, Math.hypot(r[i][0] - p[i][0], r[i][1] - p[i][1]));
    if (!best || dev < best.dev) best = { pts: r, dev };
  }
  return best;
}

export function sweeps(pts, tol, least = 8) {
  least = Math.round(least);
  const p = evenly(pts), n = p.length - 1, out = [];
  // the longest sweep from here that stays within tol, again and again; then each cut moved to where both sides fit best
  const fits = (a, b) => oneSweep(p.slice(a, b + 1)).dev <= tol;
  const cuts = [0];
  while (cuts[cuts.length - 1] < n) {
    const a = cuts[cuts.length - 1];
    if (n - a <= least || fits(a, n)) { cuts.push(n); break; }
    let lo = Math.min(n, a + least), hi = n;
    while (hi - lo > 2) { const m = (lo + hi) >> 1; if (fits(a, m)) lo = m; else hi = m; }
    cuts.push(n - lo < least ? Math.max(a + least, n - least) : lo);
  }
  for (let k = 1; k + 1 < cuts.length; k++) {
    let best = cuts[k], bd = Infinity;
    const lo = cuts[k - 1] + least, hi = cuts[k], step = Math.max(1, Math.round((hi - lo) / 24));
    for (let c = hi; c >= lo; c -= step) { const d = Math.max(oneSweep(p.slice(cuts[k - 1], c + 1)).dev, oneSweep(p.slice(c, cuts[k + 1] + 1)).dev); if (d < bd) { bd = d; best = c; } }
    cuts[k] = best;
  }
  // a stubby first or last sweep that swings right off the line's way is no stroke: the hook a line gets where it runs
  // into another one, or the last pixels of its tip. It goes on straight instead
  const way = (a, b) => Math.atan2(p[b][1] - p[a][1], p[b][0] - p[a][0]), off = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b))), short = 1.6 * least;
  if (cuts.length > 2 && cuts[1] <= short && off(way(0, cuts[1]), way(cuts[1], Math.min(n, cuts[1] + least))) > 0.6) cuts.shift();
  if (cuts.length > 2 && n - cuts[cuts.length - 2] <= short && off(way(cuts[cuts.length - 2], n), way(Math.max(0, cuts[cuts.length - 2] - least), cuts[cuts.length - 2])) > 0.6) cuts.pop();
  for (let k = 0; k + 1 < cuts.length; k++) if (cuts[k + 1] > cuts[k]) out.push({ pts: oneSweep(p.slice(cuts[k], cuts[k + 1] + 1)).pts, from: cuts[k], to: cuts[k + 1] });
  return out;
}
