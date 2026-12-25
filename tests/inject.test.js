import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

// inject.js is a classic browser script; run it in a sandbox without `document` so it only defines its API.
const ctx = vm.createContext({ console });
vm.runInContext(readFileSync(new URL("../inject.js", import.meta.url), "utf8"), ctx);
const { sanitizeDraw } = ctx.DesmosPrinterInject;
const ok = (exprs, extra = {}) => ({ type: "desmos-printer:draw", expressions: exprs, bounds: { left: -1, right: 1, bottom: -1, top: 1 }, fit: true, ...extra });

test("sanitizeDraw keeps a normal drawing and drops unknown fields", () => {
  const m = sanitizeDraw(ok([
    { id: "dpbz", type: "folder", title: "x", collapsed: true },
    { id: "dpl1", folderId: "dp", latex: "(t,t)", color: "#000000", lineWidth: "2", parametricDomain: { min: "0", max: "1" }, evil: "x" },
  ]));
  assert.equal(m.expressions.length, 2);
  assert.equal(m.expressions[1].evil, undefined);
  assert.equal(m.fit, true);
});

test("sanitizeDraw rejects foreign ids, images, non-dp folders, objects in fields and bad domains", () => {
  assert.equal(sanitizeDraw(ok([{ id: "1", latex: "y=x" }])), null); // would overwrite the user's expression
  assert.equal(sanitizeDraw(ok([{ id: "dpimg", type: "image", image_url: "https://evil.example/x.png" }])), null);
  assert.equal(sanitizeDraw(ok([{ id: "dpx", folderId: "1" }])), null);
  assert.equal(sanitizeDraw(ok([{ id: "dpx", label: { toString: 1 } }])), null);
  assert.equal(sanitizeDraw(ok([{ id: "dpx", parametricDomain: { min: "a", max: "1" } }])), null);
  assert.equal(sanitizeDraw(ok([{ id: "dp-x" }])), null);
  assert.equal(sanitizeDraw({ type: "other", expressions: [] }), null);
  assert.equal(sanitizeDraw(null), null);
});

test("sanitizeDraw ignores invalid bounds and non-true fit", () => {
  const m = sanitizeDraw(ok([{ id: "dpa" }], { bounds: { left: 1, right: 0, bottom: 0, top: 1 }, fit: "yes" }));
  assert.equal(m.bounds, null);
  assert.equal(m.fit, false);
});
