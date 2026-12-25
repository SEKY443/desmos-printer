import { test } from "node:test";
import assert from "node:assert/strict";
import { bilateral } from "../js/colour/smooth.js";

const W = 40, H = 20;
// left half dark, right half light, with +-6 noise inside each half
const noisy = () => {
  const d = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const v = (x < 20 ? 60 : 200) + (((x * 7 + y * 13) % 5) - 2) * 3, i = 4 * (y * W + x);
    d[i] = d[i + 1] = d[i + 2] = v; d[i + 3] = 255;
  }
  return d;
};
const spread = (d, x0, x1) => { const v = []; for (let y = 0; y < H; y++) for (let x = x0; x < x1; x++) v.push(d[4 * (y * W + x)]); return Math.max(...v) - Math.min(...v); };

test("bilateral flattens noise inside an area but keeps the edge", () => {
  const src = noisy(), out = bilateral(src, W, H);
  assert.ok(spread(out, 2, 17) < spread(src, 2, 17), "less noise inside the dark half");
  assert.ok(out[4 * (10 * W + 18)] < 90 && out[4 * (10 * W + 21)] > 170, "the edge between x=19 and x=20 stays sharp");
});

test("kuwahara: noise inside an area flattens, the edge stays a clean cut (no in-between colour)", async () => {
  const { kuwahara } = await import("../js/colour/smooth.js");
  const W = 40, H = 20, d = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    // dark | soft 2-px transition | light, with noise
    const base = x < 19 ? 60 : x > 20 ? 200 : x === 19 ? 107 : 153, v = base + (((x * 7 + y * 13) % 5) - 2) * 3, i = 4 * (y * W + x);
    d[i] = d[i + 1] = d[i + 2] = v; d[i + 3] = 255;
  }
  const out = kuwahara(d, W, H, { r: 2 });
  const row = Array.from({ length: W }, (_, x) => out[4 * (10 * W + x)]);
  const mid = row.filter((v) => v > 90 && v < 170).length;
  assert.ok(mid <= 1, `at most one pixel left between the two colours (got ${mid})`);
  assert.ok(Math.max(...row.slice(2, 16)) - Math.min(...row.slice(2, 16)) < 8, "the dark side is flat");
});
