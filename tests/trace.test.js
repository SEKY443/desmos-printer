import { test } from "node:test";
import assert from "node:assert/strict";
import { traceLines } from "../js/lines/trace.js";

// a synthetic picture: a straight line and a circle, each 4 px wide, in dark blue
function scene(w = 160, h = 120) {
  const map = new Uint8Array(w * h), rgba = new Uint8Array(4 * w * h).fill(255);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const d = Math.min(x >= 10 && x <= 70 ? Math.abs(y - 20) : 99, Math.abs(Math.hypot(x - 110, y - 70) - 30)), i = y * w + x;
    if (d <= 2) { map[i] = 255; rgba[4 * i] = 40; rgba[4 * i + 1] = 30; rgba[4 * i + 2] = 120; }
  }
  return { map, rgba, w, h };
}

test("traceLines: pressure: each stroke one joined curve, each piece with its own width, thinner at free ends", () => {
  const { map, rgba, w, h } = scene();
  const { svg } = traceLines(map, rgba, w, h);
  const paths = [...svg.matchAll(/<path d="([^"]*)" data-widths="([^"]*)"/g)];
  assert.ok(paths.length >= 2, "the line and the circle");
  for (const [, d, dw] of paths) {
    const ws = dw.trim().split(/\s+/).map(Number);
    assert.equal(ws.length, (d.match(/C/g) || []).length, "one width per piece");
    assert.equal((d.match(/M/g) || []).length, 1, "one pen movement");
    assert.ok(ws.every((v) => v > 0 && v <= 7), `widths within the line's (${ws})`);
  }
  // the straight line (free ends) tapers: its end pieces thinner than its middle
  const line = paths.map(([, d, dw]) => dw.trim().split(/\s+/).map(Number)).find((ws) => ws.length >= 5 && ws[0] < Math.max(...ws));
  assert.ok(line, "a stroke with tapered ends");
});

test("traceLines: an empty map gives an empty drawing", () => {
  const w = 32, h = 32;
  const { svg, stats } = traceLines(new Uint8Array(w * h), new Uint8Array(4 * w * h).fill(255), w, h);
  assert.equal(stats.pieces, 0);
  assert.match(svg, /^<svg[^>]*><g id="lines"><\/g><\/svg>$/);
});

test("traceLines: darkLevel keeps the dark lines and leaves out the light coloured ones", () => {
  const w = 120, h = 60, n = w * h, map = new Uint8Array(n), rgba = new Uint8Array(4 * n).fill(255);
  // two straight lines: y = 15 in near-black ink, y = 45 in light pink
  for (const [y0, col] of [[15, [30, 25, 30]], [45, [240, 170, 190]]]) for (let y = y0 - 2; y <= y0 + 2; y++) for (let x = 10; x <= 110; x++) { map[y * w + x] = 255; rgba.set(col, 4 * (y * w + x)); }
  const all = traceLines(map, rgba, w, h), dark = traceLines(map, rgba, w, h, { darkLevel: 5 });
  assert.equal(all.stats.strokes, 2);
  assert.equal(dark.stats.strokes, 1);
  assert.equal(dark.stats.light, 1);
  assert.match(dark.svg, /M\S+ 15\.[3-7]?[CL]/, "the dark line at y = 15 stays");
  assert.doesNotMatch(dark.svg, / 45\.5[CL]/, "the pink line is gone");
});

test("traceLines: with `given` strokes the same drawing comes out every time (the kept strokes are not changed)", () => {
  const { map, rgba, w, h } = scene(), given = [{ pts: Array.from({ length: 60 }, (_, i) => [10.5 + i, 20.5]), cuts: [] }], before = JSON.stringify(given);
  const a = traceLines(map, rgba, w, h, { given }).svg, b = traceLines(map, rgba, w, h, { given }).svg;
  assert.equal(a, b);
  assert.equal(JSON.stringify(given), before);
});

test("traceLines: a thick ragged line with pinholes is one stroke; a real branch off it stays", () => {
  const w = 160, h = 90, map = new Uint8Array(w * h), rgba = new Uint8Array(4 * w * h).fill(255);
  const ink = (x, y) => { const i = y * w + x; map[i] = 255; rgba[4 * i] = rgba[4 * i + 1] = rgba[4 * i + 2] = 20; };
  for (let x = 10; x <= 150; x++) for (let y = 36; y <= 44; y++) ink(x, y);
  for (const x of [30, 62, 95, 128]) { for (let k = 1; k <= 2; k++) ink(x, 36 - k); map[40 * w + x + 8] = 0; map[41 * w + x + 8] = 0; } // bumps, pinholes
  const plain = traceLines(map, rgba, w, h);
  assert.equal(plain.stats.strokes, 1, "bumps and pinholes make no strokes of their own");
  for (let k = 0; k <= 34; k++) for (let d = 0; d < 3; d++) ink(80 + d + Math.round(k / 2), 45 + k); // a branch
  const branched = traceLines(map, rgba, w, h);
  assert.ok(branched.stats.strokes >= 2 && branched.stats.strokes <= 3, `the branch is drawn (${branched.stats.strokes})`);
});

