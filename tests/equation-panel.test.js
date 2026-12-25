import test from "node:test";
import assert from "node:assert/strict";
import { pieceLatex, functionName, layerName, mathRuns } from "../js/page/equation-panel.js";
import { schoolPieces } from "../js/desmos/svg2desmos.js";

test("functionName: tells the forms the converter writes apart", () => {
  const line = schoolPieces([0, 0, 1, 1, 2, 2, 3, 3], 0.01)[0].latex, para = schoolPieces([0, 0, 1, 1.4, 2, 1.4, 3, 0], 0.01)[0].latex, side = schoolPieces([0, 0, 1.4, 1, 1.4, 2, 0, 3], 0.05)[0].latex;
  assert.equal(functionName(line), "straight line"); assert.equal(functionName(para), "parabola"); assert.equal(functionName(side), "parabola on its side");
  assert.equal(functionName("x^{2}+y^{2}\\le 4"), "circle or ellipse");
  assert.equal(functionName("2\\left(x-1\\right)^{2}\\le y\\le 3x+1\\left\\{0\\le x\\le 1\\right\\}"), "area between two parabolas");
});

test("pieceLatex: one piece of a list expression with its own numbers", () => {
  const e = { id: "a", latex: "y=\\left[1,2,3\\right]x+\\left[4,5,6\\right]\\left\\{\\left[0,1,2\\right]\\le x\\le \\left[1,2,3\\right]\\right\\}", lineWidth: "2" };
  assert.equal(pieceLatex(e, 1, 3), "y=2x+5\\left\\{1\\le x\\le 2\\right\\}");
});

test("layerName and mathRuns", () => {
  const ex = [{ id: "f", type: "folder", title: "Drawing: lines" }, { id: "g", type: "folder", title: "Drawing: colour blocks" }];
  assert.equal(layerName(ex, { folderId: "f" }), "Line"); assert.equal(layerName(ex, { folderId: "g" }), "Colour"); assert.equal(layerName(ex, { folderId: "z" }), "Shape");
  assert.deepEqual(mathRuns("y = 2(x - 1)²"), [{ t: "y", style: "it" }, { t: " = 2(", style: "up" }, { t: "x", style: "it" }, { t: " - 1)", style: "up" }, { t: "2", style: "sup" }]);
});

test("pieceLatex: one piece out of a list expression, as the equation editor cuts it out; lists of other lengths stay", async () => {
  const { pieceLatex } = await import("../js/page/equation-panel.js"), { splitParts } = await import("../js/desmos/edit-equations.js").catch(() => import("../js/page/edit-equations.js"));
  const e = { id: "1", latex: "\\left[1,-2,.5\\right]x+\\left[7,8\\right]\\left\\{\\left[0,1,2\\right]\\le x\\le \\left[3,4,5\\right]\\right\\}" };
  for (let i = 0; i < 3; i++) {
    const cut = splitParts([e], [{ id: "1", idx: [i], n: 3, whole: false }], () => "x").exprs[1].latex.replace(/\\left\[([^[\]\\,]*)\\right\]/g, "$1");
    assert.equal(pieceLatex(e, i, 3), cut);
  }
});
