// Raster and contour helpers shared by the line engine (flat.js, shapes.js, strokes.js) and the page: OKLab colour,
// connected regions, distance transforms, polygon rasterising and contour tracing / smoothing / fitting. Pure
// functions on typed arrays (no DOM), unit-tested under node.

// ---------- colour ----------
const srgbToLinear = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const LIN = new Float32Array(256).map((_, i) => srgbToLinear(i));

/** sRGB 0-255 -> OKLab [L, a, b]. */
export function oklab(r, g, b) {
  const lr = LIN[r], lg = LIN[g], lb = LIN[b];
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/**
 * Line pixels: clearly darker than the brightest pixel around them (OKLab lightness at least `drop` below the
 * max within `radius` px) and dark enough overall (L < `maxL`). Catches thin sketch lines that are all "edge".
 */
export function lineMask(data, w, h, { drop = 0.18, maxL = 0.65, radius = 3, weakDrop = 0.08, weakMaxL = 0.8 } = {}) {
  const L = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) L[i] = oklab(data[4 * i], data[4 * i + 1], data[4 * i + 2])[0];
  // separable max filter
  const tmp = new Float32Array(w * h), mx = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let m = 0;
    for (let k = Math.max(0, x - radius); k <= Math.min(w - 1, x + radius); k++) m = Math.max(m, L[y * w + k]);
    tmp[y * w + x] = m;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let m = 0;
    for (let k = Math.max(0, y - radius); k <= Math.min(h - 1, y + radius); k++) m = Math.max(m, tmp[k * w + x]);
    mx[y * w + x] = m;
  }
  // hysteresis: clearly dark pixels are lines; faint ones only where they connect (8-way) to a clear one,
  // which joins anti-aliased pencil strokes without picking up isolated noise
  const mask = new Uint8Array(w * h), weak = new Uint8Array(w * h);
  const stack = [];
  for (let i = 0; i < w * h; i++) {
    const dl = mx[i] - L[i];
    if (dl > drop && L[i] < maxL) { mask[i] = 1; stack.push(i); }
    else if (dl > weakDrop && L[i] < weakMaxL) weak[i] = 1;
  }
  while (stack.length) {
    const i = stack.pop(), x = i % w, y = (i / w) | 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
      const j = yy * w + xx;
      if (weak[j] && !mask[j]) { mask[j] = 1; stack.push(j); }
    }
  }
  return mask;
}

// ---------- regions ----------
/**
 * 4-connected components of equal labels. Returns { comp: Int32Array (region id per pixel), regions: [{ id, label,
 * area, x0, y0, x1, y1, seed }] } where seed is the first pixel (top-left-most, row major) of the region.
 */
export function components(labels, w, h) {
  const comp = new Int32Array(w * h).fill(-1);
  const regions = [];
  const stack = new Int32Array(w * h);
  for (let start = 0; start < w * h; start++) {
    if (comp[start] !== -1) continue;
    const id = regions.length, lab = labels[start];
    let sp = 0, area = 0, x0 = w, y0 = h, x1 = -1, y1 = -1;
    stack[sp++] = start;
    comp[start] = id;
    while (sp) {
      const i = stack[--sp], x = i % w, y = (i / w) | 0;
      area++;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (x > 0 && comp[i - 1] === -1 && labels[i - 1] === lab) { comp[i - 1] = id; stack[sp++] = i - 1; }
      if (x < w - 1 && comp[i + 1] === -1 && labels[i + 1] === lab) { comp[i + 1] = id; stack[sp++] = i + 1; }
      if (y > 0 && comp[i - w] === -1 && labels[i - w] === lab) { comp[i - w] = id; stack[sp++] = i - w; }
      if (y < h - 1 && comp[i + w] === -1 && labels[i + w] === lab) { comp[i + w] = id; stack[sp++] = i + w; }
    }
    regions.push({ id, label: lab, area, x0, y0, x1, y1, seed: start });
  }
  return { comp, regions };
}

