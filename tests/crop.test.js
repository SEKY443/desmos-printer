import { test } from "node:test";
import assert from "node:assert/strict";
import { clampRect, dragRect, pixelRect, isFull, FULL } from "../js/page/crop.js";

const near = (a, b) => Object.keys(b).forEach((k) => assert.ok(Math.abs(a[k] - b[k]) < 1e-9, `${k}: ${a[k]} != ${b[k]}`));

test("clampRect keeps the rect inside and above the minimum size", () => {
  near(clampRect({ x: 0.9, y: -0.2, w: 0.3, h: 0.01 }), { x: 0.7, y: 0, w: 0.3, h: 0.05 });
  near(clampRect({ x: 0, y: 0, w: 2, h: 2 }), FULL);
});

test("move keeps the size and stops at the edges", () => {
  near(dragRect({ x: 0.2, y: 0.2, w: 0.5, h: 0.5 }, "move", 0.1, -0.1), { x: 0.3, y: 0.1, w: 0.5, h: 0.5 });
  near(dragRect({ x: 0.2, y: 0.2, w: 0.5, h: 0.5 }, "move", 0.9, 0.9), { x: 0.5, y: 0.5, w: 0.5, h: 0.5 });
});

test("handles move only their own edges and respect the minimum", () => {
  const r = { x: 0.2, y: 0.2, w: 0.5, h: 0.5 };
  near(dragRect(r, "se", 0.1, 0.1), { x: 0.2, y: 0.2, w: 0.6, h: 0.6 });
  near(dragRect(r, "nw", 0.1, 0.1), { x: 0.3, y: 0.3, w: 0.4, h: 0.4 });
  near(dragRect(r, "e", -0.6, 0), { x: 0.2, y: 0.2, w: 0.05, h: 0.5 }); // can't cross the left edge
  near(dragRect(r, "n", 0, -0.5), { x: 0.2, y: 0, w: 0.5, h: 0.7 }); // stops at the top
});

test("new draws from the pointer-down point in any direction", () => {
  near(dragRect(FULL, "new", -0.3, -0.2, { from: [0.6, 0.5] }), { x: 0.3, y: 0.3, w: 0.3, h: 0.2 });
});

test("pixelRect and isFull", () => {
  assert.deepEqual(pixelRect({ x: 0.25, y: 0.5, w: 0.5, h: 0.5 }, 800, 600), { x: 200, y: 300, w: 400, h: 300 });
  assert.deepEqual(pixelRect({ x: 0.999, y: 0, w: 0.05, h: 1 }, 100, 100), { x: 99, y: 0, w: 1, h: 100 }); // stays inside
  assert.equal(isFull(FULL), true);
  assert.equal(isFull(null), true);
  assert.equal(isFull({ x: 0.1, y: 0, w: 0.9, h: 1 }), false);
});
