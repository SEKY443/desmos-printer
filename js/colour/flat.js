// Flat colour under line art, the way an illustrator works ("flatting"): the pen lines (the stroke model's map) and the
// strong colour edges are walls; every walled area is filled with one flat colour that runs under the lines (bucketFill);
// VTracer's colour blocks then add the details an area's single colour misses (shading, highlights), but only where they
// fit the real pixels better. Hatch and Tone: every area gets one of a few greys instead, drawn as lines or dots.
//
// Pure functions on RGBA arrays; VTracer's vectorize_rgba is passed in, so this runs in a worker or in Node tests.

import { refineSvg, mergeBlocksSvg, bucketFill, noiseGrid } from "./shapes.js";
import { kuwahara } from "./smooth.js";
import { outlines } from "../lines/edges.js";
import { fitStroke } from "../shared/strokes.js";
import { wipe } from "../shared/erase.js";
import { oklab, components, distanceTo } from "../shared/raster.js";

const labOf = (hex) => oklab(...[1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16)));
const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);

/** Defaults, tuned on 23 test images (blind-tested against the Manga line extractor). */
export const FLAT_DEFAULTS = {
  strokeThreshold: 128, // stroke probability (0-255) above which a pixel is a pen stroke
  clean: 2, // Kuwahara radius before tracing colour (JPEG noise)
  edgeWall: 0.08, // OKLab difference between two traced colours that also walls an area (an edge with no line)
  detail: 0.025, // a VTracer block is a detail only if its colour differs from its area's by more than this
  paintedArea: 0.03, // an area whose flat colour misfits its pixels by more than this (mean OKLab) keeps finer details
  linesApart: false, // the ink of the lines is no colour (Brush draws it, as wide as it is): the colour layer runs on under it
  erased: null, // a mask (w x h) of what the user deleted: no colour, tone or hatching there
  palette: 0.034, // colours closer than this (OKLab) are one colour of the palette
  tint: 2.5, // ... where a difference in tint counts this many times one in lightness: a pale blue eye is not grey
  minDetail: 8, // detail pieces smaller than this (px) are dropped
  toneScale: 1, // the size of this copy of the picture beside the picture itself (manga shading)
  scale: 1, // how much the picture was enlarged (>1) or reduced (<1) before this: pixel sizes (specks, thin pieces,
  //   gaps) are set for the picture's own pixels, so they grow with it (areas by scale^2, lengths by scale)
  keepColour: 0.05, // colour before size: a small piece (not a thin edge fringe) whose colour differs by more than this
  //   (OKLab) from what it would be absorbed into is kept (eye highlights, blush, pupils); 0 = the old size-only rule
  shade: "colour", // "colour": flat colour blocks (the lines are traced elsewhere, trace.js); "hatch" / "tone": manga shading
  //   (see mangaShade): every area one value (white, 10 / 20 / 30 % or solid black) and its shadow one darker
  hatch: { weight: 1, ink: "#1a1a1a" }, // manga shading: line width multiplier (the page's weight key) and the one ink
  absorb: 0, // ink blocks join the lines: a colour block that touches a line, has that line's ink colour and is thin
  //   enough becomes part of the line (mends broken lines, drops doubled edges). The Size dial, 1-10 (see absorbSize);
  //   0 = off (the page turns it on, at 5)
  merge: null, // overrides for the colour-piece merging (mergeBlocksSvg options), for experiments
  dynamic: false, // merge colour pieces by the LOCAL noise instead of one fixed threshold (keeps faint clean details)
};

/**
 * Screentone (manga dot tone): a grid of dots at 45 degrees, one dot size per tone level, like the printed tone
 * sheets artists cut and paste. tone: per pixel (0 = white); levels: [[minTone, coverage]], the darkest level that
 * a pixel's tone reaches sets its dot; coverage = share of the area the dots cover (dot area / cell area). Every dot
 * is a round-capped stroke of almost no length, so Desmos draws one list per dot size.
 */
export function dotTonePaths(tone, w, h, { spacing = 8, ink = "#1a1a1a" } = {}, levels = [[0.2, 0.12], [0.4, 0.28], [0.6, 0.45]]) {
  const out = [], by = levels.map(() => []), c = Math.SQRT1_2, s = Math.SQRT1_2;
  const R = Math.hypot(w, h);
  for (let u = -R; u <= R; u += spacing) for (let v = -R; v <= R; v += spacing) {
    const x = (u * c - v * s) + w / 2, y = (u * s + v * c) + h / 2; // the grid rotated 45 degrees about the centre
    if (x < 0 || y < 0 || x >= w || y >= h) continue;
    const t = tone[(y | 0) * w + (x | 0)];
    let k = -1; for (let j = 0; j < levels.length; j++) if (t >= levels[j][0]) k = j;
    if (k >= 0) by[k].push(`M${x.toFixed(1)},${y.toFixed(1)}l0.1,0`);
  }
  by.forEach((d, k) => {
    if (!d.length) return;
    const dia = spacing * Math.sqrt((4 * levels[k][1]) / Math.PI);
    out.push(`<path d="${d.join("")}" fill="none" stroke="${ink}" stroke-width="${dia.toFixed(2)}" stroke-linecap="round"/>`);
  });
  return out;
}

