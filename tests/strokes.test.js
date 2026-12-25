import { test } from "node:test";
import assert from "node:assert/strict";
import {
  skeletonize, traceStrokes, joinStrokes, fitStroke, strokeWidths, strokesToSvg,
} from "../js/shared/strokes.js";
import { extractStrokes } from "./helpers/extract-strokes.js";

// ---------- helpers ----------
const blank = (w, h) => ({ w, h, m: new Uint8Array(w * h) });
const rect = (c, x0, y0, x1, y1) => { for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) c.m[y * c.w + x] = 1; };
// thick segment: every pixel whose centre is within t/2 of the segment
const seg = (c, x0, y0, x1, y1, t) => {
  const r = t / 2, dx = x1 - x0, dy = y1 - y0, l2 = dx * dx + dy * dy || 1;
  const xa = Math.max(0, Math.floor(Math.min(x0, x1) - r - 1)), xb = Math.min(c.w - 1, Math.ceil(Math.max(x0, x1) + r + 1));
  const ya = Math.max(0, Math.floor(Math.min(y0, y1) - r - 1)), yb = Math.min(c.h - 1, Math.ceil(Math.max(y0, y1) + r + 1));
  for (let y = ya; y <= yb; y++) for (let x = xa; x <= xb; x++) {
    const u = Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / l2));
    if (Math.hypot(x - x0 - u * dx, y - y0 - u * dy) <= r) c.m[y * c.w + x] = 1;
  }
};
const extract = (c, opts) => extractStrokes(c.m, c.w, c.h, opts);
const segCount = (strokes) => strokes.reduce((n, s) => n + s.segments.length, 0);
const kinds = (strokes) => strokes.flatMap((s) => s.segments.map((g) => g.type));
const lcg = (seed) => () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const length = (pts) => pts.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1]), 0);
const dirDeg = (g) => (Math.atan2(g.p1[1] - g.p0[1], g.p1[0] - g.p0[0]) * 180) / Math.PI;
const axisAligned = (g, slack = 3) => {
  const a = ((Math.abs(dirDeg(g)) % 90) + 90) % 90;
  return Math.min(a, 90 - a) <= slack;
};
const arcMask = (w, h, cx, cy, R, from, to, thick) => {
  const c = blank(w, h);
  let prev = null;
  for (let a = from; a <= to; a += 0.25) {
    const x = cx + R * Math.sin((a * Math.PI) / 180), y = cy - R * Math.cos((a * Math.PI) / 180);
    if (prev) seg(c, prev[0], prev[1], x, y, thick);
    prev = [x, y];
  }
  return c;
};
const plus = (t) => { // plus sign, arms 50 px, thickness t (odd)
  const c = blank(60, 60), r = (t - 1) / 2;
  rect(c, 5, 30 - r, 55, 30 + r); rect(c, 30 - r, 5, 30 + r, 55);
  return c;
};

// ---------- skeletonize ----------
test("skeletonize: a 1-px line is already thin and is left alone", () => {
  const c = blank(100, 30); rect(c, 10, 14, 90, 14);
  assert.deepEqual(skeletonize(c.m, c.w, c.h), c.m);
});

test("skeletonize: a 5-px line becomes one pixel per column, inside the mask", () => {
  const c = blank(100, 30); rect(c, 10, 12, 90, 16);
  const sk = skeletonize(c.m, c.w, c.h);
  for (let i = 0; i < sk.length; i++) assert.ok(!sk[i] || c.m[i], "skeleton pixel outside mask");
  for (let x = 20; x <= 80; x++) {
    let n = 0;
    for (let y = 0; y < c.h; y++) n += sk[y * c.w + x];
    assert.equal(n, 1, `column ${x}`);
  }
  assert.equal(sk[14 * c.w + 50], 1, "centre row");
});

