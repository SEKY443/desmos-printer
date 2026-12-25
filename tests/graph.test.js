import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { tokenize, parse, evaluate, compile } from "../js/page/graph.js";
import { desmosState, stateText } from "../js/desmos/desmos-state.js";

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test("tokenize reads Desmos LaTeX: \\left/\\right pairs, \\le, subscript names", () => {
  const t = tokenize("y=0.5x\\left\\{1\\le x\\le B_{dp}\\left(2\\right)\\right\\}").map((k) => k.t + (k.v !== undefined ? ":" + k.v : ""));
  assert.deepEqual(t, ["id:y", "=", "num:0.5", "id:x", "{{", "num:1", "<=", "id:x", "<=", "id:B_dp", "(", "num:2", ")", "}}"]);
});

test("evaluate: implicit multiplication, powers, lists broadcast, restrictions undefined outside", () => {
  const f = parse("0.5\\left(x-1\\right)^{2}+2\\left\\{0\\le x\\le 4\\right\\}");
  close(evaluate(f, { x: 3 }), 4);
  assert.ok(Number.isNaN(evaluate(f, { x: 5 })));
  const g = parse("\\left[1,2\\right]x+\\left[0,10\\right]");
  assert.deepEqual(evaluate(g, { x: 3 }), [3, 16]);
  assert.deepEqual(evaluate(g, { x: [1, 2] }), [1, 14]); // element by element, as in Desmos
});

test("evaluate: piecewise takes the first true case, else the default", () => {
  const p = parse("\\left\\{x<1:10,x<2:20,30\\right\\}");
  assert.equal(evaluate(p, { x: 0.5 }), 10);
  assert.equal(evaluate(p, { x: 1.5 }), 20);
  assert.equal(evaluate(p, { x: 9 }), 30);
});

test("compile: a line, a list of parabolas, a strip, an ellipse, a polygon, a Bezier and a label", () => {
  const { items, unsupported } = compile([
    { id: "dpB", latex: "B_{dp}(a,b,c,d,t)=(1-t)^{3}a+3(1-t)^{2}tb+3(1-t)t^{2}c+t^{3}d", hidden: true },
    { id: "l", latex: "y=2x+1\\left\\{0\\le x\\le 1\\right\\}", color: "#000000", lineWidth: "3" },
    { id: "p", latex: "x=\\left[1,2\\right]\\left(y-\\left[0,0\\right]\\right)^{2}+\\left[0,5\\right]\\left\\{\\left[0,1\\right]\\le y\\le \\left[1,2\\right]\\right\\}", lineWidth: "\\left[1,4\\right]" },
    { id: "r", latex: "0\\le y\\le x\\left\\{0\\le x\\le 2\\right\\}", fillOpacity: "1" },
    { id: "e", latex: "\\frac{\\left(x-1\\right)^{2}}{4}+\\frac{\\left(y+2\\right)^{2}}{1}\\le 1" },
    { id: "g", latex: "\\operatorname{polygon}\\left(\\left(0,0\\right),\\left(1,0\\right),\\left(0,1\\right)\\right)" },
    { id: "c", latex: "\\left(B_{dp}\\left(0,1,2,3,t\\right),B_{dp}\\left(0,2,2,0,t\\right)\\right)", parametricDomain: { min: "0", max: "1" } },
    { id: "t", latex: "\\left(1,2\\right)", label: "Hi", showLabel: true, labelOrientationKey: "LEFT" },
  ]);
  assert.deepEqual(unsupported, []);
  const strokes = items.filter((i) => i.kind === "stroke"), fills = items.filter((i) => i.kind === "fill");
  const line = strokes[0];
  assert.deepEqual(line.pts[0], [0, 1]); close(line.pts.at(-1)[1], 3);
  assert.equal(line.lineWidth, 3);
  const [p1, p2] = strokes.slice(1, 3); // the list of two parabolas, each with its own width
  assert.equal(p1.lineWidth, 1); assert.equal(p2.lineWidth, 4);
  close(p2.pts[0][0], 2 * 1 + 5); close(p2.pts[0][1], 1);
  const bez = strokes[3]; close(bez.pts[0][0], 0); close(bez.pts.at(-1)[0], 3); close(bez.pts.at(-1)[1], 0);
  assert.equal(fills.length, 3);
  const ell = fills[1].pts, xs = ell.map((p) => p[0]), ys = ell.map((p) => p[1]);
  close(Math.max(...xs), 3, 1e-3); close(Math.min(...xs), -1, 1e-3); close(Math.max(...ys), -1, 1e-3);
  const label = items.find((i) => i.kind === "text");
  assert.equal(label.text, "Hi"); assert.equal(label.side, "left");
});

test("compile: an unknown form is reported, not drawn", () => {
  const { items, unsupported } = compile([{ id: "q", latex: "\\sin\\left(x\\right)=y^{3}" }]);
  assert.equal(items.length, 0);
  assert.equal(unsupported.length, 1);
});

test("desmosState matches what the real Desmos keeps for our expressions (recorded fixture)", () => {
  const fx = JSON.parse(fs.readFileSync(new URL("./fixtures/desmos-state.json", import.meta.url)));
  const st = desmosState(fx.items.map((i) => i.sent), { xmin: -10, xmax: 10, ymin: -8, ymax: 8 });
  assert.equal(st.version, fx.version);
  st.expressions.list.forEach((e, k) => assert.deepEqual(e, fx.items[k].desmos));
  assert.deepEqual(st.graph.viewport, { xmin: -10, ymin: -8, xmax: 10, ymax: 8 });
});