/**
 * The typical width (px) of the drawn lines: 2 x area / edge of the stroke map (or, with inkMask, of the dark ink
 * within 2 px of it; that one is skewed by big ink areas next to the lines, so the page uses the map). For a long
 * strip of width t that is t.
 */
export function typicalLineWidth(lines, inkMask, w, h) {
  const near = inkMask ? distanceTo(lines, w, h) : null;
  const on = (i) => (inkMask ? inkMask[i] && near[i] <= 2 : lines[i]) ? 1 : 0;
  let area = 0, edge = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (!on(i)) continue;
    area++;
    edge += (x === 0 || !on(i - 1)) + (x === w - 1 || !on(i + 1)) + (y === 0 || !on(i - w)) + (y === h - 1 || !on(i + w));
  }
  return edge ? (2 * area) / edge : 0;
}

/**
 * The ink Size dial (1-10) as absorbInk settings, exponential: 1 joins only hairline fringes (about 1.5 px), 5 is the
 * default (about 6 px), 10 joins blocks up to about 30 px thick with a looser colour match. len: px for this picture.
 */
export function absorbSize(size, len = (v) => v) {
  const s = Math.max(1, Math.min(10, size));
  return { maxWidth: len(1.5 * Math.pow(1.4, s - 1)), tol: 0.025 + 0.005 * s };
}

/**
 * Same-colour blocks next to the lines become line (in place: sets lines[i] = 1). A block of `labels` (VTracer's merged
 * colour blocks, -1 = none) joins when it touches the lines along a good part of its edge, its colour (fills: OKLab per
 * label) is within `tol` of the ink it touches (data: RGBA), and it is thin: its mean thickness (2 x area / edge, over
 * the pixels that are not line yet) is at most maxWidth px. A big area of the ink's colour (black hair, a dark coat)
 * is thick, so it stays colour. Only pixels within reach (px, default maxWidth / 2) of the original lines join: a dark
 * area that the tracer split into many thin blocks cannot grow into a blob. Returns how many pixels joined.
 */
export function absorbInk(lines, labels, fills, data, w, h, { maxWidth = 6, tol = 0.05, minTouch = 0.2, reach = maxWidth / 2 } = {}) {
  const L = fills.length, area = new Float64Array(L), edge = new Float64Array(L), touch = new Float64Array(L);
  const ink = new Float64Array(3 * L), inkN = new Float64Array(L);
  const inkLab = new Map(); // line pixel -> its OKLab colour (computed once)
  const labAt = (j) => { let c = inkLab.get(j); if (!c) { c = oklab(data[4 * j], data[4 * j + 1], data[4 * j + 2]); inkLab.set(j, c); } return c; };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, g = labels[i];
    if (g < 0 || lines[i]) continue;
    area[g]++;
    for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) {
      if (j < 0) { edge[g]++; continue; }
      if (lines[j]) { edge[g]++; touch[g]++; const c = labAt(j); ink[3 * g] += c[0]; ink[3 * g + 1] += c[1]; ink[3 * g + 2] += c[2]; inkN[g]++; continue; }
      if (labels[j] !== g) edge[g]++;
    }
  }
  const join = new Uint8Array(L);
  for (let g = 0; g < L; g++) {
    if (!touch[g] || touch[g] < minTouch * edge[g] || (2 * area[g]) / edge[g] > maxWidth) continue;
    const c = [ink[3 * g] / inkN[g], ink[3 * g + 1] / inkN[g], ink[3 * g + 2] / inkN[g]], f = fills[g];
    if (Math.hypot(f[0] - c[0], f[1] - c[1], f[2] - c[2]) <= tol) join[g] = 1;
  }
  const near = distanceTo(lines, w, h);
  let n = 0;
  for (let i = 0; i < w * h; i++) if (!lines[i] && labels[i] >= 0 && join[labels[i]] && near[i] <= reach) { lines[i] = 1; n++; }
  return n;
}

