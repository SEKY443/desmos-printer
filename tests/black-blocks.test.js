import test from "node:test";
import assert from "node:assert/strict";
import { splitBlacks } from "../js/lines/black-blocks.js";

const w = 400, h = 300;
const scene = (parts) => {
  const map = new Uint8Array(w * h), rgba = new Uint8Array(4 * w * h).fill(255);
  for (const [x0, y0, x1, y1] of parts) for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { map[y * w + x] = 255; for (let c = 0; c < 3; c++) rgba[4 * (y * w + x) + c] = 12; }
  return [map, rgba];
};
const thinLines = Array.from({ length: 8 }, (_, k) => [200, 20 + 30 * k, 390, 23 + 30 * k]);

test("splitBlacks: a big black area is a block, a strand out of it and the lines stay lines", () => {
  const [map, rgba] = scene([...thinLines, [20, 40, 100, 240], [100, 120, 180, 123]]); // hair, one strand
  const r = splitBlacks(map, rgba, w, h);
  assert.equal(r.count, 1);
  assert.match(r.svg, /^<path d="M[^"]*Z" fill="#0c0c0c" fill-rule="evenodd" data-ink="1"\/>$/);
  const v = r.svg.match(/d="([^"]*)"/)[1].match(/-?\d+\.?\d*/g).map(Number), xs = v.filter((_, i) => i % 2 === 0), ys = v.filter((_, i) => i % 2);
  assert.ok(Math.abs(Math.min(...xs) - 20) < 1.5 && Math.abs(Math.max(...xs) - 100) < 6 && Math.abs(Math.min(...ys) - 40) < 1.5 && Math.abs(Math.max(...ys) - 240) < 1.5, "its own outline");
  assert.ok(r.lines[140 * w + 60] < 128, "gone from the lines");
  assert.equal(r.lines[121 * w + 150], 255, "the strand is still a line");
  assert.equal(r.lines[21 * w + 300], 255, "so are the others");
});

test("splitBlacks: a bold outline is no block; a drawing without big blacks is untouched", () => {
  const [map, rgba] = scene([...thinLines, [20, 40, 160, 50], [20, 40, 30, 240], [20, 230, 160, 240], [150, 40, 160, 240]]); // a 10 px frame
  const r = splitBlacks(map, rgba, w, h);
  assert.equal(r.count, 0);
  assert.equal(r.lines, map);
});
