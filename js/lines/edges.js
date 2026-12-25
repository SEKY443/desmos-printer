import { distanceTo } from "../shared/raster.js";

// Strokes found from the EDGES of the ink instead of its middle. A thinned centreline knots where strokes meet or run
// together; an edge does not: the side without a branch runs straight past a junction. So each edge is followed
// from end to end, the ink's width is measured across at every step, and the stroke is the edge moved in by half of it.
//   edgeStrokes(map, w, h, spare) -> [{ pts: [[x, y], ...], cuts: [] }]   (pixel centres at +0.5, as trace.js)

/** The map lightly blurred ([1 2 1]), for edges finer than a pixel. */
export function soften(map, w, h) {
  const n = w * h, a = new Float32Array(n), b = new Float32Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x; a[i] = (map[x ? i - 1 : i] + 2 * map[i] + map[x < w - 1 ? i + 1 : i]) / 4; }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x; b[i] = (a[y ? i - w : i] + 2 * a[i] + a[y < h - 1 ? i + w : i]) / 4; }
  return b;
}

/**
 * Solid black filled in from the picture. The line model leaves the inside of a bold outline or of black hair empty (it
 * marks the two edges), though the picture is plainly black there. From the ink, spread into neighbours that are as
 * black as the ink they were reached from; dark cloth with darker lines on it is lighter than its lines and stays out.
 */
export function fillBlack(map, rgba, w, h, { black = 28, step = 9, tint = 24, crisp = 0.65 } = {}) {
  const n = w * h, lum = new Float32Array(n), soft = new Float32Array(n), from = new Float32Array(n).fill(-1), out = Uint8Array.from(map), q = [];
  for (let i = 0; i < n; i++) {
    const r = rgba[4 * i], g = rgba[4 * i + 1], b = rgba[4 * i + 2];
    // a dark colour (purple hair, a navy skirt) is a colour, not black
    lum[i] = Math.max(r, g, b) - Math.min(r, g, b) > tint ? 255 : 0.299 * r + 0.587 * g + 0.114 * b;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let a = 0, c = 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const X = x + dx, Y = y + dy; if (X >= 0 && Y >= 0 && X < w && Y < h) { a += lum[Y * w + X]; c++; } } soft[y * w + x] = a / c; }
  for (let i = 0; i < n; i++) if (map[i] >= 160 && soft[i] <= black) { from[i] = soft[i]; q.push(i); }
  for (let k = 0; k < q.length; k++) {
    const i = q[k], x = i % w;
    for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
      if (j < 0 || j >= n || from[j] >= 0 || soft[j] > black || soft[j] > from[i] + step) continue;
      from[j] = from[i]; out[j] = 255; q.push(j);
    }
  }
  // ink ends sharply; a painted shadow fades out or stops anywhere in the dark. Each filled patch is kept only when
  // most of the way round it the picture has clearly another colour 3 px further out
  const seen = new Uint8Array(n);
  const apart = (i, j) => Math.max(Math.abs(rgba[4 * i] - rgba[4 * j]), Math.abs(rgba[4 * i + 1] - rgba[4 * j + 1]), Math.abs(rgba[4 * i + 2] - rgba[4 * j + 2]));
  for (let s0 = 0; s0 < n; s0++) {
    if (from[s0] < 0 || seen[s0]) continue;
    const px = [s0];
    let edge = 0, sharp = 0;
    seen[s0] = 1;
    for (let k = 0; k < px.length; k++) {
      const i = px[k], x = i % w, y = (i - x) / w;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const X = x + dx, Y = y + dy, j = Y * w + X;
        if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
        if (from[j] >= 0) { if (!seen[j]) { seen[j] = 1; px.push(j); } continue; }
        const fx = Math.min(w - 1, Math.max(0, x + 3 * dx)), fy = Math.min(h - 1, Math.max(0, y + 3 * dy));
        edge++; if (apart(i, fy * w + fx) > 35) sharp++;
      }
    }
    if (sharp < crisp * edge) for (const i of px) out[i] = map[i];
  }
  return out;
}

