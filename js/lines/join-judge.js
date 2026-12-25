// What the line-identity model looks at for two loose ends: a small square of the picture turned so that the line would
// run left to right through its middle. Used by the page and, unchanged, to make the training set (training/linkset.mjs).
//   pairCrop(pair, S, rgba, map, w, h, out, at) writes CH planes of N x N bytes; pairNumbers(pair, S) -> NUM numbers

import { distanceTo } from "../shared/raster.js";

export const N = 40, CH = 6, NUM = 6;

export function pairCrop({ a, b, g }, S, rgba, map, w, h, out, at = 0, blocks = null) {
  // blocks (optional, w*h bytes: the edges of the colour blocks) goes on a plane of its own after the others
  const wid = Math.max(S[a.i].wid, S[b.i].wid), span = Math.max(N, 1.3 * g + 6 * wid + 16), k = span / N; // picture px per crop px
  let ux = a.dir[0] - b.dir[0], uy = a.dir[1] - b.dir[1];
  const l = Math.hypot(ux, uy);
  if (l < 0.2) { ux = b.pt[0] - a.pt[0]; uy = b.pt[1] - a.pt[1]; const m = Math.hypot(ux, uy) || 1; ux /= m; uy /= m; if (m === 1 && !ux && !uy) ux = 1; } else { ux /= l; uy /= l; }
  const cx = (a.pt[0] + b.pt[0]) / 2, cy = (a.pt[1] + b.pt[1]) / 2, P = N * N;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const X = (x + 0.5 - N / 2) * k, Y = (y + 0.5 - N / 2) * k, px = cx + X * ux - Y * uy - 0.5, py = cy + X * uy + Y * ux - 0.5;
    const x0 = Math.floor(px), y0 = Math.floor(py), fx = px - x0, fy = py - y0, i = at + y * N + x;
    let R = 0, G = 0, B = 0, M = 0, E = 0;
    for (let q = 0; q < 4; q++) {
      const xx = x0 + (q & 1), yy = y0 + (q >> 1), c = ((q & 1) ? fx : 1 - fx) * ((q >> 1) ? fy : 1 - fy);
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) { R += 255 * c; G += 255 * c; B += 255 * c; continue; }
      const j = yy * w + xx;
      R += rgba[4 * j] * c; G += rgba[4 * j + 1] * c; B += rgba[4 * j + 2] * c; M += map[j] * c;
      if (blocks) E += blocks[j] * c;
    }
    out[i] = R; out[i + P] = G; out[i + 2 * P] = B; out[i + 3 * P] = M; out[i + 4 * P] = 0; out[i + 5 * P] = 0;
    if (blocks) out[i + 6 * P] = E;
  }
  // the two pieces themselves, each on a plane of its own, about 2 crop px wide
  [a, b].forEach((e, z) => {
    const p = S[e.i].pts, n = p.length;
    for (let q = 0; q < Math.min(n, Math.ceil(1.5 * span)); q++) {
      const [x, y] = e.e ? p[n - 1 - q] : p[q], dx = x - cx, dy = y - cy, X = (dx * ux + dy * uy) / k + N / 2 - 0.5, Y = (-dx * uy + dy * ux) / k + N / 2 - 0.5;
      for (let yy = Math.floor(Y); yy <= Math.floor(Y) + 1; yy++) for (let xx = Math.floor(X); xx <= Math.floor(X) + 1; xx++) {
        if (xx < 0 || yy < 0 || xx >= N || yy >= N) continue;
        const i = at + (4 + z) * P + yy * N + xx, v = 255 * (1 - Math.abs(xx - X)) * (1 - Math.abs(yy - Y));
        if (v > out[i]) out[i] = v;
      }
    }
  });
}

/** How wide the ink is along a piece of a line in this map (as join.js reckons it): (pts) -> px. */
export function widthsIn(map, w, h) {
  const paper = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) paper[i] = map[i] >= 128 ? 0 : 1;
  const dist = distanceTo(paper, w, h);
  return (pts) => {
    const d = [];
    for (let i = 0; i < pts.length; i += Math.max(1, Math.floor(pts.length / 60))) d.push(dist[Math.min(h - 1, Math.max(0, Math.floor(pts[i][1]))) * w + Math.min(w - 1, Math.max(0, Math.floor(pts[i][0])))]);
    d.sort((a, b) => a - b);
    return Math.max(1, 2 * d[d.length >> 1] - 0.5);
  };
}

export function pairNumbers({ a, b, g, c }, S) {
  const wa = S[a.i].wid, wb = S[b.i].wid, W1 = Math.max(wa, wb), cos = -(a.dir[0] * b.dir[0] + a.dir[1] * b.dir[1]);
  return [Math.min(g / W1, 12) / 6, Math.min(g, 40) / 20, cos, Math.log(W1 / Math.min(wa, wb)), Math.min(Math.min(a.len, b.len), 40) / 20, Math.min(c, 4) / 2];
}
