// Tracing: the line map -> strokes -> one smooth curve per stroke, at the line's own width and colour.
//   judgedStrokes(map, w, h, judge, opts) -> strokes, their pieces put together by the line-identity model
//   traceLines(map, rgba, w, h, opts) -> { svg, stats }
//     map: 0-255, 255 = line; rgba: the picture (the lines' colours); opts.given: judgedStrokes' result (left out: the
//     tracer joins pieces by rule); opts.detail: how much the picture has to see in each place (detail.js)
// Where there is little to see, lines are smoothed into confident one-way sweeps and stray bits go; where there is much
// (eyes, hair, lace) fine lines follow the drawing closely and stay apart.

import { distanceTo } from "../shared/raster.js";
import { edgeStrokes } from "./edges.js";
import { sweeps } from "./sweeps.js";
import { linkStrokes, linkStrokesJudged } from "./join.js";
import { fitStroke } from "../shared/strokes.js";

const NB = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];

// ---------- fitting ----------

function resample(pts, step = 1) {
  const out = [pts[0]];
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    let [x0, y0] = pts[i - 1];
    const [x1, y1] = pts[i];
    let d = Math.hypot(x1 - x0, y1 - y0);
    while (acc + d >= step) {
      const t = (step - acc) / d;
      x0 += (x1 - x0) * t; y0 += (y1 - y0) * t; d = Math.hypot(x1 - x0, y1 - y0); acc = 0;
      out.push([x0, y0]);
    }
    acc += d;
  }
  const e = pts[pts.length - 1], o = out[out.length - 1];
  if (Math.hypot(o[0] - e[0], o[1] - e[1]) > 0.3) out.push(e);
  return out;
}
function smooth(pts, sigma) {
  if (pts.length < 5 || sigma <= 0) return pts;
  const r = Math.ceil(2.5 * sigma), k = [];
  for (let i = -r; i <= r; i++) k.push(Math.exp(-(i * i) / (2 * sigma * sigma)));
  return pts.map((p, i) => {
    if (i === 0 || i === pts.length - 1) return p;
    let sx = 0, sy = 0, sw = 0;
    for (let j = -r; j <= r; j++) { const q = pts[Math.min(pts.length - 1, Math.max(0, i + j))], kk = k[j + r]; sx += q[0] * kk; sy += q[1] * kk; sw += kk; }
    return [sx / sw, sy / sw];
  });
}
const angOf = (a, b) => Math.atan2(b[1] - a[1], b[0] - a[0]);
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

/** Join pending strokes end to end (in place: a joined stroke's partner becomes null). Each { raw, cuts, colour, w }. */
/** Whether the line map has ink all along the segment a -> b (a join or extension only where the drawing has a line). */
function inkAlong(map, w, h, a, b) {
  const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) * 2));
  for (let k = 0; k <= n; k++) {
    const x = Math.floor(a[0] + ((b[0] - a[0]) * k) / n), y = Math.floor(a[1] + ((b[1] - a[1]) * k) / n);
    if (x < 0 || y < 0 || x >= w || y >= h || map[y * w + x] < 100) return false;
  }
  return true;
}

function joinPending(pend, { angle = 30, w = 0, map = null, h = 0 } = {}) {
  const dirAt = (p, atEnd) => {
    const n = p.length, k = Math.min(n - 1, 6);
    const a = atEnd ? p[n - 1] : p[0], b = atEnd ? p[n - 1 - k] : p[k];
    const l = Math.hypot(a[0] - b[0], a[1] - b[1]) || 1;
    return [(a[0] - b[0]) / l, (a[1] - b[1]) / l]; // pointing out of the stroke
  };
  const cosMax = Math.cos((angle * Math.PI) / 180);
  for (let changed = true, guard = 0; changed && guard < 8; guard++) {
    changed = false;
    const ends = [];
    pend.forEach((p, i) => { if (p && p.raw.length >= 3) for (const atEnd of [false, true]) ends.push({ i, atEnd, pt: atEnd ? p.raw[p.raw.length - 1] : p.raw[0], dir: dirAt(p.raw, atEnd) }); });
    const cell = 12, grid = new Map(), key = (x, y) => `${Math.floor(x / cell)},${Math.floor(y / cell)}`;
    ends.forEach((e, k) => { const kk = key(e.pt[0], e.pt[1]); if (!grid.has(kk)) grid.set(kk, []); grid.get(kk).push(k); });
    const cands = [];
    ends.forEach((e, k) => {
      const cx = Math.floor(e.pt[0] / cell), cy = Math.floor(e.pt[1] / cell);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) for (const m of grid.get(`${cx + dx},${cy + dy}`) || []) {
        if (m <= k) continue;
        const f = ends[m], A = pend[e.i], B = pend[f.i];
        if (e.i === f.i || A.colour !== B.colour) continue;
        const wMax = Math.max(A.w, B.w), wMin = Math.min(A.w, B.w);
        if (wMax > 1.8 * wMin + 1) continue;
        const gx = f.pt[0] - e.pt[0], gy = f.pt[1] - e.pt[1], g = Math.hypot(gx, gy);
        if (g > Math.max(4, 1.5 * wMax + 2)) continue;
        if (map && !inkAlong(map, w, h, e.pt, f.pt)) continue; // a gap in the drawing stays a gap
        // head on: the two ends point at each other, and the gap runs along them
        if (-(e.dir[0] * f.dir[0] + e.dir[1] * f.dir[1]) < cosMax) continue;
        if (g > 1.5 && (e.dir[0] * gx + e.dir[1] * gy) / g < cosMax - 0.15) continue;
        cands.push({ k, m, g });
      }
    });
    cands.sort((a, b) => a.g - b.g);
    const used = new Set();
    for (const { k, m } of cands) {
      const e = ends[k], f = ends[m];
      if (used.has(e.i) || used.has(f.i) || !pend[e.i] || !pend[f.i]) continue;
      used.add(e.i); used.add(f.i);
      const A = pend[e.i], B = pend[f.i];
      // A ends at e, B starts at f: reverse where needed
      const a = e.atEnd ? A.raw : A.raw.slice().reverse(), aCuts = e.atEnd ? A.cuts : A.cuts.map((c) => A.raw.length - 1 - c);
      const b = f.atEnd ? B.raw.slice().reverse() : B.raw, bCuts = f.atEnd ? B.cuts.map((c) => B.raw.length - 1 - c) : B.cuts;
      const lenA = a.reduce((s, q, j) => (j ? s + Math.hypot(q[0] - a[j - 1][0], q[1] - a[j - 1][1]) : 0), 0);
      const lenB = b.reduce((s, q, j) => (j ? s + Math.hypot(q[0] - b[j - 1][0], q[1] - b[j - 1][1]) : 0), 0);
      pend[e.i] = { g: A.g >= 0 ? A.g : B.g, raw: a.concat(b), cuts: aCuts.concat(bCuts.map((c) => c + a.length)), colour: A.colour, w: (A.w * lenA + B.w * lenB) / Math.max(1, lenA + lenB) };
      pend[f.i] = null;
      changed = true;
    }
  }
}