/** Small holes in the ink (up to maxHole px of paper wholly inside it, also grey ones) filled, so that one thick or
 * doubled line has two edges, not four. Returns a copy of the map. */
function fillHoles(map, w, h, maxHole) {
  const n = w * h, out = Uint8Array.from(map), seen = new Uint8Array(n), st = [];
  for (let s0 = 0; s0 < n; s0++) {
    if (map[s0] >= 118 || seen[s0]) continue;
    const px = [];
    let size = 0;
    seen[s0] = 1; st.push(s0);
    while (st.length) {
      const i = st.pop(), x = i % w;
      if (++size <= maxHole) px.push(i);
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) if (j >= 0 && j < n && map[j] < 118 && !seen[j]) { seen[j] = 1; st.push(j); }
    }
    if (size <= maxHole) for (const i of px) out[i] = 220;
  }
  return out;
}

/** Closed outlines of f >= level (marching squares, points interpolated on the pixel grid), ink on the left as seen on screen. */
export function outlines(f, w, h, level) {
  const W = w + 2, H = h + 2, g = (x, y) => (x < 1 || y < 1 || x > w || y > h ? 0 : f[(y - 1) * w + x - 1]);
  const next = new Map(), at = new Map(); // edge id: 2 * (cell corner) + (0: to the right, 1: down)
  const id = (x, y, v) => 2 * (y * W + x) + v;
  const cut = (x, y, v) => {
    const k = id(x, y, v);
    if (!at.has(k)) { const a = g(x, y), b = v ? g(x, y + 1) : g(x + 1, y), t = (level - a) / (b - a); at.set(k, v ? [x - 0.5, y + t - 0.5] : [x + t - 0.5, y - 0.5]); }
    return k;
  };
  const on = new Uint8Array(W * H); // (with a border of paper)
  for (let y = 0, i = 0; y < h; y++) for (let x = 0, j = (y + 1) * W + 1; x < w; x++, i++, j++) if (f[i] >= level) on[j] = 1;
  for (let y = 0; y < H - 1; y++) for (let x = 0, i = y * W; x < W - 1; x++, i++) {
    const m = (on[i] << 3) | (on[i + 1] << 2) | (on[i + W + 1] << 1) | on[i + W];
    if (!m || m === 15) continue;
    const T = () => cut(x, y, 0), R = () => cut(x + 1, y, 1), B = () => cut(x, y + 1, 0), L = () => cut(x, y, 1);
    const go = (p, q) => next.set(p, q);
    switch (m) {
      case 8: go(L(), T()); break; case 4: go(T(), R()); break; case 2: go(R(), B()); break; case 1: go(B(), L()); break;
      case 12: go(L(), R()); break; case 6: go(T(), B()); break; case 3: go(R(), L()); break; case 9: go(B(), T()); break;
      case 14: go(L(), B()); break; case 13: go(B(), R()); break; case 11: go(R(), T()); break; case 7: go(T(), L()); break;
      case 10: go(L(), T()); go(R(), B()); break; case 5: go(T(), R()); go(B(), L()); break;
    }
  }
  const out = [], seen = new Set();
  for (const s of next.keys()) {
    if (seen.has(s)) continue;
    const pts = [];
    for (let k = s; k !== undefined && !seen.has(k); k = next.get(k)) { seen.add(k); pts.push(at.get(k)); }
    if (pts.length >= 6) out.push(pts);
  }
  return out;
}

/** A closed outline with a point every px, smoothed (sigma 1.2 px) along itself. */
export function even(pts) {
  const q = [], n = pts.length;
  let carry = 0;
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n], l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    let t = carry;
    for (; t < l; t += 1) q.push([a[0] + ((b[0] - a[0]) * t) / l, a[1] + ((b[1] - a[1]) * t) / l]);
    carry = t - l;
  }
  const m = q.length;
  if (m < 8) return q;
  const k = [0.03, 0.11, 0.22, 0.28, 0.22, 0.11, 0.03];
  return q.map((_, i) => { let x = 0, y = 0; for (let d = -3; d <= 3; d++) { const p = q[(i + d + m) % m]; x += k[d + 3] * p[0]; y += k[d + 3] * p[1]; } return [x, y]; });
}