/** Relabel regions smaller than `minArea` to the label they share the longest border with; repeat until stable. */
export function mergeSmall(labels, w, h, minArea, maxRounds = 6, minFor = null) {
  let lab = labels.slice();
  const min = (l) => (minFor ? minFor(l) : minArea);
  for (let round = 0; round < maxRounds; round++) {
    const { comp, regions } = components(lab, w, h);
    const small = regions.filter((r) => r.area < min(r.label));
    if (!small.length) break;
    const border = new Map(); // region id -> Map(label -> count)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x, c = comp[i];
        if (regions[c].area >= min(regions[c].label)) continue;
        const add = (j) => {
          const cj = comp[j];
          if (cj === c) return;
          let m = border.get(c);
          if (!m) border.set(c, (m = new Map()));
          m.set(lab[j], (m.get(lab[j]) || 0) + 1);
        };
        if (x > 0) add(i - 1); if (x < w - 1) add(i + 1); if (y > 0) add(i - w); if (y < h - 1) add(i + w);
      }
    }
    const target = new Map();
    for (const r of small) {
      const m = border.get(r.id);
      if (!m) continue; // the whole image is one small region
      let best = -1, bc = -1;
      for (const [l, n] of m) if (n > bc) { bc = n; best = l; }
      target.set(r.id, best);
    }
    if (!target.size) break;
    for (let i = 0; i < w * h; i++) { const t = target.get(comp[i]); if (t !== undefined) lab[i] = t; }
  }
  return lab;
}

/**
 * Area enclosed by a region's outer contour (the region plus its holes), found by flooding the region's bbox
 * from the outside over non-region pixels.
 */
export function filledArea(comp, w, region) {
  const { x0, y0, x1, y1, id } = region;
  const bw = x1 - x0 + 3, bh = y1 - y0 + 3; // 1 px margin around the bbox
  const outside = new Uint8Array(bw * bh);
  const inRegion = (bx, by) => {
    const x = bx + x0 - 1, y = by + y0 - 1;
    return x >= x0 && x <= x1 && y >= y0 && y <= y1 && comp[y * w + x] === id;
  };
  const stack = [0];
  outside[0] = 1;
  let n = 0;
  while (stack.length) {
    const j = stack.pop(), bx = j % bw, by = (j / bw) | 0;
    n++;
    for (const [nx, ny] of [[bx - 1, by], [bx + 1, by], [bx, by - 1], [bx, by + 1]]) {
      if (nx < 0 || ny < 0 || nx >= bw || ny >= bh) continue;
      const k = ny * bw + nx;
      if (!outside[k] && !inRegion(nx, ny)) { outside[k] = 1; stack.push(k); }
    }
  }
  return bw * bh - n;
}

// ---------- peeling: base colours from the outside in ----------

