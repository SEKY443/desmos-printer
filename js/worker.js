// The drawing engine, off the main thread: picture -> line map (models.js) -> curves (trace.js) + colour (flat.js) -> SVG.
//   in:  { id, buf (RGBA), w, h, key, enlarge, jpeg, opts }    key: the same picture has the same key
//   out: { id, svg, stats, ms, device, w, h }, before that any number of { id, stage, pic } and { id, progress }, or { id, error }
// opts: brush, shade ("colour" | "hatch" | "tone" | "none"), hatch, absorb, merge, smooth, toneCuts (flat.js) and
//   twice: the model reads its own lines a second time; boost: detailed places are read again enlarged (zoom.js);
//   detail: lines are kept apart or tidied by how much the picture shows there (detail.js, Curves); eyes: the eyes keep their colour blocks without Colour too (eye-colours.js); erased: which deletions stay out (shared/erase.js); clean 0-4: how much is tidied away; dark 0-5: only the darker lines
import { init, vectorize_rgba } from "../vendor/vtracer/vtracer_wasm.mjs";
import { flatDrawing } from "./colour/flat.js";
import { bilateral } from "./colour/smooth.js";
import { eyeColours, eyeWindow } from "./colour/eye-colours.js";
import { strokeMap, findEyes, joinJudge, lineDevice, retryGpu, findLids, warmUp } from "./lines/models.js";
import { darkLines, maskLineWidth, modelScale, shrinkRGBA, enlargeMap } from "./lines/model-input.js";
import { fillBlack, keepApart } from "./lines/edges.js";
import { longLines } from "./lines/vectors.js";
import { splitBlacks } from "./lines/black-blocks.js";
import { detailMap } from "./lines/detail.js";
import { detailTiles, enlarge as enlargeTile, mixer } from "./lines/zoom.js";
import { brushLines } from "./lines/ribbon.js";
import { judgedStrokes, traceLines } from "./lines/trace.js";
import { erasedAt, leaveOut } from "./shared/erase.js";

/**
 * The picture being drawn and what was worked out from it: { key, rgba, seen (JPEG noise smoothed), w, h, map (the
 * model's lines), scale, eyes, detail, reads: { kind -> { map, blacks, given } }, colour, memo, done: Map(options -> drawing) }
 */
let pic = null;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const gpuName = (device) => (device === "webgpu" ? "GPU" : "CPU");

// jpeg 0-3: how strongly compression noise is smoothed out of the copy the model reads: off, light, the default, strong
const JPEG = [null, { r: 2, sigmaColor: 18, sigmaSpace: 1.5 }, { r: 3, sigmaColor: 30, sigmaSpace: 2 }, { r: 4, sigmaColor: 45, sigmaSpace: 3 }];
// clean 0-4: every line of the map ... the tidiest (trace.js options); and for Brush the smallest patch of ink kept (px)
const CLEAN = [
  { dedupe: false, minFrac: 0, minLen: 4 },
  { coverK: 0.5, minFrac: 0.0015 },
  { coverK: 0.6, minFrac: 0.003 },
  { coverK: 1.3, minFrac: 0.012 },
  { coverK: 1.6, minFrac: 0.02 },
];

// one drawing at a time. ahead: made before PRINT is pressed, with the keys as they are; when PRINT comes meanwhile it waits
// for that work and is told its stages, unless the picture is another one by then: that work is dropped at its next stage
let turn = Promise.resolve(), newest = null;
const masks = new Map(); // what the user deleted from the picture (page/erased.js): opts.erased -> { W, H, fill, line }
self.onmessage = ({ data }) => {
  if (data.erased) { if (masks.size > 9) masks.clear(); masks.set(data.erased.id, data.erased); }
  if (data.preview) {
    let picture = null;
    try { picture = shadingPreview(data.opts); } catch (e) { console.warn("no shading preview:", e?.message || e); }
    return self.postMessage({ id: data.id, preview: picture }, picture ? [picture] : []);
  }
  newest = data;
  turn = turn.then(() => (data.warm ? warm() : work(data)));
};

/** The page has just been opened: the models are loaded before they are needed. PRINT, pressed meanwhile, waits for them. */
async function warm() {
  const tell = (m) => self.postMessage({ id: newest.id, ...m });
  try { await init(); await warmUp((p) => tell({ progress: p })); tell({ warmed: true }); }
  catch (e) { console.warn("models not loaded ahead:", e?.message || e); tell({ warmed: false }); } // (tried again at PRINT)
}

