import { test } from "node:test";
import assert from "node:assert/strict";
import { gridSteps } from "../js/page/graph.js";

test("gridSteps picks Desmos-like 1/2/5 steps and their minor steps", () => {
  assert.deepEqual(gridSteps(1.7), { major: 2, minor: 0.5 });
  assert.deepEqual(gridSteps(3), { major: 5, minor: 1 });
  assert.deepEqual(gridSteps(0.8), { major: 1, minor: 0.2 });
  assert.deepEqual(gridSteps(10), { major: 10, minor: 2 });
  assert.equal(gridSteps(12).major, 20);
});

import { splitLayers } from "../js/page/timelapse.js";

test("splitLayers: the line layer first, then all shading (colour, hatching, screentone, black)", () => {
  const line = { kind: "stroke", line: true }, brush = { kind: "fill", line: true }, text = { kind: "text" };
  const hatch = { kind: "stroke", line: false }, tone = { kind: "fill", line: false }, block = { kind: "fill", line: false };
  const { lines, colour } = splitLayers([block, hatch, tone, line, brush, text]);
  assert.deepEqual(lines.map((x) => x.kind), ["stroke", "fill", "text"], "the line layer, text last");
  assert.deepEqual(colour, [block, hatch, tone], "hatching strokes are shading, drawn after the lines");
  // no line folder (an uploaded SVG): strokes are lines, fills are colour
  const s = { kind: "stroke" }, f = { kind: "fill" };
  assert.deepEqual(splitLayers([f, s]), { lines: [s], colour: [f] });
});

import { itemBounds, videoFrame } from "../js/page/timelapse.js";

test("the video frame holds the whole drawing, shaped like it (9:16 to 16:9), even pixel sizes", () => {
  const b = itemBounds([{ pts: [[-1, -10], [2, 9]] }, { kind: "text", x: 0.5, y: 10 }]);
  assert.deepEqual(b, { left: -1, right: 2, bottom: -10, top: 10 });
  const f = videoFrame(b, 1080);
  assert.equal(f.H, 1080, "a tall drawing: a portrait video");
  assert.equal(f.W, 2 * Math.round((1080 * 9) / 16 / 2), "no narrower than 9:16");
  assert.ok(f.W % 2 === 0 && f.H % 2 === 0);
  // every corner of the drawing lands inside the frame
  for (const [x, y] of [[b.left, b.bottom], [b.right, b.top]]) {
    const X = f.W / 2 + (x - f.cx) * f.P, Y = f.H / 2 - (y - f.cy) * f.P;
    assert.ok(X >= 0 && X <= f.W && Y >= 0 && Y <= f.H, `${X},${Y}`);
  }
  const wide = videoFrame({ left: 0, right: 40, bottom: 0, top: 10 }, 1080);
  assert.equal(wide.W, 1080);
  assert.equal(wide.H, 2 * Math.round(1080 / (16 / 9) / 2), "no flatter than 16:9");
  assert.equal(itemBounds([]), null);
});

test("splitLayers: the sketch draws long lines before short bits (specks last), colour order unchanged", () => {
  const speck = { kind: "fill", line: true, pts: [[0, 0], [0.1, 0.1]] }, outline = { kind: "stroke", line: true, pts: [[-5, 0], [5, 0]] };
  const strand = { kind: "stroke", line: true, pts: [[0, 0], [2, 1]] }, a = { kind: "fill", line: false, pts: [[0, 0], [9, 9]] }, b = { kind: "fill", line: false, pts: [[0, 0], [1, 1]] };
  const { lines, colour } = splitLayers([speck, a, strand, b, outline]);
  const key = (pts) => JSON.stringify(pts.slice().sort()); // a stroke may be drawn from either end
  assert.deepEqual(lines.map((x) => key(x.pts)), [outline, strand, speck].map((x) => key(x.pts)));
  assert.deepEqual(colour, [a, b], "colour keeps its paint order");
});

test("strokeOrder: a stroke's pieces are drawn one after another, chained end to start, from a stroke end", async () => {
  const { strokeOrder } = await import("../js/page/timelapse.js");
  const it = (src, pts) => ({ kind: "stroke", src, pts });
  // stroke 1 split into three pieces stored out of order (as list expressions keep them); stroke 2 one piece
  const out = strokeOrder([it(1, [[2, 0], [3, 0]]), it(2, [[9, 9], [8, 8]]), it(1, [[0, 0], [1, 0]]), it(1, [[1, 0], [2, 0]])]);
  assert.deepEqual(out.map((o) => o.src), [1, 1, 1, 2]);
  for (let k = 1; k < 3; k++) assert.deepEqual(out[k].pts[0], out[k - 1].pts[out[k - 1].pts.length - 1], "each piece starts where the last ended");
  const first = out[0].pts[0];
  assert.ok((first[0] === 0 || first[0] === 3) && first[1] === 0, "it starts at an end of the stroke");
  // pieces without a source stay as they were
  const plain = [{ kind: "stroke", pts: [[0, 0], [1, 1]] }, { kind: "stroke", pts: [[5, 5], [6, 6]] }];
  assert.deepEqual(strokeOrder(plain), plain);
});

