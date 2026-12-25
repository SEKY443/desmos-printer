import { test } from "node:test";
import assert from "node:assert/strict";
import { refineSvg, readPaths } from "../js/colour/shapes.js";

const curvy = (x, y, w, h) => {
  // a rectangle written the way VTracer writes edges: each side as one cubic with collinear controls
  const c = (ax, ay, bx, by) => `C${ax + (bx - ax) / 3},${ay + (by - ay) / 3} ${ax + (2 * (bx - ax)) / 3},${ay + (2 * (by - ay)) / 3} ${bx},${by}`;
  return `M${x},${y}${c(x, y, x + w, y)}${c(x + w, y, x + w, y + h)}${c(x + w, y + h, x, y + h)}${c(x, y + h, x, y)}Z`;
};

test("readPaths reads d, fill and VTracer's translate()", () => {
  const p = readPaths('<svg><path d="M0 0L1 1Z" fill="#FF0000" transform="translate(5,7)"/><path d="M0 0Z" fill="none"/></svg>');
  assert.deepEqual(p, [{ d: "M0 0L1 1Z", fill: "#FF0000", dx: 5, dy: 7 }]);
});

test("a big rectangle stays a rectangle: four straight edges, corners kept (no chord across)", () => {
  const svg = `<svg width="200" height="100"><path d="${curvy(0, 0, 200, 100)}" fill="#76C4E5" transform="translate(0,0)"/></svg>`;
  const r = refineSvg(svg, 200, 100);
  assert.equal(r.fills, 1);
  const d = r.svg.match(/ d="([^"]+)"/)[1];
  assert.equal((d.match(/C/g) || []).length, 0, "straight edges are lines");
  const pts = [...d.matchAll(/[ML]([-\d.]+) ([-\d.]+)/g)].map((m) => [+m[1], +m[2]]);
  for (const corner of [[0, 0], [200, 0], [200, 100], [0, 100]]) {
    assert.ok(pts.some((p) => Math.hypot(p[0] - corner[0], p[1] - corner[1]) < 3), `corner ${corner} kept`);
  }
});

test("a long thin shape becomes a stroke in its own colour; a block stays a fill", () => {
  const svg = `<svg width="200" height="100"><path d="${curvy(0, 0, 200, 100)}" fill="#FFFFFF" transform="translate(0,0)"/>` +
    `<path d="${curvy(0, 0, 150, 4)}" fill="#3355AA" transform="translate(20,40)"/></svg>`;
  const plain = refineSvg(svg, 200, 100, { brush: false });
  assert.equal(plain.strokes, 1);
  assert.equal(plain.fills, 1);
  assert.match(plain.svg, /stroke="#3355AA" stroke-width="[345](\.\d)?"/);
  const r = refineSvg(svg, 200, 100);
  assert.equal(r.strokes, 1);
  assert.match(r.svg, /<path d="[^"]+" fill="#3355AA" data-brush="1"\/>/, "a filled brush stroke in the shape's colour");
});

test("brushOutline: pointed tips and the measured width in the middle", async () => {
  const { brushOutline } = await import("../js/shared/strokes.js");
  const pts = Array.from({ length: 41 }, (_, i) => [i, 10]);
  const widths = pts.map((_, i) => 1 + 6 * Math.sin((Math.PI * i) / 40)); // a pressure stroke: thin, thick, thin
  const out = brushOutline(pts, widths, { win: 1 });
  const ys = (x) => out.filter((p) => Math.abs(p[0] - x) < 0.5).map((p) => p[1]);
  const span = (x) => Math.max(...ys(x)) - Math.min(...ys(x));
  assert.ok(span(20) > 6, `wide in the middle (${span(20)})`);
  assert.ok(span(1) < 2.5, `thin near the start (${span(1)})`);
  assert.ok(out.some((p) => p[0] > 40.2) && out.some((p) => p[0] < -0.2), "the tips reach a little past the ends");
  assert.equal(brushOutline([[0, 0], [5, 0], [5, 5], [0, 0]], [2, 2, 2, 2]), null, "a ring has no tips");
});

