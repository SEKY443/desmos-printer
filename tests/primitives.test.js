// Basic shapes of an uploaded SVG are filled as what they are; the video lays in whole shapes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { toDesmos } from "../js/desmos/svg2desmos.js";
import { compile } from "../js/page/graph.js";
import { fromReadable, toReadable } from "../js/page/readable.js";
import { functionName } from "../js/page/equation-panel.js";
import { colourOrder, shapeEnds } from "../js/page/timelapse.js";

const el = (tag, attrs = {}, children = []) => ({ tag, attrs, children, text: "" });
const svg = (...children) => el("svg", { viewBox: "0 0 100 100" }, children);
const page = { school: true, regions: true, shapes: false, primitives: true, src: true, pxPerUnit: 6 };
const fills = (r) => r.expressions.filter((e) => /^dp[rsf]\d/.test(e.id || ""));
const WORLD = { left: -10, right: 10, bottom: -10, top: 10 };

test("primitives: circle, rect and polygon are written as themselves, one expression each", () => {
  const r = toDesmos(svg(el("circle", { cx: 50, cy: 50, r: 30, fill: "#f00" }), el("rect", { x: 20, y: 20, width: 60, height: 40, fill: "#0f0" }), el("polygon", { points: "20,80 50,20 80,80", fill: "#00f" })), page);
  assert.deepEqual(fills(r).map((e) => e.latex), [
    "x^{2}+y^{2}\\le 6^{2}",
    "\\operatorname{polygon}\\left(\\left(-6,6\\right),\\left(6,6\\right),\\left(6,-2\\right),\\left(-6,-2\\right)\\right)",
    "\\operatorname{polygon}\\left(\\left(-6,-6\\right),\\left(0,6\\right),\\left(6,-6\\right)\\right)",
  ]);
  assert.deepEqual(fills(r).map((e) => e.dpSrc), [0, 1, 2]);
});

test("primitives: ellipses under any transform (turned, stretched, skewed, mirrored) land where the SVG has them", () => {
  for (const transform of ["", "rotate(30 50 50)", "translate(10 5) scale(0.5 0.9)", "skewX(25) translate(-20 0)", "matrix(-0.4 0.3 0.2 0.7 60 5)", "rotate(45 50 50) scale(1 -0.6) translate(0 -130)"]) {
    const attrs = { cx: 55, cy: 45, rx: 30, ry: 8, fill: "#f00", ...(transform ? { transform } : {}) };
    const c = compile(fills(toDesmos(svg(el("ellipse", attrs)), page)), WORLD);
    assert.equal(c.unsupported.length, 0); assert.equal(c.items.length, 1, transform);
    // the same ellipse as the converter's own parametric outline: every drawn point lies on it
    const o = toDesmos(svg(el("ellipse", attrs)), { size: 20 }).expressions.find((e) => /polygon/.test(e.latex || ""));
    const poly = compile([o], WORLD).items[0].pts;
    for (const [x, y] of c.items[0].pts) {
      let d = Infinity;
      poly.forEach((p, i) => { const q = poly[(i + 1) % poly.length], L = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2 || 1, t = Math.max(0, Math.min(1, ((x - p[0]) * (q[0] - p[0]) + (y - p[1]) * (q[1] - p[1])) / L)); d = Math.min(d, Math.hypot(p[0] + t * (q[0] - p[0]) - x, p[1] + t * (q[1] - p[1]) - y)); });
      assert.ok(d < 0.02, `${transform}: ${d}`);
    }
  }
});