/**
 * Ends that stop just short of another line (where two lines meet: a hair tip, a T, a fork; the walk stops early
 * in the merged ink there, and trimming takes a little more) are drawn on until they touch it: the nearest point of
 * another stroke ahead of the end (within 60 degrees of its heading), at most about two line widths away.
 */
/**
 * Free ends drawn on to where the ink really ends: thinning eats the last pixels of a line (most at a tapered tip),
 * so each end goes on along its own direction while the line map still has ink there, up to a few line widths.
 */
function extendEnds(pend, map, w, h) {
  // (a tapered tip fades: faint ink counts here)
  const inkAt = (x, y) => x >= 0 && y >= 0 && x < w && y < h && map[Math.floor(y) * w + Math.floor(x)] >= 60;
  for (const p of pend) {
    if (!p || p.raw.length < 4) continue;
    const closed = Math.hypot(p.raw[0][0] - p.raw[p.raw.length - 1][0], p.raw[0][1] - p.raw[p.raw.length - 1][1]) < 1.5;
    if (closed) continue;
    for (const atEnd of [false, true]) {
      const n = p.raw.length, e = atEnd ? p.raw[n - 1] : p.raw[0], b = atEnd ? p.raw[Math.max(0, n - 6)] : p.raw[Math.min(n - 1, 5)];
      let hx = e[0] - b[0], hy = e[1] - b[1];
      const hl = Math.hypot(hx, hy) || 1; hx /= hl; hy /= hl;
      const maxL = 2 * p.w + 4;
      let L = 0;
      while (L + 0.5 <= maxL && inkAt(e[0] + hx * (L + 0.5), e[1] + hy * (L + 0.5))) L += 0.5;
      // stop half a line width short of the ink's edge: the round cap covers the rest
      L = Math.max(0, L - 0.25 * p.w);
      if (L < 0.75) continue;
      const q = [e[0] + hx * L, e[1] + hy * L];
      if (atEnd) p.raw.push(q); else { p.raw.unshift(q); p.cuts = p.cuts.map((c) => c + 1); }
    }
  }
}

function snapEnds(pend, map = null, w = 0, h = 0) {
  const cell = 8, grid = new Map(), key = (x, y) => `${Math.floor(x / cell)},${Math.floor(y / cell)}`;
  pend.forEach((p, s) => { if (p) p.raw.forEach((q, i) => { const k = key(q[0], q[1]); if (!grid.has(k)) grid.set(k, []); grid.get(k).push([s, i]); }); });
  const adds = [];
  pend.forEach((p, s) => {
    if (!p || p.raw.length < 4) return;
    for (const atEnd of [false, true]) {
      const n = p.raw.length, e = atEnd ? p.raw[n - 1] : p.raw[0], b = atEnd ? p.raw[Math.max(0, n - 6)] : p.raw[Math.min(n - 1, 5)];
      let hx = e[0] - b[0], hy = e[1] - b[1];
      const hl = Math.hypot(hx, hy) || 1; hx /= hl; hy /= hl;
      const R = Math.max(4, 2 * p.w + 2);
      let best = null, bd = R;
      const cx = Math.floor(e[0] / cell), cy = Math.floor(e[1] / cell);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) for (const [t, i] of grid.get(`${cx + dx},${cy + dy}`) || []) {
        if (t === s) continue;
        const q = pend[t].raw[i], vx = q[0] - e[0], vy = q[1] - e[1], d = Math.hypot(vx, vy);
        if (d >= bd || d < 0.5) continue;
        if ((vx * hx + vy * hy) / d < 0.5) continue; // ahead of the end, not beside or behind it
        if (map && !inkAlong(map, w, h, e, q)) continue; // only along ink the drawing has
        best = q; bd = d;
      }
      if (best) adds.push([s, atEnd, best]);
    }
  });
  for (const [s, atEnd, q] of adds) {
    const p = pend[s];
    if (atEnd) p.raw.push([q[0], q[1]]); else { p.raw.unshift([q[0], q[1]]); p.cuts = p.cuts.map((c) => c + 1); }
  }
}


// ---------- skeleton tracing: the line map thinned to its centrelines ----------

/** Zhang-Suen thinning of a binary image (1 = ink): the ink worn down to one-pixel-wide centrelines, loops kept. */
function thinMap(bin, w, h) {
  const a = bin.slice(), del = [];
  const P = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : a[y * w + x]);
  for (let changed = true, it = 0; changed && it < 100; it++) {
    changed = false;
    for (const pass of [0, 1]) {
      del.length = 0;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        if (!a[y * w + x]) continue;
        const p2 = P(x, y - 1), p3 = P(x + 1, y - 1), p4 = P(x + 1, y), p5 = P(x + 1, y + 1), p6 = P(x, y + 1), p7 = P(x - 1, y + 1), p8 = P(x - 1, y), p9 = P(x - 1, y - 1);
        const B = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
        if (B < 2 || B > 6) continue;
        const seq = [p2, p3, p4, p5, p6, p7, p8, p9, p2];
        let A = 0;
        for (let k = 0; k < 8; k++) if (!seq[k] && seq[k + 1]) A++;
        if (A !== 1) continue;
        if (pass === 0 ? p2 * p4 * p6 || p4 * p6 * p8 : p2 * p4 * p8 || p2 * p6 * p8) continue;
        del.push(y * w + x);
      }
      for (const i of del) a[i] = 0;
      if (del.length) changed = true;
    }
  }
  return a;
}

/**
 * The ink evened out before thinning (in place): where strokes run together the ink is ragged and has pinholes, and
 * the centreline then zigzags round them and grows ticks. Small holes are filled, and inside thick ink the edge is
 * taken from a lightly blurred map (thin lines keep their own pixels: a blur would break them).
 */
