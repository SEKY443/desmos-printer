// Where the picture itself is full of detail (eyes, loose hair, lace) and where it is calm (skin, plain cloth, paper).
// The tracer keeps short lines apart where there is much to see, and joins more and tidies away where there is not.
//   detailMap(rgba, w, h, eyes) -> { at(x, y): 0 (calm) - 1 (full of detail), contrast(pts, width) }

const CELL = 4;

export function detailMap(rgba, w, h, eyes = []) {
  const W = Math.ceil(w / CELL), H = Math.ceil(h / CELL), n = w * h, g = new Float32Array(n), t = new Float32Array(n);
  // lightness, a little smoothed (JPEG noise and paper grain are no detail)
  for (let i = 0; i < n; i++) g[i] = 0.299 * rgba[4 * i] + 0.587 * rgba[4 * i + 1] + 0.114 * rgba[4 * i + 2];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x; t[i] = (g[x ? i - 1 : i] + 2 * g[i] + g[x < w - 1 ? i + 1 : i]) / 4; }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x; g[i] = (t[y ? i - w : i] + 2 * t[i] + t[y < h - 1 ? i + w : i]) / 4; }
  // how much of each small cell is edge
  let d = new Float32Array(W * H);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; if (Math.hypot(g[i + 1] - g[i - 1], g[i + w] - g[i - w]) > 22) d[((y / CELL) | 0) * W + ((x / CELL) | 0)] += 1 / (CELL * CELL); }
  // over a neighbourhood of about 1.3 % of the picture's long side
  const r = Math.max(2, Math.round((0.013 * Math.max(w, h)) / CELL));
  const box = (a, sx, sy, len, lines) => { const o = new Float32Array(a.length); for (let l = 0; l < lines; l++) { const p = l * sy; let s = 0, c = 0; for (let k = 0; k < Math.min(len, r); k++) { s += a[p + k * sx]; c++; } for (let k = 0; k < len; k++) { if (k + r < len) { s += a[p + (k + r) * sx]; c++; } if (k - r - 1 >= 0) { s -= a[p + (k - r - 1) * sx]; c--; } o[p + k * sx] = s / c; } } return o; };
  for (let k = 0; k < 2; k++) d = box(box(d, 1, W, W, H), W, 1, H, W);
  for (let i = 0; i < d.length; i++) d[i] = Math.max(0, Math.min(1, (d[i] - 0.05) / 0.3));
  // an eye is always full of detail
  for (const [x0, y0, x1, y1] of eyes) {
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = 0.62 * (x1 - x0), ry = 0.68 * (y1 - y0);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const u = Math.hypot(((x + 0.5) * CELL - cx) / rx, ((y + 0.5) * CELL - cy) / ry); if (u < 1.35) d[y * W + x] = Math.max(d[y * W + x], Math.min(1, (1.35 - u) / 0.35)); }
  }
  const px = (x, y) => g[Math.max(0, Math.min(h - 1, Math.floor(y))) * w + Math.max(0, Math.min(w - 1, Math.floor(x)))];
  return {
    at: (x, y) => d[Math.max(0, Math.min(H - 1, Math.floor(y / CELL))) * W + Math.max(0, Math.min(W - 1, Math.floor(x / CELL)))],
    /** How clearly the picture shows this line: the usual difference between it and what lies beside it, or between its two sides. */
    contrast(pts, width) {
      const v = [], o = width / 2 + 2.5;
      for (let i = 1; i < pts.length - 1; i += Math.max(1, pts.length >> 4)) { const dx = pts[i + 1][0] - pts[i - 1][0], dy = pts[i + 1][1] - pts[i - 1][1], l = Math.hypot(dx, dy) || 1, X = pts[i][0], Y = pts[i][1], a = px(X - (o * dy) / l, Y + (o * dx) / l), b = px(X + (o * dy) / l, Y - (o * dx) / l), c = px(X, Y); v.push(Math.max(Math.abs(a - b), Math.min(Math.abs(c - a), Math.abs(c - b)))); }
      return v.sort((a, b) => a - b)[v.length >> 1] ?? 255;
    },
  };
}
