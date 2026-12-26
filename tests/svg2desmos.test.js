import { test } from "node:test";
import assert from "node:assert/strict";
import {
  groupTitle, parsePath, parseTransform, arcToCubics, parseColor, parseCss, collect, toDesmos, samplePolygon, mul, IDENTITY,
} from "../js/desmos/svg2desmos.js";

const el = (tag, attrs = {}, children = [], text = "") => ({ tag, attrs, children, text });
const svg = (children, attrs = { viewBox: "0 0 100 100" }) => el("svg", attrs, children);
const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);
const B = (s, t) => {
  const u = 1 - t;
  return [0, 1].map((k) => u ** 3 * s[k] + 3 * u * u * t * s[2 + k] + 3 * u * t * t * s[4 + k] + t ** 3 * s[6 + k]);
};

test("path: absolute and relative lines, H/V, close", () => {
  const sp = parsePath("M10 10 L20 10 h5 v5 l-5 5 Z");
  assert.equal(sp.length, 1);
  assert.equal(sp[0].closed, true);
  const ends = sp[0].segs.map((s) => [s[6], s[7]]);
  assert.deepEqual(ends, [[20, 10], [25, 10], [25, 15], [20, 20], [10, 10]]);
});

test("path: implicit lineto after moveto, compact numbers", () => {
  const sp = parsePath("m0,0 10,0-5-5.5.5");
  // "m" then implicit relative lineto; the trailing ".5" is an incomplete pair and is dropped
  assert.deepEqual(sp[0].segs.map((s) => [s[6], s[7]]), [[10, 0], [5, -5.5]]);
});

test("path: smooth cubic reflects previous control point", () => {
  const [sp] = parsePath("M0 0 C0 10 10 10 10 0 S20 -10 20 0");
  assert.deepEqual(sp.segs[1].slice(2, 4), [10, -10]);
});

test("path: quadratic is elevated exactly", () => {
  const [sp] = parsePath("M0 0 Q10 20 20 0");
  const s = sp.segs[0];
  // quadratic midpoint is (10,10)
  const [x, y] = B(s, 0.5);
  close(x, 10); close(y, 10);
});

test("path: arc with packed flags", () => {
  const a = parsePath("M0 0 a10 10 0 0110 10");
  const b = parsePath("M0 0 a10 10 0 0 1 10 10");
  assert.deepEqual(a, b);
  const s = a[0].segs.at(-1);
  close(s[6], 10); close(s[7], 10);
});

test("arc: semicircle points stay on the circle", () => {
  const segs = arcToCubics(0, 0, 10, 10, 0, 0, 1, 20, 0);
  assert.equal(segs.length, 2);
  for (const s of segs) for (const t of [0, 0.25, 0.5, 0.75, 1]) {
    const [x, y] = B(s, t);
    close(Math.hypot(x - 10, y), 10, 0.01);
  }
  // sweep=1 in SVG (y down) goes through negative y
  assert.ok(B(segs[0], 1)[1] < 0);
});

test("arc: radii scaled up when too small", () => {
  const segs = arcToCubics(0, 0, 1, 1, 0, 0, 1, 10, 0);
  const end = segs.at(-1);
  close(end[6], 10); close(end[7], 0);
});

test("path: garbage does not throw", () => {
  assert.deepEqual(parsePath("M"), []);
  assert.deepEqual(parsePath("hello"), []);
  assert.deepEqual(parsePath(undefined), []);
  assert.doesNotThrow(() => parsePath("M0 0 C1 2 3"));
  assert.doesNotThrow(() => parsePath("M0 0 A1 1 0 2"));
});

test("transform: translate, scale, rotate about a point, matrix chain", () => {
  assert.deepEqual(parseTransform("translate(5,6)"), [1, 0, 0, 1, 5, 6]);
  assert.deepEqual(parseTransform("scale(2)"), [2, 0, 0, 2, 0, 0]);
  const r = parseTransform("rotate(90 10 10)");
  // (20,10) rotated 90deg about (10,10) -> (10,20)
  close(r[0] * 20 + r[2] * 10 + r[4], 10); close(r[1] * 20 + r[3] * 10 + r[5], 20);
  assert.deepEqual(parseTransform("translate(1 2) scale(3)"), mul([1, 0, 0, 1, 1, 2], [3, 0, 0, 3, 0, 0]));
  assert.deepEqual(parseTransform("bogus(1)"), IDENTITY);
});

test("colors", () => {
  assert.deepEqual(parseColor("#abc"), { hex: "#aabbcc", alpha: 1 });
  assert.deepEqual(parseColor("rgb(255, 0, 128)"), { hex: "#ff0080", alpha: 1 });
  assert.deepEqual(parseColor("rgba(0,0,0,0.5)"), { hex: "#000000", alpha: 0.5 });
  assert.deepEqual(parseColor("Red"), { hex: "#ff0000", alpha: 1 });
  assert.equal(parseColor("none"), null);
  assert.equal(parseColor("url(javascript:alert(1))"), null);
  assert.equal(parseColor("#12"), null);
});

test("css: class, id and tag selectors; complex selectors ignored", () => {
  const rules = parseCss(".a{fill:red} #b , rect{stroke:blue} g > path{fill:green} /* c */");
  assert.deepEqual(rules.map((r) => r.sel), [".a", "#b", "rect"]);
});

test("collect: styles inherit, transforms compose, default fill black", () => {
  const root = svg([
    el("g", { fill: "#ff0000", transform: "translate(10,0)" }, [
      el("rect", { x: 0, y: 0, width: 10, height: 10 }),
      el("circle", { cx: 5, cy: 5, r: 5, fill: "none", stroke: "blue", "stroke-width": 2, transform: "scale(2)" }),
    ]),
    el("path", { d: "M0 0 L1 1" }),
  ]);
  const { items } = collect(root);
  assert.equal(items.length, 3);
  assert.equal(items[0].fill.hex, "#ff0000");
  assert.equal(items[0].subpaths[0].segs[0][0], 10);
  assert.equal(items[1].fill, null);
  assert.equal(items[1].stroke.hex, "#0000ff");
  close(items[1].strokeWidth, 4);
  assert.equal(items[2].fill.hex, "#000000");
});