function evenInk(bin, map, w, h) {
  const n = w * h, k = [1, 4, 6, 4, 1], tmp = new Float32Array(n), blur = new Float32Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let a = 0; for (let d = -2; d <= 2; d++) a += k[d + 2] * map[y * w + Math.min(w - 1, Math.max(0, x + d))]; tmp[y * w + x] = a / 16; }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let a = 0; for (let d = -2; d <= 2; d++) a += k[d + 2] * tmp[Math.min(h - 1, Math.max(0, y + d)) * w + x]; blur[y * w + x] = a / 16; }
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = bin[i] ? 0 : 1;
  const d = distanceTo(out, w, h), core = new Uint8Array(n); // core: well inside thick ink (about 5 px and wider)
  for (let i = 0; i < n; i++) core[i] = d[i] >= 2.5 ? 1 : 0;
  const near = distanceTo(core, w, h);
  for (let i = 0; i < n; i++) if (near[i] <= 4) bin[i] = blur[i] >= 128 ? 1 : 0;
  // pinholes: patches of paper (4-connected) of up to 14 px wholly inside ink
  const seen = new Uint8Array(n), st = [];
  for (let s0 = 0; s0 < n; s0++) {
    if (bin[s0] || seen[s0]) continue;
    const px = [];
    seen[s0] = 1; st.push(s0);
    while (st.length) {
      const i = st.pop(), x = i % w;
      if (px.length <= 14) px.push(i);
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) if (j >= 0 && j < n && !bin[j] && !seen[j]) { seen[j] = 1; st.push(j); }
    }
    if (px.length <= 14) for (const i of px) bin[i] = 1;
  }
}

/**
 * Strokes from the line map's skeleton: the centrelines between junctions and ends (and closed loops: the circle of
 * an iris), short spurs off a thick line pruned, and at each junction the two branches that run on most smoothly
 * (within 40 degrees) joined into one stroke, as a pen would have drawn them.
 */
function skeletonStrokes(map, w, h, dist) {
  const n = w * h, bin = new Uint8Array(n);
  for (let i = 0; i < n; i++) bin[i] = map[i] >= 128 ? 1 : 0;
  // a blurred patch is no line: a patch of ink is kept only when part of it is sure (map >= 200, at least a few
  // pixels or 5 % of it); a patch that is all uncertain grey (a smudge where the line model hesitated) goes
  {
    const seen = new Uint8Array(n), st = [];
    for (let s0 = 0; s0 < n; s0++) {
      if (!bin[s0] || seen[s0]) continue;
      const px = [];
      let sure = 0;
      seen[s0] = 1; st.push(s0);
      while (st.length) {
        const i = st.pop(), x = i % w, y = (i - x) / w;
        px.push(i); if (map[i] >= 200) sure++;
        for (const [dx, dy] of NB) { const X = x + dx, Y = y + dy; if (X >= 0 && Y >= 0 && X < w && Y < h && bin[Y * w + X] && !seen[Y * w + X]) { seen[Y * w + X] = 1; st.push(Y * w + X); } }
      }
      if (sure < Math.max(3, 0.05 * px.length)) for (const i of px) bin[i] = 0;
    }
  }
  evenInk(bin, map, w, h);
  const sk = thinMap(bin, w, h);
  // one pixel wide in the 8-connected sense: thinning leaves diagonal runs two pixels thick (stair steps), which
  // read as false junctions and cut a circle into pieces; a pixel whose removal keeps everything connected (Yokoi's
  // 8-connectivity number 1) and that is not a line end goes
  const at8 = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : sk[y * w + x]);
  for (let pass = 0; pass < 3; pass++) {
    let removed = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!sk[i]) continue;
      // x1..x8: E, NE, N, NW, W, SW, S, SE
      const r = [at8(x + 1, y), at8(x + 1, y - 1), at8(x, y - 1), at8(x - 1, y - 1), at8(x - 1, y), at8(x - 1, y + 1), at8(x, y + 1), at8(x + 1, y + 1)];
      const B = r.reduce((a, v) => a + v, 0);
      if (B < 2) continue;
      const nb = r.map((v) => 1 - v);
      let c8 = 0;
      for (const k of [0, 2, 4, 6]) c8 += nb[k] - nb[k] * nb[(k + 1) % 8] * nb[(k + 2) % 8];
      if (c8 === 1) { sk[i] = 0; removed++; }
    }
    if (!removed) break;
  }
  const nbOf = (i) => { const x = i % w, y = (i - x) / w, out = []; for (const [dx, dy] of NB) { const X = x + dx, Y = y + dy; if (X >= 0 && Y >= 0 && X < w && Y < h && sk[Y * w + X]) out.push(Y * w + X); } return out; };
  const deg = new Uint8Array(n);
  if (globalThis.__fnDebug) globalThis.__fnDebug.sk = sk;
  for (let i = 0; i < n; i++) if (sk[i]) deg[i] = nbOf(i).length;
  const isNode = (i) => sk[i] && deg[i] !== 2;
  // edges: from each node along degree-2 pixels to the next node
  const edges = [], used = new Set(), ekey = (a, b) => (a < b ? a * n + b : b * n + a);
  for (let i = 0; i < n; i++) {
    if (!isNode(i)) continue;
    for (const j0 of nbOf(i)) {
      if (used.has(ekey(i, j0))) continue;
      const path = [i];
      let prev = i, cur = j0;
      used.add(ekey(i, j0));
      for (let guard = 0; guard < n; guard++) {
        path.push(cur);
        if (isNode(cur)) break;
        const nx = nbOf(cur).find((k) => k !== prev && !used.has(ekey(cur, k)));
        if (nx === undefined) break;
        used.add(ekey(cur, nx));
        prev = cur; cur = nx;
      }
      edges.push(path);
    }
  }
  // loops: degree-2 pixels no edge reached
  const onEdge = new Uint8Array(n);
  for (const e of edges) for (const i of e) onEdge[i] = 1;
  for (let i = 0; i < n; i++) {
    if (!sk[i] || onEdge[i] || deg[i] !== 2) continue;
    const path = [i];
    onEdge[i] = 1;
    let prev = -1, cur = i;
    for (let guard = 0; guard < n; guard++) {
      const nx = nbOf(cur).find((k) => k !== prev && !onEdge[k]);
      if (nx === undefined) break;
      onEdge[nx] = 1; path.push(nx); prev = cur; cur = nx;
    }
    if (path.length >= 6) { path.push(i); edges.push(path); }
  }
  const width = (i) => 2 * dist[i] + 1;
  // spurs: a short branch from a junction to a free end, shorter than the line is wide (the thinning of a thick
  // line's corner or bump)
  const nodeDeg = (i) => deg[i];
  const keep = edges.filter((e) => {
    const a = e[0], b = e[e.length - 1], free = (nodeDeg(a) === 1) !== (nodeDeg(b) === 1);
    if (!free) return true;
    const junction = nodeDeg(a) === 1 ? b : a;
    // the line's own width (the median along the branch: at the junction itself the ink is wider)
    const ws = e.map(width).sort((u, v) => u - v);
    // and it must reach clearly out of the junction's own ink: a bump on a thick line's edge makes a branch about as
    // long as the line is half wide there (dist), however thin that branch itself is
    return e.length > Math.max(3, 1.2 * ws[ws.length >> 1], 1.5 * dist[junction] + 2);
  });
  // junctions: pair the branch ends that run on most smoothly
  const P = (i) => [(i % w) + 0.5, Math.floor(i / w) + 0.5];
  // a branch's direction where it leaves a junction, measured a little away from it (4 to 14 px out: right at the
  // junction thinning bends every branch towards the others, and the wrong two were paired)
  const endDir = (e, atStart) => {
    const k0 = Math.min(e.length - 1, 4), k = Math.min(e.length - 1, 14);
    const a = atStart ? e[k0] : e[e.length - 1 - k0], b = atStart ? e[k] : e[e.length - 1 - k];
    if (a === b) { const a2 = atStart ? e[0] : e[e.length - 1], [ax, ay] = P(a2), [bx, by] = P(b), l = Math.hypot(bx - ax, by - ay) || 1; return [(bx - ax) / l, (by - ay) / l]; }
    const [ax, ay] = P(a), [bx, by] = P(b), l = Math.hypot(bx - ax, by - ay) || 1;
    return [(bx - ax) / l, (by - ay) / l]; // pointing into the edge, away from the junction
  };
  // junction clusters: node pixels of degree >= 3 that touch belong to one junction
  const jid = new Int32Array(n).fill(-1);
  let nj = 0;
  for (let i = 0; i < n; i++) {
    if (!sk[i] || deg[i] < 3 || jid[i] >= 0) continue;
    const st = [i]; jid[i] = nj;
    while (st.length) { const c = st.pop(); for (const k of nbOf(c)) if (deg[k] >= 3 && jid[k] < 0) { jid[k] = nj; st.push(k); } }
    nj++;
  }
  const atJ = new Map(); // junction -> [{e, atStart, dir}]
  keep.forEach((e, ei) => {
    for (const atStart of [true, false]) {
      const p = atStart ? e[0] : e[e.length - 1];
      if (jid[p] < 0) continue;
      if (!atJ.has(jid[p])) atJ.set(jid[p], []);
      atJ.get(jid[p]).push({ ei, atStart, dir: endDir(e, atStart) });
    }
  });
  const link = new Map(); // "ei:start|end" -> {ei, atStart}
  const key = (ei, atStart) => `${ei}:${atStart ? 1 : 0}`;
  const cosMax = Math.cos((140 * Math.PI) / 180); // the two directions (both away from the junction) nearly opposite
  for (const ends of atJ.values()) {
    const pairs = [];
    for (let a = 0; a < ends.length; a++) for (let b = a + 1; b < ends.length; b++) {
      if (ends[a].ei === ends[b].ei) continue;
      const c = ends[a].dir[0] * ends[b].dir[0] + ends[a].dir[1] * ends[b].dir[1];
      if (c <= cosMax) pairs.push([c, a, b]);
    }
    pairs.sort((u, v) => u[0] - v[0]);
    const taken = new Set();
    for (const [, a, b] of pairs) {
      if (taken.has(a) || taken.has(b)) continue;
      taken.add(a); taken.add(b);
      link.set(key(ends[a].ei, ends[a].atStart), ends[b]); link.set(key(ends[b].ei, ends[b].atStart), ends[a]);
    }
  }
  // chains: follow the links from an edge end that has none (or around a closed chain)
  const done = new Uint8Array(keep.length), strokes = [];
  const chainFrom = (ei, atStart) => {
    const pts = [];
    let e = ei, fromStart = atStart;
    for (let guard = 0; guard < keep.length && !done[e]; guard++) {
      done[e] = 1;
      const seq = fromStart ? keep[e] : keep[e].slice().reverse();
      for (const i of pts.length ? seq.slice(1) : seq) pts.push(P(i));
      const nx = link.get(key(e, !fromStart));
      if (!nx) break;
      e = nx.ei; fromStart = nx.atStart;
    }
    return pts;
  };
  keep.forEach((e, ei) => { if (!done[ei]) for (const atStart of [true, false]) if (!link.get(key(ei, atStart)) && !done[ei]) { const pts = chainFrom(ei, atStart); if (pts.length >= 2) strokes.push({ pts, cuts: [] }); } });
  keep.forEach((e, ei) => { if (!done[ei]) { const pts = chainFrom(ei, true); if (pts.length >= 2) strokes.push({ pts, cuts: [] }); } });
  return strokes;
}