test("primitives: a turned ellipse reads as a person would type it, and survives an edit", () => {
  const E = (deg, cx = 750, cy = 250) => fills(toDesmos(el("svg", { viewBox: "0 0 1000 1000" }, [el("ellipse", { cx, cy, rx: 200, ry: 75, transform: `rotate(${deg} ${cx} ${cy})`, fill: "#f00" })]), page))[0].latex;
  assert.equal(E(-30), "\\frac{\\left(\\left(x-5\\right)\\cos\\left(30\\degree\\right)+\\left(y-5\\right)\\sin\\left(30\\degree\\right)\\right)^{2}}{4^{2}}+\\frac{\\left(-\\left(x-5\\right)\\sin\\left(30\\degree\\right)+\\left(y-5\\right)\\cos\\left(30\\degree\\right)\\right)^{2}}{1.5^{2}}\\le 1");
  assert.equal(toReadable(E(30)), "(((x - 5)cos(30°) - (y - 5)sin(30°))²)/(4²) + (((x - 5)sin(30°) + (y - 5)cos(30°))²)/(1.5²) ≤ 1");
  assert.match(toReadable(E(30, 500, 500)), /x cos\(30°\) - y sin\(30°\)/);
  assert.equal(functionName(E(30)), "circle or ellipse");
  assert.equal(E(90), "\\frac{\\left(x-5\\right)^{2}}{1.5^{2}}+\\frac{\\left(y-5\\right)^{2}}{4^{2}}\\le 1");
  for (const [deg, cx, cy] of [[30, 750, 250], [-72, 400, 610], [12.5, 500, 500], [135, 500, 300]]) {
    const a = E(deg, cx, cy), draw = (latex) => compile([{ id: "e", latex, color: "#f00" }], WORLD), p = draw(a), q = draw(fromReadable(toReadable(a)));
    assert.deepEqual([p.unsupported, q.unsupported], [[], []]); assert.deepEqual(q.items[0].pts, p.items[0].pts, a);
  }
});

test("primitives: what is not that shape stays as before (crossing polygon, round corners, a sliver, paths, too many)", () => {
  const off = { ...page, primitives: false }, same = (...c) => assert.deepEqual(toDesmos(svg(...c), page).expressions, toDesmos(svg(...c), off).expressions);
  same(el("polygon", { points: "50,5 80,95 5,35 95,35 20,95", fill: "#f00" }));
  same(el("rect", { x: 10, y: 10, width: 50, height: 30, rx: 8, fill: "#f00" }));
  same(el("ellipse", { cx: 50, cy: 50, rx: 40, ry: 0.02, fill: "#f00" }));
  same(el("path", { d: "M10 50Q50 0 90 50Q50 100 10 50Z", fill: "#f00", "data-flat": "1" }));
  same(...Array.from({ length: 501 }, (_, i) => el("circle", { cx: 5 + (i % 30) * 3, cy: 5 + Math.floor(i / 30) * 3, r: 1, fill: "#f00" })));
});

test("primitives: the outline of a filled shape is still drawn, fills keep their order", () => {
  const r = toDesmos(svg(el("circle", { cx: 50, cy: 50, r: 30, fill: "#f00", stroke: "#000", "stroke-width": 2 }), el("path", { d: "M30 50H70V60H30Z", fill: "#0f0" }), el("circle", { cx: 50, cy: 50, r: 10, fill: "#00f" })), page);
  assert.deepEqual(fills(r).map((e) => e.color), ["#ff0000", "#00ff00", "#0000ff"]);
  assert.ok(r.expressions.some((e) => /^dp[LP]\d/.test(e.id || "")), "the outline");
});

const strip = (src, x, color = "#806040", s = 1) => ({ kind: "fill", src, color, pts: [[x, 0], [x + s, 0], [x + s, s], [x, s]] });

test("colourOrder: the pieces of one shape stay together; an uploaded SVG keeps its own order", () => {
  const a = strip(4, 0), b = strip(2, 1), a2 = strip(4, 2), b2 = strip(2, 3), big = strip(7, 0, "#f0d0b0", 9);
  assert.deepEqual(colourOrder([a, b, a2, b2, big]), [big, a, a2, b, b2]);
  assert.deepEqual(colourOrder([a, b, a2, b2, big], { svgOrder: true }), [b, b2, a, a2, big]);
});

test("shapeEnds: a shape's pieces end together; pieces without a source are shapes of their own", () => {
  const n = { kind: "fill", color: "#000000", pts: [] };
  assert.deepEqual(shapeEnds([strip(1, 0), strip(1, 1), strip(2, 2), n, n]), [2, 3, 4, 5]);
  assert.deepEqual(shapeEnds([]), []);
});