test("skeletonize: empty, single pixel and full-edge masks do not crash", () => {
  assert.equal(skeletonize(new Uint8Array(0), 0, 0).length, 0);
  assert.equal(skeletonize(new Uint8Array(25), 5, 5).reduce((a, b) => a + b, 0), 0);
  const one = new Uint8Array(25); one[12] = 1;
  assert.equal(skeletonize(one, 5, 5)[12], 1);
  const full = new Uint8Array(100).fill(1);
  assert.ok(skeletonize(full, 10, 10).some((v) => v === 1));
});

test("skeletonize: keeps a ring a ring (the hole survives)", () => {
  const c = blank(40, 40); rect(c, 8, 8, 31, 31);
  for (let y = 12; y <= 27; y++) for (let x = 12; x <= 27; x++) c.m[y * c.w + x] = 0;
  const sk = skeletonize(c.m, c.w, c.h);
  const rings = traceStrokes(sk, c.w, c.h);
  assert.equal(rings.length, 1);
  const p = rings[0];
  assert.deepEqual(p[0], p[p.length - 1], "closed polyline");
});

// ---------- traceStrokes ----------
test("traceStrokes: a plus gives four arms meeting at one point", () => {
  const c = plus(1);
  const paths = traceStrokes(skeletonize(c.m, c.w, c.h), c.w, c.h);
  assert.equal(paths.length, 4);
  const ends = paths.map((p) => p.filter((q) => Math.hypot(q[0] - 30, q[1] - 30) < 1.5).length);
  assert.ok(ends.every((n) => n >= 1), "each arm reaches the junction");
});

test("traceStrokes: a 3 px spur is dropped, a 10 px branch is kept", () => {
  const c = blank(60, 40); rect(c, 5, 20, 55, 20); rect(c, 30, 17, 30, 19);
  const sk = skeletonize(c.m, c.w, c.h);
  const clean = traceStrokes(sk, c.w, c.h);
  assert.equal(clean.length, 1, "spur removed, line passes through");
  assert.ok(length(clean[0]) > 48);
  assert.equal(traceStrokes(sk, c.w, c.h, { minSpur: 2 }).length, 3, "spur kept when the limit is lower");
  const t = blank(60, 40); rect(t, 5, 10, 55, 10); rect(t, 30, 11, 30, 21);
  assert.equal(traceStrokes(skeletonize(t.m, t.w, t.h), t.w, t.h).length, 3, "long branch stays a separate stroke");
});

test("traceStrokes: spurs at the end of a thick line do not leave forks", () => {
  const c = blank(100, 30); rect(c, 10, 10, 90, 18);
  const sk = skeletonize(c.m, c.w, c.h);
  const dist = new Float64Array(c.w * c.h);
  for (let y = 0; y < c.h; y++) for (let x = 0; x < c.w; x++) if (c.m[y * c.w + x]) dist[y * c.w + x] = Math.min(x - 9, 91 - x, y - 9, 19 - y);
  assert.equal(traceStrokes(sk, c.w, c.h, { dist }).length, 1);
});

test("traceStrokes: empty skeleton and isolated pixel give no strokes", () => {
  assert.deepEqual(traceStrokes(new Uint8Array(100), 10, 10), []);
  const one = new Uint8Array(100); one[55] = 1;
  assert.deepEqual(traceStrokes(one, 10, 10), []);
});

// ---------- joinStrokes ----------
const line = (x0, y0, x1, y1, n = 20) => Array.from({ length: n + 1 }, (_, i) => [x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n]);

test("joinStrokes: collinear strokes with a small gap merge, a large gap does not", () => {
  const a = line(0, 0, 40, 0), near = line(45, 0, 90, 0), far = line(49, 0, 90, 0);
  const merged = joinStrokes([a, near]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].length, a.length + near.length);
  assert.equal(joinStrokes([a, far]).length, 2);
  assert.equal(joinStrokes([a, far], { maxGap: 10 }).length, 1);
});

