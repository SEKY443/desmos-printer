// Browser-side helpers for comparing and editing the drawing's SVG: render to pixels, delete the shapes inside a
// circled area. Region polygons are normalised to the SVG view: [[0..1, 0..1], ...].
import { parseSvgText } from "./svg-parse.js";
import { collect, boundsOf } from "../desmos/svg2desmos.js";
import { boxInside } from "./compare.js";

/** Render SVG text to RGBA pixels at w x h on white. SVG drawn as an image never runs scripts or loads resources. */
export async function renderSvg(svgText, w, h) {
  const url = URL.createObjectURL(new Blob([svgText], { type: "image/svg+xml" }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const c = new OffscreenCanvas(w, h);
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    return ctx.getImageData(0, 0, w, h).data;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Scale an { data: ArrayBuffer RGBA, width, height } image to w x h RGBA. */
export async function scaleImage(image, w, h) {
  const bmp = await createImageBitmap(new ImageData(new Uint8ClampedArray(image.data.slice(0)), image.width, image.height));
  const c = new OffscreenCanvas(w, h);
  const ctx = c.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close?.();
  return ctx.getImageData(0, 0, w, h).data;
}

function viewOf(tree, items) {
  const vb = String(tree.attrs?.viewBox ?? "").trim().split(/[\s,]+/).map(Number);
  if (vb.length === 4 && vb.every(Number.isFinite) && vb[2] > 0 && vb[3] > 0) return vb;
  const w = parseFloat(tree.attrs?.width), h = parseFloat(tree.attrs?.height);
  if (w > 0 && h > 0) return [0, 0, w, h];
  return boundsOf(items) || [0, 0, 100, 100];
}
const toView = (poly, v) => poly.map(([x, y]) => [v[0] + x * v[2], v[1] + y * v[3]]);
const itemBox = (it) => (it.kind === "text" ? [it.x, it.y - it.size, Math.max(1, 0.55 * it.size * it.text.length), it.size] : boundsOf([it]));

/** The elements whose drawing lies mostly inside the polygon. */
function inside(tree, poly) {
  const { items } = collect(tree);
  const p = toView(poly, viewOf(tree, items));
  const doomed = new Set();
  for (const it of items) {
    const b = itemBox(it);
    if (b && it.src?.node && it.src !== tree && boxInside(b, p) >= 0.5) doomed.add(it.src.node);
  }
  return [...doomed];
}

/** Delete the shapes inside a circled area. before(nodes): told the elements first. Returns { svg, removed }. */
export function deleteInRegion(svgText, poly, before = () => {}) {
  const tree = parseSvgText(svgText), nodes = inside(tree, poly), removed = nodes.length;
  before(nodes);
  for (const n of nodes) n.remove();
  return { svg: new XMLSerializer().serializeToString(tree.node), removed };
}