/** Every patch of one label as a path with its holes, a little larger than it is so that no paper shows between neighbours. */
export function flatBlocks(labels, w, h, fills) {
  const area2 = (p) => { let a = 0; for (let i = 0; i < p.length; i++) { const q = p[(i + 1) % p.length]; a += p[i][0] * q[1] - q[0] * p[i][1]; } return a; };
  const inside = ([x, y], p) => { let c = false; for (let i = 0, j = p.length - 1; i < p.length; j = i++) if (p[i][1] > y !== p[j][1] > y && x < ((p[j][0] - p[i][0]) * (y - p[i][1])) / (p[j][1] - p[i][1]) + p[i][0]) c = !c; return c; };
  const r1 = (v) => Math.round(v * 10) / 10, out = [], soft = new Float32Array(w * h), box = fills.map(() => [w, h, -1, -1]); // where each label is
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const b = box[labels[y * w + x]]; if (b) { b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y); } }
  fills.forEach((hex, l) => {
    // the label's share round each pixel (3 x 3, 1-2-1): its 50 % line is the edge; at 28 % it runs a bit under the neighbour
    const [x0, y0, x1, y1] = box[l];
    if (x1 < 0) return;
    soft.fill(0);
    for (let y = Math.max(0, y0 - 1); y <= Math.min(h - 1, y1 + 1); y++) for (let x = Math.max(0, x0 - 1); x <= Math.min(w - 1, x1 + 1); x++) {
      let s = 0;
      for (let b = -1; b < 2; b++) for (let a = -1; a < 2; a++) if (labels[Math.max(0, Math.min(h - 1, y + b)) * w + Math.max(0, Math.min(w - 1, x + a))] === l) s += (2 - Math.abs(a)) * (2 - Math.abs(b));
      soft[y * w + x] = (s / 16) * 255;
    }
    const rings = outlines(soft, w, h, 72).filter((p) => p.length > 3).map((p) => ({ p, a: area2(p) })), big = rings.reduce((m, r) => (Math.abs(r.a) > Math.abs(m) ? r.a : m), 0);
    const outer = rings.filter((r) => r.a * big > 0).map((r) => ({ ...r, holes: [] })).sort((p, q) => Math.abs(p.a) - Math.abs(q.a));
    for (const r of rings) if (r.a * big < 0 && Math.abs(r.a) > 8) outer.find((o) => Math.abs(o.a) > Math.abs(r.a) && inside(r.p[0], o.p))?.holes.push(r);
    const ring = ({ p }) => {
      let d = "";
      for (const g of fitStroke(p.concat([p[0]]), { tol: 0.8, cornerDeg: 45 })) { if (!d) d = `M${r1(g.p0[0])} ${r1(g.p0[1])}`; d += g.type === "C" ? `C${r1(g.c1[0])} ${r1(g.c1[1])} ${r1(g.c2[0])} ${r1(g.c2[1])} ${r1(g.p1[0])} ${r1(g.p1[1])}` : `L${r1(g.p1[0])} ${r1(g.p1[1])}`; }
      return d ? d + "Z" : "";
    };
    for (const o of outer.reverse()) { const d = ring(o); if (d) out.push(`<path d="${d}${o.holes.map(ring).join("")}" fill="${hex}" fill-rule="evenodd" data-flat="1"/>`); }
  });
  return out;
}

/**
 * Manga shading (HATCH and TONE), the way manga is toned by hand: every area gets ONE value from its colour (white,
 * 10 / 20 / 30 % tone or solid black), its cel shadow ONE darker value, so light and shadow read as clean shapes:
 *   skin, white and cream     white (faces stay clean), a 10 % shadow
 *   light / mid / dark colour 10 / 20 / 30 %, by lightness with chroma counted as light (red reads lighter than brown);
 *                             two touching areas of clearly different colour on the same level: the darker one steps
 *                             down a level, so neighbours stay apart
 *   darkest (L' < 0.36)       solid black (beta), its light part a white highlight (hair shine)
 * Shadows: on white 10 %, on 10 % 30 %, on 20-30 % 50 %. A white gap separates different areas where no line does.
 * HATCH draws the values as straight parallel lines at +60 degrees (20 %: half the gap), crossed at -30 degrees for
 * 30 % and darker; TONE as round dots on a 45-degree grid. All in one ink; the lines are drawn elsewhere (trace.js).
 */