async function work({ id, buf, w, h, key, enlarge = 1, jpeg = 2, opts, ahead }) {
  const t = performance.now(), as = JSON.stringify(opts);
  // (other options: what was found in the picture still counts, only the drawing of it is dropped)
  const dropped = () => ahead && (newest.key !== key || newest.jpeg !== jpeg || (pic?.key === k && JSON.stringify(newest.opts) !== as)), k = `${key}|${jpeg}|${w}x${h}`;
  if (dropped()) return;
  const stage = (text, picture) => {
    if (dropped()) throw new Error("another picture");
    self.postMessage({ id: newest.id, stage: text, pic: picture }, picture ? [picture.rgba.buffer] : []);
  };
  const ask = { onProgress: (p) => self.postMessage({ id: newest.id, progress: p }), tick: null };
  try {
    await init();
    if (pic?.key !== k) {
      retryGpu();
      pic = await readPicture(new Uint8ClampedArray(buf), w, h, { enlarge, jpeg }, ask, stage);
      pic.key = k;
    }
    if (!pic.done.has(as)) pic.done.set(as, await draw(opts, ask, stage));
    self.postMessage({ id, ...pic.done.get(as), w, h, ms: Math.round(performance.now() - t), device: await lineDevice() });
  } catch (e) {
    self.postMessage({ id, error: String(e?.message ?? e) });
  }
}

/** A new picture: its lines as the model finds them. */
async function readPicture(rgba, w, h, { enlarge, jpeg }, ask, stage) {
  // lines too wide for the model (a small sticker enlarged by the page): it reads a smaller copy (see model-input.js)
  let scale = modelScale(maskLineWidth(darkLines(rgba, w, h, Math.round(12 * Math.max(1, enlarge))), w, h), enlarge);
  // without WebGPU a copy at most 900 px long (about 3x faster; the lines are traced at full size from the enlarged map)
  const device = await lineDevice(ask);
  if (device !== "webgpu") scale = Math.min(scale, 900 / Math.max(w, h));
  // the model reads an edge-keeping smoothed copy: JPEG blocks and ringing, which it drew as short stray lines, melt
  // away while the drawn edges stay. The colours still come from the picture itself
  const jp = JPEG[clamp(jpeg | 0, 0, 3)], seen = jp ? bilateral(rgba, w, h, jp) : rgba;
  stage("Reading the picture…", smallPicture(w, h, (i) => [seen[4 * i], seen[4 * i + 1], seen[4 * i + 2]]));
  ask.tick = (sec) => stage(`Reading the picture… ${gpuName(device)}, ${sec} s`);
  const map = await readAt(scale, seen, w, h, ask);
  return { rgba, seen, w, h, map, scale, eyes: null, detail: null, reads: {}, colour: null, memo: {}, done: new Map() };
}

/** The line model on a copy of the picture at this scale, its map at the picture's own size. */
async function readAt(scale, data, w, h, ask) {
  if (scale >= 1) return strokeMap(data, w, h, ask);
  const W = Math.max(16, Math.round(w * scale)), H = Math.max(16, Math.round(h * scale));
  return enlargeMap(await strokeMap(shrinkRGBA(data, w, h, W, H), W, H, ask), W, H, w, h);
}

/** How much there is to see in each part of the picture (detail.js), its eyes counted as full. Once per picture. */
async function pictureDetail(ask, stage) {
  if (pic.detail) return pic.detail;
  if (!pic.eyes) {
    stage("Finding the eyes…");
    try { pic.eyes = await findEyes(pic.rgba, pic.w, pic.h, ask); } catch (err) { console.warn("eyes not looked for:", err?.message || err); }
  }
  return (pic.detail = detailMap(pic.rgba, pic.w, pic.h, pic.eyes || []));
}