/** Even-odd scanline fill of a closed polygon (pixel-corner coordinates); calls put(i) for every pixel centre inside. */
export function rasterPolygon(pts, w, h, put) {
  let y0 = Infinity, y1 = -Infinity;
  for (const p of pts) { if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; }
  const n = pts.length, xs = [];
  for (let y = Math.max(0, Math.floor(y0)); y <= Math.min(h - 1, Math.ceil(y1)); y++) {
    const yc = y + 0.5;
    xs.length = 0;
    for (let i = 0; i < n; i++) {
      const a = pts[i], b = pts[(i + 1) % n];
      if ((a[1] <= yc) !== (b[1] <= yc)) xs.push(a[0] + ((yc - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
    }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const from = Math.max(0, Math.ceil(xs[k] - 0.5)), to = Math.min(w - 1, Math.floor(xs[k + 1] - 0.5));
      for (let x = from; x <= to; x++) put(y * w + x);
    }
  }
}

// ---------- contour ----------
/**
 * Outer boundary of a region as a closed polygon on pixel corners (crack following, clockwise in image
 * coordinates). Starts at the region's first pixel in row-major order, which always lies on the outer boundary.
 */
export function traceOuter(comp, w, h, region, { raw = false } = {}) {
  const id = region.id;
  const inside = (x, y) => x >= 0 && y >= 0 && x < w && y < h && comp[y * w + x] === id;
  const sx = region.seed % w, sy = (region.seed / w) | 0;
  // walk along pixel edges keeping the region on the right; directions: 0 right, 1 down, 2 left, 3 up
  const DX = [1, 0, -1, 0], DY = [0, 1, 0, -1];
  let x = sx, y = sy, dir = 0; // top-left corner of the first pixel, heading right along its top edge
  const pts = [[x, y]];
  const max = 4 * (region.area + 2) + 8;
  for (let guard = 0; guard < max; guard++) {
    // pixels ahead-left and ahead-right of the current edge, relative to direction
    const lx = x + (dir === 0 ? 0 : dir === 1 ? 0 : dir === 2 ? -1 : -1), ly = y + (dir === 0 ? -1 : dir === 1 ? 0 : dir === 2 ? 0 : -1);
    const rx = x + (dir === 0 ? 0 : dir === 1 ? -1 : dir === 2 ? -1 : 0), ry = y + (dir === 0 ? 0 : dir === 1 ? 0 : dir === 2 ? -1 : -1);
    const left = inside(lx, ly), right = inside(rx, ry);
    if (right && !left) { /* straight */ } else if (right && left) dir = (dir + 3) % 4; // turn left
    else dir = (dir + 1) % 4; // turn right
    x += DX[dir]; y += DY[dir];
    if (x === sx && y === sy) break;
    pts.push([x, y]);
  }
  return raw ? pts : dedupeCollinear(pts);
}

/**
 * Push a closed contour outward by `d` px (along the outward normal; the contour keeps the region on its right).
 * A small bleed hides the hairline seams between neighbouring shapes; later shapes are drawn on top anyway.
 */
export function offsetContour(pts, d, k = 3) {
  const n = pts.length;
  if (!d || n < 3) return pts;
  const s = Math.max(1, Math.min(k, Math.floor((n - 1) / 2))); // wider normal: no zigzag on pixel stairs
  return pts.map((p, i) => {
    const a = pts[(i + n - s) % n], b = pts[(i + s) % n];
    const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1;
    return [p[0] + (dy / L) * d, p[1] - (dx / L) * d]; // left of the walking direction = outside
  });
}

/** Moving-average smoothing of a closed unit-step contour (removes pixel stair-steps before simplification). */
export function smoothContour(pts, radius = 2) {
  const n = pts.length;
  if (n < 2 * radius + 3) return pts;
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    let sx = 0, sy = 0;
    for (let k = -radius; k <= radius; k++) { const p = pts[(i + k + n) % n]; sx += p[0]; sy += p[1]; }
    out[i] = [sx / (2 * radius + 1), sy / (2 * radius + 1)];
  }
  return out;
}

function dedupeCollinear(pts) {
  const out = [];
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[(i + n - 1) % n], b = pts[i], c = pts[(i + 1) % n];
    if ((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) !== 0) out.push(b);
  }
  return out.length >= 3 ? out : pts;
}