test("joinStrokes: respects the turn limit", () => {
  const a = line(0, 0, 40, 0);
  const rad = (d) => (d * Math.PI) / 180;
  const bent = (d) => line(40, 0, 40 + 40 * Math.cos(rad(d)), 40 * Math.sin(rad(d)));
  assert.equal(joinStrokes([a, bent(30)]).length, 1);
  assert.equal(joinStrokes([a, bent(40)]).length, 2);
  assert.equal(joinStrokes([a, bent(40)], { maxAngle: 45 }).length, 1);
  assert.equal(joinStrokes([a, bent(90)]).length, 2);
});

test("joinStrokes: orients strokes as needed and keeps order along the chain", () => {
  const a = line(0, 0, 40, 0), b = line(90, 0, 45, 0), c = line(95, 0, 140, 0);
  const out = joinStrokes([b, c, a]);
  assert.equal(out.length, 1);
  const xs = out[0].map((p) => p[0]);
  const rising = xs.every((x, i) => i === 0 || x >= xs[i - 1] - 1e-9), falling = xs.every((x, i) => i === 0 || x <= xs[i - 1] + 1e-9);
  assert.ok(rising || falling, "monotone along the joined line");
  assert.equal(Math.min(...xs), 0);
  assert.equal(Math.max(...xs), 140);
});

test("joinStrokes: at a T only the two collinear arms join; closed strokes pass through", () => {
  const left = line(0, 0, 30, 0), right = line(30, 0, 60, 0), stem = line(30, 0, 30, 40);
  const ring = [[0, 100], [10, 100], [10, 110], [0, 110], [0, 100]];
  const out = joinStrokes([left, stem, right, ring]);
  assert.equal(out.length, 3);
  assert.ok(out.some((p) => p === ring || (p.length === 5 && p[0][1] === 100)));
});

test("joinStrokes: empty input and single points are harmless", () => {
  assert.deepEqual(joinStrokes([]), []);
  assert.deepEqual(joinStrokes([[[1, 1]]]), []);
});

// ---------- fitStroke ----------
test("fitStroke: a noisy straight polyline is one L", () => {
  const pts = line(0, 0, 100, 30, 100).map((p, i) => [p[0], p[1] + (i % 2 ? 0.6 : -0.6)]);
  const segs = fitStroke(pts);
  assert.equal(segs.length, 1);
  assert.equal(segs[0].type, "L");
  assert.deepEqual(segs[0].p0, pts[0]);
  assert.deepEqual(segs[0].p1, pts[pts.length - 1]);
});

test("fitStroke: an L-shaped polyline splits at the corner", () => {
  const pts = line(0, 0, 60, 0, 60).concat(line(60, 0, 60, 50, 50).slice(1));
  const segs = fitStroke(pts);
  assert.deepEqual(segs.map((s) => s.type), ["L", "L"]);
  assert.deepEqual(segs[0].p1, [60, 0]);
  assert.deepEqual(segs[1].p0, [60, 0]);
});

test("fitStroke: a closed square is four sides, whichever point the polyline starts at", () => {
  const side = (a, b) => line(a[0], a[1], b[0], b[1], 30).slice(0, -1);
  const corners = [[0, 0], [60, 0], [60, 60], [0, 60]];
  const ring = corners.flatMap((p, i) => side(p, corners[(i + 1) % 4]));
  for (const start of [0, 7, 45, 77]) {
    const rot = ring.slice(start).concat(ring.slice(0, start));
    rot.push(rot[0]);
    const segs = fitStroke(rot);
    assert.equal(segs.length, 4, `start ${start}`);
    assert.ok(segs.every((s) => s.type === "L"));
  }
});

test("fitStroke: a gentle arc is one C whose controls stay inside the box + 2 px", () => {
  const pts = Array.from({ length: 61 }, (_, i) => {
    const a = ((-15 + (30 * i) / 60) * Math.PI) / 180;
    return [100 * Math.sin(a), 100 - 100 * Math.cos(a)];
  });
  const segs = fitStroke(pts);
  assert.equal(segs.length, 1);
  assert.equal(segs[0].type, "C");
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  for (const c of [segs[0].c1, segs[0].c2]) {
    assert.ok(c[0] >= Math.min(...xs) - 2 && c[0] <= Math.max(...xs) + 2, "x in box");
    assert.ok(c[1] >= Math.min(...ys) - 2 && c[1] <= Math.max(...ys) + 2, "y in box");
  }
});