test("humanOrder: one area at a time from the upper middle, outlines first, strokes from their upper end", async () => {
  const { humanOrder } = await import("../js/page/timelapse.js");
  const st = (src, pts) => ({ kind: "stroke", src, pts });
  // a face up top (an outline and an eye), a skirt far below (an outline and a fold)
  const face = st(1, [[-3, 8], [3, 8]]), eye = st(2, [[-1, 7], [-0.5, 7.2]]);
  const skirt = st(3, [[-4, -10], [4, -10]]), fold = st(4, [[0, -9.5], [0.3, -8.8]]);
  const filler = Array.from({ length: 14 }, (_, i) => st(10 + i, [[i - 7, 0], [i - 6.6, 0.2]]));
  const out = humanOrder([skirt, fold, ...filler, eye, face]);
  const at = (s) => out.findIndex((o) => o.src === s);
  assert.ok(at(1) < at(3) && at(2) < at(3), "the face area before the skirt");
  assert.ok(at(1) < at(2), "the face outline before the eye");
  assert.equal(new Set(out.map((o) => o.src)).size, out.length, "every stroke once");
  const f = out[at(4)];
  assert.ok(f.pts[0][1] > f.pts[f.pts.length - 1][1], "drawn from its upper end down");
});

test("colourOrder: base colours (big areas) first, then shadows darker first-light, highlights last", async () => {
  const { colourOrder } = await import("../js/page/timelapse.js");
  const sq = (s, color) => ({ kind: "fill", color, pts: [[0, 0], [s, 0], [s, s], [0, s]] });
  const skin = sq(10, "#f0d0b0"), hair = sq(9, "#a04040"), shade1 = sq(1, "#806060"), shade2 = sq(1, "#302020"), light = sq(1, "#ffffff");
  const out = colourOrder([light, shade2, skin, shade1, hair]);
  assert.deepEqual(out.slice(0, 2), [skin, hair], "big flats first, largest first");
  assert.equal(out[out.length - 1], light, "highlight last");
  assert.ok(out.indexOf(shade1) < out.indexOf(shade2), "lighter shadow before the deepest");
});

test("the video's length and how its time is shared: Curves slow, eyelids short, a coloured picture as before", async () => {
  const { timelapseSeconds, timelapseShares } = await import("../js/page/timelapse.js");
  assert.equal(timelapseSeconds(695, 577), 60); assert.equal(timelapseSeconds(100, 30), 20); assert.equal(timelapseSeconds(9000), 30);
  const lids = timelapseShares({ seconds: 60, lines: 680, colour: 15, brush: false });
  assert.equal(lids.sketch, 0); assert.ok(lids.colour < 0.08 && lids.line > 0.8);
  const brush = timelapseShares({ seconds: 30, lines: 500, colour: 5000, brush: true });
  assert.ok(Math.abs(brush.line - 0.45) < 1e-9 && brush.colour === 0.37 && brush.sketch === 0.08);
});

test("humanOrder: with the eyes known they come first, one after the other, the lid before the rest; hair across them does not", async () => {
  const { humanOrder } = await import("../js/page/timelapse.js");
  const line = (src, ...pts) => ({ kind: "stroke", src, pts }), eyes = [[2, 0, 4, 1], [-4, 0, -2, 1]];
  const order = humanOrder([line(1, [0, 9], [0, 5]), line(2, [-3, 0.2], [-2.6, 0.4]), line(3, [3, 0.2], [3.4, 0.5]), line(4, [-3, 5], [-3, -4]), { ...line(5, [-3.8, 0.8], [-3, 1], [-2.2, 0.8]), kind: "fill", lid: true }, line(6, [5, -5], [6, -9])], eyes).map((it) => it.src);
  assert.deepEqual(order.slice(0, 3), [5, 2, 3]);
  assert.deepEqual([...order].sort(), [1, 2, 3, 4, 5, 6], "nothing is lost");
});

test("leadFrames: the empty graph before the drawing, none by default", async () => {
  const { leadFrames } = await import("../js/page/timelapse.js");
  assert.deepEqual([0, 2.5, "3", undefined, -1, NaN, 99].map((s) => leadFrames(s, 30)), [0, 75, 90, 0, 0, 0, 900]);
});