/** The largest distance between two cubics with the same ends (sampled). */
function cubicGap(a, b) {
  const B = (c, t) => { const u = 1 - t; return [u * u * u * c.p0[0] + 3 * u * u * t * c.c1[0] + 3 * u * t * t * c.c2[0] + t * t * t * c.p1[0], u * u * u * c.p0[1] + 3 * u * u * t * c.c1[1] + 3 * u * t * t * c.c2[1] + t * t * t * c.p1[1]]; };
  let d = 0;
  for (let k = 1; k < 16; k++) { const p = B(a, k / 16), q = B(b, k / 16); d = Math.max(d, Math.hypot(p[0] - q[0], p[1] - q[1])); }
  return d;
}

/**
 * Real corners made sharp again (in place). Finding and joining strokes cuts a corner short; where the lines before and
 * after a tight turn, drawn on, meet well inside the ink, the drawing has a corner there and the stroke goes to it
 * (marked as a cut, so it is not smoothed over). A round bend's lines meet outside its ink and it stays round.
 */
function sharpenCorners(pend, dist, w, h) {
  const depth = ([x, y]) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : dist[Math.floor(y) * w + Math.floor(x)]);
  // the straight line through a few points: [middle, heading], or null when they bend
  const line = (q) => {
    const n = q.length, mx = q.reduce((a, b) => a + b[0], 0) / n, my = q.reduce((a, b) => a + b[1], 0) / n;
    let xx = 0, xy = 0, yy = 0;
    for (const [x, y] of q) { xx += (x - mx) ** 2; xy += (x - mx) * (y - my); yy += (y - my) ** 2; }
    const t = 0.5 * Math.atan2(2 * xy, xx - yy);
    let d = [Math.cos(t), Math.sin(t)];
    if (d[0] * (q[n - 1][0] - q[0][0]) + d[1] * (q[n - 1][1] - q[0][1]) < 0) d = [-d[0], -d[1]];
    if (!q.every(([x, y]) => Math.abs((x - mx) * d[1] - (y - my) * d[0]) < 0.7)) return null;
    // how much it still bends: an arc (an iris, a curl) bends all the way, the sides of a corner hardly do
    const m = n >> 1, bend = Math.abs(wrap(angOf(q[m], q[n - 1]) - angOf(q[0], q[m])));
    return [[mx, my], d, bend];
  };
  // where a line going on along d1 meets one coming in along d2: the point, when the turn is a real one
  const meet = (A, B) => {
    const [a, d1] = A, [b, d2] = B, det = d1[0] * d2[1] - d1[1] * d2[0], turn = Math.abs(Math.atan2(det, d1[0] * d2[0] + d1[1] * d2[1]));
    if (turn < 0.75 || turn > 2.75 || A[2] + B[2] > 0.2 * turn) return null;
    const t = ((b[0] - a[0]) * d2[1] - (b[1] - a[1]) * d2[0]) / det, u = ((b[0] - a[0]) * d1[1] - (b[1] - a[1]) * d1[0]) / det;
    return t > 0 && u < 0 ? [a[0] + d1[0] * t, a[1] + d1[1] * t] : null;
  };
  const inside = (P, wid) => depth(P) >= Math.max(1, 0.3 * wid);
  const gap = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  for (const p of pend) {
    if (!p) continue;
    const LEN = 13; // the straight side a corner needs on each hand: a shorter one is found on any small round shape
    let raw = resample(p.raw, 1), cuts = p.cuts.map((c) => { let b = 0; raw.forEach((q, i) => { if (gap(q, p.raw[c]) < gap(raw[b], p.raw[c])) b = i; }); return b; });
    // a closed line may have its ends anywhere, also at a corner
    let changed = false;
    for (let i = 2; i < raw.length - 2; i++) {
      let done = false;
      for (const half of [2, 4, Math.round(0.6 * p.w + 4), Math.round(p.w + 5)]) {
        const i0 = i - half, i1 = i + half;
        if (i0 < LEN || i1 + LEN >= raw.length) continue;
        const A = line(raw.slice(i0 - LEN, i0 + 1)), B = line(raw.slice(i1, i1 + LEN + 1));
        const P = A && B && meet(A, B);
        if (!P || !inside(P, p.w) || gap(P, raw[i]) > 0.6 * p.w + 1.2) continue;
        // the middle of the turn: neither side longer than the other
        if (Math.abs(gap(P, raw[i0]) - gap(P, raw[i1])) > 2.5) continue;
        const side = (a, b) => { const n = Math.max(1, Math.round(gap(a, b))), o = []; for (let k = 1; k < n; k++) o.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]); return o; };
        const s1 = side(raw[i0], P), s2 = side(P, raw[i1]), at = i0 + 1 + s1.length, grow = s1.length + s2.length + 1 - (i1 - i0 - 1);
        raw = raw.slice(0, i0 + 1).concat(s1, [P], s2, raw.slice(i1));
        cuts = cuts.filter((c) => c <= i0 || c >= i1).map((c) => (c >= i1 ? c + grow : c)).concat([at]);
        i = at + LEN; done = changed = true;
        break;
      }
      if (done) continue;
    }
    if (changed) { p.raw = raw; p.cuts = cuts.sort((a, b) => a - b); }
  }
  // two ends that stop near each other at a corner (also the two ends of one closed line): both drawn on to it
  const ends = [];
  pend.forEach((p, i) => { if (p && p.raw.length >= 18) for (const e of [false, true]) { const r = e ? p.raw : p.raw.slice().reverse(), k = 3, q = r.slice(r.length - 14 - k, r.length - k), l = line(q); if (l) ends.push({ i, e, pt: r[r.length - 1], l, free: true }); } });
  for (let a = 0; a < ends.length; a++) for (let b = a + 1; b < ends.length && ends[a].free; b++) {
    const A = ends[a], B = ends[b], wid = Math.max(pend[A.i].w, pend[B.i].w);
    if (!B.free || gap(A.pt, B.pt) > wid + 3) continue;
    const P = meet(A.l, [B.l[0], [-B.l[1][0], -B.l[1][1]], B.l[2]]);
    if (!P || !inside(P, wid) || gap(P, A.pt) > wid + 2 || gap(P, B.pt) > wid + 2) continue;
    for (const E of [A, B]) {
      const p = pend[E.i], d = E.l[1], back = (q) => (q[0] - P[0]) * d[0] + (q[1] - P[1]) * d[1] > -1;
      // what ran past the corner or curled into it goes, then straight on to the corner
      let cut = 0;
      while (cut < 6 && p.raw.length > 6 && (cut < 2 || back(E.e ? p.raw[p.raw.length - 1] : p.raw[0]))) { if (E.e) p.raw.pop(); else { p.raw.shift(); p.cuts = p.cuts.map((c) => c - 1); } cut++; }
      if (E.e) p.raw.push(P.slice()); else { p.raw.unshift(P.slice()); p.cuts = p.cuts.map((c) => c + 1); }
      p.cuts = p.cuts.filter((c) => c > 1 && c < p.raw.length - 2);
      E.free = false;
    }
  }
}