test("stateText is the plain state JSON (what Desmos loads when it is pasted into the equation list)", () => {
  const st = desmosState([{ id: "dpx", latex: "y=x" }], { xmin: 0, xmax: 1, ymin: 0, ymax: 1 });
  const text = stateText(st);
  assert.ok(text.startsWith('{"version":11,'));
  assert.deepEqual(JSON.parse(text), st);
});

import { objectParts, removeParts, splitParts, updateExpressions, freshId } from "../js/page/edit-equations.js";

// dpL1: three line pieces; pieces 0 and 2 come from source shape 7, piece 1 from shape 8. dpr2: one strip of shape 7.
const LIST = [
  { id: "dpB", latex: "B_{dp}(a,b,c,d,t)=(1-t)^{3}a+3(1-t)^{2}tb+3(1-t)t^{2}c+t^{3}d", hidden: true },
  { id: "dpL1", latex: "y=\\left[1,2,3\\right]x+\\left[0,10,20\\right]\\left\\{\\left[0,1,2\\right]\\le x\\le \\left[1,2,3\\right]\\right\\}", color: "#111111", lineWidth: "\\left[1,2,3\\right]", dpSrc: [7, 8, 7] },
  { id: "dpr2", latex: "0\\le y\\le 1\\left\\{0\\le x\\le 1\\right\\}", color: "#222222", fillOpacity: "1", dpSrc: 7 },
];

test("objectParts finds every piece of a source shape, across expressions", () => {
  assert.deepEqual(objectParts(LIST, { src: 7 }), [{ id: "dpL1", idx: [0, 2], n: 3, whole: false }, { id: "dpr2", idx: [], n: 1, whole: true }]);
  assert.deepEqual(objectParts(LIST, { id: "dpL1", elem: 1, n: 3 }), [{ id: "dpL1", idx: [1], n: 3, whole: false }]);
});

test("removeParts: a shape's list elements go everywhere, its plain expressions go", () => {
  const out = removeParts(LIST, objectParts(LIST, { src: 7 }));
  assert.deepEqual(out.map((e) => e.id), ["dpB", "dpL1"]);
  const l = out[1];
  assert.equal(l.latex, "y=\\left[2\\right]x+\\left[10\\right]\\left\\{\\left[1\\right]\\le x\\le \\left[2\\right]\\right\\}");
  assert.equal(l.lineWidth, "\\left[2\\right]");
  assert.equal(l.dpSrc, 8);
  assert.equal(compile(out).items.filter((i) => i.id === "dpL1").length, 1);
});

test("splitParts + updateExpressions: the shape gets its own colour, the rest keep theirs", () => {
  const used = new Set(LIST.map((e) => e.id));
  const newId = (id) => { const n = freshId([...used].map((x) => ({ id: x })), id); used.add(n); return n; };
  const { exprs, ids } = splitParts(LIST, objectParts(LIST, { src: 7 }), newId);
  assert.deepEqual(ids, ["dpL1s1", "dpr2"]);
  const mine = exprs.find((e) => e.id === "dpL1s1");
  assert.equal(mine.latex, "y=\\left[1,3\\right]x+\\left[0,20\\right]\\left\\{\\left[0,2\\right]\\le x\\le \\left[1,3\\right]\\right\\}");
  assert.deepEqual(mine.dpSrc, [7, 7]);
  const { items, unsupported } = compile(updateExpressions(exprs, ids, { color: "#ff0000" }));
  assert.deepEqual(unsupported, []);
  assert.equal(items.filter((i) => i.color === "#ff0000").length, 3); // two line pieces + the strip
  assert.equal(items.filter((i) => i.color === "#111111").length, 1);
  assert.ok(ids.every((id) => /^dp[A-Za-z0-9]{0,24}$/.test(id))); // inject.js accepts them
});

test("compile marks every piece with its object (id, element, count, source shape)", () => {
  const { items } = compile(LIST);
  const pieces = items.filter((i) => i.id === "dpL1");
  assert.deepEqual(pieces.map((p) => [p.elem, p.n, p.src]), [[0, 3, 7], [1, 3, 8], [2, 3, 7]]);
});

test("desmosState leaves out the page-only dpSrc", () => {
  const st = desmosState(LIST, { xmin: 0, xmax: 1, ymin: 0, ymax: 1 });
  assert.ok(st.expressions.list.every((e) => !("dpSrc" in e)));
});

test("objectsParts merges several objects into one part per expression", async () => {
  const { objectsParts } = await import("../js/page/edit-equations.js");
  assert.deepEqual(objectsParts(LIST, [{ src: 7 }, { src: 8 }]), [{ id: "dpL1", n: 3, idx: [], whole: true }, { id: "dpr2", n: 1, idx: [], whole: true }]);
  const out = removeParts(LIST, objectsParts(LIST, [{ src: 8 }, { id: "dpr2", elem: 0, n: 1 }]));
  assert.deepEqual(out.map((e) => e.id), ["dpB", "dpL1"]);
  assert.deepEqual(out[1].dpSrc, [7, 7]);
});