const SKIN = (l, a, b) => { const C = Math.hypot(a, b), hue = (Math.atan2(b, a) * 180) / Math.PI; return l > 0.72 && C > 0.02 && C < 0.13 && hue > 25 && hue < 95; };
/** What the shading needs whatever its curve is (kept while the curve is dragged): the areas, their borders, each pixel's lightness. */
function mangaAreas({ clean, w, h, walls, lines, area, rad }) {
  const n = w * h;
  // areas split into light + cel shadow (2-means on lightness inside each walled area)
  const F = bucketFill(clean, w, h, walls, { gap: rad(1), minArea: area(40), tones: true, toneDiff: 0.05 });
  const L = F.colours.length, lab = F.colours.map(labOf), count = new Float64Array(L), light = new Float32Array(n);
  for (let i = 0; i < n; i++) { if (F.labels[i] >= 0) count[F.labels[i]]++; light[i] = oklab(clean[4 * i], clean[4 * i + 1], clean[4 * i + 2])[0]; }
  const areaPx = new Float64Array(L);
  for (let k = 0; k < L; k++) areaPx[F.parent[k]] += count[k];
  // borders between areas (their 2-means parts counted as the area), the longest first
  const border = new Map();
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, a = F.labels[i]; if (a < 0) continue;
    for (const j of [x < w - 1 ? i + 1 : -1, y < h - 1 ? i + w : -1]) {
      const b = j >= 0 ? F.labels[j] : -1; if (b < 0) continue;
      const pa = F.parent[a], pb = F.parent[b]; if (pa === pb) continue;
      const key = pa < pb ? pa * L + pb : pb * L + pa; border.set(key, (border.get(key) || 0) + 1);
    }
  }
  return { F, lab, count, areaPx, light, border: [...border].sort((p, q) => q[1] - p[1]), nearLine: distanceTo(lines, w, h), lineW: Math.max(2, typicalLineWidth(lines, null, w, h)) };
}
function mangaShade({ areas, w, h, lines, vectorize, o, area, rad }) {
  const n = w * h, long = Math.max(w, h), H = { ...FLAT_DEFAULTS.hatch, ...o.hatch }, ink = H.ink || "#1a1a1a";
  const { F, lab, count, areaPx, light, border, nearLine, lineW } = areas, L = F.colours.length;
  const lp = (c) => c[0]; // value by lightness: a strong red is a mid tone, as in a black-and-white photo
  // the tone curve: lightness below cuts[0] is black, then 30 %, 20 %, 10 % up to cuts[3], white above. The page's
  // Shading curve sets it (o.toneCuts); without it the defaults, adapted to a pale picture's paper below
  const userCuts = Array.isArray(o.toneCuts) && o.toneCuts.length === 4 ? o.toneCuts : null;
  const blackCut = userCuts ? userCuts[0] : 0.42;
  const isBlack = (c) => c[0] < blackCut; // by lightness alone: a dark navy or a dark red is black ink, not a tone
  const BLACK = 5, val = new Int8Array(L).fill(-1); // 0 white, 1 10 %, 2 20 %, 3 30 %, 4 50 %, 5 black
  const tiny = 0.0004 * n;
  let bands = userCuts ? [userCuts[3], userCuts[2], userCuts[1]] : [0.78, 0.66, 0.52]; // white above, then 10 %, 20 %, else 30 % (above black)
  const classify = (c, px) => {
    const v = lp(c);
    if (isBlack(c)) return BLACK;
    // white: skin, and every light colour (silver or blond hair, cream, pastel), the way manga leaves them uninked
    if (SKIN(...c) || v >= bands[0] || px < tiny) return 0;
    return v >= bands[1] ? 1 : v >= bands[2] ? 2 : 3;
  };
  // cel shading paints a shadow or a highlight as an area of its own: a smaller touching area of the same hue, a bit
  // darker (shadow) or lighter (highlight), belongs to the bigger one (no outline between them, one tone apart)
  const root = F.parent.slice(), kind = new Int8Array(L); // kind: 1 shadow, 2 highlight (of root)
  for (const [key, len2] of border) {
    if (len2 < 20) continue;
    let a = Math.floor(key / L), b = key % L;
    if (areaPx[a] < areaPx[b]) [a, b] = [b, a]; // a: the bigger
    if (root[a] !== a || root[b] !== b || areaPx[b] > 0.6 * areaPx[a]) continue;
    const dL = lab[b][0] - lab[a][0], dab = Math.hypot(lab[b][1] - lab[a][1], lab[b][2] - lab[a][2]);
    if (dab > 0.045 || Math.abs(dL) < 0.03 || Math.abs(dL) > 0.3) continue;
    if (isBlack(lab[b]) || isBlack(lab[a])) continue; // black (pupils, black hair) stays black, never a shadow
    for (let k = 0; k < L; k++) if (F.parent[k] === b) root[k] = a;
    kind[b] = dL < 0 ? 1 : 2;
  }
  for (let k = 0; k < L; k++) if (F.parent[k] === k && root[k] === k) {
    // an area whose dark part is black and covers most of it is a black area; its light part is a highlight
    const sh = F.parent.findIndex((p, q) => p === k && q !== k);
    if (sh >= 0 && isBlack(lab[sh]) && count[sh] >= count[k]) { val[k] = 0; val[sh] = BLACK; continue; }
    val[k] = classify(lab[k], areaPx[k]);
  }
  // a pale picture (watercolour, pastel) would come out all white: its bands follow its own paper instead
  {
    let inked = 0, all = 0;
    for (let k = 0; k < L; k++) if (root[k] === k && F.parent[k] === k && val[k] >= 0) { all += areaPx[k]; if (val[k] > 0) inked += areaPx[k]; }
    if (!userCuts && all && inked < 0.12 * all) {
      const ls = [];
      for (let k = 0; k < L; k++) if (F.parent[k] === k) ls.push([lab[k][0], areaPx[k]]);
      ls.sort((p, q) => q[0] - p[0]);
      let acc = 0, paper = 1; // the lightness of the lightest 30 % of the picture
      for (const [l, a] of ls) { acc += a; if (acc >= 0.3 * all) { paper = l; break; } }
      bands = [paper - 0.04, paper - 0.09, paper - 0.18]; // a pale picture's colours are close to its paper
      for (let k = 0; k < L; k++) if (root[k] === k && F.parent[k] === k && val[k] !== BLACK) val[k] = classify(lab[k], areaPx[k]);
    }
  }
  // neighbours: touching areas of clearly different colour on the same tone level -> the darker steps down once
  const stepped = new Uint8Array(L);
  for (const [key, len2] of border) {
    if (len2 < 20) continue;
    const a = Math.floor(key / L), b = key % L;
    if (root[a] !== a || root[b] !== b) continue;
    if (val[a] !== val[b] || val[a] < 1 || val[a] > 3 || dist(lab[a], lab[b]) <= 0.12) continue;
    const d = lp(lab[a]) < lp(lab[b]) ? a : b;
    if (!stepped[d]) { val[d]++; stepped[d] = 1; }
  }
  // the backdrop (a big area touching the picture's edge) stays quiet so the figure reads: white, or the lightest tone
  // when it is clearly dark; black stays black
  // (along the border: a figure cut off by the frame touches it too, but only along a short stretch)
  const edgeTouch = new Float64Array(L);
  for (let x = 0; x < w; x++) for (const y of [0, h - 1]) { const a = F.labels[y * w + x]; if (a >= 0) edgeTouch[a]++; }
  for (let y = 0; y < h; y++) for (const x of [0, w - 1]) { const a = F.labels[y * w + x]; if (a >= 0) edgeTouch[a]++; }
  const rootPx = new Float64Array(L);
  for (let k = 0; k < L; k++) rootPx[root[F.parent[k]]] += count[k];
  // the backdrop: the area running along most of the border (a cropped figure, such as hair cut off at the top,
  // touches it too, but less); a second one only when it runs along half the border
  const per = 2 * (w + h);
  let most = -1; for (let k = 0; k < L; k++) if (most < 0 || edgeTouch[k] > edgeTouch[most]) most = k;
  // (per colour part, not per area: in a weakly walled picture one area can hold both the paper and the figure)
  const backdrop = (k) => count[k] > 0.05 * n && ((k === most && edgeTouch[k] > 0.25 * per) || edgeTouch[k] > 0.3 * per);
  // shadows one value darker than their area, highlights one lighter (on black: white)
  const darker = (b) => (b === BLACK ? BLACK : b === 0 ? 1 : b === 1 ? 3 : 4);
  const lighter = (b) => (b === BLACK || b <= 1 ? 0 : b === 4 ? 2 : b - 1);
  for (const pass of [0, 1]) for (let k = 0; k < L; k++) {
    if (val[k] >= 0) continue;
    const r = root[F.parent[k]], base = val[r];
    if (base < 0) continue;
    if (F.parent[k] !== k) val[k] = kind[F.parent[k]] === 2 ? base : darker(base); // a 2-means shadow (in a highlight: the area)
    else val[k] = kind[k] === 2 ? lighter(base) : darker(base);
    if (pass && val[k] < 0) val[k] = 0;
  }
  for (let k = 0; k < L; k++) if (val[k] < 0) val[k] = 0;
  // every part of the backdrop (its shadow parts too) by its own colour, never darker than the lightest tone
  // (only the parts in the backdrop's own colour: a weakly walled picture, such as a watercolour, can put the figure's
  // colours into the backdrop's area as its "shadow" parts, and those keep their tone)
  for (let k = 0; k < L; k++) if (backdrop(k) && (val[k] !== BLACK || lab[k][0] > 0.25)) val[k] = lab[k][0] < 0.55 ? 1 : 0; // a dark painted backdrop: a light tone, not a black slab
  const v = new Int8Array(n);
  for (let i = 0; i < n; i++) v[i] = F.labels[i] >= 0 ? val[F.labels[i]] : 0;
  // pixels keep their own tone wherever their area went: a black boot or a purple hair streak whose outline has a gap
  // leaks into a big light area and takes its white. Each pixel's own level (its lightness through the tone curve);
  // a patch of one level, darker than its area, big enough to be a shape and not just the edge of a line, keeps it
  {
    const level = (l) => (l < blackCut ? BLACK : l < bands[2] ? 3 : l < bands[1] ? 2 : l < bands[0] ? 1 : 0);
    const own = new Int32Array(n).fill(-1);
    for (let i = 0; i < n; i++) {
      if (lines[i] || nearLine[i] <= 2) continue;
      const lv = level(light[i]);
      if (lv > v[i]) own[i] = lv;
    }
    const cc = components(own, w, h), keep = new Int8Array(cc.regions.length).fill(-1);
    for (const r of cc.regions) if (own[r.seed] > 0 && r.area >= area(150)) keep[r.id] = own[r.seed];
    for (let i = 0; i < n; i++) { const k = keep[cc.comp[i]]; if (k > 0) v[i] = k; }
  }
  // thick ink keeps its tone, line pixels included: an eye's lash band and iris are marked as ink by the stroke model
  // but are far thicker than a line, so traced as lines they shrank to a few dashes (the colour mode has its colour
  // blocks there; black and white has only this). For each step, darkest first: pixels at least as dark as the step,
  // at least two line widths deep (and those around such a core), take the step. The backdrop stays as it is
  const thickInk = new Uint8Array(n); // pixels toned by this rule: they keep their tone next to black (an iris by its lashes)
  {
    const tw = lineW, own = new Int8Array(n);
    const level = (l) => (l < blackCut ? BLACK : l < bands[2] ? 3 : l < bands[1] ? 2 : l < bands[0] ? 1 : 0);
    for (let i = 0; i < n; i++) own[i] = level(light[i]);
    const isBackdrop = (i) => F.labels[i] >= 0 && backdrop(F.labels[i]);
    for (const step of [BLACK, 3, 2, 1]) {
      const out = new Uint8Array(n);
      let anyIn = false;
      for (let i = 0; i < n; i++) if (own[i] < step) out[i] = 1; else anyIn = true;
      if (!anyIn) continue;
      const inside = distanceTo(out, w, h), core = new Uint8Array(n);
      let any = false;
      for (let i = 0; i < n; i++) if (inside[i] >= tw) { core[i] = 1; any = true; }
      if (!any) continue;
      const fromCore = distanceTo(core, w, h);
      for (let i = 0; i < n; i++) if (!out[i] && v[i] < step && fromCore[i] <= tw + 1 && !isBackdrop(i)) { v[i] = step; thickInk[i] = 1; }
    }
  }
  if (o.erased) wipe(v, o.erased, w, h, { none: 0 });
  // a white gap around black shapes (the lines already part the other areas)
  const gap = Math.max(3, 0.0065 * long), gapPx = Math.max(1.5, 0.35 * gap);
  const edge = new Uint8Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, a = F.labels[i]; if (a < 0) continue;
    for (const j of [x < w - 1 ? i + 1 : -1, y < h - 1 ? i + w : -1]) {
      const b = j >= 0 ? F.labels[j] : -1; if (b < 0 || v[i] === v[j]) continue;
      if (v[i] === BLACK || v[j] === BLACK) { edge[i] = 1; edge[j] = 1; }
    }
  }
  const near = distanceTo(edge, w, h);
  for (let i = 0; i < n; i++) if (v[i] > 0 && v[i] < BLACK && near[i] <= gapPx && !thickInk[i]) v[i] = 0;
  // solid black: traced as filled shapes
  let blackPaths = [];
  const rgba = new Uint8Array(n * 4).fill(255);
  let anyBlack = false;
  for (let i = 0; i < n; i++) if (v[i] === BLACK) { rgba[4 * i] = rgba[4 * i + 1] = rgba[4 * i + 2] = 0; anyBlack = true; }
  if (anyBlack) {
    const bsvg = vectorize(rgba, w, h, { colorMode: "binary", hierarchical: "cutout", mode: "spline", filterSpeckle: rad(4), cornerThreshold: 60, lengthThreshold: 4, spliceThreshold: 45, pathPrecision: 2 });
    blackPaths = [...bsvg.matchAll(/<path[^>]*\/>/g)].map((x) => x[0]).filter((p) => !/fill="#(?:f[0-9a-f]){3}"|fill="#ffffff"/i.test(p)).map((p) => p.replace(/fill="[^"]*"/, `fill="${ink}"`));
  }
  let paths;
  if (o.shade === "tone") {
    const tone = new Float32Array(n);
    for (let i = 0; i < n; i++) tone[i] = v[i] > 0 && v[i] < BLACK ? v[i] / 10 : 0;
    paths = dotTonePaths(tone, w, h, { spacing: Math.max(3, 0.0055 * long), ink }, [[0.1, 0.1], [0.2, 0.2], [0.3, 0.3], [0.4, 0.5]]);
  } else {
    const width = Math.max(0.6, 0.0011 * long * (H.weight || 1)), sp = Math.max(gap, 4 * width);
    // layer: [angle, offset in gaps, values it covers]; +60 and -30 degrees stay clear of 45 (Desmos line forms)
    const A = Math.PI / 3, B = -Math.PI / 6;
    paths = lineLayers(v, w, h, sp, width, ink, [[A, 0, [1, 2, 3, 4]], [A, 0.5, [2, 4]], [B, 0, [3, 4]], [B, 0.5, [4]]]);
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}">${blackPaths.length ? `<g id="black">${blackPaths.join("")}</g>` : ""}<g id="hatching">${paths.join("")}</g></svg>`;
  return { svg, blocks: 0, cuts: [blackCut, bands[2], bands[1], bands[0]] };
}