// ---------- curve fitting (Schneider, Graphics Gems 1990; written from the published description) ----------
const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
const mulv = (a, k) => [a[0] * k, a[1] * k];
const norm = (a) => { const l = Math.hypot(a[0], a[1]) || 1; return [a[0] / l, a[1] / l]; };
function chordParams(pts) {
  const u = [0];
  for (let i = 1; i < pts.length; i++) u.push(u[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const L = u[u.length - 1] || 1;
  return u.map((v) => v / L);
}
function fitOne(pts, u, t1, t2) {
  const p0 = pts[0], p3 = pts[pts.length - 1];
  let c00 = 0, c01 = 0, c11 = 0, x0 = 0, x1 = 0;
  // (plain numbers here and below, no small arrays: this runs for every point of every outline)
  const [t1x, t1y] = t1, [t2x, t2y] = t2, [p0x, p0y] = p0, [p3x, p3y] = p3;
  for (let i = 0; i < pts.length; i++) {
    const t = u[i], s = 1 - t, b1 = 3 * s * s * t, b2 = 3 * s * t * t, k0 = s * s * s + b1, k3 = b2 + t * t * t;
    const ax = t1x * b1, ay = t1y * b1, bx = t2x * b2, by = t2y * b2;
    c00 += ax * ax + ay * ay; c01 += ax * bx + ay * by; c11 += bx * bx + by * by;
    const dx = pts[i][0] - (p0x * k0 + p3x * k3), dy = pts[i][1] - (p0y * k0 + p3y * k3);
    x0 += ax * dx + ay * dy; x1 += bx * dx + by * dy;
  }
  const det = c00 * c11 - c01 * c01;
  let al = det ? (x0 * c11 - x1 * c01) / det : 0, ar = det ? (c00 * x1 - c01 * x0) / det : 0;
  const seg = Math.hypot(p3[0] - p0[0], p3[1] - p0[1]);
  if (al < 1e-6 * seg || ar < 1e-6 * seg || !Number.isFinite(al) || !Number.isFinite(ar)) al = ar = seg / 3; // fall back to a heuristic
  return [p0, add(p0, mulv(t1, al)), add(p3, mulv(t2, ar)), p3];
}
function maxErr(pts, u, c) {
  let m = 0, at = pts.length >> 1;
  const [[ax, ay], [bx, by], [cx, cy], [dx, dy]] = c;
  for (let i = 1; i < pts.length - 1; i++) {
    const t = u[i], s = 1 - t, k0 = s * s * s, k1 = 3 * s * s * t, k2 = 3 * s * t * t, k3 = t * t * t;
    const x = ax * k0 + bx * k1 + (cx * k2 + dx * k3) - pts[i][0], y = ay * k0 + by * k1 + (cy * k2 + dy * k3) - pts[i][1], d = x * x + y * y;
    if (d > m) { m = d; at = i; }
  }
  return [Math.sqrt(m), at];
}
function reparam(pts, u, c) { // one Newton-Raphson step per point
  const [[ax, ay], [bx, by], [cx, cy], [dx, dy]] = c;
  const ex = (bx - ax) * 3, ey = (by - ay) * 3, fx = (cx - bx) * 3, fy = (cy - by) * 3, gx = (dx - cx) * 3, gy = (dy - cy) * 3; // the slope's control points
  const hx = (fx - ex) * 2, hy = (fy - ey) * 2, jx = (gx - fx) * 2, jy = (gy - fy) * 2; // the bend's
  return u.map((t, i) => {
    const s = 1 - t, k0 = s * s * s, k1 = 3 * s * s * t, k2 = 3 * s * t * t, k3 = t * t * t;
    const x = ax * k0 + bx * k1 + (cx * k2 + dx * k3) - pts[i][0], y = ay * k0 + by * k1 + (cy * k2 + dy * k3) - pts[i][1];
    const vx = ex * (s * s) + fx * (2 * s * t) + gx * (t * t), vy = ey * (s * s) + fy * (2 * s * t) + gy * (t * t), wx = hx * s + jx * t, wy = hy * s + jy * t;
    const den = vx * vx + vy * vy + (x * wx + y * wy);
    return Math.min(1, Math.max(0, den ? t - (x * vx + y * vy) / den : t));
  });
}
/** Fit cubic Beziers to an open run of points with end tangents t1 (forward) and t2 (backward), within `tol` px. */
export function fitCubics(pts, t1, t2, tol, depth = 0) {
  const line = (a, b) => [a, add(a, mulv(sub(b, a), 1 / 3)), add(a, mulv(sub(b, a), 2 / 3)), b];
  if (pts.length === 2) return [line(pts[0], pts[1])];
  // a fit whose control points leave the points' box (plus a margin) bulges off the shape: treat it as failed
  let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
  for (const p of pts) { bx0 = Math.min(bx0, p[0]); by0 = Math.min(by0, p[1]); bx1 = Math.max(bx1, p[0]); by1 = Math.max(by1, p[1]); }
  const m = 2 * tol + 1;
  const inBox = (c) => c.every((p) => p[0] >= bx0 - m && p[0] <= bx1 + m && p[1] >= by0 - m && p[1] <= by1 + m);
  let u = chordParams(pts), c = fitOne(pts, u, t1, t2), [err, at] = maxErr(pts, u, c);
  if (err <= tol && inBox(c)) return [c];
  if (err <= 4 * tol) {
    for (let k = 0; k < 4; k++) { u = reparam(pts, u, c); c = fitOne(pts, u, t1, t2); [err, at] = maxErr(pts, u, c); if (err <= tol && inBox(c)) return [c]; }
  }
  if (depth > 12 || pts.length < 4) return inBox(c) ? [c] : pts.slice(1).map((p, i) => line(pts[i], p));
  at = Math.min(pts.length - 2, Math.max(1, at));
  const tc = norm(sub(pts[at - 1], pts[at + 1])); // centre tangent, pointing backward
  return fitCubics(pts.slice(0, at + 1), t1, tc, tol, depth + 1).concat(fitCubics(pts.slice(at), mulv(tc, -1), t2, tol, depth + 1));
}

// ---------- "shrink-wrap" outlines (active contour / snake) ----------
/** 1-D squared Euclidean distance transform (Felzenszwalb & Huttenlocher), in place on f with spacing 1. */
function edt1d(f, n, d, v, z) {
  let k = 0;
  v[0] = 0; z[0] = -Infinity; z[1] = Infinity;
  for (let q = 1; q < n; q++) {
    let s;
    while ((s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k])) <= z[k]) k--;
    k++; v[k] = q; z[k] = s; z[k + 1] = Infinity;
  }
  k = 0;
  for (let q = 0; q < n; q++) { while (z[k + 1] < q) k++; d[q] = (q - v[k]) ** 2 + f[v[k]]; }
}
/** Euclidean distance from every cell to the nearest cell where target[i] is set. */
export function distanceTo(target, w, h) {
  const INF = 1e12, g = new Float64Array(w * h);
  for (let i = 0; i < w * h; i++) g[i] = target[i] ? 0 : INF;
  const n = Math.max(w, h), f = new Float64Array(n), d = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
  for (let x = 0; x < w; x++) { for (let y = 0; y < h; y++) f[y] = g[y * w + x]; edt1d(f, h, d, v, z); for (let y = 0; y < h; y++) g[y * w + x] = d[y]; }
  for (let y = 0; y < h; y++) { for (let x = 0; x < w; x++) f[x] = g[y * w + x]; edt1d(f, w, d, v, z); for (let x = 0; x < w; x++) g[y * w + x] = Math.sqrt(d[x]); }
  return g;
}