/**
 * The fairest curve near the points: the one whose bending changes as evenly as possible (least sum of squared third
 * differences, which a steady hand's stroke keeps low) while no point moves more than maxDev. Ends stay. Points are
 * about 1 px apart. Following every point instead draws the pixels' steps and the hand's shake.
 */
export function fairCurve(pts, maxDev) {
  const n = pts.length;
  if (n < 6 || !(maxDev > 0)) return pts;
  const solve = (lam) => {
    // (W + lam D'D) x = W p, D the third differences: a band of 3 either side, LDL' factored in place
    const A = [0, 1, 2, 3].map(() => new Float64Array(n)), c = [-1, 3, -3, 1];
    for (let i = 0; i < n; i++) A[0][i] = i === 0 || i === n - 1 ? 1e6 * (1 + lam) : 1;
    for (let r = 0; r + 3 < n; r++) for (let a = 0; a < 4; a++) for (let b = a; b < 4; b++) A[b - a][r + a] += lam * c[a] * c[b];
    const d = new Float64Array(n), L = [null, new Float64Array(n), new Float64Array(n), new Float64Array(n)];
    for (let i = 0; i < n; i++) {
      let v = A[0][i];
      for (let k = 1; k <= 3 && i - k >= 0; k++) v -= L[k][i - k] ** 2 * d[i - k];
      d[i] = v;
      for (let k = 1; k <= 3 && i + k < n; k++) { let u = A[k][i]; for (let m = 1; m + k <= 3 && i - m >= 0; m++) u -= L[m][i - m] * L[m + k][i - m] * d[i - m]; L[k][i] = u / v; }
    }
    return [0, 1].map((ax) => {
      const x = new Float64Array(n);
      for (let i = 0; i < n; i++) { let v = pts[i][ax] * (i === 0 || i === n - 1 ? 1e6 * (1 + lam) : 1); for (let k = 1; k <= 3 && i - k >= 0; k++) v -= L[k][i - k] * x[i - k]; x[i] = v; }
      for (let i = 0; i < n; i++) x[i] /= d[i];
      for (let i = n - 1; i >= 0; i--) for (let k = 1; k <= 3 && i + k < n; k++) x[i] -= L[k][i] * x[i + k];
      return x;
    });
  };
  // the strongest smoothing that stays within maxDev (bisection on its logarithm)
  let lo = 0, hi = 8, best = null;
  for (let it = 0; it < 9; it++) {
    const m = (lo + hi) / 2, [X, Y] = solve(10 ** m);
    let dev = 0;
    for (let i = 0; i < n; i++) dev = Math.max(dev, Math.hypot(X[i] - pts[i][0], Y[i] - pts[i][1]));
    if (dev <= maxDev) { lo = m; best = [X, Y]; } else hi = m;
  }
  return best ? pts.map((_, i) => [best[0][i], best[1][i]]) : pts;
}

