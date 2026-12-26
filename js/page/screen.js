// The graph screen: SVG -> equations -> drawn by our own renderer (graph.js).
import { $, state, status, updateButtons, DEBUG } from "./state.js";
import { GraphView } from "./graph.js";
import { parseSvgText } from "./svg-parse.js";
import { toDesmos } from "../desmos/svg2desmos.js";
import { showSvg } from "./check.js";
import { showSelection, followSelection } from "./selection.js";
import { prepareShareUrl } from "./outputs.js";

state.view = new GraphView($("calc"));
state.view.setGrid($("o-grid").checked);
followSelection(state.view);

/** Screen px per SVG unit once the view (plus the 4% padding toDesmos adds) is fitted into the calculator. */
function pxPerUnit(view) {
  const el = $("calc");
  const w = el.clientWidth || 600, h = el.clientHeight || 400;
  const pad = Math.max(view[2], view[3]) * 0.08;
  return Math.min(w / (view[2] + pad), h / (view[3] + pad));
}

/** The word at the top of the green screen: what made the drawing, and how fast. */
export function showEngine(text) { $("engine-info").textContent = text || "Status"; }

export async function drawInDesmos(svgText, { fit = true } = {}) {
  const tree = parseSvgText(svgText);
  const opts = {
    fills: $("o-fill").checked, strokes: $("o-stroke").checked, text: $("o-text").checked,
    // always written as school functions: lines as y = mx + b / parabolas, colour blocks as f(x) <= y <= g(x)
    school: true, regions: true, shapes: false,
    primitives: true, // an uploaded SVG's circles, ellipses, rects and polygons are filled as what they are (Print writes only paths)
    // same-colour line pieces as one list expression (much faster to draw); ?debug can switch it off to compare
    merge: !(DEBUG && window.__dpNoMerge),
    src: true, // dpSrc: the graph screen selects whole shapes (dropped from the Desmos export)
  };
  const result = toDesmos(tree, { ...opts, pxPerUnit });
  state.exprs = result.expressions; // what the TO DESMOS key exports (object edits change it)
  state.undo = []; // a new drawing: earlier edits cannot be undone into it
  state.drawn = svgText; state.gone = [];
  state.view.select([]); showSelection([]);
  if (fit) state.view.setBounds(result.bounds);
  state.view.setPreview(null); // the real drawing replaces the quick preview
  const unsupported = state.view.setExpressions(result.expressions);
  // an equation the screen cannot draw would be a converter form graph.js does not know yet (read in the console)
  for (const u of unsupported.slice(0, 20)) console.warn("[dp] not drawn", u.id, u.why);
  if (DEBUG) window.__dpUnsupported = unsupported;
  return result;
}

/** The SVG that Save SVG, Link and Compare use. */
export function keepSvg(svgText) {
  state.svg = svgText;
  prepareShareUrl(svgText);
  showSvg(svgText);
}

export async function useSvg(svgText, source) {
  try {
    parseSvgText(svgText); // validate before keeping it
  } catch (e) {
    status(`${source}: ${e.message}`, true);
    return;
  }
  keepSvg(svgText);
  updateButtons();
  try {
    const t0 = performance.now();
    const result = await drawInDesmos(svgText);
    if (DEBUG) window.__dpDraw = { desmos: Math.round(performance.now() - t0) };
    status(`${source}: ${result.stats.shapes} shapes, ${result.expressions.length} equations.`);
  } catch (e) {
    status(`Desmos: ${e.message}`, true);
  }
}

/** Where a w x h drawing lands on the graph screen (svg2desmos: the long side is 20 units, centred). */
function drawingRect(w, h) {
  const k = 20 / Math.max(w, h);
  return { left: (-w / 2) * k, right: (w / 2) * k, bottom: (-h / 2) * k, top: (h / 2) * k };
}

const stageCanvas = document.createElement("canvas");
/** What the engine sees or has found so far, over the graph while the next stage runs. */
export function showStage(pic) {
  if (!state.view) return;
  stageCanvas.width = pic.W; stageCanvas.height = pic.H;
  stageCanvas.getContext("2d").putImageData(new ImageData(pic.rgba, pic.W, pic.H), 0, 0);
  const rect = drawingRect(pic.w, pic.h), pad = 0.8;
  if (!state.svg) state.view.setBounds({ left: rect.left - pad, right: rect.right + pad, bottom: rect.bottom - pad, top: rect.top + pad });
  state.view.setPreview(stageCanvas, rect);
}

/** A picture of the shading, under the lines of the drawing. */
export function showShading(picture) {
  state.view.setPreview(picture, drawingRect(picture.width, picture.height), { lines: true });
}

state.keepSvg = keepSvg; // (selection.js is loaded by this file: it gets it from here)
