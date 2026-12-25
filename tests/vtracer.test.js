import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

test("vendored VTracer glue is a plain ES module with no Node or network access of its own", () => {
  const src = fs.readFileSync(new URL("../vendor/vtracer/vtracer_wasm.mjs", import.meta.url), "utf8");
  assert.ok(!/require\(|__dirname|process\.|XMLHttpRequest|importScripts/.test(src));
  assert.equal((src.match(/fetch\(/g) || []).length, 1, "only the one fetch of its own .wasm file");
});

test("VTracer traces a red disc into stacked SVG paths", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (u) => ({ arrayBuffer: async () => fs.readFileSync(new URL(u)) });
  try {
    const m = await import("../vendor/vtracer/vtracer_wasm.mjs");
    await m.init();
    const w = 60, h = 60, d = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      const x = i % w, y = (i / w) | 0;
      d.set((x - 30) ** 2 + (y - 30) ** 2 < 400 ? [200, 30, 30, 255] : [255, 255, 255, 255], 4 * i);
    }
    const svg = m.vectorize_rgba(d, w, h, { filterSpeckle: 4 });
    assert.match(svg, /<svg[^>]*width="60"/);
    assert.ok((svg.match(/<path/g) || []).length >= 2, "background and disc");
    assert.match(svg, /fill="#C81E1E"|fill="#c81e1e"/i);
  } finally {
    globalThis.fetch = realFetch;
  }
});
