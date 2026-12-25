import { test } from "node:test";
import assert from "node:assert/strict";
import { fitCubics, distanceTo, resampleClosed, offsetContour, oklab, components, mergeSmall, filledArea, traceOuter, rasterPolygon } from "../js/shared/raster.js";

const grid = (rows) => {
  const h = rows.length, w = rows[0].length, labels = new Uint8Array(w * h);
  rows.forEach((r, y) => [...r].forEach((ch, x) => (labels[y * w + x] = Number(ch))));
  return { labels, w, h };
};
const polyArea = (p) => Math.abs(p.reduce((s, [x, y], i) => { const [x2, y2] = p[(i + 1) % p.length]; return s + x * y2 - x2 * y; }, 0)) / 2;

test("oklab: white, black and red land where expected", () => {
  const w = oklab(255, 255, 255), k = oklab(0, 0, 0), r = oklab(255, 0, 0);
  assert.ok(Math.abs(w[0] - 1) < 1e-3 && Math.abs(w[1]) < 1e-3);
  assert.ok(Math.abs(k[0]) < 1e-6);
  assert.ok(r[1] > 0.2); // red has positive a
});

test("components are 4-connected with correct areas and bboxes", () => {
  const { labels, w, h } = grid(["1100", "1000", "0011", "0011"]);
  const { regions } = components(labels, w, h);
  const ones = regions.filter((r) => r.label === 1).sort((a, b) => a.area - b.area);
  assert.deepEqual(ones.map((r) => r.area), [3, 4]);
  assert.deepEqual([ones[1].x0, ones[1].y0, ones[1].x1, ones[1].y1], [2, 2, 3, 3]);
  // diagonal touch does not join: "10/01" gives two separate 1-regions
  const d = grid(["10", "01"]);
  assert.equal(components(d.labels, 2, 2).regions.filter((r) => r.label === 1).length, 2);
});

test("traceOuter follows pixel corners: single pixel, block, L shape", () => {
  const one = grid(["000", "010", "000"]);
  const c1 = components(one.labels, 3, 3);
  const r1 = c1.regions.find((r) => r.label === 1);
  const p1 = traceOuter(c1.comp, 3, 3, r1);
  assert.equal(p1.length, 4);
  assert.equal(polyArea(p1), 1);

  const L = grid(["0000", "0100", "0100", "0110", "0000"]);
  const cl = components(L.labels, 4, 5);
  const rl = cl.regions.find((r) => r.label === 1);
  const pl = traceOuter(cl.comp, 4, 5, rl);
  assert.equal(polyArea(pl), 4); // 4 pixels
  assert.equal(pl.length, 6); // an L has 6 corners
});

test("ring: outer contour encloses the centre, filled area counts the hole, ring is painted first", () => {
  const { labels, w, h } = grid(["11111", "12221", "12221", "12221", "11111"]);
  const { comp, regions } = components(labels, w, h);
  const ring = regions.find((r) => r.label === 1), centre = regions.find((r) => r.label === 2);
  assert.equal(ring.area, 16);
  assert.equal(filledArea(comp, w, ring), 25);
  assert.equal(filledArea(comp, w, centre), 9);
  assert.equal(polyArea(traceOuter(comp, w, h, ring)), 25);
});

test("mergeSmall absorbs specks into the surrounding colour", () => {
  const { labels, w, h } = grid(["11111", "11211", "11111"]);
  const out = mergeSmall(labels, w, h, 3);
  assert.ok(out.every((v) => v === 1));
});

test("offsetContour grows a traced square outward", () => {
  const { labels, w, h } = grid(["000", "010", "000"]);
  const c = components(labels, 3, 3);
  const raw = traceOuter(c.comp, 3, 3, c.regions.find((r) => r.label === 1), { raw: true });
  const grown = offsetContour(raw, 0.5);
  assert.ok(polyArea(grown) > polyArea(raw));
});

test("distanceTo is Euclidean", () => {
  const t = new Uint8Array(25); t[12] = 1; // centre of 5x5
  const d = distanceTo(t, 5, 5);
  assert.equal(d[12], 0);
  assert.ok(Math.abs(d[0] - Math.hypot(2, 2)) < 1e-9);
});

test("resampleClosed spaces points evenly", () => {
  const r = resampleClosed([[0, 0], [10, 0], [10, 10], [0, 10]], 2);
  assert.equal(r.length, 20);
});

test("fitCubics reproduces a quarter circle within tolerance with one or two curves", () => {
  const pts = Array.from({ length: 30 }, (_, i) => { const a = (i / 29) * (Math.PI / 2); return [50 * Math.cos(a), 50 * Math.sin(a)]; });
  const cs = fitCubics(pts, [0, 1], [1, 0], 0.5);
  assert.ok(cs.length <= 2, `${cs.length} curves`);
  for (const p of pts) {
    let best = Infinity;
    for (const c of cs) for (let t = 0; t <= 1; t += 0.0005) { const u = 1 - t; const q = [0, 1].map((k) => u ** 3 * c[0][k] + 3 * u * u * t * c[1][k] + 3 * u * t * t * c[2][k] + t ** 3 * c[3][k]); best = Math.min(best, Math.hypot(q[0] - p[0], q[1] - p[1])); }
    assert.ok(best < 0.8, `off by ${best}`);
  }
});

test("rasterPolygon fills a square's pixel centres", () => {
  let n = 0;
  rasterPolygon([[2, 2], [7, 2], [7, 6], [2, 6]], 10, 10, () => n++);
  assert.equal(n, 20);
});