test("fitStroke: a deeper arc needs two cubics because one would bulge out of the box", () => {
  const pts = Array.from({ length: 81 }, (_, i) => {
    const a = ((-30 + (60 * i) / 80) * Math.PI) / 180;
    return [100 * Math.sin(a), 100 - 100 * Math.cos(a)];
  });
  const segs = fitStroke(pts);
  assert.equal(segs.length, 2);
  assert.ok(segs.every((s) => s.type === "C"));
  assert.deepEqual(segs[0].p1, segs[1].p0);
});

test("fitStroke: a bend below the tolerance stays a line, above it becomes a curve", () => {
  const bow = (h) => Array.from({ length: 41 }, (_, i) => [i * 3, h * Math.sin((Math.PI * i) / 40)]);
  assert.deepEqual(fitStroke(bow(1.0)).map((s) => s.type), ["L"]);
  assert.deepEqual(fitStroke(bow(5)).map((s) => s.type), ["C"]);
  assert.deepEqual(fitStroke(bow(1.0), { tol: 0.5 }).map((s) => s.type), ["C"]);
});

test("fitStroke: an S-curve needs more than one segment, a zigzag splits at each sharp turn", () => {
  const s = Array.from({ length: 81 }, (_, i) => [i * 2, 20 * Math.sin((2 * Math.PI * i) / 80)]);
  const segs = fitStroke(s);
  assert.ok(segs.length >= 2 && segs.length <= 4, `S-curve gave ${segs.length}`);
  for (let i = 1; i < segs.length; i++) assert.deepEqual(segs[i].p0, segs[i - 1].p1, "segments are connected");
  const zig = line(0, 0, 40, 40, 40).concat(line(40, 40, 80, 0, 40).slice(1), line(80, 0, 120, 40, 40).slice(1));
  assert.deepEqual(fitStroke(zig).map((g) => g.type), ["L", "L", "L"]);
});

test("fitStroke: degenerate input", () => {
  assert.deepEqual(fitStroke([]), []);
  assert.deepEqual(fitStroke([[3, 3]]), []);
  const two = fitStroke([[0, 0], [5, 5]]);
  assert.deepEqual(two, [{ type: "L", p0: [0, 0], p1: [5, 5] }]);
  assert.equal(fitStroke([[0, 0], [0, 0], [5, 5], [5, 5]]).length, 1);
});

// ---------- strokeWidths ----------
test("strokeWidths: median of 2 * dist - 1, for function, flat-array and object inputs", () => {
  const w = 10, data = new Float64Array(w * 10);
  for (let i = 0; i < data.length; i++) data[i] = 1;
  data[3 * w + 3] = 5; // an outlier must not move the median
  const poly = [[1, 3], [2, 3], [3, 3], [4, 3], [5, 3]];
  assert.equal(strokeWidths(poly, data, w), 1);
  assert.equal(strokeWidths(poly, { data, w }), 1);
  assert.equal(strokeWidths(poly, (x, y) => data[y * w + x]), 1);
  const tagged = Object.assign(data.slice(), { w });
  assert.equal(strokeWidths(poly, tagged), 1);
  assert.equal(strokeWidths([[1, 3], [2, 3]], (x) => x), 2, "even count averages the middle pair");
  assert.equal(strokeWidths([], data, w), 0);
});

// ---------- extractStrokes: shapes ----------
test("a 1-px straight line is one stroke with one L segment", () => {
  const c = blank(100, 30); rect(c, 10, 14, 90, 14);
  const s = extract(c);
  assert.equal(s.length, 1);
  assert.deepEqual(kinds(s), ["L"]);
  const g = s[0].segments[0];
  assert.ok(Math.abs(g.p0[1] - 14.5) < 0.1 && Math.abs(g.p1[1] - 14.5) < 0.1, "horizontal");
  assert.ok(Math.abs(Math.min(g.p0[0], g.p1[0]) - 10.5) < 1 && Math.abs(Math.max(g.p0[0], g.p1[0]) - 90.5) < 1, "full length");
});

