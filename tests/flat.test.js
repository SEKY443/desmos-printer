import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

// VTracer in Node: its glue fetches its own .wasm file
async function vtracer() {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (u) => ({ arrayBuffer: async () => fs.readFileSync(new URL(u)) });
  try {
    const m = await import("../vendor/vtracer/vtracer_wasm.mjs");
    await m.init();
    return m.vectorize_rgba;
  } finally {
    globalThis.fetch = realFetch;
  }
}

/** A white 120x80 picture with a coloured block and a dark pen stroke across it; the stroke map marks the stroke. */
function scene({ ink = [20, 20, 20], block = [230, 120, 120] } = {}) {
  const w = 120, h = 80, d = new Uint8ClampedArray(w * h * 4), prob = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const x = i % w, y = (i / w) | 0;
    let c = [255, 255, 255];
    if (x > 30 && x < 90 && y > 15 && y < 65) c = block;
    if (Math.abs(y - (10 + x * 0.5)) < 1.6 && x > 10 && x < 110) { c = ink; prob[i] = 230; }
    d.set([...c, 255], 4 * i);
  }
  return { w, h, d, prob };
}

test("flatDrawing: line art becomes flat colour blocks, one group (the lines are traced elsewhere)", async () => {
  const { flatDrawing } = await import("../js/colour/flat.js");
  const vectorize = await vtracer();
  const { w, h, d, prob } = scene();
  const r = flatDrawing(d, w, h, prob, vectorize);
  assert.ok(r.blocks >= 1, "the colour block is drawn");
  assert.match(r.svg, /fill="#e67878"/i, "the block keeps its colour");
  assert.match(r.svg, /^<svg[^>]*><g id="colour-blocks">.*<\/g><\/svg>$/s);
});

test("flatDrawing: hatch draws the shading only and tells the curve it used", async () => {
  const { flatDrawing } = await import("../js/colour/flat.js");
  const { w, h, d, prob } = scene(), r = flatDrawing(d, w, h, prob, await vtracer(), { shade: "hatch" });
  assert.match(r.svg, /<g id="hatching">/);
  assert.doesNotMatch(r.svg, /id="lines"/);
  assert.equal(r.cuts.length, 4);
});

test("noiseGrid: a fine pen stroke on clean paper is not noise; JPEG-like grain is", async () => {
  const { noiseGrid } = await import("../js/colour/shapes.js");
  const w = 64, h = 64, clean = new Uint8ClampedArray(w * h * 4).fill(255), grainy = clean.slice();
  let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let i = 0; i < w * h; i++) {
    const x = i % w;
    if (x % 8 === 0) clean.fill(30, 4 * i, 4 * i + 3); // thin dark hatch lines every 8 px
    const v = 200 + Math.round((rnd() - 0.5) * 24); grainy.fill(v, 4 * i, 4 * i + 3);
  }
  const a = noiseGrid(clean, w, h), b = noiseGrid(grainy, w, h);
  assert.ok(Math.max(...a.grid) < 0.006, `clean hatching measured as noise (${Math.max(...a.grid)})`);
  assert.ok(Math.min(...b.grid) > 0.01, `grain not measured (${Math.min(...b.grid)})`);
});

test("lineLayers: no lines on white, one direction on light tone, crossed lines only where the layer asks", async () => {
  const { lineLayers } = await import("../js/colour/flat.js");
  const w = 120, h = 60, v = new Int8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 40; x < 80; x++) v[y * w + x] = 1; // middle band: 10 %
  for (let y = 0; y < h; y++) for (let x = 80; x < w; x++) v[y * w + x] = 3; // right band: 30 %
  const A = Math.PI / 3, B = -Math.PI / 6;
  const paths = lineLayers(v, w, h, 6, 1, "#111", [[A, 0, [1, 3]], [B, 0, [3]]]).join("");
  const pts = [...paths.matchAll(/[ML]([\d.-]+) ([\d.-]+)/g)].map((m) => [+m[1], +m[2]]);
  assert.ok(pts.length > 0);
  assert.ok(pts.every(([x]) => x >= 38), "nothing on the white band");
  const layers = lineLayers(v, w, h, 6, 1, "#111", [[B, 0, [3]]]).join("");
  const xs = [...layers.matchAll(/[ML]([\d.-]+) /g)].map((m) => +m[1]);
  assert.ok(xs.length && xs.every((x) => x >= 78), "the crossing layer only on the 30 % band");
});

import { absorbInk } from "../js/colour/flat.js";
import { oklab } from "../js/shared/raster.js";

