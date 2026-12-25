import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeShare, decodeShare } from "../js/page/share-link.js";

test("share link round trip, rejects junk and oversize", async () => {
  const svg = '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>'.repeat(50);
  const token = await encodeShare(svg);
  assert.match(token, /^[A-Za-z0-9_-]+$/);
  assert.equal(await decodeShare(token), svg);
  await assert.rejects(decodeShare("abc$"), /Bad share link/);
  await assert.rejects(decodeShare(await encodeShare("x".repeat(5000)), 1000), /too large/);
});
