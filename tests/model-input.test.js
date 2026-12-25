import { test } from "node:test";
import assert from "node:assert/strict";
import { darkLines, maskLineWidth, modelScale, shrinkRGBA, enlargeMap, MODEL_LINE_WIDTH } from "../js/lines/model-input.js";

/** w x h white picture with dark horizontal bars of the given widths (px), 20 px apart. */
function bars(widths, w = 120) {
  const h = widths.reduce((s, t) => s + t + 20, 20), rgba = new Uint8ClampedArray(w * h * 4).fill(255);
  let y = 20;
  for (const t of widths) { for (let yy = y; yy < y + t; yy++) for (let x = 10; x < w - 10; x++) rgba.set([20, 20, 20, 255], 4 * (yy * w + x)); y += t + 20; }
  return { rgba, w, h };
}

test("darkLines finds dark bars on white and nothing on a flat picture", () => {
  const { rgba, w, h } = bars([3]);
  const m = darkLines(rgba, w, h);
  assert.equal(m[21 * w + 60], 1, "inside the bar");
  assert.equal(m[5 * w + 60], 0, "paper");
  assert.equal(darkLines(new Uint8ClampedArray(40 * 40 * 4).fill(200), 40, 40).reduce((s, v) => s + v, 0), 0);
});

test("maskLineWidth measures bar widths, and a big filled block barely moves it", () => {
  for (const t of [3, 6, 12]) {
    const { rgba, w, h } = bars([t, t, t]);
    const m = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) m[i] = rgba[4 * i] < 128 ? 1 : 0;
    const got = maskLineWidth(m, w, h);
    assert.ok(Math.abs(got - t) <= 1.5, `width ${t}: got ${got}`);
  }
  // many 3 px lines plus one 40 px solid block: still about 3
  const w = 200, h = 200, m = new Uint8Array(w * h);
  for (let k = 0; k < 8; k++) for (let y = 10 + 12 * k; y < 13 + 12 * k; y++) for (let x = 5; x < 195; x++) m[y * w + x] = 1;
  for (let y = 120; y < 160; y++) for (let x = 20; x < 60; x++) m[y * w + x] = 1;
  assert.ok(maskLineWidth(m, w, h) <= 4.5);
  assert.equal(maskLineWidth(new Uint8Array(100), 10, 10), 0);
});

test("modelScale: thin lines stay, wide ones shrink to the model's width, never below the source or half", () => {
  assert.equal(modelScale(3, 3), 1);
  assert.equal(modelScale(MODEL_LINE_WIDTH, 2), 1);
  assert.ok(Math.abs(modelScale(9, 3) - MODEL_LINE_WIDTH / 9) < 1e-9, "a 3x-enlarged sticker with 9 px lines");
  assert.equal(modelScale(40, 3), 1 / 3, "a picture enlarged 3x: not below its own resolution");
  assert.equal(modelScale(40, 1.2), 0.5, "enlarged a little: down to half the working size");
  assert.equal(modelScale(40, 1), 0.5, "a picture that was not enlarged: at most halved");
  assert.equal(modelScale(0, 3), 1);
});

test("shrinkRGBA averages blocks; enlargeMap keeps values and size", () => {
  const rgba = new Uint8ClampedArray(4 * 4 * 4);
  for (let i = 0; i < 16; i++) rgba.set(i % 2 ? [0, 0, 0, 255] : [255, 255, 255, 255], 4 * i);
  const s = shrinkRGBA(rgba, 4, 4, 2, 2);
  assert.equal(s.length, 16);
  assert.ok(Math.abs(s[0] - 127.5) <= 1, "a 2x2 block of black and white is grey");
  const map = Uint8Array.from([0, 255, 255, 0]);
  const e = enlargeMap(map, 2, 2, 4, 4);
  assert.equal(e.length, 16);
  assert.equal(e[0], 0); assert.equal(e[3], 255); assert.equal(e[15], 0);
  assert.ok(e[1] > 0 && e[1] < 255, "in between");
});

test("classicLineMap marks a thick dark bar whole (one line, not two edges) and leaves the paper white", async () => {
  const { classicLineMap } = await import("../js/lines/model-input.js");
  const w = 120, h = 80, rgba = new Uint8ClampedArray(w * h * 4).fill(255);
  for (let y = 30; y < 44; y++) for (let x = 10; x < 110; x++) rgba.set([30, 25, 20, 255], 4 * (y * w + x)); // 14 px bar
  const m = classicLineMap(rgba, w, h);
  assert.equal(m[37 * w + 60], 255, "the middle of the thick bar");
  assert.equal(m[31 * w + 60], 255, "its edge");
  assert.equal(m[10 * w + 60], 0, "paper");
});

test("classicLineMap: a big black area keeps only its rim as line (its inside is colour), thin lines stay whole", async () => {
  const { classicLineMap } = await import("../js/lines/model-input.js");
  const w = 300, h = 200, rgba = new Uint8ClampedArray(w * h * 4).fill(255);
  for (let k = 0; k < 6; k++) for (let y = 20 + 12 * k; y < 24 + 12 * k; y++) for (let x = 10; x < 140; x++) rgba.set([20, 20, 20, 255], 4 * (y * w + x)); // 4 px lines
  for (let y = 40; y < 180; y++) for (let x = 160; x < 290; x++) rgba.set([20, 20, 20, 255], 4 * (y * w + x)); // a 130 px black area
  const m = classicLineMap(rgba, w, h);
  assert.equal(m[21 * w + 70], 255, "a thin line");
  assert.equal(m[110 * w + 225], 0, "deep inside the black area: colour, not line");
  assert.equal(m[110 * w + 161], 255, "its rim is line");
});
