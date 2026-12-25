// BRUSH: every line one stroke of the brush: one shape in one colour from end to end, as wide as the ink is in the picture.
// Which ink is one line is known already (vectors.js); here each line is swept with a round brush of the ink's width and
// the outline of that is traced, so a line is never made of patches. Ink that is no line (dots, blots) is a shape of its own.
//   brushLines(lines, map, rgba, w, h, { colours, least }) -> { svg, strokes }     lines: [{ p: points, a px apart }]
import { distanceTo } from "../shared/raster.js";
import { fitStroke } from "../shared/strokes.js";
import { outlines } from "./edges.js";

const r1 = (v) => Math.round(v * 10) / 10;

/** Closed rings as a path, smooth between real corners. */
function ringPath(rings, k, x0, y0) {
  let out = "";
  for (const p of rings) {
    const q = p.map(([x, y]) => [x / k + x0, y / k + y0]);
    let d = "";
    for (const g of fitStroke(q.concat([q[0]]), { tol: 0.3, cornerDeg: 60 })) {
      if (!d) d = `M${r1(g.p0[0])} ${r1(g.p0[1])}`;
      d += g.type === "C" ? `C${r1(g.c1[0])} ${r1(g.c1[1])} ${r1(g.c2[0])} ${r1(g.c2[1])} ${r1(g.p1[0])} ${r1(g.p1[1])}` : `L${r1(g.p1[0])} ${r1(g.p1[1])}`;
    }
    if (d) out += d + "Z";
  }
  return out;
}

