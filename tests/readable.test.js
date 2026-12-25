import { test } from "node:test";
import assert from "node:assert/strict";
import { toReadable, fromReadable } from "../js/page/readable.js";
import { compile } from "../js/page/graph.js";

const B = { id: "dpB", latex: "B_{dp}(a,b,c,d,t)=(1-t)^{3}a+3(1-t)^{2}tb+3(1-t)t^{2}c+t^{3}d", hidden: true };
const draws = (latex) => compile([B, { id: "a", latex, parametricDomain: { min: "0", max: "1" } }]).unsupported.filter((u) => u.id === "a").length === 0;

// one piece of each form svg2desmos writes (lists of one element, as a picked piece has)
const FORMS = [
  "\\left[44.807\\right]\\left(x-\\left[3.499\\right]\\right)^{2}+\\left[2.3282\\right]\\le y\\le \\left[-29.289\\right]\\left(x-\\left[3.4952\\right]\\right)^{2}+\\left[2.622\\right]\\left\\{\\left[3.4426\\right]\\le x\\le \\left[3.5476\\right]\\right\\}",
  "x=0.65385y+2.6936\\left\\{3.1412\\le y\\le 3.5313\\right\\}",
  "y=-0.13739\\left(x-1.2099\\right)^{2}+10.021\\left\\{3.3063\\le x\\le 4.1563\\right\\}",
  "\\left(B_{dp}\\left(1.5,2,-3,4,t\\right),B_{dp}\\left(0,1,2,3,t\\right)\\right)",
  "\\left(1+\\left(3-1\\right)t,2+\\left(-4-2\\right)t\\right)",
  "\\frac{\\left(x-1\\right)^{2}}{4.5}+\\frac{\\left(y+2\\right)^{2}}{9}\\le 1",
  "\\operatorname{polygon}\\left(\\left(1,2\\right),\\left(3,4\\right),\\left(5,-6\\right)\\right)",
];

test("toReadable writes plain maths: no LaTeX commands, powers as ², relations as ≤", () => {
  assert.equal(toReadable(FORMS[0]), "44.807(x - 3.499)² + 2.3282 ≤ y ≤ -29.289(x - 3.4952)² + 2.622 {3.4426 ≤ x ≤ 3.5476}");
  assert.equal(toReadable("\\left(x-\\left[-0.5\\right]\\right)^{2}"), "(x + 0.5)²", "minus a negative number reads as plus");
  for (const f of FORMS) assert.ok(!/\\/.test(toReadable(f)), toReadable(f));
});

test("fromReadable(toReadable(x)) draws the same for every form", () => {
  for (const f of FORMS) {
    const back = fromReadable(toReadable(f));
    assert.ok(draws(back), back);
    // same numbers in the same order (the picked lists' brackets and x - -a vs x + a aside)
    const nums = (s) => (s.replace(/--/g, "+").replace(/-\\left\[-/g, "+").match(/\d+\.?\d*/g) || []).join(" ");
    assert.equal(nums(back), nums(f.replace(/\\left\[|\\right\]/g, "")), f);
  }
});

test("fromReadable reads what a person types", () => {
  assert.equal(fromReadable("y = x^2 + 3x - 1 {0 <= x <= 2}"), "y=x^{2}+3x-1\\left\\{0\\le x\\le 2\\right\\}");
  assert.equal(fromReadable("y = 2 * x − 1"), "y=2\\cdot x-1");
  assert.equal(fromReadable("(x)/(2) + (y²)/(3) ≤ 1"), "\\frac{x}{2}+\\frac{y^{2}}{3}\\le 1");
  assert.throws(() => fromReadable("y = x/2"), /\(top\)\/\(bottom\)/);
  assert.throws(() => fromReadable("y = (x + 1"), /brackets/);
  assert.throws(() => fromReadable("   "), /empty/);
});

