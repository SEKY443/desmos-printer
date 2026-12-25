import test from "node:test";
import assert from "node:assert/strict";
import { wipe, leaveOut, erasedAt } from "../js/shared/erase.js";

const w = 60, h = 40, field = (f) => Int32Array.from({ length: w * h }, (_, i) => f(i % w, Math.floor(i / w)));

test("wipe: a deleted patch goes whole, also where its edge now lies a few px further; its neighbour keeps its rim", () => {
  const labels = field((x) => (x < 30 ? 1 : 2)), mask = Uint8Array.from(field((x) => (x < 27 ? 1 : 0)));
  const over = Uint8Array.from(field((x) => (x < 32 ? 1 : 0)));
  assert.deepEqual([...new Set(wipe(labels.slice(), mask, w, h))].sort(), [-1, 2], "nothing of patch 1 is left");
  const kept = wipe(labels.slice(), over, w, h);
  assert.equal(kept[10 * w + 30], 2, "a mask that only grazes patch 2 does not eat into it");
});

test("wipe: a hole deleted out of a big patch of the same label is cut out", () => {
  const out = wipe(field(() => 1), Uint8Array.from(field((x, y) => (Math.hypot(x - 30, y - 20) < 9 ? 1 : 0))), w, h, { none: 0 });
  assert.equal(out[20 * w + 30], 0); assert.equal(out[20 * w + 45], 1);
});

test("leaveOut: paths in the mask go, others and those only partly in it stay", () => {
  const mask = Uint8Array.from(field((x) => (x < 20 ? 1 : 0)));
  const svg = '<g id="lines"><path d="M10 10L30 60" fill="none"/><path d="M20 20L110 70" fill="none"/><path d="M2 2C4 4 6 6 8 8" transform="translate(80,0)" fill="none"/></g>';
  const r = leaveOut(svg, mask, w, h, 2 * w, 2 * h);
  assert.equal(r.gone, 1); assert.ok(!r.svg.includes("M10 10") && r.svg.includes("M20 20") && r.svg.includes("M2 2"));
});

test("erasedAt: the mask at another size", () => {
  const m = erasedAt(Uint8Array.from([1, 0, 0, 0]), 2, 2, 4, 4);
  assert.deepEqual([...m], [1, 1, 0, 0, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
});