test("a 5-px straight line is one stroke with one L segment", () => {
  const c = blank(100, 30); rect(c, 10, 12, 90, 16);
  const s = extract(c);
  assert.equal(s.length, 1);
  assert.deepEqual(kinds(s), ["L"]);
  const g = s[0].segments[0];
  assert.ok(Math.abs(g.p0[1] - 14.5) < 0.75 && Math.abs(g.p1[1] - 14.5) < 0.75, "on the centre row");
  assert.ok(Math.hypot(g.p1[0] - g.p0[0], g.p1[1] - g.p0[1]) > 72, "most of the length survives the thinning");
});

test("straight lines at other angles and widths stay one L", () => {
  for (const t of [1, 2, 3, 5, 9]) for (const deg of [0, 20, 30, 45, 63, 90]) {
    const c = blank(150, 150), a = (deg * Math.PI) / 180;
    seg(c, 75 - 60 * Math.cos(a), 75 - 60 * Math.sin(a), 75 + 60 * Math.cos(a), 75 + 60 * Math.sin(a), t);
    const s = extract(c);
    assert.deepEqual(kinds(s), ["L"], `thickness ${t}, ${deg} deg`);
  }
});

test("an L shape is one stroke with two L segments (1 px and 5 px)", () => {
  for (const r of [0, 2]) {
    const c = blank(100, 100);
    rect(c, 10, 10 - 0, 10 + 2 * r, 80); rect(c, 10, 80 - 2 * r, 70, 80);
    const s = extract(c);
    assert.equal(s.length, 1, `half-width ${r}`);
    assert.deepEqual(kinds(s), ["L", "L"]);
    const [a, b] = s[0].segments;
    assert.deepEqual(a.p1, b.p0, "shared corner");
    assert.ok(axisAligned(a, 3) && axisAligned(b, 3), "sides are axis aligned");
    assert.ok(Math.hypot(a.p1[0] - (11 + r), a.p1[1] - (80.5 - r)) < 3, "corner where the sides meet");
  }
});

test("a square outline gives four straight segments (1 px and 5 px)", () => {
  for (const r of [0, 2]) {
    const c = blank(100, 100), t = 2 * r;
    rect(c, 10, 10, 80, 10 + t); rect(c, 10, 80 - t, 80, 80); rect(c, 10, 10, 10 + t, 80); rect(c, 80 - t, 10, 80, 80);
    const s = extract(c);
    assert.equal(segCount(s), 4, `half-width ${r}`);
    assert.ok(kinds(s).every((k) => k === "L"));
    assert.ok(s.flatMap((x) => x.segments).every((g) => axisAligned(g, 3)));
  }
});

test("a square drawn with a diagonal keeps the diagonal as its own stroke", () => {
  const c = blank(150, 150);
  seg(c, 20, 20, 130, 20, 3); seg(c, 130, 20, 130, 130, 3); seg(c, 130, 130, 20, 130, 3); seg(c, 20, 130, 20, 20, 3); seg(c, 20, 20, 130, 130, 3);
  const s = extract(c);
  assert.equal(s.length, 3);
  assert.equal(segCount(s), 5);
  assert.ok(kinds(s).every((k) => k === "L"));
});

test("a gently curved arc is at most two segments with at least one C", () => {
  for (const t of [1, 3, 5]) {
    const c = arcMask(200, 120, 100, 110, 100, -30, 30, t);
    const s = extract(c);
    assert.equal(s.length, 1, `thickness ${t}`);
    assert.ok(segCount(s) <= 2, `thickness ${t}: ${segCount(s)} segments`);
    assert.ok(kinds(s).includes("C"));
  }
});