/** The line map the drawing is made from: as the model gave it, read twice, detailed places read enlarged. */
async function lineMap({ twice, boost }, ask, stage) {
  const { w, h } = pic;
  let map = pic.map;
  if (twice) {
    // the model reads its own map, drawn as a grey picture: joins faint, broken lines, but also draws faint texture as
    // solid lines (F1 on exact drawings fell from 96.0 to 91.8 on hard pictures, with up to twice the strokes)
    const grey = new Uint8ClampedArray(4 * w * h), device = await lineDevice(ask);
    for (let i = 0; i < w * h; i++) { grey[4 * i] = grey[4 * i + 1] = grey[4 * i + 2] = 255 - map[i]; grey[4 * i + 3] = 255; }
    stage("Reading the lines again…", inkPicture(map, w, h));
    ask.tick = (sec) => stage(`Reading the lines again… ${gpuName(device)}, ${sec} s`);
    map = await readAt(device === "webgpu" ? pic.scale : Math.min(pic.scale, 900 / Math.max(w, h)), grey, w, h, ask);
  }
  if (boost) {
    try {
      const detail = await pictureDetail(ask, stage), tiles = detailTiles(detail, w, h), mix = mixer(map, w, h, detail);
      ask.tick = null;
      for (const [i, tile] of tiles.entries()) {
        stage(`Reading the details… ${i + 1} of ${tiles.length}`);
        const e = enlargeTile(pic.seen, w, h, tile);
        mix.add(await strokeMap(e.data, e.w, e.h, ask), tile);
      }
      if (tiles.length) map = mix.done();
    } catch (err) { if (err?.message === "another picture") throw err; console.warn("eye boost not used:", err?.message || err); }
  }
  ask.tick = null;
  return fillBlack(map, pic.rgba, w, h); // bold outlines and black hair: solid, as in the picture
}

/** What Curves needs besides the line map: the big black areas set apart, and which pieces are one line. */
async function prepareCurves(read, useDetail, ask, stage) {
  const { w, h, rgba } = pic;
  if (!read.blacks) {
    await pictureDetail(ask, stage); // (finds the eyes)
    if (pic.lids === undefined) try { pic.lids = await findLids(rgba, w, h, pic.eyes || [], ask); } catch (err) { pic.lids = null; console.warn("upper lids not looked for:", err?.message || err); }
    // big black areas (black hair, a black coat) are colour blocks, not lines; strands side by side stay two lines
    read.blacks = splitBlacks(read.map, rgba, w, h, { lids: pic.lids }); // the upper lids too
    read.blacks.lines = keepApart(read.blacks.lines, w, h);
  }
  const map = read.blacks.lines, detail = useDetail ? await pictureDetail(ask, stage) : null;
  if (read.given[useDetail] !== undefined) return;
  stage("Joining the lines…", inkPicture(map, w, h));
  try {
    const t = performance.now();
    let told = 0;
    const tell = (device) => { const s = Math.floor((performance.now() - t) / 1000); if (s > told) stage(`Joining the lines… ${gpuName(device)}, ${(told = s)} s`); };
    read.given[useDetail] = await judgedStrokes(map, w, h, (read.judge = await joinJudge(rgba, map, w, h, ask, tell)), { maxCost: 0.75, detail });
  } catch (err) {
    if (err?.message === "another picture") throw err;
    console.warn("line identity model not used:", err?.message || err); // the tracer's own rule decides
    read.given[useDetail] = null;
  }
}

const readKind = ({ twice, boost }) => `${twice ? 2 : 1}${boost ? "+" : ""}`;
async function draw(opts, ask, stage) {
  const { brush, shade, twice, boost, detail = true, eyes, clean = 2, dark = 0, ...flat } = opts, { w, h, rgba } = pic, level = clamp(clean | 0, 0, 4);
  const read = (pic.reads[readKind(opts)] ??= { map: await lineMap({ twice, boost }, ask, stage), blacks: null, given: {}, traced: {} }); // given: with and without the detail map; traced: the lines as drawn
  await prepareCurves(read, detail, ask, stage);
  stage("Tracing the lines…");
  // which ink is one line is the same for both. Curves: each line one smooth even curve; Brush: each one stroke of the brush
  const long = read.traced[`${level}|${dark}|${detail}`] ??= await curves(traceLines(read.blacks.lines, rgba, w, h, { ...CLEAN[level], darkLevel: dark, detail: detail ? pic.detail : null, given: read.given[detail] }), { detail: detail ? pic.detail : null, eyes: pic.eyes || [], tidy: level > 0, judge: read.judge || null });
  const lines = !brush ? long : (long.brush ??= brushed(long, read.blacks.lines, dark, level));
  const out = masks.get(opts.erased), kept = out ? leaveOut(lines.svg, out.line, out.W, out.H, w, h) : { svg: lines.svg, gone: 0 };
  let ink = kept.svg.slice(kept.svg.indexOf('<g id="lines">')).replace(/<\/svg>\s*$/, "");
  if (eyes) await pictureDetail(ask, stage);
  const { under, blocks, cuts, manga } = shading(opts, read);
  if (manga) ink = toGrey(ink); // a black-and-white drawing: every line in its grey
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}">${under}${ink}</svg>`;
  return { svg, stats: { ...lines.stats, strokes: lines.stats.strokes - kept.gone, blocks, cuts, modelScale: pic.scale, eyes: (pic.eyes || []).map((b) => b.slice(0, 4)) } };
}

