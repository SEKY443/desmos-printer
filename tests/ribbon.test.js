import test from "node:test";
import assert from "node:assert/strict";
import { brushLines } from "../js/lines/ribbon.js";
import { compile } from "../js/page/graph.js";
import { mergedStripsLatex } from "../js/desmos/svg2desmos.js";

const stamp = (map, w, x, y, r) => { for (let b = -r; b <= r; b++) for (let a = -r; a <= r; a++) if (a * a + b * b <= r * r) map[Math.round(y + b) * w + Math.round(x + a)] = 255; };

test("brushLines: a line is one shape in one colour, whatever the ink's shades; a dot beside it is its own", () => {
  const w = 220, h = 160, map = new Uint8Array(w * h), rgba = new Uint8ClampedArray(4 * w * h).fill(255), p = [];
  for (let t = 0; t <= 180; t++) { const q = [20 + t, 80 + 40 * Math.sin(t / 60)]; p.push(q); stamp(map, w, ...q, t < 90 ? 2 : 4); }
  stamp(map, w, 40, 140, 5);
  for (let i = 0; i < w * h; i++) if (map[i]) rgba.set((i % w) % 40 < 20 ? [90, 20, 30] : [40, 30, 60], 4 * i); // the ink changes colour along the way
  const { svg, strokes } = brushLines([{ p }], map, rgba, w, h), fills = [...svg.matchAll(/fill="(#[0-9a-f]{6})"/g)];
  assert.equal(strokes, 2); assert.equal(fills.length, 2);
  const n = svg.match(/<path d="([^"]*)"/)[1].match(/-?[\d.]+/g).map(Number), xs = n.filter((_, i) => i % 2 === 0);
  assert.ok(Math.min(...xs) < 22 && Math.max(...xs) > 198, "from end to end");
});

test("areas between functions of y are written and drawn too", () => {
  const latex = mergedStripsLatex([{ L: 0, R: 4, Ab: 0, Hb: 0, Mb: 0, Kb: 1, At: 0, Ht: 0, Mt: 0.5, Kt: 2 }], 1);
  assert.match(latex, /\\le x\\le /);
  const { items, unsupported } = compile([{ id: "a", latex, color: "#000000", fillOpacity: 1 }]);
  assert.equal(unsupported.length, 0);
  const xs = items[0].pts.map((q) => q[0]), ys = items[0].pts.map((q) => q[1]);
  assert.ok(Math.abs(Math.min(...ys)) < 0.01 && Math.abs(Math.max(...ys) - 4) < 0.01 && Math.abs(Math.min(...xs) - 1) < 0.01 && Math.abs(Math.max(...xs) - 4) < 0.01);
});