test("a circle becomes curves only, in a handful of pieces", () => {
  const c = blank(150, 150);
  for (let a = 0; a < 360; a++) {
    const r = Math.PI / 180;
    seg(c, 75 + 50 * Math.cos(a * r), 75 + 50 * Math.sin(a * r), 75 + 50 * Math.cos((a + 1) * r), 75 + 50 * Math.sin((a + 1) * r), 3);
  }
  const s = extract(c);
  assert.equal(s.length, 1);
  assert.ok(segCount(s) <= 8);
  assert.ok(kinds(s).every((k) => k === "C"));
});

test("a plus sign gives two strokes after joining: one horizontal, one vertical", () => {
  for (const t of [1, 3, 5]) {
    const c = plus(t);
    const paths = traceStrokes(skeletonize(c.m, c.w, c.h), c.w, c.h);
    assert.equal(joinStrokes(paths).length, 2, `thickness ${t}, joined`);
    const s = extract(c);
    assert.equal(s.length, 2, `thickness ${t}, extracted`);
    assert.deepEqual(kinds(s), ["L", "L"]);
    const dirs = s.map((x) => Math.abs(dirDeg(x.segments[0])) % 180).map((a) => Math.min(a, 180 - a)).sort((a, b) => a - b); // 0 = horizontal, 90 = vertical
    assert.ok(dirs[0] < 3 && Math.abs(dirs[1] - 90) < 3, `one horizontal, one vertical (${dirs})`);
  }
});

test("a T and an X keep their lines whole; a Y gives three strokes", () => {
  let c = blank(150, 150); seg(c, 20, 75, 130, 75, 3); seg(c, 75, 75, 75, 140, 3);
  assert.equal(extract(c).length, 2, "T");
  c = blank(150, 150); seg(c, 20, 20, 130, 130, 3); seg(c, 130, 20, 20, 130, 3);
  const x = extract(c);
  assert.equal(x.length, 2, "X");
  assert.deepEqual(kinds(x), ["L", "L"]);
  c = blank(150, 150); seg(c, 75, 75, 20, 20, 3); seg(c, 75, 75, 130, 20, 3); seg(c, 75, 75, 75, 140, 3);
  assert.equal(extract(c).length, 3, "Y");
});

test("two separate lines are two strokes; a short dash is dropped unless minLength is lowered", () => {
  const c = blank(100, 40); rect(c, 5, 10, 95, 10); rect(c, 5, 30, 95, 30); rect(c, 48, 20, 51, 20);
  assert.equal(extract(c).length, 2);
  assert.equal(extract(c, { minLength: 2 }).length, 3);
});

test("a short spur on a line is removed by the whole chain", () => {
  const c = blank(60, 40); rect(c, 5, 20, 55, 20); rect(c, 30, 17, 30, 19);
  const s = extract(c);
  assert.equal(s.length, 1);
  assert.deepEqual(kinds(s), ["L"]);
});

// ---------- widths ----------
test("widths: a 5-px line comes out between 4 and 6", () => {
  const c = blank(100, 30); rect(c, 10, 12, 90, 16);
  const s = extract(c);
  assert.ok(s[0].width >= 4 && s[0].width <= 6, `width ${s[0].width}`);
  const thin = blank(100, 30); rect(thin, 10, 14, 90, 14);
  assert.ok(extract(thin)[0].width <= 2, "a 1-px line is at most 2 (2 * dist, dist = 1 at a line pixel)");
});

test("output coordinates are on pixel centres (+0.5), points mirror the polyline", () => {
  const c = blank(50, 20); rect(c, 5, 10, 40, 10);
  const [st] = extract(c);
  assert.ok(st.points.length >= 30);
  assert.ok(st.points.every((p) => p[1] === 10.5));
});

