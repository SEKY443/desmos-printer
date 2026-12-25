import test from "node:test";
import assert from "node:assert/strict";
import { sweeps, oneSweep } from "../js/lines/sweeps.js";
import { fairCurve } from "../js/lines/trace.js";
import { linkStrokes } from "../js/lines/join.js";

const turns = (p) => { let a = 0, b = 0; for (let i = 3; i < p.length - 3; i += 3) { const u = [p[i][0] - p[i - 3][0], p[i][1] - p[i - 3][1]], v = [p[i + 3][0] - p[i][0], p[i + 3][1] - p[i][1]], t = Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1]); if (t > 0) a += t; else b -= t; } return [a, b]; };
const shake = (p) => p.map(([x, y], i) => [x + 0.5 * Math.sin(i * 1.9), y + 0.5 * Math.cos(i * 0.9)]);

test("sweeps: a shaky arc is one stroke that bends one way", () => {
  const arc = Array.from({ length: 120 }, (_, i) => [80 * Math.cos(i / 80), 80 * Math.sin(i / 80)]), s = sweeps(fairCurve(shake(arc), 0.9), 1.5); // (as trace.js calls it)
  assert.equal(s.length, 1);
  const [a, b] = turns(s[0].pts);
  assert.ok(Math.min(a, b) < 0.02 && Math.max(a, b) > 1.2, "only to one side");
  assert.ok(s[0].pts.every(([x, y]) => Math.abs(Math.hypot(x, y) - 80) < 2), "still the arc");
});

test("sweeps: an S is two strokes, cut near its middle; a circle is one", () => {
  const s = sweeps(shake(Array.from({ length: 160 }, (_, i) => [i, 22 * Math.sin((i / 160) * 2 * Math.PI)])), 1.5);
  assert.equal(s.length, 2);
  assert.ok(Math.abs(s[0].pts[s[0].pts.length - 1][0] - 80) < 25);
  assert.ok(Math.hypot(s[0].pts[s[0].pts.length - 1][0] - s[1].pts[0][0], s[0].pts[s[0].pts.length - 1][1] - s[1].pts[0][1]) < 0.01, "they meet");
  assert.equal(sweeps(Array.from({ length: 127 }, (_, i) => [20 * Math.cos(i / 20), 20 * Math.sin(i / 20)]), 1.2).length, 1);
  assert.ok(oneSweep([[0, 0], [1, 0]]).dev === 0);
});

test("linkStrokes: a long gap is crossed only when both pieces point across it", () => {
  const w = 260, h = 120, map = new Uint8Array(w * h), dist = new Float32Array(w * h).fill(1.5), row = (a, b, y, k = 0) => ({ pts: Array.from({ length: b - a }, (_, i) => [a + i, y + k * i]), cuts: [] });
  assert.equal(linkStrokes([row(10, 100, 40), row(130, 230, 41)], map, w, h, dist).length, 1, "a line with a stretch lost");
  assert.equal(linkStrokes([row(10, 100, 40), row(130, 230, 52)], map, w, h, dist).length, 2, "two lines, one lower");
  assert.equal(linkStrokes([row(10, 100, 40), row(130, 200, 40, 0.6)], map, w, h, dist).length, 2, "one going elsewhere");
});
