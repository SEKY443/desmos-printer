// Image clean-up before tracing (pure functions on RGBA arrays, no DOM).
//   bilateral: edge-preserving denoise. Each pixel becomes a weighted mean of its neighbours, weighted by both
//              distance and colour similarity, so JPEG noise and blocks inside a colour area are flattened while
//              an edge (a big colour step) is left alone.
//   unsharp:   sharpening. Adds back `amount` x (image - blurred image), which steepens edges, so fewer pixels sit
//              half-way between two colours (each such pixel becomes a thin band of extra colour when traced).

/** Bilateral filter, radius r (px), colour sigma in RGB units, spatial sigma in px. Returns a new array. */
export function bilateral(data, w, h, { r = 2, sigmaColor = 24, sigmaSpace = 1.5 } = {}) {
  const out = new Uint8ClampedArray(data.length), DX = [], DY = [], near = [];
  for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) { DX.push(dx); DY.push(dy); near.push(Math.exp(-(dx * dx + dy * dy) / (2 * sigmaSpace * sigmaSpace))); }
  const N = DX.length, dist = Float64Array.from(near), step = Int32Array.from(DX, (dx, q) => 4 * (DY[q] * w + dx)), cc = 1 / (2 * sigmaColor * sigmaColor);
  // the weight of every colour distance (a whole number up to 3 x 255^2), worked out once: this runs r x r times a pixel
  const like = new Float64Array(3 * 255 * 255 + 1);
  for (let q = 0; q < like.length; q++) like[q] = Math.exp(-q * cc);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = 4 * (y * w + x), R = data[i], G = data[i + 1], B = data[i + 2], inside = x >= r && y >= r && x < w - r && y < h - r;
    let sr = 0, sg = 0, sb = 0, sw = 0;
    for (let q = 0; q < N; q++) {
      if (!inside && (x + DX[q] < 0 || y + DY[q] < 0 || x + DX[q] >= w || y + DY[q] >= h)) continue;
      const j = i + step[q], a = data[j], b = data[j + 1], c = data[j + 2], dr = a - R, dg = b - G, db = c - B, wt = dist[q] * like[dr * dr + dg * dg + db * db];
      sr += wt * a; sg += wt * b; sb += wt * c; sw += wt;
    }
    out[i] = sr / sw; out[i + 1] = sg / sw; out[i + 2] = sb / sw; out[i + 3] = data[i + 3];
  }
  return out;
}

/**
 * Kuwahara filter (radius r): each pixel takes the mean colour of whichever of its four (r+1) x (r+1) quarter
 * windows is most uniform (lowest luminance variance). Flat areas become flat (JPEG noise and blocks go), and a pixel
 * on an edge always takes one side, never the in-between colour, so edges turn into clean cuts. Summed-area tables
 * keep it O(1) per pixel.
 */
export function kuwahara(data, w, h, { r = 2 } = {}) {
  const W = w + 1, S = [0, 1, 2].map(() => new Float64Array(W * (h + 1))), L = new Float64Array(W * (h + 1)), L2 = new Float64Array(W * (h + 1));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = 4 * (y * w + x), j = (y + 1) * W + x + 1, up = y * W + x + 1, left = (y + 1) * W + x, diag = y * W + x;
    const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    for (let c = 0; c < 3; c++) S[c][j] = data[i + c] + S[c][up] + S[c][left] - S[c][diag];
    L[j] = lum + L[up] + L[left] - L[diag];
    L2[j] = lum * lum + L2[up] + L2[left] - L2[diag];
  }
  const box = (A, x0, y0, x1, y1) => A[(y1 + 1) * W + x1 + 1] - A[y0 * W + x1 + 1] - A[(y1 + 1) * W + x0] + A[y0 * W + x0];
  const out = new Uint8ClampedArray(data.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let best = Infinity, bq = null;
    for (const [ax, ay] of [[x - r, y - r], [x, y - r], [x - r, y], [x, y]]) {
      const x0 = Math.max(0, ax), y0 = Math.max(0, ay), x1 = Math.min(w - 1, ax + r), y1 = Math.min(h - 1, ay + r);
      const n = (x1 - x0 + 1) * (y1 - y0 + 1), m = box(L, x0, y0, x1, y1) / n, v = box(L2, x0, y0, x1, y1) / n - m * m;
      if (v < best) { best = v; bq = [x0, y0, x1, y1, n]; }
    }
    const i = 4 * (y * w + x);
    for (let c = 0; c < 3; c++) out[i + c] = box(S[c], bq[0], bq[1], bq[2], bq[3]) / bq[4];
    out[i + 3] = data[i + 3];
  }
  return out;
}