/**
 * Lines that lie close together, kept apart. Between two strands the model's map often only dips (255, 150, 255); cut
 * at 128 the dip is ink and the strands become one lump. A pixel is ink when it holds up against the darkest ink
 * within a few px. Lines standing alone keep their width. Returns a new map.
 */
export function keepApart(map, w, h, { reach = 3, share = 0.68 } = {}) {
  const n = w * h, a = new Uint8Array(n), top = new Uint8Array(n), out = map.slice();
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let v = 0; for (let d = -reach; d <= reach; d++) { const X = x + d; if (X >= 0 && X < w && map[y * w + X] > v) v = map[y * w + X]; } a[y * w + x] = v; }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let v = 0; for (let d = -reach; d <= reach; d++) { const Y = y + d; if (Y >= 0 && Y < h && a[Y * w + x] > v) v = a[Y * w + x]; } top[y * w + x] = v; }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, v = map[i];
    if (v < 128 || v >= share * top[i]) continue;
    // a dip: clearly darker ink on two opposite sides (the soft edge of a single line has it on one side only)
    let dip = false;
    for (const [dx, dy] of [[1, 0], [0, 1], [1, 1], [1, -1]]) {
      let p = 0, q = 0;
      for (let d = 1; d <= reach; d++) { const X = x + d * dx, Y = y + d * dy, X2 = x - d * dx, Y2 = y - d * dy; if (X >= 0 && Y >= 0 && X < w && Y < h) p = Math.max(p, map[Y * w + X]); if (X2 >= 0 && Y2 >= 0 && X2 < w && Y2 < h) q = Math.max(q, map[Y2 * w + X2]); }
      if (Math.min(p, q) * share > v) { dip = true; break; }
    }
    if (dip) out[i] = Math.min(v, 100);
  }
  return out;
}

const turn = (a, b) => Math.abs(Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]));

