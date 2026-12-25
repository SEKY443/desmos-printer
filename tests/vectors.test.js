import test from "node:test";
import assert from "node:assert/strict";
import { leaving, longLines } from "../js/lines/vectors.js";

// a line through points as trace.js writes it
const path = (p) => { let d = `M${p[0][0]} ${p[0][1]}`; for (let i = 1; i < p.length; i++) { const a = p[i - 1], b = p[i]; d += `C${a.map((v, k) => (v + (b[k] - v) / 3).toFixed(2)).join(" ")} ${a.map((v, k) => (v + (2 * (b[k] - v)) / 3).toFixed(2)).join(" ")} ${b.map((v) => v.toFixed(2)).join(" ")}`; } return `<path d="${d}" data-widths="2" fill="none" stroke="#000"/>`; };
const line = (a, b, n = 20) => Array.from({ length: n + 1 }, (_, i) => [a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n]);
const run = (ps, o) => longLines(`<svg viewBox="0 0 1600 1600"><g id="lines">${ps.map(path).join("")}</g></svg>`, 1600, 1600, o);
const ends = (svg) => [...svg.matchAll(/<path d="([^"]*)"/g)].map(([, d]) => { const n = d.match(/-?\d+\.?\d*/g).map(Number); return [n.slice(0, 2), n.slice(-2)]; });
const has = (E, a, b) => E.some(([p, q]) => [[p, q], [q, p]].some(([u, v]) => Math.hypot(u[0] - a[0], u[1] - a[1]) < 6 && Math.hypot(v[0] - b[0], v[1] - b[1]) < 6));

test("leaving: the direction vector and the bend of a line at its end", () => {
  const circle = Array.from({ length: 80 }, (_, i) => [100 * Math.sin(i / 100), 100 - 100 * Math.cos(i / 100)]), f = leaving(circle, 0);
  assert.ok(Math.hypot(f.d[0] - 1, f.d[1]) < 0.03); assert.ok(Math.abs(f.k - 0.01) < 0.002);
});

test("longLines: at a crossing the pieces whose vectors agree become one line, however they were cut", async () => {
  // two lines crossing at (400, 400), each traced wrongly: turning the corner there
  const { svg, strokes } = (await run([[...line([200, 200], [400, 400]), ...line([400, 400], [600, 200]).slice(1)], [...line([200, 600], [400, 400]), ...line([400, 400], [600, 600]).slice(1)]]));
  assert.equal(strokes, 2); assert.ok(has(ends(svg), [200, 200], [600, 600])); assert.ok(has(ends(svg), [200, 600], [600, 200]));
});

test("longLines: over a gap when the functions run on, not through a line in front, not where detail is protected", async () => {
  const a = line([200, 300], [400, 300]), b = line([430, 300], [650, 300]), wall = line([415, 200], [415, 420]), full = { at: () => 1 };
  assert.equal((await run([a, b])).strokes, 1);
  assert.equal((await run([a, b, wall])).strokes, 3);
  assert.equal((await run([a, b], { detail: full })).strokes, 2);
});

test("longLines: a pointed tip stays one stroke with its corner; short lines go only where it is calm", async () => {
  const tip = (await run([[...line([300, 600], [350, 300]), ...line([350, 300], [400, 600]).slice(1)]]));
  assert.equal(tip.strokes, 1); assert.match(tip.svg, /35\d(\.\d)? 30\d|350 30\d|350 300/);
  const long = line([200, 800], [700, 800]), crumb = line([400, 808], [404, 814], 4);
  assert.equal((await run([long, crumb])).strokes, 1);
  assert.equal((await run([long, crumb], { detail: { at: () => 1 } })).strokes, 2);
});