test("absorbInk: a thin block of the line's ink colour joins the line; a big one or another colour stays", () => {
  const w = 40, h = 30, n = w * h, data = new Uint8ClampedArray(4 * n).fill(255);
  const lines = new Uint8Array(n), labels = new Int32Array(n).fill(0); // label 0: white paper
  const paint = (x0, x1, y0, y1, rgb, label) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const i = y * w + x; data.set(rgb, 4 * i); labels[i] = label; } };
  const ink = [20, 20, 30];
  paint(5, 7, 0, 30, ink, 1); for (let y = 0; y < 30; y++) { lines[y * w + 5] = 1; lines[y * w + 6] = 1; } // the line, 2 px
  paint(7, 9, 0, 30, ink, 2);                 // a 2 px ink fringe along it (the model missed it)
  paint(18, 38, 2, 28, ink, 3);               // dark hair: same ink, 20 px wide
  for (let y = 2; y < 28; y++) lines[y * w + 17] = 1; // a line along the hair's edge
  paint(3, 5, 0, 30, [200, 60, 60], 4);       // a thin red block along the line
  const fills = [[255, 255, 255], ink, ink, ink, [200, 60, 60]].map((c) => oklab(...c));
  const joined = absorbInk(lines, labels, fills, data, w, h, { maxWidth: 6 });
  assert.equal(joined, 60, "the fringe (2 x 30 px) joins");
  assert.equal(lines[10 * w + 8], 1);
  assert.equal(lines[10 * w + 25], 0, "the hair stays colour");
  assert.equal(lines[10 * w + 3], 0, "a block of another colour stays colour");
});


import { typicalLineWidth } from "../js/colour/flat.js";

test("typicalLineWidth: the width of the drawn lines", () => {
  const w = 100, h = 60, lines = new Uint8Array(w * h);
  for (const y0 of [10, 30, 50]) for (let y = y0; y < y0 + 4; y++) for (let x = 5; x < 95; x++) lines[y * w + x] = 1; // three 4 px lines
  const t = typicalLineWidth(lines, null, w, h);
  assert.ok(t > 3.5 && t < 4.5, `about 4 px (got ${t})`);
});

test("flatDrawing: with a memo, another shading or curve gives what it gives from scratch", async () => {
  const { flatDrawing } = await import("../js/colour/flat.js");
  const vectorize = await vtracer(), { w, h, d, prob } = scene(), memo = {};
  for (const o of [{ shade: "colour" }, { shade: "hatch" }, { shade: "tone", toneCuts: [0.3, 0.5, 0.7, 0.9] }, { shade: "hatch", toneCuts: [0.1, 0.2, 0.8, 0.95] }, { shade: "colour" }]) {
    assert.equal(flatDrawing(d, w, h, prob, vectorize, { ...o, memo }).svg, flatDrawing(d, w, h, prob, vectorize, o).svg, JSON.stringify(o));
  }
});

test("palette: a pale blue patch on grey keeps its blue; a grey only a little darker is one colour with it", async () => {
  const { flatDrawing } = await import("../js/colour/flat.js"), m = await import("../vendor/vtracer/vtracer_wasm.mjs"), fs = await import("node:fs");
  const real = globalThis.fetch;
  globalThis.fetch = async (u) => ({ arrayBuffer: async () => fs.readFileSync(new URL(u)) });
  try {
    await m.init();
    const w = 160, h = 120, map = new Uint8Array(w * h), px = new Uint8ClampedArray(4 * w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const box = (x0, c) => x >= x0 && x < x0 + 40 && y >= 40 && y < 80 && (px.set(c, 4 * (y * w + x)), true), i = y * w + x;
      px.set([214, 214, 216, 255], 4 * i); box(20, [196, 212, 232, 255]); box(100, [208, 208, 210, 255]);
      for (const x0 of [20, 100]) if ((((x === x0 - 1 || x === x0 + 40) && y >= 39 && y <= 80) || ((y === 39 || y === 80) && x >= x0 - 1 && x <= x0 + 40))) map[i] = 255;
    }
    const svg = flatDrawing(px, w, h, map, m.vectorize_rgba, { shade: "colour" }).svg, fills = [...new Set([...svg.matchAll(/fill="#(..)(..)(..)"/g)].map((f) => f.slice(1).join("")))].map((f) => [0, 2, 4].map((k) => parseInt(f.slice(k, k + 2), 16)));
    assert.ok(fills.some(([r, , b]) => b - r > 20), "the blue is there");
    assert.equal(fills.filter(([r, , b]) => Math.abs(b - r) < 8).length, 1, "one grey");
  } finally { globalThis.fetch = real; }
});
