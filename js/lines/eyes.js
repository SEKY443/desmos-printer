// The eyes of a picture, found by a small model (training/train_eyes.py). Used by "eye boost" (zoom.js).
//   decodeEyes(out, W, H, k) -> boxes in picture px; apartEyes(boxes) -> the surest ones, none over another

/** The model's output (3 x H/4 x W/4: heat logit, log width / 32, log height / 32) as boxes [x0, y0, x1, y1, score]. */
export function decodeEyes(o, gw, gh, k, threshold = 0.45) {
  const n = gw * gh, got = [];
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
    const v = o[y * gw + x];
    if (1 / (1 + Math.exp(-v)) <= threshold) continue;
    let top = true;
    for (let b = -2; b <= 2 && top; b++) for (let a = -2; a <= 2; a++) { const X = x + a, Y = y + b; if (X >= 0 && Y >= 0 && X < gw && Y < gh && o[Y * gw + X] > v) { top = false; break; } }
    if (!top) continue;
    const bw = 32 * Math.exp(Math.max(-3, Math.min(3, o[n + y * gw + x]))), bh = 32 * Math.exp(Math.max(-3, Math.min(3, o[2 * n + y * gw + x]))), cx = (x + 0.5) * 4, cy = (y + 0.5) * 4;
    got.push([(cx - bw / 2) / k, (cy - bh / 2) / k, (cx + bw / 2) / k, (cy + bh / 2) / k, 1 / (1 + Math.exp(-v))]);
  }
  return apartEyes(got);
}

/** The surest boxes, none lying over another (also used to put the finds at two picture sizes together). */
export function apartEyes(boxes) {
  const keep = [];
  for (const b of boxes.slice().sort((a, c) => c[4] - a[4])) if (keep.every((q) => Math.min(b[2], q[2]) - Math.max(b[0], q[0]) < 0.3 * Math.min(b[2] - b[0], q[2] - q[0]) || Math.min(b[3], q[3]) - Math.max(b[1], q[1]) < 0.3 * Math.min(b[3] - b[1], q[3] - q[1]))) keep.push(b);
  return keep;
}
