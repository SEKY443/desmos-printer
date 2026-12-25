import { test } from "node:test";
import assert from "node:assert/strict";
import { diffImages, flaggedCells, pointInPolygon, boxInside } from "../js/page/compare.js";

function img(w, h, fn) {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const [r, g, b] = fn(x, y);
    const i = 4 * (y * w + x);
    d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = 255;
  }
  return d;
}
const white = () => [255, 255, 255];

test("identical images match 100%", () => {
  const a = img(32, 32, (x) => (x < 16 ? [0, 0, 0] : [255, 255, 255]));
  const r = diffImages(a, a, 32, 32, { cell: 8 });
  assert.equal(r.match, 1);
  assert.deepEqual(r.grid, [4, 4]);
  assert.equal(flaggedCells(r).length, 0);
});

test("a 1 px edge shift is forgiven, a missing block is flagged where it is", () => {
  const ref = img(64, 64, (x, y) => (x >= 32 && x < 48 && y >= 32 && y < 48 ? [200, 0, 0] : [255, 255, 255]));
  const shifted = img(64, 64, (x, y) => (x >= 33 && x < 49 && y >= 32 && y < 48 ? [200, 0, 0] : [255, 255, 255]));
  assert.equal(diffImages(ref, shifted, 64, 64, { cell: 8 }).match, 1);
  const missing = img(64, 64, white);
  const r = diffImages(ref, missing, 64, 64, { cell: 8 });
  assert.ok(r.match < 0.95);
  const flagged = flaggedCells(r);
  assert.ok(flagged.length >= 4);
  assert.ok(flagged.every((c) => c.x >= 32 && c.x < 48 && c.y >= 32 && c.y < 48));
});

test("a lone wrong cell is not flagged", () => {
  const ref = img(64, 64, white);
  const gen = img(64, 64, (x, y) => (x < 8 && y < 8 ? [0, 0, 0] : [255, 255, 255]));
  assert.equal(flaggedCells(diffImages(ref, gen, 64, 64, { cell: 8 })).length, 0);
});

test("diffImages rejects mismatched sizes", () => {
  assert.throws(() => diffImages(new Uint8ClampedArray(16), new Uint8ClampedArray(12), 2, 2), /size mismatch/);
});

test("pointInPolygon and boxInside", () => {
  const sq = [[0, 0], [10, 0], [10, 10], [0, 10]];
  assert.equal(pointInPolygon(5, 5, sq), true);
  assert.equal(pointInPolygon(15, 5, sq), false);
  assert.equal(boxInside([2, 2, 4, 4], sq), 1);
  assert.equal(boxInside([20, 20, 4, 4], sq), 0);
  const half = boxInside([5, 0, 10, 10], sq);
  assert.ok(half > 0.3 && half < 0.7);
});