/** Resample a closed polygon to points about `step` apart. */
export function resampleClosed(pts, step) {
  const n = pts.length;
  let len = 0;
  for (let i = 0; i < n; i++) len += Math.hypot(pts[(i + 1) % n][0] - pts[i][0], pts[(i + 1) % n][1] - pts[i][1]);
  const m = Math.max(8, Math.round(len / step)), out = [];
  const seg = len / m;
  let i = 0, t = 0, acc = 0;
  for (let k = 0; k < m; k++) {
    const target = k * seg;
    while (true) {
      const a = pts[i % n], b = pts[(i + 1) % n], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (acc + L >= target || i > 2 * n) { t = L ? (target - acc) / L : 0; out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); break; }
      acc += L; i++;
    }
  }
  return out;
}

/** The colour under the strokes: each stroke pixel takes the label of the nearest non-stroke pixel (BFS). */
export function fillUnder(labels, stroke, w, h) {
  const out = Int32Array.from(labels), q = new Int32Array(w * h), done = new Uint8Array(w * h);
  let head = 0, tail = 0;
  for (let i = 0; i < w * h; i++) if (!stroke[i]) { done[i] = 1; q[tail++] = i; }
  if (!tail) return out;
  while (head < tail) {
    const i = q[head++], x = i % w;
    for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i >= w ? i - w : -1, i + w < w * h ? i + w : -1]) {
      if (j < 0 || done[j]) continue;
      done[j] = 1; out[j] = out[i]; q[tail++] = j;
    }
  }
  return out;
}

