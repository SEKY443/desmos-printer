import test from "node:test";
import assert from "node:assert/strict";
import { eyeColours, eyeWindow } from "../js/colour/eye-colours.js";

test("eyeColours: the blocks inside an eye, moved to its place; not what runs out of it, nor scraps in its corners", () => {
  const p = (d, c) => `<path d="${d}" fill="${c}"/>`;
  const svg = `<g>${p("M0 0L100 0L100 80L0 80Z", "#fad6be")}${p("M42 32C46 30 54 30 58 32L50 50Z", "#3c6eb4")}${p("M48 0L52 0L52 40L48 40Z", "#402010")}${p("M26 21L30 21L30 24Z", "#e0a080")}</g>`;
  assert.equal(eyeColours(svg, [225, 120, 275, 160], 200, 100), '<path d="M242 132C246 130 254 130 258 132L250 150Z" fill="#3c6eb4" data-ink="1"/>');
});

test("eyeWindow: half an eye more on every side, inside the picture", () => {
  assert.deepEqual(eyeWindow([10, 40, 50, 60], 300, 200), [0, 30, 70, 70]);
});
