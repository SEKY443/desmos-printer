// The training set for the line-identity model: every pair of loose ends the page would weigh, on pictures whose true
// strokes are known. usage: node linkset.mjs <folder of pNNN.{map2,rgba,json}> <out prefix> [every nth picture ...]
//   writes <out>.crops (uint8, CH x N x N each), <out>.json { label, pic, num, rule }
import fs from "node:fs";
import { looseStrokes } from "../js/lines/trace.js";
import { linkStrokes } from "../js/lines/join.js";
import { distanceTo } from "../js/shared/raster.js";
import { pairCrop, pairNumbers, N, CH } from "../js/lines/join-judge.js";
const [dir, out] = process.argv.slice(2), BLOCKS = process.env.BLOCKS === "1"; // BLOCKS=1: also pNNN.blk, on a 7th plane
const turn = (a, b) => Math.abs(Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]));

/** True strokes with a point every px, each cut at its sharp corners: [{ pts, line }] (line: the uncut stroke). */
function truth(strokes) {
  const res = [];
  strokes.forEach((p, line) => {
    const s = [0], q = [];
    for (let i = 1; i < p.length; i++) s.push(s[i - 1] + Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]));
    for (let t = 0, j = 0; t <= s[s.length - 1]; t++) { while (j + 1 < s.length - 1 && s[j + 1] < t) j++; const f = (t - s[j]) / (s[j + 1] - s[j] || 1); q.push([p[j][0] + (p[j + 1][0] - p[j][0]) * f, p[j][1] + (p[j + 1][1] - p[j][1]) * f]); }
    const T = q.map((_, i) => (i < 4 || i >= q.length - 4 ? 0 : turn([q[i][0] - q[i - 4][0], q[i][1] - q[i - 4][1]], [q[i + 4][0] - q[i][0], q[i + 4][1] - q[i][1]]))), c = [0];
    for (let i = 4; i < q.length - 4; i++) if (T[i] > 0.87 && T.slice(i - 4, i + 5).every((t) => t <= T[i]) && i - c[c.length - 1] > 4) c.push(i);
    c.push(q.length - 1);
    for (let i = 1; i < c.length; i++) { const r = q.slice(c[i - 1], c[i] + 1); if (r.length > 3) res.push({ pts: r, line }); }
  });
  return res;
}

const label = [], pic = [], num = [], rule = [], srcs = [], fd = fs.openSync(out + ".crops", "w");
for (const f of fs.readdirSync(dir).filter((f) => /^p\d+\.json$/.test(f)).sort()) {
  const { w, h, src, strokes } = JSON.parse(fs.readFileSync(`${dir}/${f}`)), k = `${dir}/${f.slice(0, -5)}`;
  const blk = BLOCKS ? new Uint8Array(fs.readFileSync(k + ".blk")) : null, map = new Uint8Array(fs.readFileSync(k + ".map2")), rgba = new Uint8Array(fs.readFileSync(k + ".rgba")), L = truth(strokes), grid = new Map();
  L.forEach((l, id) => l.pts.forEach((p, i) => { const c = (Math.floor(p[1]) >> 2) * 9999 + (Math.floor(p[0]) >> 2); if (!grid.has(c)) grid.set(c, []); grid.get(c).push([p[0], p[1], id, i]); }));
  // the true line an end lies on: most of its last px (2 to 14 in), and where along that line, heading which way
  const place = (e, S) => {
    const p = S[e.i].pts, n = p.length, votes = new Map();
    for (let q = Math.min(2, n - 2); q < Math.min(n, 14); q++) {
      const [x, y] = e.e ? p[n - 1 - q] : p[q], best = new Map();
      for (let Y = -1; Y <= 1; Y++) for (let X = -1; X <= 1; X++) for (const t of grid.get(((Math.floor(y) >> 2) + Y) * 9999 + (Math.floor(x) >> 2) + X) || []) { const d = Math.hypot(t[0] - x, t[1] - y); if (d < 3 && d < (best.get(t[2])?.[0] ?? 9)) best.set(t[2], [d, t[3]]); }
      for (const [id, [d, at]] of best) { if (!votes.has(id)) votes.set(id, []); votes.get(id).push([q, d, at]); }
    }
    let win = null, ws = 0;
    for (const [id, v] of votes) { const s = v.reduce((t, r) => t + 1.5 - r[1] / 3, 0); if (s > ws) { ws = s; win = [id, v]; } }
    const need = Math.min(n, 14) - Math.min(2, n - 2);
    if (!win || win[1].length < 0.6 * need || win[1].length < 2) return null;
    const v = win[1], way = Math.sign(v[0][2] - v[v.length - 1][2]);
    return way ? { id: win[0], at: v[0][2], way } : null;
  };
  let n = 0;
  const dist = distanceTo(map.map((v) => (v >= 128 ? 0 : 1)), w, h);
  linkStrokes(looseStrokes(map, w, h, dist), map, w, h, dist, { junctions: true, maxTurn: 1.3, onPairs: (pairs, S) => {
    const pl = new Map(), get = (e) => { const key = 2 * e.i + (e.e ? 1 : 0); if (!pl.has(key)) pl.set(key, place(e, S)); return pl.get(key); };
    for (const p of pairs) {
      const A = get(p.a), B = get(p.b);
      if (!A || !B) continue; // one of them is on no known line: no answer
      let y = 0;
      if (A.id === B.id) { if (A.way === B.way || (B.at - A.at) * A.way < -6 || Math.abs(B.at - A.at) > 1.6 * p.g + 10) continue; y = 1; } else if (L[A.id].line === L[B.id].line) continue; // either side of a corner
      const buf = new Uint8Array((CH + (blk ? 1 : 0)) * N * N);
      pairCrop(p, S, rgba, map, w, h, buf, 0, blk); fs.writeSync(fd, buf);
      label.push(y); pic.push(srcs.length); num.push(pairNumbers(p, S).map((v) => +v.toFixed(3))); rule.push(+p.c.toFixed(3)); n++;
    }
  } });
  srcs.push(src);
  console.log(f, n, "pairs");
}
fs.writeFileSync(out + ".json", JSON.stringify({ label, pic, num, rule, srcs }));
console.log(label.length, "pairs,", label.filter(Boolean).length, "of them one line");
