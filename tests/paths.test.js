import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

test("every file a module loads (import, import(), new URL) exists", () => {
  const root = new URL("..", import.meta.url).pathname, bad = [];
  for (const f of fs.readdirSync(path.join(root, "js"), { recursive: true }).filter((f) => f.endsWith(".js"))) {
    const file = path.join(root, "js", f), text = fs.readFileSync(file, "utf8");
    for (const [, p] of text.matchAll(/(?:from|import|import\(|new URL\()\s*["'`](\.{1,2}\/[^"'`$]+)["'`]/g)) if (!fs.existsSync(path.resolve(path.dirname(file), p))) bad.push(`${f}: ${p}`);
  }
  for (const [, p] of fs.readFileSync(path.join(root, "index.html"), "utf8").matchAll(/(?:src|href)="((?!https?:|#|data:)[^"]+)"/g)) if (!fs.existsSync(path.join(root, p))) bad.push(`index.html: ${p}`);
  assert.deepEqual(bad, []);
});