/** The traced pieces put together to long even curves, by their direction vectors (vectors.js). */
async function curves(traced, options) {
  const long = await longLines(traced.svg, pic.w, pic.h, options);
  return { svg: long.svg, lines: long.lines, stats: { ...traced.stats, strokes: long.strokes } };
}

/** The same lines as strokes of the brush, one shape each (ribbon.js). With Dark on, ink that is no line stays out. */
function brushed(long, map, dark, level) {
  const b = brushLines(long.lines, map, pic.rgba, pic.w, pic.h, { least: dark ? Infinity : [6, 9, 12, 24, 48][level] });
  return { svg: b.svg, stats: { ...long.stats, strokes: b.strokes } };
}

/** Everything under the lines: colour blocks or manga shading, the big black areas, the eyes' colour blocks. */
function shading({ brush, shade, twice: _t, boost: _b, detail: _d, clean: _c, dark: _k, eyes, ...flat }, read) {
  const out = masks.get(flat.erased), clear = (s) => (out && s ? leaveOut(s, out.fill, out.W, out.H, pic.w, pic.h).svg : s);
  const black = clear(read.blacks.svg), group = (s) => (s ? `<g id="colour-blocks">${s}</g>` : "");
  let under = "", blocks = 0, cuts, manga = false;
  if (shade === "hatch" || shade === "tone") {
    // over the blacks: solid black, hatching or screentone
    const m = mangaShading({ ...flat, shade });
    under = group(toGrey(black)) + m.svg; cuts = m.cuts; manga = true;
  } else if (shade === "colour") {
    // one group (a Desmos folder): the flat colours at their own scale, then the solid blacks over them
    const c = flatColours({ ...flat, shade, linesApart: !!brush });
    under = black ? group(c.svg.replace(' id="colour-blocks"', "") + black) : c.svg;
    blocks = c.svg ? c.blocks + (black ? read.blacks.count : 0) : 0;
  } else under = group(black);
  if (eyes && shade !== "colour" && pic.eyes?.length) {
    const blocks = clear(eyeBlocks(flat));
    if (blocks) under += `<g id="eyes">${blocks}</g>`;
  }
  const lids = clear(read.blacks.lids);
  if (lids) under += `<g id="lids">${lids}</g>`; // the upper lids over it all
  return { under, blocks, cuts, manga };
}

/** The colour blocks of the eyes, made as Colour makes them. Kept while the colour options stay. */
function eyeBlocks({ hatch: _h, toneCuts: _u, erased: _e, ...o }) {
  const key = JSON.stringify(o), { w, h, rgba, map } = pic;
  if (pic.eyeBlocks?.key === key) return pic.eyeBlocks.svg;
  let svg = "";
  for (const box of pic.eyes) {
    const [x0, y0, x1, y1] = eyeWindow(box, w, h), W = x1 - x0, H = y1 - y0;
    if (W < 16 || H < 16) continue;
    const data = new Uint8ClampedArray(4 * W * H), lines = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) { const from = (y0 + y) * w + x0; data.set(rgba.subarray(4 * from, 4 * (from + W)), 4 * y * W); lines.set(map.subarray(from, from + W), y * W); }
    svg += eyeColours(flatDrawing(data, W, H, lines, vectorize_rgba, { ...o, shade: "colour" }).svg, box, x0, y0);
  }
  pic.eyeBlocks = { key, svg };
  return svg;
}

/** The shading alone as a picture, while its curve is dragged on the page: null when there is no drawing yet. */
function shadingPreview(opts) {
  const read = pic?.reads[readKind(opts)];
  if (!read?.blacks) return null;
  const { w, h } = pic, k = Math.min(1, 1600 / Math.max(w, h)), canvas = new OffscreenCanvas(Math.round(w * k), Math.round(h * k)), x = canvas.getContext("2d");
  let at = [1, 1];
  for (const [tag] of shading(opts, read).under.matchAll(/<(?:g|path)\b[^>]*>/g)) {
    const a = (name) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];
    if (tag.startsWith("<g")) { const s = a("transform")?.match(/scale\(([\d.]+) ([\d.]+)\)/); at = s ? [+s[1], +s[2]] : [1, 1]; continue; }
    const shape = new Path2D(a("d")), move = a("transform")?.match(/translate\(([-\d.]+)[ ,]+([-\d.]+)\)/);
    x.setTransform(k * at[0], 0, 0, k * at[1], 0, 0);
    if (move) x.translate(+move[1], +move[2]);
    if (a("fill") !== "none") { x.fillStyle = a("fill") || "#000"; x.fill(shape, a("fill-rule") || "nonzero"); }
    if (a("stroke") && a("stroke") !== "none") { x.strokeStyle = a("stroke"); x.lineWidth = +a("stroke-width") || 1; x.lineCap = a("stroke-linecap") || "butt"; x.stroke(shape); }
  }
  return canvas.transferToImageBitmap();
}