test("connect: two pieces of one line in separate shapes, pointing the same way, become one stroke", () => {
  const rect = (x, y, w, h) => `M${x},${y}L${x + w},${y}L${x + w},${y + h}L${x},${y + h}Z`;
  const svg = `<svg width="200" height="60"><path d="${rect(0, 0, 200, 60)}" fill="#FFFFFF" transform="translate(0,0)"/>` +
    `<path d="${rect(0, 0, 70, 4)}" fill="#222222" transform="translate(10,28)"/>` +
    `<path d="${rect(0, 0, 70, 4)}" fill="#232323" transform="translate(86,28)"/></svg>`;
  assert.equal(refineSvg(svg, 200, 60).strokes, 2, "apart without connecting");
  // the gap is measured between line ends, which sit a couple of px inside each shape: 6 px between the shapes
  // is about 10 px between the centrelines' ends
  const joined = refineSvg(svg, 200, 60, { connect: 12 });
  assert.equal(joined.strokes, 1, "one stroke across the gap");
  const far = `<svg width="200" height="60"><path d="${rect(0, 0, 200, 60)}" fill="#FFFFFF" transform="translate(0,0)"/>` +
    `<path d="${rect(0, 0, 70, 4)}" fill="#222222" transform="translate(10,28)"/>` +
    `<path d="${rect(0, 0, 4, 40)}" fill="#222222" transform="translate(100,5)"/></svg>`;
  const crossed = refineSvg(far, 200, 60, { connect: 20 });
  assert.equal(crossed.strokes + crossed.fills, 3, "a piece running across is not joined in (nothing disappears)");
});

test("mergeBlocksSvg: two blocks of one colour cut apart by a line become one block, the line on top", async () => {
  const { mergeBlocksSvg } = await import("../js/colour/shapes.js");
  const rect = (x, y, w, h) => `M${x} ${y}L${x + w} ${y}L${x + w} ${y + h}L${x} ${y + h}Z`;
  const svg = `<svg viewBox="0 0 100 60"><path d="${rect(0, 0, 100, 60)}" fill="#ffffff"/>` +
    `<path d="${rect(10, 10, 38, 40)}" fill="#e0a0a0"/><path d="${rect(52, 10, 38, 40)}" fill="#e1a1a1"/>` +
    `<path d="${rect(47, 5, 6, 50)}" fill="#222222" data-brush="1"/></svg>`;
  const r = mergeBlocksSvg(svg, 100, 60);
  assert.equal(r.lines, 1);
  assert.equal(r.blocks, 2, "the white background and ONE pink block (the two halves joined under the line)");
  const paths = r.svg.match(/<path [^>]*\/>/g);
  assert.match(paths[paths.length - 1], /data-brush="1"/, "the line is drawn last, on top");
});

test("mergeBlocksSvg: a white area inside an outline stays apart from the white background", async () => {
  const { mergeBlocksSvg } = await import("../js/colour/shapes.js");
  const rect = (x, y, w, h) => `M${x} ${y}L${x + w} ${y}L${x + w} ${y + h}L${x} ${y + h}Z`;
  // white background, a dark ring outline (as a brush line with a hole), white inside it
  const ring = rect(20, 10, 60, 40) + `M26 16L26 44L74 44L74 16Z`;
  const svg = `<svg viewBox="0 0 100 60"><path d="${rect(0, 0, 100, 60)}" fill="#ffffff"/>` +
    `<path d="${rect(24, 14, 52, 32)}" fill="#fefefe"/><path d="${ring}" fill="#222222" data-brush="1"/></svg>`;
  const r = mergeBlocksSvg(svg, 100, 60);
  const whites = (r.svg.match(/fill="#fe?f[ef][ef]?[ef]*"/gi) || []).length;
  assert.ok(r.blocks >= 2, `background and inside are separate blocks (got ${r.blocks})`);
  assert.ok(whites >= 2);
});

test("mergeBlocksSvg: the detail brush keeps a sliver that is absorbed elsewhere", async () => {
  const { mergeBlocksSvg } = await import("../js/colour/shapes.js");
  const rect = (x, y, w, h, c) => `<path d="M${x},${y}L${x + w},${y}L${x + w},${y + h}L${x},${y + h}Z" fill="${c}"/>`;
  // a grey 1 px sliver (close in colour to the white) on a white page: a detail the eye ignores, unless brushed
  const svg = `<svg viewBox="0 0 80 40">${rect(0, 0, 80, 40, "#ffffff")}${rect(10, 20, 60, 1, "#eeeeee")}</svg>`;
  const plain = mergeBlocksSvg(svg, 80, 40, { thin: 2.2, minArea: 84, keepDiff: 0.15 });
  const keep = new Uint8Array(80 * 40).fill(1);
  const brushed = mergeBlocksSvg(svg, 80, 40, { thin: 2.2, minArea: 84, keepDiff: 0.15, keep });
  assert.ok(!plain.svg.includes("#eeeeee"), "absorbed without the brush");
  assert.ok(brushed.svg.includes("#eeeeee"), "kept under the brush");
});