/**
 * Straight hatching lines over a value map: each layer [angle, offset (share of the gap), values] draws parallel lines
 * `sp` px apart, cut into runs where the pixel's value is one of the layer's; runs shorter than one gap are dropped.
 */
export function lineLayers(v, w, h, sp, width, ink, layers) {
  const f = (x) => x.toFixed(1), out = [];
  for (const [a, off, vals] of layers) {
    const on = new Uint8Array(16); for (const k of vals) on[k] = 1;
    const d = [Math.cos(a), Math.sin(a)], nv = [-Math.sin(a), Math.cos(a)];
    const cs = [0, w * nv[0], h * nv[1], w * nv[0] + h * nv[1]], ts = [0, w * d[0], h * d[1], w * d[0] + h * d[1]];
    const c0 = Math.min(...cs), c1 = Math.max(...cs), t0 = Math.min(...ts), t1 = Math.max(...ts);
    const seg = [];
    for (let c = c0 + off * sp; c <= c1; c += sp) {
      let start = null, last = null;
      const flush = () => { if (start && last - start >= sp) seg.push(`M${f(c * nv[0] + start * d[0])} ${f(c * nv[1] + start * d[1])}L${f(c * nv[0] + last * d[0])} ${f(c * nv[1] + last * d[1])}`); start = null; };
      for (let u = t0; u <= t1 + 1; u += 1) {
        const X = Math.round(c * nv[0] + u * d[0]), Y = Math.round(c * nv[1] + u * d[1]);
        const ok = X >= 0 && Y >= 0 && X < w && Y < h && on[v[Y * w + X]];
        if (ok) { if (start === null) start = u; last = u; } else flush();
      }
      flush();
    }
    // one path per layer: Desmos turns a layer (one slope, one width) into a few list expressions
    for (let k = 0; k < seg.length; k += 400) out.push(`<path d="${seg.slice(k, k + 400).join("")}" fill="none" stroke="${ink}" stroke-width="${width.toFixed(2)}" stroke-linecap="round"/>`);
  }
  return out;
}