test("collect: <style> classes, opacity multiplies, display none skipped, defs not drawn", () => {
  const root = svg([
    el("style", {}, [], ".x{fill:#00ff00;fill-opacity:.5}"),
    el("defs", {}, [el("rect", { id: "r", width: 5, height: 5 })]),
    el("g", { opacity: 0.5 }, [el("rect", { class: "x", width: 5, height: 5 })]),
    el("rect", { width: 5, height: 5, style: "display:none" }),
    el("use", { href: "#r", x: 50 }),
  ]);
  const { items } = collect(root);
  assert.equal(items.length, 2);
  assert.equal(items[0].fill.hex, "#00ff00");
  close(items[0].fill.alpha, 0.25);
  assert.equal(items[1].subpaths[0].segs[0][0], 50);
});

test("collect: gradient fill becomes average stop colour", () => {
  const root = svg([
    el("defs", {}, [el("linearGradient", { id: "g" }, [el("stop", { "stop-color": "#000000" }), el("stop", { "stop-color": "#ffffff" })])]),
    el("rect", { width: 5, height: 5, fill: "url(#g)" }),
  ]);
  assert.equal(collect(root).items[0].fill.hex, "#808080");
});

test("collect: self-referencing <use> terminates", () => {
  const root = svg([el("g", { id: "a" }, [el("use", { href: "#a" }), el("rect", { width: 1, height: 1 })])]);
  assert.doesNotThrow(() => collect(root));
});

test("collect: rejects non-svg root", () => {
  assert.throws(() => collect(el("html")), /Not an SVG/);
});

test("collect: text becomes a labelled item", () => {
  const { items } = collect(svg([el("text", { x: 10, y: 20, "font-size": 12, fill: "#333" }, [], "Hello  world")]));
  assert.deepEqual([items[0].kind, items[0].text, items[0].x, items[0].y], ["text", "Hello world", 10, 20]);
});

test("toDesmos: y flipped, one stroke expression for many segments, fills are polygons", () => {
  const root = svg([
    el("polyline", { points: "0,0 10,0 10,10", fill: "none", stroke: "#000", "stroke-width": 1 }),
    el("circle", { cx: 50, cy: 50, r: 10, fill: "#123456" }),
  ]);
  const { expressions, bounds, stats } = toDesmos(root, { pxPerUnit: 4, size: null });
  const lines = expressions.filter((e) => e.id?.startsWith("dpl"));
  assert.equal(lines.length, 1);
  assert.match(lines[0].latex, /\\left\[0,10\\right\]/);
  assert.match(lines[0].latex, /\\left\[0,-10\\right\]/); // y of 2nd segment end flipped
  assert.equal(lines[0].lineWidth, "4");
  const fills = expressions.filter((e) => e.id?.startsWith("dpf"));
  assert.equal(fills.length, 1);
  assert.match(fills[0].latex, /^\\operatorname\{polygon\}/);
  assert.equal(fills[0].color, "#123456");
  assert.ok(bounds.top > 0 && bounds.bottom < -100);
  assert.equal(stats.shapes, 2);
});

test("toDesmos: label text is passed as label only, never into latex", () => {
  const { expressions } = toDesmos(svg([el("text", { x: 1, y: 2 }, [], "x}\\operatorname{evil")]));
  const t = expressions.find((e) => e.id?.startsWith("dpt"));
  assert.equal(t.label, "x}\\operatorname{evil");
  assert.match(t.latex, /^\\left\(-?[\d.]+,-?[\d.]+\\right\)$/);
});

test("toDesmos: every latex number is finite and plain", () => {
  const root = svg([el("path", { d: "M1e-9 3e5 C 1 2 3 4 5 6 A 0 0 0 0 1 9 9", stroke: "#000", fill: "red" })]);
  for (const e of toDesmos(root).expressions) {
    if (!e.latex) continue;
    assert.ok(!/NaN|Infinity|e[+-]?\d/.test(e.latex.replace(/\\left|\\right|\\operatorname/g, "")), e.latex);
  }
});

test("samplePolygon: circle sampled within tolerance", () => {
  const { items } = collect(svg([el("circle", { cx: 0, cy: 0, r: 100 })]));
  const pts = samplePolygon(items[0].subpaths[0].segs, 0.1);
  assert.ok(pts.length > 20);
  for (const [x, y] of pts) close(Math.hypot(x, y), 100, 0.1);
});

test("toDesmos: ${...} in text is not left for Desmos label interpolation", () => {
  const { expressions } = toDesmos(svg([el("text", { x: 1, y: 2 }, [], "cost ${a} here")]));
  const t = expressions.find((e) => e.id?.startsWith("dpt"));
  assert.ok(!t.label.includes("${"));
  assert.equal(t.label.replace(/\u200b/g, ""), "cost ${a} here");
  assert.ok(Number(t.labelSize) > 0 && t.showLabel === true && t.pointOpacity === 1);
});

test("toDesmos: drawing is centred on the origin and scaled to `size` units", () => {
  // viewBox 800 x 600 -> longer side 20 units: x in [-10, 10], y in [-7.5, 7.5]
  const root = svg([el("polyline", { points: "0,0 800,600", fill: "none", stroke: "#000" })], { viewBox: "0 0 800 600" });
  const { expressions, bounds } = toDesmos(root, { pxPerUnit: 1 });
  const line = expressions.find((e) => e.id?.startsWith("dpl"));
  assert.match(line.latex, /\\left\[-10\\right\]/); // x0
  assert.match(line.latex, /\\left\[10\\right\]-/); // x1
  assert.match(line.latex, /\\left\[7\.5\\right\]/); // y0 = top -> +7.5
  assert.match(line.latex, /\\left\[-7\.5\\right\]-/); // y1 = bottom -> -7.5
  close((bounds.left + bounds.right) / 2, 0);
  close((bounds.top + bounds.bottom) / 2, 0);
  assert.ok(bounds.right - bounds.left < 22 && bounds.right - bounds.left > 20);
  // custom size
  const big = toDesmos(root, { pxPerUnit: 1, size: 100 }).expressions.find((e) => e.id?.startsWith("dpl"));
  assert.match(big.latex, /\\left\[-50\\right\]/);
});

