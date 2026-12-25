// The EYE BOOST key: wherever the picture is full of detail (eyes, loose hair, lace: detail.js) the line model reads it a
// second time, twice as large and sharpened. What it finds is mixed into the picture's own line map by how much detail
// there is, so there is no border between places read large and places that were not, and the picture is traced in one go.
//   detailTiles(detail, w, h) -> [[x0, y0, x1, y1]]     the parts worth reading again (picture px)
//   enlarge(rgba, w, h, tile) -> { data, w, h }         one part at twice the size, sharpened
//   mixer(map, w, h, detail) -> { add(big, tile), done() -> map }

export const ZOOM = 2;
const TILE = 384, OVER = 32, FROM = 0.15, FULL = 0.55;

export function detailTiles(detail, w, h) {
  const starts = (size) => { const o = []; for (let p = 0; ; p += TILE - 2 * OVER) { o.push(Math.max(0, Math.min(p, size - TILE))); if (p + TILE >= size) return o; } }, out = [];
  for (const y0 of starts(h)) for (const x0 of starts(w)) {
    const x1 = Math.min(w, x0 + TILE), y1 = Math.min(h, y0 + TILE);
    let most = 0, sum = 0, n = 0;
    for (let y = y0 + 2; y < y1; y += 8) for (let x = x0 + 2; x < x1; x += 8) { const d = detail.at(x, y); if (d > most) most = d; if (d > FROM) sum++; n++; }
    if (most > 0.4 && sum > 0.02 * n) out.push([x0, y0, x1, y1]);
  }
  return out;
}

export function enlarge(rgba, w, h, [x0, y0, x1, y1]) {
  const W = (x1 - x0) * ZOOM, H = (y1 - y0) * ZOOM, Q = W * H, data = new Uint8ClampedArray(4 * Q).fill(255);
  // cubic (Catmull-Rom): keeps the edges of thin lines; at twice the size there are only two sets of weights
  const wt = (t) => { const a = Math.abs(t); return a < 1 ? 1.5 * a ** 3 - 2.5 * a * a + 1 : a < 2 ? -0.5 * a ** 3 + 2.5 * a * a - 4 * a + 2 : 0; };
  const axis = (n, from, size) => { const at = new Int32Array(4 * n), k = new Float32Array(4 * n); for (let i = 0; i < n; i++) { const c = from + (i + 0.5) / ZOOM - 0.5, f = Math.floor(c); for (let d = 0; d < 4; d++) { at[4 * i + d] = Math.max(0, Math.min(size - 1, f + d - 1)); k[4 * i + d] = wt(c - f - d + 1); } } return { at, k }; };
  const X = axis(W, x0, w), Y = axis(H, y0, h), R = 5, G = Float32Array.from({ length: 2 * R + 1 }, (_, i) => Math.exp(-((i - R) ** 2) / (2 * 2.2 ** 2))), sum = G.reduce((a, b) => a + b, 0);
  for (let i = 0; i < G.length; i++) G[i] /= sum;
  const top = Math.max(0, y0 - 2), rows = Math.min(h, y1 + 2) - top, wide = new Float32Array(W * rows), big = new Float32Array(Q), a = new Float32Array(Q);
  for (let c = 0; c < 3; c++) {
    for (let y = 0; y < rows; y++) { const p = (top + y) * w; for (let x = 0, j = 0; x < W; x++, j += 4) wide[y * W + x] = X.k[j] * rgba[4 * (p + X.at[j]) + c] + X.k[j + 1] * rgba[4 * (p + X.at[j + 1]) + c] + X.k[j + 2] * rgba[4 * (p + X.at[j + 2]) + c] + X.k[j + 3] * rgba[4 * (p + X.at[j + 3]) + c]; }
    for (let y = 0, j = 0; y < H; y++, j += 4) { const r = [0, 1, 2, 3].map((d) => (Y.at[j + d] - top) * W), k0 = Y.k[j], k1 = Y.k[j + 1], k2 = Y.k[j + 2], k3 = Y.k[j + 3]; for (let x = 0; x < W; x++) big[y * W + x] = k0 * wide[r[0] + x] + k1 * wide[r[1] + x] + k2 * wide[r[2] + x] + k3 * wide[r[3] + x]; }
    // sharpened: 1.3 times the difference from a blurred copy
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { let s = 0; for (let d = -R; d <= R; d++) s += G[d + R] * big[y * W + (x + d < 0 ? 0 : x + d >= W ? W - 1 : x + d)]; a[y * W + x] = s; }
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { let s = 0; for (let d = -R; d <= R; d++) s += G[d + R] * a[(y + d < 0 ? 0 : y + d >= H ? H - 1 : y + d) * W + x]; const i = y * W + x, diff = big[i] - s; data[4 * i + c] = Math.abs(diff) > 2 ? big[i] + 1.3 * diff : big[i]; }
  }
  return { data, w: W, h: H };
}

export function mixer(map, w, h, detail) {
  const sum = new Float32Array(w * h), wt = new Float32Array(w * h);
  return {
    /** The enlarged reading of one part; neighbouring parts fade into each other. */
    add(big, [x0, y0, x1, y1]) {
      const W = x1 - x0, H = y1 - y0, S = W * ZOOM;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        // (a part's rim is read without its surroundings: little weight, except at the picture's own border)
        const rim = Math.min(x0 > 0 ? x + 0.5 : 1e9, y0 > 0 ? y + 0.5 : 1e9, x1 < w ? W - x - 0.5 : 1e9, y1 < h ? H - y - 0.5 : 1e9), k = Math.max(0.001, Math.min(1, (rim - 4) / (OVER - 4)));
        const b = ZOOM * y * S + ZOOM * x, i = (y0 + y) * w + x0 + x;
        sum[i] += (k * (big[b] + big[b + 1] + big[b + S] + big[b + S + 1])) / 4; wt[i] += k;
      }
    },
    done() {
      const out = map.slice();
      // detail between its cells, evenly
      const at = (x, y) => { const X = x / 4 - 0.5, Y = y / 4 - 0.5, i = Math.floor(X), j = Math.floor(Y), f = X - i, g = Y - j, q = (a, b) => detail.at(4 * a + 2, 4 * b + 2); return (q(i, j) * (1 - f) + q(i + 1, j) * f) * (1 - g) + (q(i, j + 1) * (1 - f) + q(i + 1, j + 1) * f) * g; };
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (wt[i] < 0.01) continue;
        const t = Math.max(0, Math.min(1, (at(x + 0.5, y + 0.5) - FROM) / (FULL - FROM))), f = t * t * (3 - 2 * t);
        if (f > 0) out[i] = Math.round((f * sum[i]) / wt[i] + (1 - f) * map[i]);
      }
      return out;
    },
  };
}
