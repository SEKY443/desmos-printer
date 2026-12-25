// What every part of the page shares: the state, the status line, which keys can be pressed now.
export const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
export const DEBUG = params.has("debug");
// Desmos mode: this page was opened by inject.js on desmos.com; results are sent back to that tab
// instead of the embedded calculator. inject.js passes its graph size so strokes are sized for it.
export const DESMOS_ORIGIN = "https://www.desmos.com";
export const DESMOS_MODE = params.has("desmos") && !!window.opener;
export const OPENER_PX = { w: Number(params.get("w")) || 900, h: Number(params.get("h")) || 700 };
if (DESMOS_MODE) document.documentElement.classList.add("desmos-mode");
/**
 * svg: the drawing; exprs: its Desmos expressions (with the user's edits), undo: earlier ones; view: the graph screen;
 * src: the picture { bmp, url, w, h, id }, crop: the part of it that is drawn; image: that part as pixels (for Compare);
 * busy: a drawing is being made, stop(): ends it, rerun: draw once more after it (a key moved meanwhile);
 * toneCuts: the user's Shading curve, autoCuts: the one the last drawing used;
 * eyes: where the eyes of the picture are on the graph [x0, y0, x1, y1] (the video starts with them);
 * erased: what was deleted from this picture (erased.js); drawn: the SVG as it was drawn, gone: the shapes deleted from it since.
 */
export const state = { busy: false, image: null, svg: null, exprs: null, undo: [], view: null, src: null, crop: null, eyes: [], erased: [], drawn: null, gone: [] };

export function status(text, error = false) {
  $("status").textContent = $("status").title = text; // (the screen shows three lines at most)
  $("status").classList.toggle("error", error);
  state.error = error;
  refreshBadge();
}
/** The badge in the status panel's header: what the page is doing now. */
function refreshBadge() {
  const b = $("badge");
  if (!b) return;
  const [label, kind] = state.error ? ["Error", "err"]
    : state.busy || state.makingVideo ? ["Working", "busy"]
    : state.svg ? ["Done", "done"]
    : state.src ? ["Ready", "ready"]
    : ["Idle", "idle"];
  b.textContent = label;
  b.dataset.kind = kind;
}
export function updateButtons() {
  $("run").disabled = state.busy; // always clickable otherwise: the click explains what is missing
  $("stop").hidden = !state.busy;
  $("graph-hint").hidden = !state.svg || state.busy;
  for (const id of ["copy-state", "copy-link", "dl-svg"]) $(id).disabled = !state.svg;
  $("make-video").disabled = !state.svg || state.busy || state.makingVideo;
  $("compare").disabled = !state.svg || !state.image || state.busy; // needs a drawing and the image it came from
  refreshBadge();
}
