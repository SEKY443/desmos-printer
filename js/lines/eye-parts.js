// The parts of an eye, as a small model sees them (training/train_eyeparts.py): used for the upper lid, the one bold black
// stroke of an eye. Traced as lines it fell apart into thin brown ones; it is drawn solid, in its own shape (black-blocks.js).
//   eyeCrop(rgba, w, h, box) -> { x: the model's input (3 x SIDE x SIDE, 0-1), at: [x, y, size] of the square in picture px }
//   addLid(mask, w, h, logits, at): sets mask to 1 where the model sees the upper lid
export const SIDE = 512;
const OUT = SIDE / 2; // the model answers at half size: lash, iris, pupil, white, lower lid (lash first)

export function eyeCrop(rgba, w, h, box) {
  const size = 1.6 * (box[2] - box[0]), x0 = (box[0] + box[2] - size) / 2, y0 = (box[1] + box[3] - size) / 2 - 0.05 * (box[2] - box[0]), k = size / SIDE, x = new Float32Array(3 * SIDE * SIDE).fill(1);
  for (let j = 0; j < SIDE; j++) for (let i = 0; i < SIDE; i++) {
    const X = x0 + (i + 0.5) * k - 0.5, Y = y0 + (j + 0.5) * k - 0.5;
    if (X < -0.5 || Y < -0.5 || X > w - 0.5 || Y > h - 0.5) continue; // outside the picture: paper
    const a = Math.max(0, Math.min(w - 2, Math.floor(X))), b = Math.max(0, Math.min(h - 2, Math.floor(Y))), u = Math.max(0, Math.min(1, X - a)), v = Math.max(0, Math.min(1, Y - b)), p = 4 * (b * w + a), q = p + 4 * w;
    for (let c = 0; c < 3; c++) x[(c * SIDE + j) * SIDE + i] = ((rgba[p + c] * (1 - u) + rgba[p + 4 + c] * u) * (1 - v) + (rgba[q + c] * (1 - u) + rgba[q + 4 + c] * u) * v) / 255;
  }
  return { x, at: [x0, y0, size] };
}

export function addLid(mask, w, h, logits, [x0, y0, size]) {
  // its pieces, without crumbs (under a tenth of the largest)
  const n = OUT * OUT, id = new Int32Array(n).fill(-1), sizes = [], st = [];
  for (let s = 0; s < n; s++) {
    if (id[s] >= 0 || logits[s] <= 0) continue;
    let c = 0; id[s] = sizes.length; st.push(s);
    while (st.length) { const i = st.pop(), x = i % OUT; c++; for (const j of [x > 0 ? i - 1 : -1, x < OUT - 1 ? i + 1 : -1, i - OUT, i + OUT]) if (j >= 0 && j < n && id[j] < 0 && logits[j] > 0) { id[j] = sizes.length; st.push(j); } }
    sizes.push(c);
  }
  const least = Math.max(20, 0.1 * Math.max(0, ...sizes)), k = OUT / size;
  const at = (x, y) => { const i = y * OUT + x; return id[i] >= 0 && sizes[id[i]] < least ? -4 : logits[i]; };
  for (let y = Math.max(0, Math.floor(y0)); y < Math.min(h, y0 + size); y++) for (let x = Math.max(0, Math.floor(x0)); x < Math.min(w, x0 + size); x++) {
    const X = (x + 0.5 - x0) * k - 0.5, Y = (y + 0.5 - y0) * k - 0.5, a = Math.floor(X), b = Math.floor(Y);
    if (a < 0 || b < 0 || a >= OUT - 1 || b >= OUT - 1) continue;
    const u = X - a, v = Y - b;
    if ((at(a, b) * (1 - u) + at(a + 1, b) * u) * (1 - v) + (at(a, b + 1) * (1 - u) + at(a + 1, b + 1) * u) * v > 0) mask[y * w + x] = 1;
  }
}