/** The strokes as the ink's edges show them (its centreline where they do not), their pieces not yet joined (join.js). */
export const looseStrokes = (map, w, h, dist) => edgeStrokes(map, w, h, () => skeletonStrokes(map, w, h, dist));

/** The strokes of a line map with a trained model judging which pieces are one line; pass them on as `given`. */
export async function judgedStrokes(map, w, h, judge, options = {}) {
  const outside = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) outside[i] = map[i] >= 128 ? 0 : 1;
  const dist = distanceTo(outside, w, h);
  return linkStrokesJudged(looseStrokes(map, w, h, dist), map, w, h, dist, judge, options);
}

/** The drawing of a line map (see the top of this file). */
export function traceLines(map, rgba, w, h, { minLen = 5, detail = null, dedupe = true, darkLevel = 0, coverK = 0.6, minFrac = 0.003, given = null } = {}) {
  // the shortest stroke kept: minLen px, or 1 % of the picture's long side when that is more (a small picture's 6 px
  // specks are as noisy as a big one's 15)
  const minPx = Math.max(minLen, minFrac * Math.max(w, h));
  const outside = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) outside[i] = map[i] >= 128 ? 0 : 1;
  const dist = distanceTo(outside, w, h);
  // the strokes with their pieces already put together by the line-identity model (judgedStrokes); without it by the rule
  const strokes = given ? given.slice() : linkStrokes(looseStrokes(map, w, h, dist), map, w, h, dist);
  const at = (a, q) => a[Math.min(h - 1, Math.max(0, Math.floor(q[1]))) * w + Math.min(w - 1, Math.max(0, Math.floor(q[0])))];
  const body = [], stats = { strokes: 0, pieces: 0, dropped: 0 };
  // one line drawn once: the longest strokes first, and a stroke that runs mostly along lines already kept (a second
  // pass beside a wide line, a line walked twice) is dropped, as a sketcher's extra rubbing over a line would be
  const lenOf = (pts) => { let l = 0; for (let i = 1; i < pts.length; i++) l += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); return l; };
  const order = strokes.map((st) => ({ st, len: lenOf(st.pts) })).sort((a, b) => b.len - a.len);
  const covered = new Uint8Array(w * h), nearKept = new Uint8Array(w * h);
  const mark = (arr, pts, r) => {
    const R = Math.ceil(r);
    for (const [x0, y0] of pts) for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
      if (dx * dx + dy * dy > r * r) continue;
      const X = Math.floor(x0) + dx, Y = Math.floor(y0) + dy;
      if (X >= 0 && Y >= 0 && X < w && Y < h) arr[Y * w + X] = 1;
    }
  };
  const cover = (pts, r) => {
    const R = Math.ceil(r);
    for (const [x0, y0] of pts) for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
      if (dx * dx + dy * dy > r * r) continue;
      const X = Math.floor(x0) + dx, Y = Math.floor(y0) + dy;
      if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
      // only through ink: a pixel past a white gap belongs to a neighbouring line (two hair strands side by side),
      // not to this one, and a stroke there is no duplicate
      let ink = true;
      const steps = Math.max(Math.abs(dx), Math.abs(dy));
      for (let k = 1; k < steps && ink; k++) { const xs = Math.floor(x0) + Math.round((dx * k) / steps), ys = Math.floor(y0) + Math.round((dy * k) / steps); if (map[ys * w + xs] < 100) ink = false; }
      if (ink && map[Y * w + X] >= 100) covered[Y * w + X] = 1;
    }
  };
  // each stroke's ink colour: the picture under its core (a darker sample than the median, then darker still: ink
  // reads darker than its paper-blended edge pixels); a pale line keeps its hue but no lighter than about half
  const inkOf = (raw) => {
    const cs = raw.map((q) => { const i = 4 * (Math.min(h - 1, Math.floor(q[1])) * w + Math.min(w - 1, Math.floor(q[0]))); return [rgba[i], rgba[i + 1], rgba[i + 2]]; });
    cs.sort((a, b) => a[0] + a[1] + a[2] - b[0] - b[1] - b[2]);
    const c0 = cs[Math.floor(cs.length * 0.15)] || [0, 0, 0];
    const lum = 0.299 * c0[0] + 0.587 * c0[1] + 0.114 * c0[2];
    return { c0, lum, ink: c0.map((v) => v * Math.min(0.8, 140 / Math.max(1, lum))) };
  };
  // one small palette for the whole picture (k-means of the strokes' inks, weighted by length): neighbouring pieces
  // of one strand, sampled a little differently, share one colour instead of flickering between shades
  const inks = order.map(({ st, len }) => (len >= minLen ? { ...inkOf(st.pts), len } : null));
  const palette = (() => {
    const pts = inks.filter(Boolean);
    if (!pts.length) return [];
    const K = Math.min(8, pts.length);
    const byL = pts.slice().sort((a, b) => a.lum - b.lum);
    let cent = Array.from({ length: K }, (_, i) => byL[Math.floor(((i + 0.5) / K) * byL.length)].ink.slice());
    for (let it = 0; it < 10; it++) {
      const sum = cent.map(() => [0, 0, 0, 0]);
      for (const p of pts) {
        let bi = 0, bd = Infinity;
        cent.forEach((c, i) => { const d = (c[0] - p.ink[0]) ** 2 + (c[1] - p.ink[1]) ** 2 + (c[2] - p.ink[2]) ** 2; if (d < bd) { bd = d; bi = i; } });
        const s = sum[bi]; s[0] += p.ink[0] * p.len; s[1] += p.ink[1] * p.len; s[2] += p.ink[2] * p.len; s[3] += p.len;
      }
      cent = cent.map((c, i) => (sum[i][3] ? [sum[i][0] / sum[i][3], sum[i][1] / sum[i][3], sum[i][2] / sum[i][3]] : c));
    }
    return cent;
  })();
  const nearest = (ink) => {
    let best = palette[0] || ink, bd = Infinity;
    for (const c of palette) { const d = (c[0] - ink[0]) ** 2 + (c[1] - ink[1]) ** 2 + (c[2] - ink[2]) ** 2; if (d < bd) { bd = d; best = c; } }
    return "#" + best.map((v) => Math.min(255, Math.max(0, Math.round(v))).toString(16).padStart(2, "0")).join("");
  };
  const usual = detail ? order.map(({ st }) => 2 * at(dist, st.pts[st.pts.length >> 1]) - 0.5).sort((a, b) => a - b) : [], fineCap = usual.length ? Math.max(1, 0.8 * usual[usual.length >> 1]) : Infinity;
  const pend = [];
  /**
   * One smooth curve on the page: its centre fitted with cubics, cut into short pieces that each have the line's width
   * there (Desmos draws a curve at one width), tapering at its free ends like a pen; the pieces join end to end.
   * start, end: whether that end is the line's own free end; close: the width followed closely (places full of detail).
   */
  function emit(raw, colour, { start = true, end = true, close = false } = {}) {
    // the centreline, smoothed: the pixel walk's stair steps and wobble gone (gentler on a short stroke: a small loop
    // or curl, an iris highlight, would be rounded away)
    const cl = raw.length >= 3 ? smooth(resample(raw, 1), Math.min(2, Math.max(0.5, lenOf(raw) / 15))) : raw;
    // the line's width along it (2d - 0.5: between the pixel count and the ink's anti-aliased edge). Where the picture is
    // full of detail only fine lines are drawn, no wider than fineCap, changing over evenly with the detail
    const clW = cl.map((q) => { const v = Math.max(1, 2 * at(dist, q) - 0.5); if (!detail || v <= fineCap) return v; const f = Math.max(0, Math.min(1, (detail.at(q[0], q[1]) - 0.2) / 0.4)); return v + (fineCap - v) * f * f * (3 - 2 * f); });
    const ws0 = clW.slice().sort((a, b) => a - b), width = Math.max(1, ws0[ws0.length >> 1]);
    // every piece a cubic (a straight one too)
    const segs = fitStroke(raw, { tol: 0.2, cornerDeg: 179 }).map((g) => (g.type === "C" ? g : { type: "C", p0: g.p0, c1: [g.p0[0] + (g.p1[0] - g.p0[0]) / 3, g.p0[1] + (g.p1[1] - g.p0[1]) / 3], c2: [g.p0[0] + (2 * (g.p1[0] - g.p0[0])) / 3, g.p0[1] + (2 * (g.p1[1] - g.p0[1])) / 3], p1: g.p1 }));
    if (!segs.length) return;
    // the cubics meet smoothly (one direction through each joint, the handles' lengths kept)
    for (let i = 1; i < segs.length; i++) {
      const a = segs[i - 1], b = segs[i], p = b.p0, din = [p[0] - a.c2[0], p[1] - a.c2[1]], dout = [b.c1[0] - p[0], b.c1[1] - p[1]];
      const li = Math.hypot(din[0], din[1]), lo = Math.hypot(dout[0], dout[1]);
      if (li < 1e-6 || lo < 1e-6) continue;
      const m = [din[0] / li + dout[0] / lo, din[1] / li + dout[1] / lo], lm = Math.hypot(m[0], m[1]);
      if (lm < 1e-6) continue;
      const na = { ...a, c2: [p[0] - (m[0] / lm) * li, p[1] - (m[1] / lm) * li] }, nb = { ...b, c1: [p[0] + (m[0] / lm) * lo, p[1] + (m[1] / lm) * lo] };
      // only a small mend: a long straight piece turned a little at its end would swing far across the picture
      if (cubicGap(a, na) > 0.8 || cubicGap(b, nb) > 0.8) continue;
      segs[i - 1] = na; segs[i] = nb;
    }
    // the width at a point: evened out along the line, less at a free end
    const cum = [0];
    for (let i = 1; i < cl.length; i++) cum.push(cum[i - 1] + Math.hypot(cl[i][0] - cl[i - 1][0], cl[i][1] - cl[i - 1][1]));
    const tot = cum[cum.length - 1] || 1, mr = close ? 2 : 6, wr = close ? 2 : 8;
    const med = clW.map((_, i) => { const a = clW.slice(Math.max(0, i - mr), i + mr + 1).sort((u, v) => u - v); return a[a.length >> 1]; });
    const avg = med.map((_, i) => { let s0 = 0, c0 = 0; for (let k = Math.max(0, i - wr); k <= Math.min(med.length - 1, i + wr); k++) { s0 += med[k]; c0++; } return s0 / c0; });
    const closed = cl.length > 6 && Math.hypot(cl[0][0] - cl[cl.length - 1][0], cl[0][1] - cl[cl.length - 1][1]) < 1.5;
    const tap = close ? Math.min(0.15 * tot, 1.5 * width) : Math.min(0.25 * tot, 4 * width);
    const wAt = (q) => {
      let bi = 0, bd = Infinity;
      for (let i = 0; i < cl.length; i++) { const d = (cl[i][0] - q[0]) ** 2 + (cl[i][1] - q[1]) ** 2; if (d < bd) { bd = d; bi = i; } }
      let wv = avg[bi];
      if (!closed && tap > 0) { const e = Math.min(start ? cum[bi] : Infinity, end ? tot - cum[bi] : Infinity); if (e < tap) wv *= 0.25 + 0.75 * Math.sin((Math.PI / 2) * (e / tap)); }
      return Math.max(0.6, wv);
    };
    const split = (c, t) => { // de Casteljau: c at t -> [left, right]
      const L = (a, b) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      const p01 = L(c[0], c[1]), p12 = L(c[1], c[2]), p23 = L(c[2], c[3]), a = L(p01, p12), b = L(p12, p23), m = L(a, b);
      return [[c[0], p01, a, m], [m, b, p23, c[3]]];
    };
    const r1 = (v) => Math.round(v * 10) / 10, xy = (q) => `${r1(q[0])} ${r1(q[1])}`, ws = [];
    let d = `M${xy(segs[0].p0)}`;
    for (const g of segs) {
      let c = [g.p0, g.c1, g.c2, g.p1];
      const len = Math.hypot(c[1][0] - c[0][0], c[1][1] - c[0][1]) + Math.hypot(c[2][0] - c[1][0], c[2][1] - c[1][1]) + Math.hypot(c[3][0] - c[2][0], c[3][1] - c[2][1]);
      // about 6 px a piece, shorter where the width changes: each step at most about 0.4 px, or the line looks jointed
      const probe = [0, 0.25, 0.5, 0.75, 1].map((t) => wAt(t === 0 ? c[0] : t === 1 ? c[3] : split(c, t)[0][3]));
      const change = probe.slice(1).reduce((a, v, i) => a + Math.abs(v - probe[i]), 0);
      const k = Math.max(1, Math.min(Math.max(1, Math.round(len / 1.5)), Math.max(Math.min(12, Math.round(len / 6)), Math.min(24, Math.ceil(change / 0.4)))));
      for (let j = k; j >= 1; j--) {
        const [a, b] = j > 1 ? split(c, 1 / j) : [c, null];
        d += `C${xy(a[1])} ${xy(a[2])} ${xy(a[3])}`;
        ws.push(Math.round(wAt(split(a, 0.5)[0][3]) * 4) / 4);
        if (b) c = b;
      }
    }
    const sw = ws.slice().sort((u, v) => u - v)[ws.length >> 1];
    body.push(`<path d="${d}" data-widths="${ws.join(" ")}" fill="none" stroke="${colour}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"/>`);
    stats.strokes++; stats.pieces += ws.length;
  }
  for (const [oi, { st, len: plen }] of order.entries()) {
    const raw = st.pts;
    if (plen < minLen) { continue; }
    // a short stroke (under minPx) right beside a line already kept is a speck or a tick of that line and goes; a
    // short stroke on its own is a detail (a blush stroke, an eyelash, a dot) and stays
    // how much there is to see here in the picture (detail.js)
    const m0 = raw[raw.length >> 1], seen = detail ? detail.at(m0[0], m0[1]) : 0.3;
    // a calm place: a short line the picture hardly shows was made up by the line model
    if (detail && dedupe && seen < 0.35 && plen < minPx + (0.35 - seen) * 0.09 * Math.max(w, h) && detail.contrast(raw, 2 * at(dist, m0)) < 16) { stats.faint = (stats.faint || 0) + 1; continue; }
    // (full of detail: short lines beside others are what is there: lashes, strands, lace)
    if (plen < minPx && dedupe && seen < 0.55) {
      let near = 0;
      for (const q of raw) if (nearKept[Math.min(h - 1, Math.floor(q[1])) * w + Math.min(w - 1, Math.floor(q[0]))]) near++;
      if (near >= 0.5 * raw.length) { stats.trimmed = (stats.trimmed || 0) + 1; continue; }
    }
    const { c0, lum } = inks[oi];
    // the Dark key: a light or clearly coloured line (a pink hair strand, a pale outline) is left out (checked before
    // the duplicate test: a line left out must not hide a dark one beside it)
    // darkLevel 1-5: how pale or how coloured a line may be. 1 leaves out only very pale lines, each
    // level more of the light and coloured ones, 5 keeps only near-black (any hue) and darkish grey lines
    const chroma = Math.max(c0[0], c0[1], c0[2]) - Math.min(c0[0], c0[1], c0[2]), lv = darkLevel;
    const keepLine = !lv || [null,
      () => lum <= 175,
      () => lum <= 150 && !(lum > 110 && chroma > 80),
      () => lum <= 130 && !(lum > 80 && chroma > 70),
      () => lum <= 115 && !(lum > 60 && chroma > 60),
      () => lum < 60 || (lum <= 110 && chroma < 60)][Math.min(5, Math.max(1, lv))]();
    if (!keepLine) { stats.light = (stats.light || 0) + 1; continue; }
    const colour = nearest(inks[oi].ink);
    // one line drawn once: a stroke that runs all along lines already kept is a second pass and goes. One that only
    // nears another line is kept whole (cutting it there stopped lines short at every junction)
    const lw = 2 * at(dist, m0) + 1;
    if (dedupe) {
      if (raw.every((q) => covered[Math.min(h - 1, Math.floor(q[1])) * w + Math.min(w - 1, Math.floor(q[0]))] === 1)) { stats.dropped++; continue; }
      // covered: about a line width around it (a second pass drawn a little off to one side counts as the same line);
      // "beside a kept line": within a line width (two took the small lines inside an eye)
      cover(raw, Math.max(2, coverK * lw));
      mark(nearKept, raw, Math.max(2, lw));
    }
    pend.push({ raw: raw.slice(), cuts: st.cuts.filter((c) => c > 0 && c < raw.length - 1), colour, w: lw, fine: seen > 0.55 });
  }
  // one line = one stroke: pieces of the same line that the walk or the trimming left apart (a gap at a crossing, a
  // break where the model was unsure) are joined when their ends meet head on: close (about a line width), the
  // directions running on (within 30 degrees), the same colour and a similar width
  { // (not where the picture is full of detail)
    const fine = pend.filter((p) => p.fine), rest = pend.filter((p) => !p.fine);
    joinPending(rest, { angle: 30, w, map, h });
    pend.splice(0, pend.length, ...rest, ...fine);
  }
  snapEnds(pend, map, w, h);
  extendEnds(pend, map, w, h);
  sharpenCorners(pend, dist, w, h);
  for (const p of pend) {
    if (!p) continue;
    if (p.raw.length < 4) { emit(p.raw, p.colour); continue; }
    // one stroke bends one way: cut at its corners, then into sweeps (sweeps.js)
    const b = [0, ...p.cuts.filter((c) => c > 1 && c < p.raw.length - 2), p.raw.length - 1], parts = [];
    // where the picture is full of detail (eyes, lace, loose hair) the line as it was found counts more than a smooth
    // sweep: hardly evened out, not cut into one-way bends, its width followed closely
    const busy = detail ? p.raw.reduce((a, q) => a + detail.at(q[0], q[1]), 0) / p.raw.length : 0;
    if (busy > 0.55) {
      for (let k = 0; k + 1 < b.length; k++) parts.push(fairCurve(resample(p.raw.slice(b[k], b[k + 1] + 1), 1), 0.35));
      parts.forEach((q, k) => emit(q, p.colour, { start: k === 0, end: k === parts.length - 1, close: true }));
      continue;
    }
    for (let k = 0; k + 1 < b.length; k++) { const q = p.raw.slice(b[k], b[k + 1] + 1), len = lenOf(q); const dev = Math.min(2.2, 0.8 + 0.3 * p.w, 0.7 + 0.03 * len);
      parts.push(...sweeps(fairCurve(resample(q, 1), 0.6 * dev), dev, Math.max(10, 2.5 * p.w)).map((s) => s.pts)); }
    parts.forEach((q, k) => emit(q, p.colour, { start: k === 0, end: k === parts.length - 1 }));
  }
  // one path element per stroke, longest first: the page's converter still puts every piece of one colour in a few
  // list expressions (data-widths gives each piece its width there), and the time-lapse video can draw stroke by
  // stroke, each from its start; a plain SVG viewer draws each stroke at its typical width
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}"><g id="lines">${body.join("")}</g></svg>`;
  return { svg, stats };
}