test("traceLines: curves lie on the middle of the ink, not to one side", () => {
  const w = 120, h = 120, map = new Uint8Array(w * h), rgba = new Uint8Array(4 * w * h).fill(255);
  for (let t = 15; t <= 100; t++) for (let d = 0; d < 3; d++) for (const [x, y] of [[t, 20 + d], [60 + d, t + 10]]) { // rows 20-22, columns 60-62
    const i = y * w + x, v = d === 1 ? 10 : 90; map[i] = 255; rgba[4 * i] = rgba[4 * i + 1] = rgba[4 * i + 2] = Math.min(rgba[4 * i], v);
  }
  const { svg } = traceLines(map, rgba, w, h);
  const pts = [...svg.matchAll(/<path d="([^"]*)"/g)].flatMap((m) => { const v = m[1].match(/-?[\d.]+/g).map(Number); return v.flatMap((_, i) => (i % 2 ? [] : [[v[i], v[i + 1]]])); });
  const level = pts.filter(([x, y]) => Math.abs(y - 21.5) < 3 && Math.abs(x - 61.5) > 8), upright = pts.filter(([x, y]) => Math.abs(x - 61.5) < 3 && y > 40);
  const mean = (a) => a.reduce((p, q) => p + q, 0) / a.length;
  assert.ok(level.length && Math.abs(mean(level.map((p) => p[1])) - 21.5) < 0.2, "the level line's middle is y = 21.5");
  assert.ok(upright.length && Math.abs(mean(upright.map((p) => p[0])) - 61.5) < 0.35, "the upright line's middle is x = 61.5");
});

test("fairCurve: a shaky arc comes out as the arc, its ends kept, no point moved too far", async () => {
  const { fairCurve } = await import("../js/lines/trace.js");
  const arc = Array.from({ length: 90 }, (_, i) => [60 * Math.cos(i / 60), 60 * Math.sin(i / 60)]);
  const shaky = arc.map(([x, y], i) => [x + 0.5 * Math.sin(i * 1.7), y + 0.5 * Math.cos(i * 2.3)]), out = fairCurve(shaky, 1.2);
  const err = (a) => a.slice(2, -2).reduce((m, [x, y]) => m + Math.abs(Math.hypot(x, y) - 60), 0) / (a.length - 4);
  const rough = (a) => a.slice(3).reduce((m, p, i) => m + Math.hypot(...[0, 1].map((k) => p[k] - 3 * a[i + 2][k] + 3 * a[i + 1][k] - a[i][k])), 0);
  assert.ok(err(out) < 0.6 * err(shaky), "nearer the true arc");
  assert.ok(rough(out) < 0.05 * rough(shaky), "smooth");
  assert.ok(out.every((p, i) => Math.hypot(p[0] - shaky[i][0], p[1] - shaky[i][1]) <= 1.2 + 1e-6), "within 1.2 px");
  for (const i of [0, 89]) assert.ok(Math.hypot(out[i][0] - shaky[i][0], out[i][1] - shaky[i][1]) < 0.01, "ends stay");
});

test("linkStrokes: pieces of one bending line become one stroke, a crossing line and a parallel one stay apart", async () => {
  const { linkStrokes } = await import("../js/lines/join.js");
  const w = 220, h = 160, map = new Uint8Array(w * h).fill(0), dist = new Float32Array(w * h).fill(1.5);
  const arc = (a, b) => Array.from({ length: b - a }, (_, i) => { const t = (a + i) / 100; return [110 - 100 * Math.cos(t), 130 - 100 * Math.sin(t)]; });
  const upright = (a, b, x) => Array.from({ length: b - a }, (_, i) => [x, a + i]);
  const pieces = [arc(20, 90), arc(97, 160), arc(166, 240), upright(5, 27, 110), upright(34, 90, 110), upright(60, 120, 150)];
  const out = linkStrokes(pieces.map((pts) => ({ pts, cuts: [] })), map, w, h, dist).map((s) => s.pts);
  assert.equal(out.length, 3, "the arc, the line across it, and the one beside");
  const long = out.reduce((a, b) => (b.length > a.length ? b : a));
  assert.ok(long.every(([x, y]) => Math.abs(Math.hypot(x - 110, y - 130) - 100) < 1.5), "the arc keeps to its own way over the crossing");
});