export function brushLines(lines, map, rgba, w, h, { colours = 8, least = 12 } = {}) {
  const n = w * h, paper = new Uint8Array(n);
  for (let i = 0; i < n; i++) paper[i] = map[i] >= 128 ? 0 : 1;
  const dist = distanceTo(paper, w, h), done = new Uint8Array(n), shapes = [];
  const at = ([x, y]) => Math.min(h - 1, Math.max(0, Math.floor(y))) * w + Math.min(w - 1, Math.max(0, Math.floor(x)));
  // the colour of a line: its darker ink, one for the whole line
  const inkOf = (px) => {
    const c = px.map((i) => [rgba[4 * i], rgba[4 * i + 1], rgba[4 * i + 2]]).sort((a, b) => a[0] + a[1] + a[2] - b[0] - b[1] - b[2]);
    return c[Math.floor(c.length * 0.25)] || [0, 0, 0];
  };
  // 1. how wide each line is along its way, and which line every pixel of ink belongs to: the nearest one
  const owner = new Int32Array(n).fill(-1), gap = new Float32Array(n).fill(Infinity);
  const strokes = lines.filter(({ p }) => p.length > 1).map(({ p }, id) => {
    // half the ink's width at each point (the widest within 2 px: the line may run a little off the middle), evened out
    const raw = p.map(([x, y]) => { let m = 0; for (let b = -2; b <= 2; b++) for (let a = -2; a <= 2; a++) m = Math.max(m, dist[at([x + a, y + b])] - 0.35 * Math.hypot(a, b)); return Math.max(0.55, m - 0.25); });
    const s = raw.slice().sort((a, b) => a - b), most = 2 * s[s.length >> 1] + 0.8, R = Math.max(5, Math.min(14, Math.round(p.length / 7))); // (a crossing or a blot does not swell it)
    const half = raw.map((_, i) => { let a = 0, c = 0; for (let k = Math.max(0, i - R); k <= Math.min(raw.length - 1, i + R); k++) { const v = R + 1 - Math.abs(k - i); a += v * Math.min(most, raw[k]); c += v; } return a / c; });
    p.forEach(([x, y], i) => {
      const r = 1.3 * half[i] + 1.5, q = Math.ceil(r);
      for (let b = -q; b <= q; b++) for (let a = -q; a <= q; a++) {
        const X = Math.floor(x) + a, Y = Math.floor(y) + b;
        if (X < 0 || Y < 0 || X >= w || Y >= h || paper[Y * w + X]) continue;
        const d = Math.hypot(X + 0.5 - x, Y + 0.5 - y);
        if (d <= r && d < gap[Y * w + X]) { gap[Y * w + X] = d; owner[Y * w + X] = id; }
      }
    });
    return { p, half };
  });
  // 2. each line swept with its brush, together with all the ink that is its own, on a finer grid; the outline of that
  strokes.forEach(({ p, half }, id) => {
    const k = 3, pad = 1.3 * Math.max(...half) + 4;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of p) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    x0 = Math.floor(x0 - pad); y0 = Math.floor(y0 - pad);
    const W = Math.ceil((x1 + pad - x0) * k), H = Math.ceil((y1 + pad - y0) * k), f = new Float32Array(W * H);
    p.forEach(([x, y], i) => {
      const cx = (x - x0) * k, cy = (y - y0) * k, r = half[i] * k, r2 = Math.ceil(r + 1);
      for (let b = Math.max(0, Math.floor(cy - r2)); b < Math.min(H, cy + r2 + 1); b++) for (let a = Math.max(0, Math.floor(cx - r2)); a < Math.min(W, cx + r2 + 1); a++) { const v = 128 + 100 * Math.max(-1, Math.min(1, r - Math.hypot(a + 0.5 - cx, b + 0.5 - cy))); if (v > f[b * W + a]) f[b * W + a] = v; }
      const q = Math.ceil(half[i] + 1.5);
      for (let b = -q; b <= q; b++) for (let a = -q; a <= q; a++) if (a * a + b * b <= (half[i] + 1.5) ** 2) { const X = Math.floor(x) + a, Y = Math.floor(y) + b; if (X >= 0 && Y >= 0 && X < w && Y < h) done[Y * w + X] = 1; }
    });
    // its own ink outside the sweep, softened (1-2-1 at the picture's size, read in between): the edge stays smooth
    // (only where it is a real part of the line, a thick end or a bulge: the rough rim, about a pixel, would fray the edge)
    const cw = Math.ceil(W / k) + 2, chh = Math.ceil(H / k) + 2, soft = new Float32Array(cw * chh), over = new Float32Array(cw * chh).fill(Infinity), keep = new Uint8Array(cw * chh);
    const mine = (x, y) => x + x0 >= 0 && y + y0 >= 0 && x + x0 < w && y + y0 < h && owner[(y + y0) * w + x + x0] === id;
    p.forEach(([x, y], i) => {
      const q = Math.ceil(1.3 * half[i] + 1.5), X = Math.floor(x) - x0, Y = Math.floor(y) - y0;
      for (let b = Math.max(0, Y - q); b <= Math.min(chh - 1, Y + q); b++) for (let a = Math.max(0, X - q); a <= Math.min(cw - 1, X + q); a++) over[b * cw + a] = Math.min(over[b * cw + a], Math.hypot(a + x0 + 0.5 - x, b + y0 + 0.5 - y) - half[i]);
    });
    for (let y = 0; y < chh; y++) for (let x = 0; x < cw; x++) if (mine(x, y)) keep[y * cw + x] = over[y * cw + x] > 0.7 ? 2 : 1; // 2: outside the sweep
    for (let s0 = 0; s0 < keep.length; s0++) {
      if (keep[s0] !== 2) continue;
      const px = [s0]; let deep = 0; keep[s0] = 3;
      for (let t = 0; t < px.length; t++) { const i = px[t], x = i % cw; deep = Math.max(deep, over[i]); for (const j of [x > 0 ? i - 1 : -1, x < cw - 1 ? i + 1 : -1, i - cw, i + cw]) if (j >= 0 && j < keep.length && keep[j] === 2) { keep[j] = 3; px.push(j); } }
      if (px.length < 8 || deep < 1.8) for (const i of px) keep[i] = 0;
    }
    const own = (x, y) => (x >= x0 && y >= y0 && x - x0 < cw && y - y0 < chh && keep[(y - y0) * cw + x - x0] ? 1 : 0);
    for (let y = 0; y < chh; y++) for (let x = 0; x < cw; x++) { let v = 0; for (let b = -1; b < 2; b++) for (let a = -1; a < 2; a++) v += own(x0 + x + a, y0 + y + b) * (2 - Math.abs(a)) * (2 - Math.abs(b)); soft[y * cw + x] = (v / 16) * 255; if (own(x0 + x, y0 + y)) done[(y0 + y) * w + x0 + x] = 1; }
    const from = new Int32Array(chh + 1).fill(cw), to = new Int32Array(chh + 1).fill(-1); // where each row has any
    for (let y = 0; y < chh; y++) for (let x = 0; x < cw; x++) if (soft[y * cw + x]) { from[y] = Math.min(from[y], x); to[y] = x; }
    for (let y = 0; y < H; y++) {
      const Y = Math.max(0, (y + 0.5) / k - 0.5), b = Math.floor(Y), t = Y - b, end = Math.min(W, (Math.max(to[b], to[b + 1]) + 2) * k);
      for (let x = Math.max(0, (Math.min(from[b], from[b + 1]) - 1) * k); x < end; x++) {
        const X = Math.max(0, (x + 0.5) / k - 0.5), a = Math.floor(X), u = X - a, q = b * cw + a;
        const v = (soft[q] * (1 - u) + soft[q + 1] * u) * (1 - t) + (soft[q + cw] * (1 - u) + soft[q + cw + 1] * u) * t;
        if (v > f[y * W + x]) f[y * W + x] = v;
      }
    }
    const rings = outlines(f, W, H, 128).filter((r) => r.length > 5).filter((r) => { let a = 0; for (let i = 0; i < r.length; i++) { const q = r[(i + 1) % r.length]; a += r[i][0] * q[1] - q[0] * r[i][1]; } return Math.abs(a) / 2 > 4 * k * k; }); // (no pinholes)
    const d = ringPath(rings, k, x0, y0);
    if (d) shapes.push({ d, c: inkOf(p.map(at)), size: p.length });
  });
  // ink no line covers: each patch one shape
  const st = [], left = (i) => !paper[i] && !done[i];
  for (let s0 = 0; s0 < n; s0++) {
    if (!left(s0)) continue;
    const px = []; done[s0] = 1; st.push(s0);
    let x0 = w, y0 = h, x1 = 0, y1 = 0;
    while (st.length) { const i = st.pop(), x = i % w, y = (i - x) / w; px.push(i); x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) if (j >= 0 && j < n && left(j)) { done[j] = 1; st.push(j); } }
    if (px.length < least || px.length / (Math.max(x1 - x0, y1 - y0) + 1) < 2) continue; // specks, and the rough rim of a line
    const W = x1 - x0 + 5, H = y1 - y0 + 5, f = new Float32Array(W * H);
    for (const i of px) { const x = (i % w) - x0 + 2, y = Math.floor(i / w) - y0 + 2; for (let b = -1; b < 2; b++) for (let a = -1; a < 2; a++) f[(y + b) * W + x + a] += (255 / 16) * (2 - Math.abs(a)) * (2 - Math.abs(b)); }
    const d = ringPath(outlines(f, W, H, 110).filter((r) => r.length > 5), 1, x0 - 2, y0 - 2);
    if (d) shapes.push({ d, c: inkOf(px), size: px.length });
  }
  // a few inks for the whole drawing (k-means, by length)
  const order = shapes.slice().sort((a, b) => b.size - a.size);
  let ink = []; for (const s of order) { if (ink.length >= colours) break; if (ink.every((c) => Math.hypot(c[0] - s.c[0], c[1] - s.c[1], c[2] - s.c[2]) > 28)) ink.push(s.c.slice()); }
  const near = (c) => { let b = 0, bd = Infinity; ink.forEach((q, i) => { const d = Math.hypot(q[0] - c[0], q[1] - c[1], q[2] - c[2]); if (d < bd) { bd = d; b = i; } }); return b; };
  for (let it = 0; it < 8; it++) { const a = ink.map(() => [0, 0, 0, 0]); for (const s of shapes) { const q = a[near(s.c)]; for (let i = 0; i < 3; i++) q[i] += s.c[i] * s.size; q[3] += s.size; } ink = ink.map((c, i) => (a[i][3] ? [0, 1, 2].map((j) => a[i][j] / a[i][3]) : c)); }
  const hex = ink.map((c) => "#" + c.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join(""));
  const body = order.map((s) => `<path d="${s.d}" fill="${hex[near(s.c)]}" fill-rule="evenodd" data-flat="1" data-brush="1"/>`);
  return { svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}"><g id="lines">${body.join("")}</g></svg>`, strokes: body.length };
}