export function edgeStrokes(map, w, h, spare = null, { maxWidth = 60, minLen = 5 } = {}) {
  // spare: () => strokes found another way (the thinned centreline); used only where no edge stroke covers the ink
  const LV = 118, solid = fillHoles(map, w, h, 24), f = soften(solid, w, h), paper = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) paper[i] = solid[i] >= 128 ? 0 : 1;
  const dist = distanceTo(paper, w, h);
  const val = (x, y) => {
    x -= 0.5; y -= 0.5;
    const X = Math.floor(x), Y = Math.floor(y);
    if (X < 0 || Y < 0 || X >= w - 1 || Y >= h - 1) return 0;
    const u = x - X, v = y - Y, i = Y * w + X;
    return (f[i] * (1 - u) + f[i + 1] * u) * (1 - v) + (f[i + w] * (1 - u) + f[i + w + 1] * u) * v;
  };
  const cand = [];
  for (const o of outlines(f, w, h, LV)) {
    const e = even(o), n = e.length;
    if (n < 8) continue;
    const at = (i) => e[((i % n) + n) % n];
    const dir = e.map((_, i) => { const a = at(i - 2), b = at(i + 2), l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; });
    // the ink's width straight across; ok when the middle really is the middle there (a disc of about half the width
    // fits): false at tips, corners and where a branch leaves
    const wd = new Float32Array(n), ok = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const nx = dir[i][1], ny = -dir[i][0], [x, y] = e[i]; // into the ink
      let t = 0.5;
      while (t < maxWidth && val(x + nx * t, y + ny * t) >= LV) t += 0.25;
      wd[i] = t;
      const mx = x + (nx * t) / 2, my = y + (ny * t) / 2, d = dist[Math.min(h - 1, Math.max(0, Math.floor(my))) * w + Math.min(w - 1, Math.max(0, Math.floor(mx)))];
      ok[i] = t < maxWidth && 2 * d + 1 >= 0.78 * t ? 1 : 0;
    }
    // a sudden change of width between neighbours is a branch too: only the narrow side of the step is the stroke
    const good = ok.slice();
    for (let i = 0; i < n; i++) { let lo = Infinity; for (let d = -5; d <= 5; d++) if (ok[(i + d + n) % n]) lo = Math.min(lo, wd[(i + d + n) % n]); if (wd[i] > 1.6 * lo + 1) good[i] = 0; }
    // runs of good points, starting after a bad one; a gap is crossed when the edge runs straight on past it
    let s0 = 0;
    while (s0 < n && good[s0]) s0++;
    const closed = s0 === n, runs = [];
    for (let i = closed ? 0 : s0, end = i + n; i < end;) {
      if (!good[i % n]) { i++; continue; }
      let j = i;
      while (j + 1 < end && good[(j + 1) % n]) j++;
      if (j - i >= 2 || closed) runs.push([i, j]);
      i = j + 1;
    }
    const D = (i) => dir[((i % n) + n) % n], Wd = (i) => wd[((i % n) + n) % n];
    const merged = [];
    for (const r of runs) {
      const p = merged[merged.length - 1];
      if (p) {
        const [a, b] = [p[1], r[0]], wa = Wd(a - 1), wb = Wd(b + 1), gap = b - a;
        let bend = 0;
        for (let i = a; i <= b; i++) bend = Math.max(bend, turn(D(a - 1), D(i)));
        if (gap <= 2.5 * Math.max(wa, wb) + 6 && bend < 0.6 && Math.max(wa, wb) < 2.2 * Math.min(wa, wb) + 1) { p.gaps.push([a, b]); p[1] = r[1]; continue; }
      }
      merged.push(Object.assign([r[0], r[1]], { gaps: [] }));
    }
    for (const r of merged) {
      const L = r[1] - r[0] + 1, ww = [];
      for (let k = 0; k < L; k++) ww.push(Wd(r[0] + k));
      for (const [a, b] of r.gaps) for (let i = a + 1; i < b; i++) ww[i - r[0]] = Wd(a) + ((Wd(b) - Wd(a)) * (i - a)) / (b - a); // across a branch: the width before it to the width after it
      const med = ww.map((_, k) => { const z = ww.slice(Math.max(0, k - 3), k + 4).sort((p, q) => p - q); return z[z.length >> 1]; });
      const sm = med.map((_, k) => { let a = 0, c = 0; for (let d = -4; d <= 4; d++) if (med[k + d] !== undefined) { a += med[k + d]; c++; } return a / c; });
      const pts = [];
      for (let k = 0; k < L; k++) { const [x, y] = at(r[0] + k), [dx, dy] = D(r[0] + k); pts.push([x + (dy * sm[k]) / 2, y - (dx * sm[k]) / 2]); }
      if (closed && L > 12) pts.push(pts[0].slice());
      cand.push({ pts, ww: sm, len: L });
    }
  }
  // both edges of a line give the same stroke: the longest first, then only the parts no kept stroke already covers
  // (near its middle and running the same way)
  cand.sort((a, b) => b.len - a.len);
  const own = new Map(), key = (x, y) => Math.floor(y / 4) * 65536 + Math.floor(x / 4), out = [];
  const dirAt = (p, i) => { const a = p[Math.max(0, i - 3)], b = p[Math.min(p.length - 1, i + 3)], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; };
  for (const c of cand) {
    const free = c.pts.map((p, i) => {
      const d = dirAt(c.pts, i), W0 = c.ww[Math.min(i, c.ww.length - 1)], R = Math.max(1.3, 0.55 * W0), cr = Math.ceil(R / 4) + 1;
      for (let Y = -cr; Y <= cr; Y++) for (let X = -cr; X <= cr; X++) for (const q of own.get(key(p[0] + 4 * X, p[1] + 4 * Y)) || []) {
        const lim = Math.max(1.3, 0.55 * Math.max(W0, q[4]));
        if (Math.hypot(q[0] - p[0], q[1] - p[1]) <= lim && Math.abs(q[2] * d[0] + q[3] * d[1]) > 0.75) return 0;
      }
      return 1;
    });
    // short taken stretches inside a free one (touching another line) do not cut the stroke
    for (let i = 0; i < free.length; i++) if (!free[i]) { let j = i; while (j < free.length && !free[j]) j++; if (i > 0 && j < free.length && j - i <= 6) free.fill(1, i, j); i = j; }
    for (let i = 0; i < free.length; i++) {
      if (!free[i]) continue;
      let j = i;
      while (j + 1 < free.length && free[j + 1]) j++;
      const need = Math.max(minLen, i > 0 || j < free.length - 1 ? 1.5 * c.ww[Math.min(i, c.ww.length - 1)] : 0);
      if (j - i + 1 >= need) {
        const pts = c.pts.slice(i, j + 1);
        out.push({ pts, cuts: [] });
        pts.forEach((p, k) => { const d = dirAt(pts, k), kk = key(p[0], p[1]); if (!own.has(kk)) own.set(kk, []); own.get(kk).push([p[0], p[1], d[0], d[1], c.ww[Math.min(i + k, c.ww.length - 1)]]); });
      }
      i = j;
    }
  }
  // ink no edge stroke covers (blots, stubby or very uneven bits, tight curls): the centreline's strokes there
  const near = (p) => { for (let Y = -2; Y <= 2; Y++) for (let X = -2; X <= 2; X++) for (const q of own.get(key(p[0] + 4 * X, p[1] + 4 * Y)) || []) if (Math.hypot(q[0] - p[0], q[1] - p[1]) <= Math.max(2, 0.6 * q[4] + 0.5)) return true; return false; };
  const left = []; // the centreline strokes, for patches that end up with none
  for (const st of spare ? spare() : []) {
    left.push(st.pts);
    const free = st.pts.map((p) => !near(p));
    for (let i = 0; i < free.length; i++) {
      if (!free[i]) continue;
      let j = i;
      while (j + 1 < free.length && free[j + 1]) j++;
      const m = st.pts[(i + j) >> 1], width = 2 * dist[Math.floor(m[1]) * w + Math.floor(m[0])] - 1;
      if (j - i + 1 >= Math.max(minLen, 2.5 * width)) out.push({ pts: st.pts.slice(i, j + 1), cuts: [] });
      i = j;
    }
  }
  // a patch of ink that got no stroke at all (a nostril, a short dash of blush) is drawn, however short it is
  if (left.length) {
    const lab = new Int32Array(w * h).fill(-1), has = [], size = [], st = [];
    for (let s0 = 0; s0 < w * h; s0++) {
      if (map[s0] < 128 || lab[s0] >= 0) continue;
      const id = has.length; has.push(false); size.push(0); lab[s0] = id; st.push(s0);
      while (st.length) { const i = st.pop(), x = i % w, y = (i - x) / w; size[id]++; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const X = x + dx, Y = y + dy, j = Y * w + X; if (X >= 0 && Y >= 0 && X < w && Y < h && map[j] >= 128 && lab[j] < 0) { lab[j] = id; st.push(j); } } }
    }
    const of = (pts) => { for (const [x, y] of pts) { const X = Math.floor(x), Y = Math.floor(y); if (X >= 0 && Y >= 0 && X < w && Y < h && lab[Y * w + X] >= 0) return lab[Y * w + X]; } return -1; };
    for (const o of out) { const id = of(o.pts); if (id >= 0) has[id] = true; }
    for (const pts of left) { const id = of(pts); if (id >= 0 && !has[id] && size[id] >= 9 && pts.length >= 4) out.push({ pts, cuts: [], detail: true }); }
  }
  return out;
}
