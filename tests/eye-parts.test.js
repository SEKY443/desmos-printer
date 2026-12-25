import test from "node:test";
import assert from "node:assert/strict";
import { eyeCrop, addLid, SIDE } from "../js/lines/eye-parts.js";
import { splitBlacks } from "../js/lines/black-blocks.js";

test("eyeCrop and addLid: what the model marks in its square comes back at the same place in the picture; crumbs go", () => {
  const w = 300, h = 200, rgba = new Uint8ClampedArray(4 * w * h).fill(255), box = [100, 60, 180, 110];
  for (let y = 70; y < 80; y++) for (let x = 110; x < 170; x++) rgba.fill(0, 4 * (y * w + x), 4 * (y * w + x) + 3);
  const { x, at } = eyeCrop(rgba, w, h, box), out = SIDE / 2, logits = new Float32Array(5 * out * out).fill(-5), mask = new Uint8Array(w * h);
  for (let j = 0; j < out; j++) for (let i = 0; i < out; i++) if (x[2 * j * SIDE + 2 * i] < 0.5) logits[j * out + i] = 5; // a "model" that marks what is black
  for (let i = 0; i < 6; i++) logits[5 * out + 5 + i] = 5; // a crumb
  addLid(mask, w, h, logits, at);
  let inside = 0, outside = 0;
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) if (mask[j * w + i]) (i >= 109 && i <= 170 && j >= 69 && j <= 80 ? inside++ : outside++);
  assert.ok(inside > 540 && inside < 690, String(inside)); assert.equal(outside, 0);
});

test("splitBlacks: a lid is solid black whatever its colour, apart from the other blacks, and leaves the line map", () => {
  const w = 200, h = 120, map = new Uint8Array(w * h), rgba = new Uint8ClampedArray(4 * w * h).fill(255), lids = new Uint8Array(w * h);
  for (let y = 40; y < 50; y++) for (let x = 60; x < 130; x++) { const i = y * w + x; map[i] = 255; lids[i] = 1; rgba.set([120, 60, 50], 4 * i); }
  for (let x = 20; x < 180; x++) map[90 * w + x] = map[91 * w + x] = 255;
  const r = splitBlacks(map, rgba, w, h, { lids });
  assert.match(r.lids, /fill="#1a1a1a"/); assert.equal(r.svg, "");
  assert.ok(r.lines[45 * w + 90] < 128); assert.equal(r.lines[90 * w + 90], 255);
});