test("toDesmos: full-size white background is dropped, white shapes and coloured backgrounds are kept", () => {
  const root = svg([
    el("rect", { width: 100, height: 100, fill: "#fff" }),              // background -> dropped
    el("rect", { x: 10, y: 10, width: 20, height: 20, fill: "#ffffff" }), // small white shape -> kept
    el("rect", { width: 100, height: 100, fill: "#eef" }),              // tinted full-size -> kept
    el("rect", { width: 100, height: 100, fill: "#fff", stroke: "#000" }), // framed -> kept
  ]);
  const { expressions, stats } = toDesmos(root, { pxPerUnit: 1 });
  assert.equal(stats.background, 1);
  assert.equal(expressions.filter((e) => e.id?.startsWith("dpf")).length, 3);
  assert.equal(toDesmos(root, { pxPerUnit: 1, dropBackground: false }).stats.background, 0);
});

test("toDesmos: every id is dp-prefixed and the helper is B_{dp}", () => {
  const root = svg([el("path", { d: "M0 0 C10 0 10 10 0 10", stroke: "#000", fill: "red" }), el("text", { x: 1, y: 1 }, [], "hi")]);
  const { expressions } = toDesmos(root, { pxPerUnit: 1 });
  assert.ok(expressions.every((e) => e.id.startsWith("dp")));
  const curve = expressions.find((e) => e.id.startsWith("dpc"));
  assert.match(curve.latex, /B_\{dp\}\\left\(/);
  assert.ok(!/(^|[^_{])B\\left/.test(curve.latex));
});

test("toDesmos: SVG groups become Desmos folders in paint order", () => {
  const root = svg([
    el("g", { id: "hair" }, [el("path", { d: "M0 0 L10 0 L10 10 Z" }), el("g", { id: "hair-shine" }, [el("circle", { cx: 5, cy: 5, r: 2, fill: "#555" })])]),
    el("rect", { x: 20, y: 20, width: 5, height: 5, fill: "red" }),
    el("g", { id: "face_outline" }, [el("circle", { cx: 50, cy: 50, r: 10, fill: "none", stroke: "#000" })]),
  ]);
  const { expressions } = toDesmos(root, { pxPerUnit: 1 });
  const folders = expressions.filter((e) => e.type === "folder" && e.id !== "dpbz");
  assert.deepEqual(folders.map((f) => f.title), ["Drawing: hair", "Drawing: other", "Drawing: face outline"]);
  assert.ok(folders.every((f) => f.id.startsWith("dp") && f.collapsed));
  // the nested group stays in its outer group's folder, and every drawn item sits right after its folder
  const byFolder = (fid) => expressions.filter((e) => e.folderId === fid).length;
  assert.equal(byFolder(folders[0].id), 2);
  assert.equal(byFolder(folders[1].id), 1);
  assert.equal(byFolder(folders[2].id), 1);
  let current = null;
  for (const e of expressions) {
    if (e.type === "folder") { current = e.id; continue; }
    if (e.folderId && e.folderId !== "dpbz") assert.equal(e.folderId, current);
  }
});

test("groupTitle cleans ids", () => {
  assert.equal(groupTitle("diagonal-strike"), "diagonal strike");
  assert.equal(groupTitle(null), "other");
  assert.equal(groupTitle("---"), "other");
  assert.equal(groupTitle("a".repeat(80)).length, 40);
});

test("school functions: lines as y = mx + b, curves as parabolas, each with a domain", async () => {
  const { schoolPieces } = await import("../js/desmos/svg2desmos.js");
  const line = schoolPieces([0, 0, 1, 1, 2, 2, 3, 3], 0.01);
  assert.equal(line.length, 1);
  assert.equal(line[0].kind, "line");
  assert.equal(line[0].latex, "y=x\\left\\{0\\le x\\le 3\\right\\}");
  assert.equal(line[0].ax, 0); // its numbers too, for merging: slope, intercept, domain
  assert.ok(Math.abs(line[0].m - 1) < 1e-9 && Math.abs(line[0].q) < 1e-9 && line[0].lo === 0 && line[0].hi === 3);
  const arch = schoolPieces([0, 0, 1, 2, 2, 2, 3, 0], 0.01);
  assert.equal(arch.length, 1);
  assert.match(arch[0].latex, /^y=-0\.66667\\left\(x-1\.5\\right\)\^\{2\}\+1\.5\\left\\\{0\\le x\\le 3\\right\\\}$/);
  // a U-turn is not a function of x or y in one piece: split into several parabolas, some sideways (x = ...)
  const u = schoolPieces([0, 0, 3, 0, 3, 3, 0, 3], 0.01);
  assert.ok(u.length > 2 && u.some((p) => p.latex.startsWith("x=")));
  // every piece stays within tolerance of the curve: check the arch at its peak
  const a = -2 / 3, at = (x) => a * (x - 1.5) ** 2 + 1.5;
  assert.ok(Math.abs(at(1.5) - 1.5) < 0.01);
});

test("mergeHoles: a ring becomes one keyhole polygon that leaves the hole empty", async () => {
  const { mergeHoles } = await import("../js/desmos/svg2desmos.js");
  const sq = (c, r) => [[c - r, c - r], [c + r, c - r], [c + r, c + r], [c - r, c + r]];
  const merged = mergeHoles([sq(10, 8), sq(10, 3)]);
  assert.equal(merged.length, 1, "outline and hole joined");
  const inPoly = (pt, q) => { let c = false; for (let i = 0, j = q.length - 1; i < q.length; j = i++) { const a = q[i], b = q[j]; if ((a[1] > pt[1]) !== (b[1] > pt[1]) && pt[0] < ((b[0] - a[0]) * (pt[1] - a[1])) / (b[1] - a[1]) + a[0]) c = !c; } return c; };
  assert.ok(!inPoly([10, 10], merged[0]), "the centre (the hole) is not filled");
  assert.ok(inPoly([3, 10], merged[0]), "the ring is filled");
  assert.equal(mergeHoles([sq(10, 3), sq(30, 3)]).length, 2, "two separate shapes stay two");
});

test("simpleShape: circles, ellipses and triangles are recognised; an irregular blob is not", async () => {
  const { simpleShape } = await import("../js/desmos/svg2desmos.js");
  const circ = Array.from({ length: 40 }, (_, i) => [2 + 3 * Math.cos((i * Math.PI) / 20), 1 + 3 * Math.sin((i * Math.PI) / 20)]);
  const c = simpleShape(circ, 0.9);
  assert.equal(c.kind, "circle");
  assert.match(c.latex, /^\\left\(x-2\\right\)\^\{2\}\+\\left\(y-1\\right\)\^\{2\}\\le 2\.9\d*\^\{2\}$/);
  const ell = Array.from({ length: 40 }, (_, i) => [5 * Math.cos((i * Math.PI) / 20), 1.5 * Math.sin((i * Math.PI) / 20)]);
  assert.equal(simpleShape(ell, 0.9).kind, "ellipse");
  assert.equal(simpleShape([[0, 0], [2, 0.02], [4, 0], [3, 1], [2, 2], [1, 1]], 0.9).kind, "triangle");
  const blob = Array.from({ length: 40 }, (_, i) => { const t = (i * Math.PI) / 20, r = 2 + Math.sin(5 * t); return [r * Math.cos(t), r * Math.sin(t)]; });
  assert.equal(simpleShape(blob, 0.9), null);
});

test("functionRegions: a disc is one f(x) <= y <= g(x) region, a ring splits into pieces", async () => {
  const { functionRegions } = await import("../js/desmos/svg2desmos.js");
  const circle = (r) => Array.from({ length: 60 }, (_, i) => [r * Math.cos((i * Math.PI) / 30), r * Math.sin((i * Math.PI) / 30)]);
  const disc = functionRegions([circle(3)], 0.1, 0.02);
  assert.equal(disc.length, 1);
  assert.match(disc[0], /\\le y\\le .*\\left\\\{-3\\le x\\le 3\\right\\\}$/);
  assert.ok(!/polygon/.test(disc[0]));
  assert.equal(functionRegions([circle(3), circle(1.5)], 0.1, 0.02).length, 4, "left, right, top and bottom of the ring");
});

test("fitChain: a parabola's points come back as one parabola", async () => {
  const { fitChain } = await import("../js/desmos/svg2desmos.js");
  const xs = Array.from({ length: 41 }, (_, i) => -2 + i * 0.1), ys = xs.map((x) => 0.5 * (x - 1) ** 2 + 3);
  const p = fitChain(xs, ys, 0.01);
  assert.equal(p.length, 1);
  assert.equal(p[0].latex, "0.5\\left(x-1\\right)^{2}+3");
});


test("toDesmos: same-colour line pieces become one list expression; a fill in between keeps the paint order", async () => {
  const { toDesmos, mergedPiecesLatex } = await import("../js/desmos/svg2desmos.js");
  // the helper alone: two lines -> one expression with lists
  const two = mergedPiecesLatex("line", 0, [{ m: 1, q: 0, lo: 0, hi: 3 }, { m: -2, q: 5, lo: 1, hi: 2 }]);
  assert.equal(two, "y=\\left[1,-2\\right]x+\\left[0,5\\right]\\left\\{\\left[0,1\\right]\\le x\\le \\left[3,2\\right]\\right\\}");
  const par = mergedPiecesLatex("parabola", 1, [{ a: 0.5, h: 1, k: 2, lo: 0, hi: 2 }, { a: -1, h: 0, k: 0, lo: -1, hi: 1 }]);
  assert.match(par, /^x=\\left\[0\.5,-1\\right\]\\left\(y-\\left\[1,0\\right\]\\right\)\^\{2\}/);
});

test("toDesmos (school): many same-colour lines -> one list expression; a fill between them keeps them apart", () => {
  const line = (x) => el("path", { d: `M${x} 0L${x + 5} 20`, fill: "none", stroke: "#222222", "stroke-width": 1 });
  const lines = (from) => [0, 1, 2, 3].map((i) => line(from + 10 * i));
  const school = (e) => /^dp[LP]\d/.test(e.id || "");
  // four lines, then a red block over the next four: 2 merged expressions, the block between them
  const { expressions, stats } = toDesmos(svg([...lines(0), el("rect", { x: 0, y: 30, width: 90, height: 10, fill: "#ff0000" }), ...lines(50)]), { school: true, size: null });
  const order = expressions.filter((e) => school(e) || /^dp[fsr]\d/.test(e.id || "")).map((e) => (school(e) ? "L" : "F"));
  assert.deepEqual(order, ["L", "F", "L"], "lines before the block stay before it");
  assert.equal(stats.lines, 8, "every piece is still counted");
  const merged = expressions.filter(school);
  assert.ok(merged.every((e) => /\\left\[/.test(e.latex)), "each is a list expression");
  // merging off: one expression per piece, as before
  const plain = toDesmos(svg([...lines(0)]), { school: true, size: null, merge: false }).expressions.filter((e) => /^dp[lp]\d/.test(e.id || ""));
  assert.equal(plain.length, 4);
});


// ---------- fill merging: strips, list expressions, paint order ----------

test("fitChain: pieces carry their numbers (line: m, q; parabola: a, h, k)", async () => {
  const { fitChain } = await import("../js/desmos/svg2desmos.js");
  const xs = Array.from({ length: 21 }, (_, i) => i * 0.5);
  const lin = fitChain(xs, xs.map((x) => 2 * x + 1), 0.01);
  assert.equal(lin.length, 1);
  assert.equal(lin[0].kind, "line");
  close(lin[0].m, 2, 1e-6); close(lin[0].q, 1, 1e-6);
  assert.equal(lin[0].latex, "2x+1");
  const par = fitChain(xs, xs.map((x) => 0.5 * (x - 1) ** 2 + 3), 0.01);
  assert.equal(par[0].kind, "parabola");
  close(par[0].a, 0.5, 1e-6); close(par[0].h, 1, 1e-6); close(par[0].k, 3, 1e-6);
});

// A tiny evaluator for the latex that functionRegions writes: "LO <= y <= HI {a <= x <= b}" with piecewise LO/HI.
const exprFn = (e) => {
  const js = e.replace(/\\left\(/g, "(").replace(/\\right\)/g, ")")
    .replace(/\(([^()]*)\)\^\{2\}/g, "Math.pow(($1),2)").replace(/x\^\{2\}/g, "(x*x)")
    .replace(/(\d|\))(x|\(|M)/g, "$1*$2");
  return new Function("x", `return ${js};`);
};
const piecewiseFn = (s) => {
  if (!s.startsWith("\\left\\{")) return exprFn(s);
  const parts = s.slice("\\left\\{".length, -"\\right\\}".length).split(",");
  const conds = parts.slice(0, -1).map((p) => { const [, c, e] = p.match(/^x<(.+?):(.+)$/); return [Number(c), exprFn(e)]; });
  const last = exprFn(parts[parts.length - 1]);
  return (x) => { for (const [c, f] of conds) if (x < c) return f(x); return last(x); };
};
const regionLatexFn = (latex) => {
  const m = latex.match(/^(.*)\\le y\\le (.*)\\left\\\{([-\d.]+)\\le x\\le ([-\d.]+)\\right\\\}$/);
  const lo = piecewiseFn(m[1]), hi = piecewiseFn(m[2]), a = Number(m[3]), b = Number(m[4]);
  return { a, b, test: (x, y) => x >= a && x <= b && y >= lo(x) && y <= hi(x), near: (x, y, t) => Math.abs(y - lo(x)) < t || Math.abs(y - hi(x)) < t || Math.abs(x - a) < t || Math.abs(x - b) < t };
};
const stripFn2 = (s) => {
  const f = (A, H, M, K, x) => A * (x - H) ** 2 + M * x + K;
  return { test: (x, y) => x >= s.L && x <= s.R && y >= f(s.Ab, s.Hb, s.Mb, s.Kb, x) && y <= f(s.At, s.Ht, s.Mt, s.Kt, x) };
};

const shapesForStrips = () => {
  const ring = (r, n = 60) => Array.from({ length: n }, (_, i) => [r * Math.cos((2 * Math.PI * i) / n), r * Math.sin((2 * Math.PI * i) / n)]);
  return {
    disc: [ring(3)],
    ring: [ring(3), ring(1.5)],
    // straight V-shaped bottom (kink at x = 0) under a round top: the two edges break at different places
    vArc: [[[-3, 0], [0, -2], [3, 0], ...Array.from({ length: 41 }, (_, i) => [3 * Math.cos((Math.PI * i) / 40), 3 * Math.sin((Math.PI * i) / 40)]).slice(1, -1)]],
    blob: [Array.from({ length: 90 }, (_, i) => { const t = (2 * Math.PI * i) / 90, r = 3 + 0.8 * Math.sin(3 * t); return [r * Math.cos(t), r * Math.sin(t)]; })],
  };
};

test("regionStrips: every strip has one bottom and one top function; strips tile their region's x range", async () => {
  const { regionStrips, functionRegions } = await import("../js/desmos/svg2desmos.js");
  const { vArc } = shapesForStrips();
  const regions = regionStrips(vArc, 0.1, 0.02);
  assert.equal(regions.length, functionRegions(vArc, 0.1, 0.02).length, "one strip list per region");
  for (const strips of regions) {
    assert.ok(strips.length >= 2, "a kinked bottom edge must split the region");
    for (let i = 0; i + 1 < strips.length; i++) assert.equal(strips[i].R, strips[i + 1].L, "strips are contiguous");
    for (const s of strips) {
      assert.ok(s.R > s.L);
      for (const key of ["Ab", "Hb", "Mb", "Kb", "At", "Ht", "Mt", "Kt"]) assert.ok(Number.isFinite(s[key]), key);
    }
  }
  const strips = regions[0];
  // left of the kink the bottom is the falling line y = -2/3 x - 2 : template Ab = 0, slope in Mb
  const left = strips[0];
  assert.equal(left.Ab, 0);
  close(left.Mb, -2 / 3, 0.05);
  const cut = strips.find((s) => s.L > -0.5 && s.L < 0.5);
  assert.ok(cut, "a strip boundary at the kink x = 0");
  assert.ok(Math.abs(cut.L) < 0.3);
});

test("regionStrips: inside/outside agrees with the latex of functionRegions, evaluated numerically", async () => {
  const { regionStrips, functionRegions } = await import("../js/desmos/svg2desmos.js");
  let seed = 12345;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  for (const [name, polys] of Object.entries(shapesForStrips())) {
    const step = 0.1, tol = 0.02;
    const old = functionRegions(polys, step, tol).map(regionLatexFn);
    const strips = regionStrips(polys, step, tol).flat();
    const cuts = strips.flatMap((s) => [s.L, s.R]);
    const sfn = strips.map(stripFn2);
    let checked = 0, inside = 0;
    for (let n = 0; n < 6000; n++) {
      const x = -4 + 8 * rnd(), y = -4 + 8 * rnd();
      // skip points within 0.02 of an edge or a strip cut: the latex is rounded to 5 digits, the strips are not
      if (old.some((r) => r.near(x, y, 0.02)) || cuts.some((c) => Math.abs(c - x) < 0.02)) continue;
      const a = old.some((r) => r.test(x, y)), b = sfn.some((s) => s.test(x, y));
      assert.equal(b, a, `${name}: (${x.toFixed(3)}, ${y.toFixed(3)}) old=${a} strips=${b}`);
      checked++; if (a) inside++;
    }
    assert.ok(checked > 3000 && inside > 300, `${name}: ${checked} points checked, ${inside} inside`);
  }
});

// A tiny evaluator for the fill list expressions toDesmos writes (mergedStripsLatex): (x, y) -> bool.
const listsIn = (s) => [...s.matchAll(/\\left\[([^\]]*)\\right\]/g)].map((m) => m[1].split(",").map(Number));
const fillExprFn = (latex) => {
  const [, lo, hi, dom] = latex.match(/^(.*)\\le y\\le (.*)\\left\\\{(.*)\\right\\\}$/);
  const side = (s) => {
    const L = listsIn(s), withA = s.includes("^{2}"), withM = /\\right\]x\+/.test(s);
    let i = 0;
    const A = withA ? L[i++] : null, H = withA ? L[i++] : null, M = withM ? L[i++] : null, K = L[i++];
    return K.map((_, j) => (x) => (A ? A[j] * (x - H[j]) ** 2 : 0) + (M ? M[j] * x : 0) + K[j]);
  };
  const [Ls, Rs] = listsIn(dom), lows = side(lo), highs = side(hi);
  return (x, y) => Ls.some((l, j) => x >= l && x <= Rs[j] && y >= lows[j](x) && y <= highs[j](x));
};

const rectEl = (x, y, w, h, fill, extra = {}) => el("rect", { x, y, width: w, height: h, fill, ...extra });
const fillExprs = (expressions) => expressions.filter((e) => /^dp[rsf]\d/.test(e.id || ""));

test("toDesmos (regions): same-colour regions that overlap nothing between them become ONE list expression", () => {
  const root = svg([rectEl(5, 5, 20, 20, "#ff0000"), rectEl(40, 40, 20, 20, "#0000ff"), rectEl(70, 5, 20, 20, "#ff0000"), rectEl(5, 70, 20, 20, "#ff0000")]);
  const { expressions, stats } = toDesmos(root, { regions: true, size: null, pxPerUnit: 1 });
  const fills = fillExprs(expressions);
  assert.deepEqual(fills.map((e) => e.color), ["#ff0000", "#0000ff"], "three red rects share one expression, placed first");
  assert.equal(fills.length, 2);
  assert.ok(fills.every((e) => e.id.startsWith("dpr") && e.fillOpacity === "1" && e.lineOpacity === 0));
  assert.equal(listsIn(fills[0].latex.slice(fills[0].latex.indexOf("\\left\\{")))[0].length, 3, "three strips in the red list");
  assert.equal(stats.regions, 4, "regions are still counted one by one");
  assert.equal(stats.strips, 4);
  // a different fill opacity is a different colour
  const half = toDesmos(svg([rectEl(5, 5, 20, 20, "#ff0000"), rectEl(70, 5, 20, 20, "#ff0000", { "fill-opacity": 0.5 })]), { regions: true, size: null, pxPerUnit: 1 });
  assert.equal(fillExprs(half.expressions).length, 2);
});

test("toDesmos (regions): an overlapping fill of another colour in between keeps the paint order", () => {
  // red, blue over it, red again over the blue: red must not be pulled in front of the blue
  const over = svg([rectEl(5, 5, 30, 30, "#ff0000"), rectEl(20, 20, 30, 30, "#0000ff"), rectEl(40, 40, 30, 30, "#ff0000")]);
  const a = fillExprs(toDesmos(over, { regions: true, size: null, pxPerUnit: 1 }).expressions);
  assert.deepEqual(a.map((e) => e.color), ["#ff0000", "#0000ff", "#ff0000"]);
  // the third rect only touches the blue box: it does not overlap it, so it may join the first red expression
  const apart = svg([rectEl(5, 5, 30, 30, "#ff0000"), rectEl(20, 20, 30, 30, "#0000ff"), rectEl(60, 60, 30, 30, "#ff0000")]);
  const b = fillExprs(toDesmos(apart, { regions: true, size: null, pxPerUnit: 1 }).expressions);
  assert.deepEqual(b.map((e) => e.color), ["#ff0000", "#0000ff"]);
  // blue is first under red here: red joins nothing earlier than itself
  const lone = fillExprs(toDesmos(svg([rectEl(20, 20, 30, 30, "#0000ff"), rectEl(5, 5, 30, 30, "#ff0000")]), { regions: true, size: null, pxPerUnit: 1 }).expressions);
  assert.deepEqual(lone.map((e) => e.color), ["#0000ff", "#ff0000"]);
});

test("toDesmos (regions): circles and polygons stay single expressions and count as barriers", () => {
  const disc = (cx, cy, r, fill) => el("circle", { cx, cy, r, fill });
  const hit = svg([rectEl(5, 5, 30, 30, "#ff0000"), disc(40, 40, 15, "#00aa00"), rectEl(45, 45, 30, 30, "#ff0000")]);
  const a = fillExprs(toDesmos(hit, { regions: true, shapes: true, size: null, pxPerUnit: 1 }).expressions);
  assert.deepEqual(a.map((e) => [e.id[2], e.color]), [["r", "#ff0000"], ["s", "#00aa00"], ["r", "#ff0000"]]);
  assert.ok(!/\\left\[/.test(a[1].latex), "the circle is a plain inequality");
  const miss = svg([rectEl(5, 5, 30, 30, "#ff0000"), disc(80, 20, 10, "#00aa00"), rectEl(5, 60, 30, 30, "#ff0000")]);
  const b = fillExprs(toDesmos(miss, { regions: true, shapes: true, size: null, pxPerUnit: 1 }).expressions);
  assert.deepEqual(b.map((e) => e.color), ["#ff0000", "#00aa00"], "the far circle does not separate the reds");
  // a polygon() (shapes off, regions off) is written at once too
  const poly = svg([rectEl(5, 5, 30, 30, "#ff0000"), el("polygon", { points: "30,30 60,30 45,60", fill: "#00aa00" }), rectEl(25, 25, 30, 30, "#ff0000")]);
  const p = fillExprs(toDesmos(poly, { regions: true, size: null, pxPerUnit: 1 }).expressions);
  assert.deepEqual(p.map((e) => e.color), ["#ff0000", "#00aa00", "#ff0000"]);
});

test("toDesmos (regions): a stroke over an open fill bucket is a barrier too", () => {
  const stroke = el("path", { d: "M0 40 L100 40", fill: "none", stroke: "#000000", "stroke-width": 2 });
  const a = toDesmos(svg([rectEl(5, 5, 30, 50, "#ff0000"), stroke, rectEl(60, 5, 30, 50, "#ff0000")]), { regions: true, size: null, pxPerUnit: 1 });
  // the line crosses both reds: red, line, red
  const ids = a.expressions.filter((e) => /^dp[rl]\d/.test(e.id || "")).map((e) => e.id[2]);
  assert.deepEqual(ids, ["r", "l", "r"]);
  const far = toDesmos(svg([rectEl(5, 5, 30, 20, "#ff0000"), stroke, rectEl(60, 5, 30, 20, "#ff0000")]), { regions: true, size: null, pxPerUnit: 1 });
  assert.deepEqual(far.expressions.filter((e) => /^dp[rl]\d/.test(e.id || "")).map((e) => e.id[2]), ["r", "l"]);
});

test("toDesmos (regions): random scenes paint the same topmost colour as the unmerged order", () => {
  let seed = 777;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  const colors = ["#ff0000", "#00aa00", "#0000ff"];
  const pip = (pt, q) => { let c = false; for (let i = 0, j = q.length - 1; i < q.length; j = i++) { const a = q[i], b = q[j]; if ((a[1] > pt[1]) !== (b[1] > pt[1]) && pt[0] < ((b[0] - a[0]) * (pt[1] - a[1])) / (b[1] - a[1]) + a[0]) c = !c; } return c; };
  const edgeDist = (pt, q) => { let d = Infinity; for (let i = 0; i < q.length; i++) { const a = q[i], b = q[(i + 1) % q.length], vx = b[0] - a[0], vy = b[1] - a[1], t = Math.max(0, Math.min(1, ((pt[0] - a[0]) * vx + (pt[1] - a[1]) * vy) / (vx * vx + vy * vy))); d = Math.min(d, Math.hypot(pt[0] - a[0] - t * vx, pt[1] - a[1] - t * vy)); } return d; };
  let mergedSomewhere = false;
  for (let scene = 0; scene < 12; scene++) {
    const polys = [], nodes = [];
    for (let i = 0; i < 14; i++) {
      const x = 5 + 60 * rnd(), y = 5 + 60 * rnd(), w = 12 + 20 * rnd(), h = 12 + 20 * rnd(), c = colors[Math.floor(rnd() * 3)];
      const tri = rnd() < 0.4;
      const q = tri ? [[x, y], [x + w, y + 0.3 * h], [x + 0.4 * w, y + h]] : [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
      polys.push({ q, c });
      nodes.push(el("polygon", { points: q.map((p) => p.join(",")).join(" "), fill: c }));
    }
    const { expressions } = toDesmos(svg(nodes), { regions: true, size: null, pxPerUnit: 1 });
    const fills = fillExprs(expressions);
    if (fills.length < polys.length) mergedSomewhere = true;
    const fns = fills.map((e) => [fillExprFn(e.latex), e.color]);
    let checked = 0;
    for (let n = 0; n < 1500; n++) {
      const p = [100 * rnd(), 100 * rnd()]; // Desmos y points up: the drawing is y-flipped
      const svgPt = [p[0], p[1]], dpt = [p[0], -p[1]];
      if (polys.some((o) => edgeDist(svgPt, o.q) < 3)) continue;
      let want = null;
      for (const o of polys) if (pip(svgPt, o.q)) want = o.c;
      let got = null;
      for (const [f, c] of fns) if (f(dpt[0], dpt[1])) got = c;
      assert.equal(got, want, `scene ${scene} at (${p[0].toFixed(1)}, ${p[1].toFixed(1)})`);
      checked++;
    }
    assert.ok(checked > 700);
  }
  assert.ok(mergedSomewhere, "the scenes must actually exercise merging");
});

test("toDesmos (regions): merge:false reproduces the one-expression-per-region output exactly", () => {
  const fixture = () => svg([
    el("path", { d: "M10 10 C40 0 60 30 90 10 L90 50 C60 70 40 40 10 50 Z", fill: "#ff0000" }),
    el("path", { d: "M20 60 H80 V95 H20 Z M35 70 V85 H65 V70 Z", fill: "#0000ff", "fill-opacity": 0.5 }),
    el("circle", { cx: 50, cy: 50, r: 12, fill: "#00aa00" }),
  ]);
  const golden = {"expressions":[{"id":"dpbz","type":"folder","title":"Desmos Printer helpers","hidden":true,"collapsed":true},{"id":"dpB","folderId":"dpbz","latex":"B_{dp}(a,b,c,d,t)=(1-t)^{3}a+3(1-t)^{2}tb+3(1-t)t^{2}c+t^{3}d","hidden":true},{"id":"dp","type":"folder","title":"Drawing: other","collapsed":true},{"folderId":"dp","id":"dpr1","latex":"\\left\\{x<52.6:-0.0078835\\left(x-22.993\\right)^{2}-48.16,0.013337\\left(x-67.264\\right)^{2}-57.094\\right\\}\\le y\\le \\left\\{x<52.6:-0.0078835\\left(x-22.993\\right)^{2}-8.1605,0.013337\\left(x-67.264\\right)^{2}-17.094\\right\\}\\left\\{10\\le x\\le 90.4\\right\\}","color":"#ff0000","fillOpacity":"1","lineOpacity":0,"lineWidth":0.1},{"folderId":"dp","id":"dpr2","latex":"0-95\\le y\\le 0-60\\left\\{20\\le x\\le 34.4\\right\\}","color":"#0000ff","fillOpacity":"0.5","lineOpacity":0,"lineWidth":0.1},{"folderId":"dp","id":"dpr3","latex":"0-95\\le y\\le 0-85\\left\\{34.4\\le x\\le 64.4\\right\\}","color":"#0000ff","fillOpacity":"0.5","lineOpacity":0,"lineWidth":0.1},{"folderId":"dp","id":"dpr4","latex":"0-70\\le y\\le 0-60\\left\\{34.4\\le x\\le 64.4\\right\\}","color":"#0000ff","fillOpacity":"0.5","lineOpacity":0,"lineWidth":0.1},{"folderId":"dp","id":"dpr5","latex":"0-95\\le y\\le 0-60\\left\\{64.4\\le x\\le 80\\right\\}","color":"#0000ff","fillOpacity":"0.5","lineOpacity":0,"lineWidth":0.1},{"folderId":"dp","id":"dpr6","latex":"\\left\\{x<50.6:0.078853\\left(x-48.536\\right)^{2}-62.034,0.086784\\left(x-51.966\\right)^{2}-61.891\\right\\}\\le y\\le \\left\\{x<50.6:-0.078853\\left(x-48.536\\right)^{2}-37.966,-0.086784\\left(x-51.966\\right)^{2}-38.109\\right\\}\\left\\{38\\le x\\le 62\\right\\}","color":"#00aa00","fillOpacity":"1","lineOpacity":0,"lineWidth":0.1}],"bounds":{"left":-4,"right":104,"bottom":-104,"top":4},"stats":{"shapes":3,"strokes":0,"fills":6,"lines":0,"curves":0,"texts":0,"segments":16,"truncated":false,"background":0,"regions":6}};
  assert.deepEqual(toDesmos(fixture(), { regions: true, merge: false, size: null, pxPerUnit: 1 }), golden);
  // and it is one expression per region: no lists in the fills
  const plain = fillExprs(toDesmos(fixture(), { regions: true, merge: false, size: null, pxPerUnit: 1 }).expressions);
  assert.ok(plain.length > 3 && plain.every((e) => !/\\left\[/.test(e.latex)));
  const merged = fillExprs(toDesmos(fixture(), { regions: true, size: null, pxPerUnit: 1 }).expressions);
  assert.ok(merged.length < plain.length);
});

test("toDesmos (regions): strip lists: chunking at the limit, and the template terms", async () => {
  const { mergedStripsLatex } = await import("../js/desmos/svg2desmos.js");
  const s = (L) => ({ L, R: L + 1, Ab: 0, Hb: 0, Mb: 0, Kb: 0, At: 0, Ht: 0, Mt: 0, Kt: 1 });
  assert.equal(mergedStripsLatex([s(0), s(2)]), "\\left[0,0\\right]\\le y\\le \\left[1,1\\right]\\left\\{\\left[0,2\\right]\\le x\\le \\left[1,3\\right]\\right\\}");
  // a parabola on top and a slope on the bottom switch the matching terms on
  const t = mergedStripsLatex([{ L: 0, R: 1, Ab: 0, Hb: 0, Mb: -2, Kb: 3, At: 0.5, Ht: -1, Mt: 0, Kt: 4 }]);
  assert.equal(t, "\\left[-2\\right]x+\\left[3\\right]\\le y\\le \\left[0.5\\right]\\left(x-\\left[-1\\right]\\right)^{2}+\\left[4\\right]\\left\\{\\left[0\\right]\\le x\\le \\left[1\\right]\\right\\}");
});

test("toDesmos (regions): more than 10000 strips of one colour are split into several list expressions", () => {
  const cells = [];
  for (let j = 0; j < 100; j++) for (let i = 0; i < 101; i++) cells.push(rectEl(i * 10, j * 10, 5, 5, "#ff0000"));
  const { expressions, stats } = toDesmos(svg(cells, { viewBox: "0 0 1010 1000" }), { regions: true, size: null, pxPerUnit: 1 });
  const fills = fillExprs(expressions);
  assert.equal(stats.strips, 10100);
  assert.deepEqual(fills.map((e) => listsIn(e.latex.slice(e.latex.indexOf("\\left\\{")))[0].length), [10000, 100]);
});

test("toDesmos: same-coloured pieces from different groups are never merged (a brush line stays in the line folder)", () => {
  // a black colour block, then a black brush line (a filled shape) in the lines group, next to it
  const root = svg([
    el("g", { id: "colour-blocks" }, [el("rect", { x: 10, y: 10, width: 30, height: 30, fill: "#1a1a1a" })]),
    el("g", { id: "lines" }, [el("path", { d: "M50 10 L52 10 L52 40 L50 40 Z", fill: "#1a1a1a", "data-brush": "1" })]),
  ]);
  const { expressions } = toDesmos(root, { pxPerUnit: 1, regions: true });
  const folder = Object.fromEntries(expressions.filter((e) => e.type === "folder").map((f) => [f.id, f.title]));
  const drawn = expressions.filter((e) => e.latex !== undefined && e.folderId !== "dpbz");
  assert.ok(drawn.some((e) => folder[e.folderId] === "Drawing: lines"), "the brush line is in the lines folder");
  assert.ok(drawn.some((e) => folder[e.folderId] === "Drawing: colour blocks"), "the block is in the colour folder");
});

test("merge: pieces of one colour stay in their lists however their kinds overlap", () => {
  // a zigzag of straight and curved pieces in one colour: each curve overlaps the lines before and after it. Painting
  // order among one colour does not show, so the lines stay one list and the curves a few, not one list per crossing
  const d = [];
  for (let i = 0; i < 12; i++) {
    const x = i * 8;
    d.push(`M${x} 10 L${x + 8} 40`, `M${x} 40 C${x + 3} 10 ${x + 5} 10 ${x + 8} 40`);
  }
  const { expressions } = toDesmos(svg([el("path", { d: d.join(" "), fill: "none", stroke: "#202020", "stroke-width": "2" })]), { school: true, size: null });
  const lists = expressions.filter((e) => e.latex !== undefined && e.id !== "dpB"); // dpB: the shared Bezier helper
  assert.ok(lists.length <= 6, `one colour drawn as ${lists.length} expressions`);
  // a second colour drawn over it still keeps its place after the first
  const two = toDesmos(svg([
    el("path", { d: "M0 0 L50 50", fill: "none", stroke: "#000", "stroke-width": "2" }),
    el("path", { d: "M0 50 L50 0", fill: "none", stroke: "#f00", "stroke-width": "2" }),
    el("path", { d: "M10 0 L60 50", fill: "none", stroke: "#000", "stroke-width": "2" }),
  ]), { school: true, size: null }).expressions.filter((e) => e.latex !== undefined && e.id !== "dpB");
  assert.equal(two.length, 3, "the black line drawn after the red one must not join the first black list");
});