/**
 * The whole drawing. data: RGBA (Uint8ClampedArray), w, h; strokeProb: Uint8Array (w*h, 0-255) from the stroke model;
 * vectorize: VTracer's vectorize_rgba(Uint8Array, w, h, opts) -> SVG string.
 * Returns { svg, blocks, lineShare, misfit } or, for hatch / tone, { svg, blocks, cuts }.
 */
export function flatDrawing(data, w, h, strokeProb, vectorize, opts = {}) {
  const o = { ...FLAT_DEFAULTS, ...opts };
  const n = w * h, k = o.scale, len = (v) => v * k, area = (v) => v * k * k, rad = (v) => Math.max(1, Math.round(v * k));

  // stage 1, the same for every shading, line style and ink size: line pixels, cleaned image, VTracer's colour map.
  // stage 2, per ink size: the ink blocks that join the lines, the walls. opts.memo (an object the caller keeps for one
  // image and stroke map) remembers both, so switching Colour / Hatch / Tone, Curves / Brush or the Size dial redoes
  // only what changes
  const { memo, shade: _s, hatch: _h, absorb: _a, toneCuts: _t, toneScale: _u, linesApart: _l, erased: _e, ...rest } = o;
  const sig = JSON.stringify(rest, (_, v) => (ArrayBuffer.isView(v) ? `${v.constructor.name}:${v.length}` : v));
  let S0 = memo && memo.sig === sig ? memo.S0 : null;
  if (!S0) {
    const lines = new Uint8Array(n);
    let lineCount = 0;
    for (let i = 0; i < n; i++) if (strokeProb[i] >= o.strokeThreshold) { lines[i] = 1; lineCount++; }
    const lineShare = lineCount / n;

    // colour layer: VTracer's merged colour map of the cleaned image
    const clean = o.clean ? kuwahara(data, w, h, { r: rad(o.clean) }) : data;
    const traced = vectorize(new Uint8Array(clean.buffer, clean.byteOffset, clean.byteLength), w, h, { filterSpeckle: rad(2), colorPrecision: 8, layerDifference: 8 });
    const noise = o.dynamic ? noiseGrid(data, w, h) : null;
    const M = mergeBlocksSvg(refineSvg(traced, w, h, { brush: false, tol: 0.8, strokes: false }).svg, w, h, { thin: len(2.2), minArea: area(84), keepDiff: 0.15, diff: 0.031, tol: 0.8, smooth: 1, noise, keepColour: o.keepColour, ...o.merge });
    S0 = { lines, lineShare, clean, M, fl: M.fills.map(labOf) };
    if (memo) Object.assign(memo, { sig, S0, S1: new Map() });
  }
  const { lineShare, clean, M, fl } = S0;
  let S1 = memo?.S1?.get(o.absorb);
  if (!S1) {
    // ink blocks join the lines (before the walls, so the colour areas close against the fuller lines too)
    const lines = S0.lines.slice();
    if (o.absorb > 0) absorbInk(lines, M.labels, fl, data, w, h, absorbSize(o.absorb, len));

    // walls: the strokes, plus edges between clearly different colours (an edge an artist painted without a line)
    const walls = lines.slice();
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x, a = M.labels[i];
      if (a < 0) continue;
      for (const j of [x < w - 1 ? i + 1 : -1, y < h - 1 ? i + w : -1]) {
        if (j < 0 || M.labels[j] < 0 || M.labels[j] === a) continue;
        if (dist(fl[a], fl[M.labels[j]]) > o.edgeWall) { walls[i] = 1; walls[j] = 1; }
      }
    }
    S1 = { lines, walls, areas: null };
    memo?.S1?.set(o.absorb, S1);
  }
  const { lines, walls } = S1;
  // manga shading draws its own tones and lines: none of the colour-block work below is needed
  if (o.shade === "hatch" || o.shade === "tone") {
    // (its shapes are sized for the picture's own pixels, also when this is a smaller copy of it)
    const z = o.toneScale, size = { area: (v) => v * z * z, rad: (v) => Math.max(1, Math.round(v * z)) };
    S1.areas ??= mangaAreas({ clean, w, h, walls, lines, ...size });
    return mangaShade({ areas: S1.areas, w, h, lines, vectorize, o, ...size });
  }

  const F = bucketFill(clean, w, h, walls, { gap: rad(1), minArea: area(40) });
  const ac = F.colours.map(labOf);

  // how well each area's one colour fits its pixels (mean OKLab distance)
  const err = new Float64Array(ac.length), cnt = new Float64Array(ac.length), O = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) {
    const c = oklab(clean[4 * i], clean[4 * i + 1], clean[4 * i + 2]);
    O[3 * i] = c[0]; O[3 * i + 1] = c[1]; O[3 * i + 2] = c[2];
    const a = F.labels[i];
    if (a < 0) continue;
    err[a] += dist(ac[a], c); cnt[a]++;
  }
  let E = 0, C = 0;
  for (let a = 0; a < ac.length; a++) { E += err[a]; C += cnt[a]; }
  const misfit = C ? E / C : 0;

  // details: VTracer colours that differ from their area's colour AND explain the actual pixel better than it
  const bar = ac.map((_, a) => (cnt[a] && err[a] / cnt[a] > o.paintedArea ? 0.015 : o.detail));
  const det = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    const g = M.labels[i], a = F.labels[i];
    if (g < 0 || a < 0 || (o.linesApart && S0.lines[i])) continue;
    const p = fl[g], q = ac[a];
    if (dist(p, q) <= bar[a]) continue;
    const px = [O[3 * i], O[3 * i + 1], O[3 * i + 2]];
    if (dist(p, px) < dist(q, px)) det[i] = g;
  }
  // drop detail specks (one pass over the image, not one per speck)
  const cc = components(det, w, h), small = new Uint8Array(cc.regions.length);
  for (const r of cc.regions) if (det[r.seed] >= 0 && r.area < area(o.minDetail)) small[r.id] = 1;
  for (let i = 0; i < n; i++) if (small[cc.comp[i]]) det[i] = -1;

  // a palette, as a painter mixes one: the colours by how much they cover; one nearly the same as a colour already there takes
  // that one. Neighbours of one colour are then one block, and Desmos needs one equation per colour, not one per block
  const usedBy = new Map(), hue = (i) => (det[i] >= 0 ? -1 - det[i] : F.labels[i]);
  for (let i = 0; i < n; i++) if (F.labels[i] >= 0) usedBy.set(hue(i), (usedBy.get(hue(i)) || 0) + 1);
  const palette = [], swatch = new Map(), near = o.palette;
  for (const [c] of [...usedBy].sort((p, q) => q[1] - p[1])) {
    const l = c < 0 ? fl[-1 - c] : ac[c], hex = c < 0 ? M.fills[-1 - c] : F.colours[c];
    let best = -1, bd = near;
    palette.forEach((p, k) => { const d = Math.hypot(p.l[0] - l[0], o.tint * (p.l[1] - l[1]), o.tint * (p.l[2] - l[2])); if (d < bd) { bd = d; best = k; } });
    if (best < 0) { best = palette.length; palette.push({ l, hex }); }
    swatch.set(c, best);
  }
  const paint = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) if (F.labels[i] >= 0) paint[i] = swatch.get(hue(i));
  // specks left between them go to the colour beside them
  const pc = components(paint, w, h), tinyPart = new Uint8Array(pc.regions.length);
  for (const r of pc.regions) if (paint[r.seed] >= 0 && r.area < area(o.minDetail)) tinyPart[r.id] = 1;
  for (let i = 1; i < n; i++) if (tinyPart[pc.comp[i]]) paint[i] = i % w ? paint[i - 1] : paint[i - w] ?? paint[i];
  if (o.erased) wipe(paint, o.erased, w, h);
  // the blocks lie side by side, with holes where another colour is (data-flat: Desmos may draw them in any order)
  const paths = flatBlocks(paint, w, h, palette.map((p) => p.hex));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}"><g id="colour-blocks">${paths.join("")}</g></svg>`;
  return { svg, blocks: paths.length, colours: palette.length, lineShare, misfit };
}
