import test from "node:test";
import assert from "node:assert/strict";
import { detailMap } from "../js/lines/detail.js";
import { keepApart } from "../js/lines/edges.js";
import { traceLines } from "../js/lines/trace.js";

const w = 480, h = 320;
/** Left half: many fine dark strands; right half: one plain colour. */
function picture() {
  const px = new Uint8ClampedArray(4 * w * h).fill(255);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = x < 200 && x % 10 < 3 ? 30 : 225; for (let c = 0; c < 3; c++) px[4 * (y * w + x) + c] = v; }
  return px;
}

test("detailMap: high in the strands, none on plain colour, an eye always full", () => {
  const d = detailMap(picture(), w, h, [[380, 40, 440, 80]]);
  assert.ok(d.at(100, 160) > 0.7); assert.ok(d.at(330, 250) < 0.05); assert.equal(d.at(410, 60), 1);
  assert.ok(d.contrast(Array.from({ length: 30 }, (_, i) => [101.5, 100 + i]), 3) > 80);
  assert.ok(d.contrast(Array.from({ length: 30 }, (_, i) => [330, 200 + i]), 3) < 3);
});

test("keepApart: a grey dip between two lines becomes paper, a single line keeps its width", () => {
  const m = new Uint8Array(60 * 20);
  for (let y = 0; y < 20; y++) { [160, 255, 255, 150, 255, 255, 160].forEach((v, i) => { m[y * 60 + 10 + i] = v; }); [140, 255, 255, 140].forEach((v, i) => { m[y * 60 + 40 + i] = v; }); }
  const o = keepApart(m, 60, 20);
  assert.ok(o[10 * 60 + 13] < 128); assert.equal(o[10 * 60 + 40], 140); assert.equal(o[10 * 60 + 43], 140); assert.equal(o[10 * 60 + 10], 160);
});

test("a short line the picture does not show goes on plain colour, and stays where it is drawn", () => {
  const px = picture(), m = new Uint8Array(w * h), line = (x0, y, n) => { for (let x = x0; x < x0 + n; x++) for (let k = 0; k < 3; k++) m[(y + k) * w + x] = 255; };
  line(300, 100, 18); line(300, 200, 18);
  for (let x = 300; x < 318; x++) for (let k = 0; k < 3; k++) for (let c = 0; c < 3; c++) px[4 * ((200 + k) * w + x) + c] = 40; // only the second one is in the picture
  const r = traceLines(m, px, w, h, { detail: detailMap(px, w, h) });
  assert.equal(r.stats.faint, 1); assert.equal(r.stats.strokes, 1);
});
