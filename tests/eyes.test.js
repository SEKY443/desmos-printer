import test from "node:test";
import assert from "node:assert/strict";
import { decodeEyes } from "../js/lines/eyes.js";

test("decodeEyes: peaks become boxes in picture px, one per eye", () => {
  const W = 40, H = 30, o = new Float32Array(3 * W * H); o.fill(-6, 0, W * H);
  for (const [x, y] of [[10, 12], [28, 12]]) { o[y * W + x] = 3; o[y * W + x + 1] = 2; }
  const b = decodeEyes(o, W, H, 0.5);
  assert.equal(b.length, 2);
  assert.ok(b.every((q) => Math.abs(q[2] - q[0] - 64) < 0.01));
  assert.ok(b.some((q) => Math.abs((q[0] + q[2]) / 2 - 84) < 0.01 && Math.abs((q[1] + q[3]) / 2 - 100) < 0.01));
});