// ---------- strokesToSvg ----------
test("strokesToSvg writes one path per stroke with one-decimal coordinates", () => {
  const strokes = [
    { segments: [{ type: "L", p0: [1, 2], p1: [10.26, 20.04] }, { type: "C", p0: [10.26, 20.04], c1: [15, 25], c2: [20.55, 25], p1: [30, 20] }], width: 2.46, points: [] },
    { segments: [{ type: "L", p0: [0, 0], p1: [5, 5] }], width: 1, points: [] },
  ];
  const svg = strokesToSvg(strokes, "#112233", 100, 100);
  const paths = svg.match(/<path [^>]*\/>/g);
  assert.equal(paths.length, 2);
  assert.ok(!/<svg/.test(svg));
  assert.equal(paths[0], "<path d='M1.0 2.0L10.3 20.0C15.0 25.0 20.6 25.0 30.0 20.0' fill='none' stroke='#112233' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'/>");
  assert.match(paths[1], /d='M0\.0 0\.0L5\.0 5\.0'/);
  for (const num of svg.match(/-?\d+\.\d+/g)) assert.match(num, /^-?\d+\.\d$/);
});

test("strokesToSvg: disconnected segments start a new subpath, closed strokes get Z, empty input gives nothing", () => {
  const split = [{ segments: [{ type: "L", p0: [0, 0], p1: [10, 0] }, { type: "L", p0: [20, 20], p1: [30, 20] }], width: 1 }];
  assert.match(strokesToSvg(split, "red", 50, 50), /d='M0\.0 0\.0L10\.0 0\.0M20\.0 20\.0L30\.0 20\.0'/);
  const sq = [{ segments: [[0, 0, 10, 0], [10, 0, 10, 10], [10, 10, 0, 10], [0, 10, 0, 0]].map(([a, b, c, d]) => ({ type: "L", p0: [a, b], p1: [c, d] })), width: 1 }];
  assert.match(strokesToSvg(sq, "red", 50, 50), /Z'/);
  assert.equal(strokesToSvg([], "red", 10, 10), "");
  assert.equal(strokesToSvg([{ segments: [], width: 1 }], "red", 10, 10), "");
});

test("strokesToSvg: a rendered extraction is well-formed", () => {
  const c = blank(100, 100); rect(c, 10, 10, 80, 12); rect(c, 10, 10, 12, 80);
  const svg = strokesToSvg(extract(c), "#000", c.w, c.h);
  assert.ok(svg.startsWith("<path d='M"));
  assert.ok(!/NaN|undefined|Infinity/.test(svg));
});

// ---------- performance and robustness ----------
test("performance: 1000x1000 mask of random lines finishes in under 3 s", () => {
  const rnd = lcg(99), c = blank(1000, 1000);
  for (let i = 0; i < 150; i++) {
    const x = rnd() * 1000, y = rnd() * 1000, a = rnd() * 2 * Math.PI, len = 100 + rnd() * 400;
    const x1 = x + len * Math.cos(a), y1 = y + len * Math.sin(a), n = Math.ceil(len * 2), t = 1 + (i % 3);
    for (let k = 0; k <= n; k++) {
      const px = x + ((x1 - x) * k) / n, py = y + ((y1 - y) * k) / n;
      for (let yy = Math.floor(py - t / 2); yy <= Math.ceil(py + t / 2); yy++) for (let xx = Math.floor(px - t / 2); xx <= Math.ceil(px + t / 2); xx++) {
        if (xx >= 0 && yy >= 0 && xx < 1000 && yy < 1000 && Math.hypot(xx - px, yy - py) <= t / 2 + 0.01) c.m[yy * 1000 + xx] = 1;
      }
    }
  }
  const t0 = performance.now();
  const s = extract(c);
  const ms = performance.now() - t0;
  assert.ok(ms < 3000, `took ${ms.toFixed(0)} ms`);
  assert.ok(s.length > 100);
  for (const st of s) {
    assert.ok(st.segments.length > 0 && Number.isFinite(st.width));
    for (const g of st.segments) for (const k of ["p0", "p1", "c1", "c2"]) if (g[k]) assert.ok(g[k].every(Number.isFinite));
  }
});

test("performance: a solid 600x600 block thins quickly", () => {
  const c = blank(600, 600); rect(c, 0, 0, 599, 599);
  const t0 = performance.now();
  skeletonize(c.m, c.w, c.h);
  assert.ok(performance.now() - t0 < 3000);
});

test("random crossings: every skeleton piece is covered by a stroke and nothing explodes", () => {
  const rnd = lcg(7);
  for (let trial = 0; trial < 20; trial++) {
    const c = blank(120, 120), t = 1 + (trial % 4);
    for (let i = 0; i < 6; i++) seg(c, rnd() * 120, rnd() * 120, rnd() * 120, rnd() * 120, t);
    const sk = skeletonize(c.m, c.w, c.h);
    const paths = traceStrokes(sk, c.w, c.h);
    const near = new Uint8Array(c.w * c.h);
    for (const p of paths) for (let k = 0; k < p.length; k++) {
      const a = p[k], b = p[Math.min(k + 1, p.length - 1)];
      for (let u = 0; u <= 1; u += 0.25) {
        const x = Math.round(a[0] + (b[0] - a[0]) * u), y = Math.round(a[1] + (b[1] - a[1]) * u);
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx >= 0 && yy >= 0 && xx < c.w && yy < c.h) near[yy * c.w + xx] = 1;
        }
      }
    }
    let total = 0, missed = 0;
    for (let i = 0; i < sk.length; i++) if (sk[i]) { total++; if (!near[i]) missed++; }
    assert.ok(missed <= 0.02 * total, `trial ${trial}: ${missed}/${total} skeleton pixels not on any stroke`);
    assert.ok(joinStrokes(paths).length <= paths.length);
    assert.ok(extract(c).every((s) => s.segments.length >= 1));
  }
});

