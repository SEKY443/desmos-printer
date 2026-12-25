import test from "node:test";
import assert from "node:assert/strict";
import { detailTiles, enlarge, mixer, ZOOM } from "../js/lines/zoom.js";

const w = 900, h = 700;
const spot = { at: (x, y) => Math.max(0, 1 - Math.hypot(x - 200, y - 200) / 150) }; // detail round (200, 200) only

test("detailTiles: only places with detail, inside the picture, the detail covered", () => {
  const t = detailTiles(spot, w, h);
  assert.ok(t.length >= 1 && t.length <= 4, String(t.length));
  assert.ok(t.every(([a, b, c, d]) => a >= 0 && b >= 0 && c <= w && d <= h && c - a <= 384));
  assert.ok(t.some(([a, b, c, d]) => a <= 200 && c > 200 && b <= 200 && d > 200));
  assert.equal(detailTiles({ at: () => 0 }, w, h).length, 0);
  assert.ok(detailTiles({ at: () => 1 }, 100, 80).length === 1, "a small picture is one tile");
});

test("enlarge: twice the size, flat colour kept, an edge not shifted", () => {
  const px = new Uint8ClampedArray(4 * w * h).fill(255);
  for (let y = 0; y < h; y++) for (let x = 0; x < 120; x++) for (let c = 0; c < 3; c++) px[4 * (y * w + x) + c] = 40;
  const e = enlarge(px, w, h, [100, 50, 160, 90]), at = (x) => e.data[4 * (20 * e.w + x)];
  assert.equal(e.w, 60 * ZOOM); assert.equal(e.h, 40 * ZOOM); assert.equal(e.data.length, 4 * e.w * e.h);
  assert.equal(at(4), 40); assert.equal(at(110), 255);
  assert.ok(at(38) < 148 && at(41) > 148, `${at(38)} ${at(41)}`);
});

test("mixer: full detail takes the enlarged reading, calm places keep the map, no step between them", () => {
  const map = new Uint8Array(w * h).fill(10), m = mixer(map, w, h, spot);
  for (const v of detailTiles(spot, w, h)) m.add(new Uint8Array((v[2] - v[0]) * (v[3] - v[1]) * ZOOM * ZOOM).fill(210), v);
  const o = m.done();
  assert.equal(o[200 * w + 200], 210); assert.equal(o[600 * w + 800], 10); assert.equal(map[200 * w + 200], 10);
  let most = 0; for (let x = 100; x < 700; x++) most = Math.max(most, Math.abs(o[200 * w + x + 1] - o[200 * w + x]));
  assert.ok(most < 12, "no seam: " + most);
});