test("judgedStrokes: the model's word decides which ends are joined", async () => {
  const { judgedStrokes } = await import("../js/lines/trace.js"), { pairCrop, pairNumbers, N, CH, NUM } = await import("../js/lines/join-judge.js");
  const w = 160, h = 60, map = new Uint8Array(w * h), rgba = new Uint8Array(4 * w * h).fill(255);
  for (const [a, b] of [[10, 70], [76, 140]]) for (let x = a; x < b; x++) for (let y = 28; y < 31; y++) map[y * w + x] = 255; // one line with a gap
  let seen = 0;
  const judge = (cost) => async (pairs, S) => {
    for (const p of pairs) {
      const c = new Uint8Array(CH * N * N);
      pairCrop(p, S, rgba, map, w, h, c); seen++;
      assert.ok(c.subarray(4 * N * N, 5 * N * N).some((v) => v > 100) && c.subarray(5 * N * N).some((v) => v > 100), "both pieces are in the crop");
      const q = pairNumbers(p, S);
      assert.ok(q.length === NUM && q.every(Number.isFinite), "its numbers");
    }
    return pairs.map(() => cost);
  };
  assert.equal((await judgedStrokes(map, w, h, judge(0.05))).length, 1, "one line, says the model");
  assert.equal((await judgedStrokes(map, w, h, judge(0.95))).length, 2, "two lines, says the model");
  assert.ok(seen > 0);
});

test("fillBlack: a hollow bold line is filled from the picture; dark cloth between darker lines is not", async () => {
  const { fillBlack } = await import("../js/lines/edges.js");
  const w = 80, h = 60, map = new Uint8Array(w * h), rgba = new Uint8Array(4 * w * h).fill(255);
  const paint = (x0, x1, y0, y1, v) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) for (let c = 0; c < 3; c++) rgba[4 * (y * w + x) + c] = v; };
  const line = (y0, y1) => { for (let y = y0; y < y1; y++) for (let x = 5; x < 75; x++) map[y * w + x] = 255; };
  paint(5, 75, 8, 22, 8); line(8, 10); line(20, 22); // a bold black line, only its edges found
  paint(5, 75, 32, 52, 40); paint(5, 75, 32, 35, 10); paint(5, 75, 49, 52, 10); line(32, 35); line(49, 52); // dark cloth
  const out = fillBlack(map, rgba, w, h);
  assert.equal(out[15 * w + 40], 255, "black inside is ink");
  assert.equal(out[42 * w + 40], 0, "the cloth is not");
  assert.equal(out[27 * w + 40], 0, "nor the paper");
});

test("traceLines: a frame's right angles stay sharp, a circle stays round", () => {
  const w = 240, h = 160;
  const draw = (dist) => { const map = new Uint8Array(w * h), rgba = new Uint8Array(4 * w * h).fill(255); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = Math.max(0, Math.min(1, 2.5 - dist(x + 0.5, y + 0.5))) * 255; map[y * w + x] = v; for (let c = 0; c < 3; c++) rgba[4 * (y * w + x) + c] = 255 - v * 0.95; } return [map, rgba]; };
  const points = (svg) => [...svg.matchAll(/<path d="([^"]*)" data-widths/g)].flatMap((m) => { const v = m[1].match(/-?\d+\.?\d*/g).map(Number), o = []; for (let i = 0; i + 1 < v.length; i += 2) o.push([v[i], v[i + 1]]); return o; });
  const frame = points(traceLines(...draw((x, y) => Math.abs(Math.max(Math.abs(x - 120) - 90, Math.abs(y - 80) - 55))), w, h).svg);
  for (const [X, Y] of [[30, 25], [210, 25], [210, 135], [30, 135]]) assert.ok(Math.min(...frame.map(([x, y]) => Math.hypot(x - X, y - Y))) < 1, `the corner at ${X}, ${Y}`);
  for (const r of [9, 14, 24]) {
    const { svg } = traceLines(...draw((x, y) => Math.abs(Math.hypot(x - 120, y - 80) - r)), w, h), v = [...svg.matchAll(/<path d="([^"]*)" data-widths/g)].map((m) => m[1].match(/-?\d+\.?\d*/g).map(Number));
    // on the curve itself (its control points lie outside a round line)
    const on = v.flatMap((q) => q.flatMap((_, i) => (i % 6 === 0 ? [[q[i], q[i + 1]]] : [])));
    assert.ok(on.length && on.every(([x, y]) => Math.abs(Math.hypot(x - 120, y - 80) - r) < 1.3), `no corner on a circle of radius ${r}`);
  }
});