test("extractStrokes: blank and all-line masks do not throw", () => {
  assert.deepEqual(extractStrokes(new Uint8Array(400), 20, 20), []);
  const full = new Uint8Array(400).fill(1);
  const s = extractStrokes(full, 20, 20);
  assert.ok(Array.isArray(s));
  for (const st of s) assert.ok(Number.isFinite(st.width));
});

// ---------- branchStrokes ----------
import { branchStrokes } from "../js/shared/strokes.js";

test("branchStrokes: a narrow arm leaving a thick blob is a stroke, the blob is not", () => {
  const w = 160, h = 80, m = new Uint8Array(w * h);
  for (let y = 10; y < 70; y++) for (let x = 10; x < 70; x++) m[y * w + x] = 1; // 60x60 blob ("hair mass")
  for (let y = 38; y < 43; y++) for (let x = 70; x < 150; x++) m[y * w + x] = 1; // 5 px arm ("outline")
  const { strokes, pixels } = branchStrokes(m, w, h, { maxWidth: 12 });
  assert.ok(strokes.length >= 1, "the arm becomes a stroke");
  const arm = strokes.find((s) => s.points.some((p) => p[0] > 120));
  assert.ok(arm && arm.width >= 3 && arm.width <= 6, `arm width ${arm && arm.width}`);
  assert.ok(arm.segments.every((s) => s.type === "L"), "a straight arm is drawn with straight lines");
  assert.equal(pixels[40 * w + 40], 0, "the blob centre is not a stroke pixel");
  assert.equal(pixels[40 * w + 110], 1, "the arm is covered");
});

test("branchStrokes: no stroke bridges empty space between two separate lines", () => {
  const w = 200, h = 60, m = new Uint8Array(w * h);
  for (let y = 10; y < 13; y++) for (let x = 10; x < 60; x++) m[y * w + x] = 1;
  for (let y = 45; y < 48; y++) for (let x = 140; x < 190; x++) m[y * w + x] = 1;
  const { strokes } = branchStrokes(m, w, h, { maxWidth: 10 });
  assert.equal(strokes.length, 2);
  for (const s of strokes) for (let i = 1; i < s.points.length; i++) {
    const a = s.points[i - 1], b = s.points[i];
    assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) < 4, "consecutive points stay close");
  }
});

