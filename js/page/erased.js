// Deleted for good: what the user deletes from the drawing of a picture is remembered as places on the picture, so that
// it does not come back when the picture is drawn again with other keys (the engine leaves those places out).
//   eraseObjects(sources)  the deleted objects (their dpSrc numbers) also leave the SVG: Save SVG, Link, the Fills and Lines switches
//   eraseNodes(nodes)      the same for elements of the SVG (Compare's circled area)
//   erasedMasks(w, h)      -> { id, W, H, fill, line } for the engine, or null
// state.erased: one entry per deletion, [{ id, shapes: [{ d, m, line, spread, width, rule }] }], in the picture's px
import { state } from "./state.js";
import { parseSvgText } from "./svg-parse.js";
import { collect } from "../desmos/svg2desmos.js";

let ids = 0;

/** Where an element's own coordinates land in the SVG: its transform and those of the groups around it. */
function matrixOf(node) {
  let m = new DOMMatrix();
  for (let n = node; n?.getAttribute; n = n.parentNode) {
    let own = new DOMMatrix();
    for (const [, kind, args] of (n.getAttribute("transform") || "").matchAll(/(translate|scale)\(([^)]*)\)/g)) { const [a, b] = args.trim().split(/[\s,]+/).map(Number); own = kind === "scale" ? own.scale(a, b ?? a) : own.translate(a, b || 0); }
    m = own.multiply(m);
  }
  return [m.a, m.b, m.c, m.d, m.e, m.f];
}

/** Remember these elements of the drawing as deleted (only a picture is drawn again, an imported SVG is not). */
export function eraseNodes(nodes) {
  if (!state.src) return;
  const shapes = nodes.filter((n) => n.localName === "path").map((n) => {
    const group = n.closest("g[id]")?.id, stroked = (n.getAttribute("fill") || "") === "none";
    return { d: n.getAttribute("d"), m: matrixOf(n), line: group === "lines", spread: group === "hatching" && stroked, stroked, width: +n.getAttribute("stroke-width") || 1, rule: n.getAttribute("fill-rule") || "nonzero" };
  });
  if (shapes.length) state.erased = [...state.erased, { id: ++ids, shapes }];
}

/** sources: every source number deleted since state.drawn was drawn (the numbers count its shapes). */
export function eraseObjects(sources, fresh) {
  if (!state.src || !state.drawn) return;
  const tree = parseSvgText(state.drawn), { items } = collect(tree), node = (s) => items[s]?.src?.node;
  eraseNodes(fresh.map(node).filter(Boolean));
  for (const n of new Set(sources.map(node).filter(Boolean))) n.remove();
  return new XMLSerializer().serializeToString(tree.node);
}

let made = null;
export function erasedMasks(w, h) {
  const id = state.erased.at(-1)?.id;
  if (!id) return null;
  if (made?.id === id && made.w === w && made.h === h) return made;
  const k = Math.min(1, 1000 / Math.max(w, h)), W = Math.max(1, Math.round(w * k)), H = Math.max(1, Math.round(h * k));
  const mask = (line) => {
    const x = new OffscreenCanvas(W, H).getContext("2d", { willReadFrequently: true });
    x.lineCap = x.lineJoin = "round";
    for (const s of state.erased.flatMap((e) => e.shapes)) {
      if (s.line !== line) continue;
      x.setTransform(k * s.m[0], k * s.m[1], k * s.m[2], k * s.m[3], k * s.m[4], k * s.m[5]);
      const p = new Path2D(s.d);
      if (!s.stroked) x.fill(p, s.rule);
      // a line with a little room beside it; hatching and dots stand for the whole patch they cover
      if (s.stroked || line) { x.lineWidth = (s.stroked ? s.width : 0) + (s.spread ? 0.013 * Math.max(w, h) / s.m[0] : 5); x.stroke(p); }
    }
    const a = x.getImageData(0, 0, W, H).data, out = new Uint8Array(W * H);
    for (let i = 0; i < out.length; i++) out[i] = a[4 * i + 3] > 100 ? 1 : 0;
    return out;
  };
  return (made = { id, w, h, W, H, fill: mask(false), line: mask(true) });
}