/** Colours as greys of the same lightness. */
const toGrey = (svg) => svg.replace(/(stroke|fill)="#([0-9a-fA-F]{6})"/g, (_, k, hex) => {
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)), v = Math.round(0.299 * r + 0.587 * g + 0.114 * b).toString(16).padStart(2, "0");
  return `${k}="#${v}${v}${v}"`;
});

/** Hatching or screentone and the solid blacks: { svg, cuts: the Shading curve used }. */
function mangaShading(o) {
  const c = shadingCopy(), r = flatDrawing(c.data, c.W, c.H, c.lines, vectorize_rgba, { ...o, erased: erasedCopy(o, c), toneScale: c.k, memo: pic.memo });
  const inner = r.svg.slice(r.svg.indexOf(">") + 1, r.svg.lastIndexOf("</svg>"));
  return { svg: c.k < 1 ? inner.replace(/<g /g, `<g transform="${c.scale}" `) : inner, cuts: r.cuts };
}

/**
 * The picture and its line map for the shading: a smaller copy (long side at most 800 px: several times faster). The
 * shading only lies under the lines; it is scaled back up in the SVG.
 */
function shadingCopy() {
  if (pic.copy) return pic.copy;
  const { w, h, rgba, map } = pic, k = Math.min(1, 800 / Math.max(w, h));
  if (k === 1) return (pic.copy = { data: rgba, lines: map, W: w, H: h, k });
  const W = Math.max(16, Math.round(w * k)), H = Math.max(16, Math.round(h * k)), lines = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) lines[y * W + x] = map[Math.min(h - 1, Math.floor((y + 0.5) / k)) * w + Math.min(w - 1, Math.floor((x + 0.5) / k))];
  return (pic.copy = { data: shrinkRGBA(rgba, w, h, W, H), lines, W, H, k, scale: `scale(${(w / W).toFixed(5)} ${(h / H).toFixed(5)})` });
}

/** The flat colour blocks, as one group. Kept while the colour options stay. */
const erasedCopy = ({ erased }, { W, H }) => { const m = masks.get(erased); return m ? erasedAt(m.fill, m.W, m.H, W, H) : null; };
function flatColours(o) {
  const key = JSON.stringify(o), c = shadingCopy();
  if (pic.colour?.key === key) return pic.colour;
  const r = flatDrawing(c.data, c.W, c.H, c.lines, vectorize_rgba, { ...o, erased: erasedCopy(o, c), memo: pic.memo }), g = r.svg.match(/<g id="colour-blocks">([\s\S]*?)<\/g>/)?.[1];
  const svg = g === undefined ? "" : `<g id="colour-blocks"${c.k < 1 ? ` transform="${c.scale}"` : ""}>${g}</g>`;
  return (pic.colour = { key, svg, blocks: r.blocks });
}

/**
 * One stage's result as a small picture for the page to show while the next stage runs (long side at most 800 px;
 * each small pixel keeps the darkest pixel of its block, so thin lines survive the shrink). px(i) -> [r, g, b].
 */
function smallPicture(w, h, px) {
  const s = Math.min(1, 800 / Math.max(w, h)), W = Math.max(1, Math.round(w * s)), H = Math.max(1, Math.round(h * s));
  const out = new Uint8ClampedArray(4 * W * H);
  for (let Y = 0; Y < H; Y++) for (let X = 0; X < W; X++) {
    const y0 = Math.floor(Y / s), y1 = Math.min(h, Math.max(y0 + 1, Math.floor((Y + 1) / s)));
    const x0 = Math.floor(X / s), x1 = Math.min(w, Math.max(x0 + 1, Math.floor((X + 1) / s)));
    let best = null, bl = Infinity;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const c = px(y * w + x), l = c[0] + c[1] + c[2]; if (l < bl) { bl = l; best = c; } }
    const o = 4 * (Y * W + X); out[o] = best[0]; out[o + 1] = best[1]; out[o + 2] = best[2]; out[o + 3] = 255;
  }
  return { W, H, w, h, rgba: out };
}
const inkPicture = (map, w, h) => smallPicture(w, h, (i) => { const v = 255 - map[i]; return [v, v, v]; });
