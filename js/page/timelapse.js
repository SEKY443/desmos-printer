// Time-lapse video of what the graph screen shows, made in the browser: the lines are sketched stroke by stroke, then
// the colour (or hatching, screentone) is laid in underneath, the lines staying on top; the finished picture holds for
// a moment at the end. It uses the screen's own drawing (graph.js items: the exported equations, with any edits) and
// its grid setting, framed so the whole drawing is in view (the frame shaped like the drawing, 9:16 to 16:9).
// Frames are drawn on a canvas and encoded with WebCodecs (VideoEncoder) into MP4 or WebM, each frame with its own
// timestamp: the video never depends on how fast the page runs. Browsers without WebCodecs fall back to recording the
// canvas in real time (MediaRecorder).
// With `equations` (the expressions of the drawing) a strip below shows, step by step, what is drawn and its function.
//   makeGraphTimelapse(view, { seconds, lead, fps, size, equations, onProgress }) -> Promise<{ blob, type, ext }>
// The drawing is accumulated on two layer canvases, so each frame only adds its new pieces (cost grows with the
// number of pieces, not with pieces x frames).

import { paintGraphPaper } from "./graph.js";
import { equationPanel } from "./equation-panel.js";

const TYPES = [["video/mp4;codecs=avc1", "mp4"], ["video/webm;codecs=vp9", "webm"], ["video/webm", "webm"], ["video/mp4", "mp4"]];

/** A promise that rejects after ms if p has not settled. */
function withTimeout(p, ms, message) {
  let t;
  return Promise.race([p, new Promise((_, reject) => { t = setTimeout(() => reject(new Error(message)), ms); })]).finally(() => clearTimeout(t));
}

/**
 * The screen's pieces in drawing order: { lines, colour }. The line layer (its folder: curves and brush strokes) is
 * sketched first; everything else is the shading laid in after it: colour blocks, hatching, screentone, solid black.
 * A drawing without a line folder (an uploaded SVG, the AI engine) goes by kind: fills are colour, the rest lines.
 */
export function splitLayers(items, eyes = []) {
  const lines = [], colour = [], layered = items.some((it) => it.line);
  for (const it of items) (layered ? it.line || it.lid || it.kind === "text" : it.kind !== "fill") ? lines.push(it) : colour.push(it);
  // the sketch starts with the long lines (outlines, strands) and ends with the short bits: in the order the tracer
  // made them, specks and small ink dots came first and the start looked like scattered colour (sort is stable)
  const extent = new Map(lines.map((it) => { const b = itemBounds([it]); return [it, b ? Math.hypot(b.right - b.left, b.top - b.bottom) : 0]; }));
  lines.sort((a, b) => extent.get(b) - extent.get(a));
  return { lines: humanOrder(strokeOrder(lines), eyes), colour };
}

/**
 * Strokes in the order an artist inks them (from process videos and artists' guides, checked 2026-12-20: Art Rocket
 * "Tips for Drawing Digital Anime Line Art" by Eridey, "Anime Hair Tutorial" by Laovaan, YouTube chapters of
 * line-art and colouring process videos): one area at a time, starting with the face (the upper middle of the
 * drawing) and moving to the nearest area next; in each area the big outer shapes first, then the inner lines and
 * small details; each stroke from its upper end down (hair from root to tip), a level one from left to right.
 * Input: pieces already chained stroke by stroke (strokeOrder), each with its source stroke in it.src. Pieces get
 * it.stroke (the stroke's number in drawing order).
 * eyes: boxes [x0, y0, x1, y1] round the eyes, when the page found them: those are drawn first, one after the other, the
 * upper lid before what is under it.
 */
export function humanOrder(pieces, eyes = []) {
  if (pieces.length < 3) return pieces;
  // pieces without points (text labels) keep their order and come last
  const loose = pieces.filter((it) => !it.pts || !it.pts.length);
  if (loose.length === pieces.length) return pieces;
  pieces = pieces.filter((it) => it.pts && it.pts.length);
  const strokes = [];
  for (const it of pieces) {
    const key = it.kind === "text" || it.src === undefined ? null : it.src;
    const last = strokes[strokes.length - 1];
    if (key !== null && last && last.key === key) last.pieces.push(it); else strokes.push({ key, pieces: [it] });
  }
  let left = Infinity, right = -Infinity, bottom = Infinity, top = -Infinity;
  for (const st of strokes) {
    const pts = st.pieces.flatMap((it) => it.pts);
    let len = 0, sx = 0, sy = 0;
    for (let j = 1; j < pts.length; j++) len += Math.hypot(pts[j][0] - pts[j - 1][0], pts[j][1] - pts[j - 1][1]);
    for (const [x, y] of pts) { sx += x; sy += y; left = Math.min(left, x); right = Math.max(right, x); bottom = Math.min(bottom, y); top = Math.max(top, y); }
    Object.assign(st, { len, c: [sx / pts.length, sy / pts.length], a: pts[0], b: pts[pts.length - 1] });
  }
  const d2 = (p, q) => (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2;
  // which strokes are an eye's: in its box (with a little room for the lashes), and no longer than it (hair falls across)
  const boxes = eyes.map(([x0, y0, x1, y1]) => { const m = 0.2 * (x1 - x0); return [x0 - m, y0 - m, x1 + m, y1 + 1.5 * m]; }).sort((p, q) => p[0] - q[0]);
  const eyeOf = (st) => boxes.findIndex(([x0, y0, x1, y1]) => st.c[0] >= x0 && st.c[0] <= x1 && st.c[1] >= y0 && st.c[1] <= y1 && (st.pieces[0].lid || Math.max(...[0, 1].map((k) => { const v = st.pieces.flatMap((it) => it.pts.map((p) => p[k])); let lo = Infinity, hi = -Infinity; for (const x of v) { lo = Math.min(lo, x); hi = Math.max(hi, x); } return hi - lo; })) <= x1 - x0));
  const inEye = boxes.map(() => []), others = [];
  for (const st of strokes) { const k = eyeOf(st); (k < 0 ? others : inEye[k]).push(st); }
  const drawnEyes = inEye.filter((e) => e.length);
  strokes.length = 0; strokes.push(...others);
  // areas: k-means of the strokes' centres, k growing slowly with the number of strokes
  const K = strokes.length ? Math.max(1, Math.min(10, Math.round(Math.sqrt(strokes.length) / 2))) : 0;
  let cent = Array.from({ length: K }, (_, i) => strokes[Math.floor(((i + 0.5) / K) * strokes.length)].c.slice());
  for (let it = 0; it < 12; it++) {
    const acc = cent.map(() => [0, 0, 0]);
    for (const st of strokes) {
      let bi = 0, bd = Infinity;
      cent.forEach((c, i) => { const d = d2(c, st.c); if (d < bd) { bd = d; bi = i; } });
      st.area = bi; acc[bi][0] += st.c[0] * st.len; acc[bi][1] += st.c[1] * st.len; acc[bi][2] += st.len;
    }
    cent = cent.map((c, i) => (acc[i][2] ? [acc[i][0] / acc[i][2], acc[i][1] / acc[i][2]] : c));
  }
  // the first area: the one nearest the upper middle (where a portrait's face is); then always the nearest one left
  const anchor = drawnEyes.length ? [0, 1].map((k) => drawnEyes.reduce((a, e) => a + e[0].c[k], 0) / drawnEyes.length) : [(left + right) / 2, top - 0.3 * (top - bottom)];
  const areaOrder = [], seen = new Set();
  let at = anchor;
  while (areaOrder.length < K) {
    let bi = -1, bd = Infinity;
    cent.forEach((c, i) => { if (!seen.has(i) && strokes.some((st) => st.area === i)) { const d = d2(c, at); if (d < bd) { bd = d; bi = i; } } });
    if (bi < 0) break;
    seen.add(bi); areaOrder.push(bi); at = cent[bi];
  }
  // in an area: the long strokes (outlines) first, then the rest; each tier chained nearest-next from the pen
  const out = [];
  let pen = anchor;
  for (const mine of [...drawnEyes, ...areaOrder.map((a) => strokes.filter((st) => st.area === a))]) {
    const rest = mine.filter((st) => !st.pieces[0].lid), maxLen = Math.max(...rest.map((st) => st.len));
    for (const tier of [mine.filter((st) => st.pieces[0].lid), rest.filter((st) => st.len >= 0.35 * maxLen), rest.filter((st) => st.len < 0.35 * maxLen)]) {
      const rest = new Set(tier);
      while (rest.size) {
        let best = null, bd = Infinity;
        for (const st of rest) { const d = Math.min(d2(pen, st.a), d2(pen, st.b)); if (d < bd) { bd = d; best = st; } }
        best ??= rest.values().next().value;
        rest.delete(best);
        // from the upper end (y up in maths units); a level stroke from its left end
        const dx = best.b[0] - best.a[0], dy = best.b[1] - best.a[1];
        const flip = Math.abs(dy) >= 0.3 * Math.abs(dx) ? dy > 0 : dx < 0;
        const seq = flip ? best.pieces.slice().reverse().map((it) => (it.pts ? { ...it, pts: it.pts.slice().reverse() } : it)) : best.pieces;
        const n = out.length ? out[out.length - 1].stroke + 1 : 0;
        for (const it of seq) out.push(it === best.pieces[0] && seq.length === 1 ? Object.assign(it, { stroke: n }) : { ...it, stroke: n });
        const lastPts = seq[seq.length - 1].pts;
        pen = lastPts ? lastPts[lastPts.length - 1] : pen;
      }
    }
  }
  return out.concat(loose);
}

/**
 * Colour in the order a painter lays it in: the flat base colours first (big areas, largest first), then the
 * shadows (darker than the middle, lighter ones first, the deepest last), then the highlights (the lightest last).
 * The video repaints everything in the drawing's own order at the end, so what overlaps comes out right.
 * The pieces of one source shape (it.src) stay together. svgOrder: an uploaded SVG, its shapes in their own order, back to front.
 */
export function colourOrder(items, { svgOrder = false } = {}) {
  if (svgOrder) return items.map((it, i) => ({ it, k: it.src ?? i })).sort((a, b) => a.k - b.k).map((e) => e.it);
  // by colour (a painter lays one colour at a time: the blocks are strips, and strip by strip in area order looked
  // like a barcode): the base colours (the big total areas, largest first), then the shadow colours (lighter
  // first, the deepest last), then the highlights (the lightest last); one colour is brushed in from left to right
  const groups = new Map();
  for (const it of items) {
    const p = it.pts || [];
    let area = 0, x = 0;
    for (let j = 0; j < p.length; j++) { const [x0, y0] = p[j], [x1, y1] = p[(j + 1) % p.length]; area += x0 * y1 - x1 * y0; x += x0; }
    const hex = /^#[0-9a-f]{6}$/i.test(it.color || "") ? it.color.toLowerCase() : "#808080";
    if (!groups.has(hex)) { const [r, g, b] = [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16)); groups.set(hex, { lum: 0.299 * r + 0.587 * g + 0.114 * b, area: 0, items: [] }); }
    const gr = groups.get(hex);
    gr.area += Math.abs(area) / 2; gr.items.push({ it, x: p.length ? x / p.length : 0 });
  }
  const gs = [...groups.values()];
  if (!gs.length) return items;
  const total = gs.reduce((a, g) => a + g.area, 0), bySize = gs.slice().sort((a, b) => b.area - a.area);
  const base = new Set();
  let acc = 0;
  for (const g of bySize) { if (acc >= 0.7 * total && base.size) break; base.add(g); acc += g.area; }
  const rest = gs.filter((g) => !base.has(g)), mid = rest.length ? rest.map((g) => g.lum).sort((a, b) => a - b)[rest.length >> 1] : 0;
  const order = [...bySize.filter((g) => base.has(g)), ...rest.filter((g) => g.lum <= mid).sort((a, b) => b.lum - a.lum), ...rest.filter((g) => g.lum > mid).sort((a, b) => a.lum - b.lum)];
  return order.flatMap((g) => {
    const shapes = new Map(); // a source shape -> its pieces and where they start
    for (const e of g.items) { const k = e.it.src ?? e, s = shapes.get(k); if (s) { s.pieces.push(e); s.x = Math.min(s.x, e.x); } else shapes.set(k, { x: e.x, pieces: [e] }); }
    return [...shapes.values()].sort((a, b) => a.x - b.x).flatMap((s) => s.pieces.sort((a, b) => a.x - b.x).map((e) => e.it));
  });
}

/** Where each shape of a colourOrder ends: [index after its last piece, ...]. The video lays in whole shapes, never a part. */
export function shapeEnds(seq) {
  const ends = [];
  seq.forEach((it, i) => { const next = seq[i + 1]; if (!next || it.src === undefined || next.src !== it.src || next.color !== it.color) ends.push(i + 1); });
  return ends;
}

/**
 * Line pieces in the order a hand would draw them: the pieces of one source stroke (it.src, the SVG path they came
 * from) one after another, chained end to start (a stroke's lines and parabolas sit in different list expressions,
 * so their list order is not the stroke's order), each turned to run on from the last; strokes in the order given
 * (longest first). Pieces without a source are strokes of their own.
 */
export function strokeOrder(lines) {
  const groups = new Map(), out = [];
  lines.forEach((it, i) => { const k = it.kind === "text" || it.src === undefined ? `#${i}` : `s${it.src}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(it); });
  const d2 = (p, q) => (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2;
  for (const g of groups.values()) {
    if (g.length === 1 || !g.every((it) => it.pts && it.pts.length)) { out.push(...g); continue; }
    // start at the piece whose start is farthest from every other piece's ends (a stroke end), then chain on
    const ends = (it) => [it.pts[0], it.pts[it.pts.length - 1]];
    let start = 0, best = -1;
    g.forEach((it, i) => {
      const [a, b] = ends(it);
      for (const p of [a, b]) {
        let near = Infinity;
        g.forEach((o, j) => { if (j !== i) for (const q of ends(o)) near = Math.min(near, d2(p, q)); });
        if (near > best) { best = near; start = i; }
      }
    });
    const used = new Set([start]);
    let cur = g[start];
    { const [a, b] = ends(cur); let nb = Infinity, na = Infinity; g.forEach((o, j) => { if (j !== start) for (const q of ends(o)) { nb = Math.min(nb, d2(b, q)); na = Math.min(na, d2(a, q)); } }); if (na < nb) cur = { ...cur, pts: cur.pts.slice().reverse() }; }
    out.push(cur);
    while (used.size < g.length) {
      const tail = cur.pts[cur.pts.length - 1];
      let pick = -1, rev = false, bd = Infinity;
      g.forEach((o, j) => { if (used.has(j)) return; const [a, b] = ends(o); const da = d2(tail, a), db = d2(tail, b); if (da < bd) { bd = da; pick = j; rev = false; } if (db < bd) { bd = db; pick = j; rev = true; } });
      used.add(pick);
      cur = rev ? { ...g[pick], pts: g[pick].pts.slice().reverse() } : g[pick];
      out.push(cur);
    }
  }
  return out;
}

/**
 * How long the video is, in steps of 5 s (as the Length dial). strokes: Curves, where the pen is watched going from point
 * to point: about 10 strokes a second, 20 to 90 s. Otherwise about 1 s for 200 pieces on top of 3 s, 10 to 30 s.
 */
export function timelapseSeconds(pieces, strokes = 0) {
  const s = strokes ? Math.max(20, Math.min(90, strokes / 10)) : Math.max(10, Math.min(30, 3 + pieces / 200));
  return 5 * Math.round(s / 5);
}

/** How the time is shared out: { sketch, line, colour } as parts of the whole; the rest holds the finished picture. */
export function timelapseShares({ seconds, lines, colour, brush }) {
  const sketch = brush && lines > 10 ? 0.08 : 0, hold = Math.min(0.1, 4 / seconds);
  // a few filled patches (the eyelids of a line drawing) do not take the time a coloured picture needs
  const col = !colour ? 0 : !lines ? 0.9 : Math.min(0.37, 0.04 + colour / (colour + lines));
  return { sketch, line: lines ? 1 - hold - sketch - col : 0, colour: col };
}


/** Frames of empty graph before the drawing starts (0 to 30 s; anything else counts as none). */
export function leadFrames(lead, fps) { return Math.round(Math.max(0, Math.min(30, Number(lead) || 0)) * fps); }

const hasCodecs = () => typeof VideoEncoder !== "undefined" && typeof VideoFrame !== "undefined";
const hasRecorder = () => typeof MediaRecorder !== "undefined" && typeof HTMLCanvasElement.prototype.captureStream === "function" &&
  TYPES.some(([t]) => MediaRecorder.isTypeSupported(t));
export function timelapseSupported() { return hasCodecs() || hasRecorder(); }

/**
 * Encode the frames with WebCodecs, timestamps from the frame number. H.264 into MP4 first (plays everywhere,
 * QuickTime and Safari included); VP9 / VP8 into WebM where the browser has no H.264 encoder.
 */
async function encodeWebm(W, H, total, fps, drawFrame, onProgress) {
  let config = null;
  // H.264 Baseline level 4.0 first: Baseline has no B-frames by definition (hardware encoders such as macOS
  // VideoToolbox add B-frames to Main/High, and frames out of display order made some players stall); then Main, High
  for (const [codec, id] of [["avc1.42e028", "mp4"], ["avc1.4d0028", "mp4"], ["avc1.640028", "mp4"], ["vp09.00.10.08", "V_VP9"], ["vp8", "V_VP8"]]) {
    const c = { codec, width: W, height: H, bitrate: 6e6, framerate: fps, ...(id === "mp4" ? { avc: { format: "avc" } } : {}) };
    try { if ((await VideoEncoder.isConfigSupported(c)).supported) { config = { c, id }; break; } } catch { /* next */ }
  }
  if (!config) return null;
  const chunks = [];
  let failed = null, avcC = null;
  const enc = new VideoEncoder({
    output: (chunk, meta) => {
      if (meta?.decoderConfig?.description && !avcC) avcC = new Uint8Array(meta.decoderConfig.description instanceof ArrayBuffer ? meta.decoderConfig.description : meta.decoderConfig.description.buffer.slice(0));
      const data = new Uint8Array(chunk.byteLength); chunk.copyTo(data); chunks.push({ data, key: chunk.type === "key", ms: chunk.timestamp / 1000, us: chunk.timestamp });
    },
    error: (e) => { failed = e; },
  });
  enc.configure(config.c);
  let rested = performance.now();
  try {
    for (let f = 0; f < total; f++) {
      const canvas = drawFrame(f);
      const frame = new VideoFrame(canvas, { timestamp: Math.round((f * 1e6) / fps), duration: Math.round(1e6 / fps) });
      enc.encode(frame, { keyFrame: f % (2 * fps) === 0 });
      frame.close();
      // back-pressure with a time limit: some hardware encoders hold frames until asked, so after 1 s of a full
      // queue the encoder is flushed; a flush that does not come back in 5 s gives up (the caller falls back)
      if (enc.encodeQueueSize > 8) {
        const t0 = performance.now();
        while (enc.encodeQueueSize > 8 && performance.now() - t0 < 1000) await new Promise((r) => { const to = setTimeout(r, 50); enc.addEventListener("dequeue", () => { clearTimeout(to); r(); }, { once: true }); });
        if (enc.encodeQueueSize > 8) await withTimeout(enc.flush(), 5000, "the video encoder stopped responding");
      }
      if (performance.now() - rested > 40) { onProgress(f / total); await new Promise((r) => setTimeout(r, 0)); rested = performance.now(); } // the page stays alive
      if (failed) throw failed;
    }
    await withTimeout(enc.flush(), 10000, "the video encoder did not finish");
  } finally {
    if (enc.state !== "closed") enc.close();
  }
  if (config.id === "mp4") {
    if (!avcC) throw new Error("the H.264 encoder gave no decoder configuration");
    const { mp4 } = await import("./mp4.js");
    return { blob: mp4(chunks, { width: W, height: H, fps, avcC }), type: "video/mp4", ext: "mp4" };
  }
  const { webm } = await import("./webm.js");
  return { blob: webm(chunks, { width: W, height: H, codecId: config.id, fps }), type: "video/webm", ext: "webm" };
}

/** The extent of the pieces in maths units { left, right, bottom, top } (null when there is nothing to see). */
export function itemBounds(items) {
  let left = Infinity, right = -Infinity, bottom = Infinity, top = -Infinity;
  for (const it of items) for (const [x, y] of it.pts || [[it.x, it.y]]) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (x < left) left = x; if (x > right) right = x; if (y < bottom) bottom = y; if (y > top) top = y;
  }
  return left <= right && bottom <= top ? { left, right, bottom, top } : null;
}

/**
 * The video frame for a drawing: the whole drawing in view with a margin, the frame's shape following the drawing's
 * (between 9:16 and 16:9). b: maths bounds; size: the long side in px. Returns { W, H, P (px per unit), cx, cy }.
 */
export function videoFrame(b, size, margin = 0.06) {
  const bw = Math.max(1e-6, b.right - b.left) * (1 + 2 * margin), bh = Math.max(1e-6, b.top - b.bottom) * (1 + 2 * margin);
  const ar = Math.max(9 / 16, Math.min(16 / 9, bw / bh));
  // even pixel sizes: video encoders want them
  const W = 2 * Math.round((ar >= 1 ? size : size * ar) / 2), H = 2 * Math.round((ar >= 1 ? size / ar : size) / 2);
  return { W, H, P: Math.min(W / bw, H / bh), cx: (b.left + b.right) / 2, cy: (b.bottom + b.top) / 2 };
}

/**
 * The video of graph screen `view` (a GraphView): its pieces and grid, framed so the whole drawing is in view (not the
 * screen's current pan and zoom). size: the video's long side in px. equations: the drawing's expressions, to show each
 * step's function below it (null: the drawing alone); eyes: where they are (they are drawn first); lead: so many seconds of empty graph (and empty function rows) first, on top of `seconds`; pace: 10 = each one flashes by as it is drawn, below that so many a second; rows: at once.
 */
export async function makeGraphTimelapse(view, { seconds = 0, lead = 0, fps = 30, size = 1080, equations = null, pace = 10, rows = 4, eyes = [], onProgress = () => {} } = {}) {
  const b = itemBounds(view.items) || view.home;
  const { W, H, P, cx, cy } = videoFrame(b, size);
  // line widths and label sizes are screen px: k keeps them in proportion to the drawing as the fitted screen shows it
  const w = view.el.clientWidth || 600, h = view.el.clientHeight || 400;
  const k = P / Math.min(w / (b.right - b.left || 1), h / (b.top - b.bottom || 1));
  const ox = W / 2 - cx * P, oy = H / 2 + cy * P;
  const X = (x) => ox + x * P, Y = (y) => oy - y * P;
  const { lines, colour } = splitLayers(view.items, eyes);
  // Curves is watched line by line; Brush (its lines are filled shapes) as a whole
  const brush = lines.filter((it) => it.kind === "fill").length > lines.length / 2, strokes = new Set(lines.map((it, i) => it.stroke ?? i)).size;
  seconds ||= timelapseSeconds(colour.length + lines.length, brush ? 0 : strokes); // 0: by how much there is to draw
  const mk = () => { const c = document.createElement("canvas"); c.width = W; c.height = H; return c; };
  const out = mk(), colourCv = mk(), lineCv = mk(), paperCv = mk();
  const panel = equations ? equationPanel(equations, { width: W, k: W / 720, rows }) : null, fullH = H + (panel?.height || 0);
  if (panel) out.height = fullH;
  const octx = out.getContext("2d"), cctx = colourCv.getContext("2d"), lctx = lineCv.getContext("2d");
  paintGraphPaper(paperCv.getContext("2d"), W, H, ox, oy, P, k, view.grid);
  // one piece, as the screen draws it (line widths are screen px: scaled with the video)
  const paint = (ctx, it) => {
    if (it.kind === "text") {
      ctx.globalAlpha = 1; ctx.font = `${Math.round(16 * it.size * k)}px Arial, Helvetica, sans-serif`;
      ctx.fillStyle = it.color; ctx.textBaseline = "middle"; ctx.textAlign = it.side === "left" ? "right" : "left";
      ctx.fillText(it.text, X(it.x) + (it.side === "left" ? -6 : 6) * k, Y(it.y));
      return;
    }
    ctx.beginPath();
    it.pts.forEach(([x, y], j) => (j ? ctx.lineTo(X(x), Y(y)) : ctx.moveTo(X(x), Y(y))));
    ctx.lineCap = ctx.lineJoin = "round";
    if (it.kind === "fill") {
      ctx.closePath(); ctx.globalAlpha = Math.max(0, Math.min(1, it.fillOpacity)); ctx.fillStyle = it.color; ctx.fill();
      if (it.fillOpacity >= 1 && !(it.lineOpacity > 0)) { ctx.strokeStyle = it.color; ctx.lineWidth = 0.75 * k; ctx.stroke(); } // no seams between strips
    }
    if (it.lineOpacity > 0 && it.lineWidth > 0) { ctx.globalAlpha = Math.max(0, Math.min(1, it.lineOpacity)); ctx.strokeStyle = it.color; ctx.lineWidth = it.lineWidth * k; ctx.stroke(); }
    ctx.globalAlpha = 1;
  };

  const total = Math.max(2, Math.round(seconds * fps)), blank = leadFrames(lead, fps);
  // a light sketch (Brush only), inking the lines, laying in the colour, holding the finished picture
  const share = timelapseShares({ seconds, lines: lines.length, colour: colour.length, brush });
  const sketchFrames = Math.round(total * share.sketch), lineFrames = Math.round(total * share.line), colourFrames = Math.round(total * share.colour);
  const colourSeq = colourOrder(colour, { svgOrder: !view.items.some((it) => it.line) }), ends = shapeEnds(colourSeq); // (no line folder: an uploaded SVG)
  let li = 0, ci = 0;
  // the sketch: the longest strokes, thin and light, drawn quickly in the inking order; it fades out as colour comes
  const sketchCv = mk(), sctx = sketchCv.getContext("2d");
  const longest = lines.filter((it) => it.pts).map((it) => [it, it.pts.reduce((a, p, j) => (j ? a + Math.hypot(X(p[0]) - X(it.pts[j - 1][0]), Y(p[1]) - Y(it.pts[j - 1][1])) : 0), 0)]);
  const cut = longest.map((x) => x[1]).sort((a, b) => b - a)[Math.floor(longest.length * 0.3)] || 0;
  const sketch = !sketchFrames ? [] : longest.filter((x) => x[1] >= cut).map(([it]) => ({ ...it, kind: "stroke", color: "#7f9fc4", lineOpacity: 0.55, lineWidth: 1.2 }));
  let si = 0;
  // the lines are drawn by length, not by count: each frame adds an equal length of pen travel, so a long stroke grows
  // from its start over several frames and the piece being drawn shows only its drawn part
  const plen = lines.map((it) => { let l = 0; if (it.pts) for (let j = 1; j < it.pts.length; j++) l += Math.hypot(X(it.pts[j][0]) - X(it.pts[j - 1][0]), Y(it.pts[j][1]) - Y(it.pts[j - 1][1])); return Math.max(1, l); });
  // pen time: each stroke costs its length plus a short lift between strokes; within a stroke the pen eases in and
  // out (slow start and end, faster middle)
  const strokeOf = lines.map((it, i) => (it.stroke ?? i));
  const sLen = new Map();
  plen.forEach((l, i) => sLen.set(strokeOf[i], (sLen.get(strokeOf[i]) || 0) + l));
  const lens = [...sLen.values()].sort((a, b) => a - b), lift = 0.25 * (lens[lens.length >> 1] || 1);
  const sStart = new Map(); // stroke -> pen time at which it starts (after its lift)
  let tAcc = 0;
  for (const [s, l] of sLen) { tAcc += lift; sStart.set(s, tAcc); tAcc += l; }
  const lineTotal = tAcc;
  const ease = (u) => u * u * (3 - 2 * u);
  let drawnLen = 0, partial = null;
  const prefix = (it, len) => {
    const pts = [it.pts[0]];
    let acc = 0;
    for (let j = 1; j < it.pts.length; j++) {
      const [x0, y0] = it.pts[j - 1], [x1, y1] = it.pts[j], l = Math.hypot(X(x1) - X(x0), Y(y1) - Y(y0));
      if (acc + l >= len) { const t = l ? (len - acc) / l : 0; pts.push([x0 + (x1 - x0) * t, y0 + (y1 - y0) * t]); break; }
      acc += l; pts.push(it.pts[j]);
    }
    return { ...it, pts };
  };

  // the length of a stroke drawn by pen time t (eased within the stroke)
  const drawnOf = (s, t) => { const t0 = sStart.get(s), l = sLen.get(s); if (t <= t0) return 0; if (t >= t0 + l) return l; return ease((t - t0) / l) * l; };
  let sketchAlpha = 1, repainted = false, shownOf = null, shownTo = 0; // shown*: how far the strip below has come
  const frame = (n) => {
    const f = n - blank; // the drawing's own frame number; below 0 the graph is still empty
    if (f < 0) { octx.drawImage(paperCv, 0, 0); panel?.draw(octx, H); return; }
    if (f < sketchFrames) {
      const to = Math.round(((f + 1) / sketchFrames) * sketch.length);
      while (si < to) paint(sctx, sketch[si++]);
    } else if (f < sketchFrames + lineFrames) {
      while (si < sketch.length) paint(sctx, sketch[si++]);
      // Curves: the first strokes slowly, so that each is seen going from its start to its end, then gradually faster
      const u = (f - sketchFrames + 1) / lineFrames, t = (brush ? u : 0.15 * u + 0.85 * u ** 1.7) * lineTotal;
      partial = null;
      // whole pieces of the strokes reached, then the part of the piece the pen is on
      while (li < lines.length) {
        const s = strokeOf[li];
        const doneInStroke = drawnOf(s, t), startInStroke = pieceStart(li);
        if (doneInStroke >= startInStroke + plen[li] - 1e-6) { paint(lctx, lines[li]); drawnLen += plen[li]; li++; continue; }
        if (doneInStroke > startInStroke && lines[li].pts) partial = prefix(lines[li], doneInStroke - startInStroke);
        break;
      }
    } else if (partial || li < lines.length) { while (li < lines.length) paint(lctx, lines[li++]); partial = null; }
    else if (f < sketchFrames + lineFrames + colourFrames) {
      const g = f - sketchFrames - lineFrames, to = ends[Math.round(((g + 1) / colourFrames) * ends.length) - 1] || 0;
      while (ci < to) paint(cctx, colourSeq[ci++]);
      sketchAlpha = Math.max(0, 1 - (g + 1) / Math.max(1, colourFrames * 0.4));
      if (ci >= colourSeq.length && !repainted) {
        // the drawing's own order, so overlapping pieces end as the drawing has them
        cctx.save(); cctx.setTransform(1, 0, 0, 1, 0, 0); cctx.clearRect(0, 0, W, H); cctx.restore();
        for (const it of colour) paint(cctx, it);
        repainted = true;
      }
    } else sketchAlpha = 0;
    if (!colour.length && f >= sketchFrames + lineFrames) sketchAlpha = Math.max(0, sketchAlpha - 0.1);
    octx.drawImage(paperCv, 0, 0);
    octx.drawImage(colourCv, 0, 0);
    if (sketchAlpha > 0) { octx.globalAlpha = sketchAlpha; octx.drawImage(sketchCv, 0, 0); octx.globalAlpha = 1; }
    octx.drawImage(lineCv, 0, 0);
    if (partial) paint(octx, partial);
    if (partial && !brush) { // the tip of the pen
      const [x, y] = partial.pts[partial.pts.length - 1];
      octx.beginPath(); octx.arc(X(x), Y(y), W / 150, 0, 2 * Math.PI); octx.fillStyle = "#2f72dc"; octx.fill();
    }
    if (panel) {
      // every piece as it is drawn, flashing by (pace 10); at a slower pace only the one the pen is on, so many a second
      const all = pace >= 10, part = f < sketchFrames ? [sketch, si, "Sketch"] : f < sketchFrames + lineFrames ? [lines, li + (partial ? 1 : 0), ""] : f < sketchFrames + lineFrames + colourFrames ? [colourSeq, ci, ""] : null;
      if (part && part[0] !== shownOf) { if (shownOf === sketch) panel.restart(); shownOf = part[0]; shownTo = 0; } // (the sketch is the same lines once before: not counted)
      if (all || f % Math.max(1, Math.round(fps / pace)) === 0) {
        if (part) { panel.show(part[0].slice(all ? shownTo : Math.max(0, part[1] - 1), part[1]), part[2], !all); shownTo = Math.max(shownTo, part[1]); }
        else panel.done(`Done  ·  ${(lines.length + colour.length).toLocaleString("en")} functions in ${equations.filter((e) => e.latex && !e.hidden).length} equations`);
      }
      // where that is in the drawing: a ring at the pen, or round the patch being laid in
      const at = (partial || panel.now)?.pts;
      if (panel.now && at?.length) {
        const [x, y] = f < sketchFrames + lineFrames ? at[at.length - 1] : at.reduce((a, p) => [a[0] + p[0] / at.length, a[1] + p[1] / at.length], [0, 0]);
        octx.beginPath(); octx.arc(X(x), Y(y), W / 60, 0, 2 * Math.PI); octx.strokeStyle = "#2f72dc"; octx.lineWidth = W / 260; octx.stroke();
      }
      panel.draw(octx, H); panel.step();
    }
  };
  // where piece i starts within its stroke (sum of the lengths of the stroke's earlier pieces)
  const pStart = new Float64Array(lines.length);
  for (let i = 1; i < lines.length; i++) pStart[i] = strokeOf[i] === strokeOf[i - 1] ? pStart[i - 1] + plen[i - 1] : 0;
  function pieceStart(i) { return pStart[i]; }
  const draw = (f) => { frame(f); return out; };
  // give the canvases' memory back right away (repeated recordings must not pile up GPU memory)
  const free = () => { for (const c of [out, colourCv, lineCv, paperCv]) c.width = c.height = 0; };
  if (hasCodecs()) {
    let r = null;
    try { r = await encodeWebm(W, fullH, blank + total, fps, draw, onProgress); }
    catch (e) {
      // the encoder failed or hung: start over with the real-time recorder below
      console.warn("time-lapse: WebCodecs failed, recording in real time instead:", e);
      if (!hasRecorder()) { free(); throw e; }
      onProgress(0);
    }
    if (r) { free(); return { ...r, seconds }; }
  }
  // fallback: record the canvas in real time
  const [type, ext] = TYPES.find(([t]) => MediaRecorder.isTypeSupported(t)) || [];
  if (!type) throw new Error("this browser cannot record video");
  li = 0; ci = 0; si = 0; drawnLen = 0; partial = null; sketchAlpha = 1; repainted = false; shownOf = null; shownTo = 0;
  for (const c of [cctx, lctx, sctx]) { c.save(); c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, W, H); c.restore(); }
  const stream = out.captureStream(fps), rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 8e6 });
  const chunks = [];
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  const stopped = new Promise((resolve) => { rec.onstop = resolve; });
  rec.start(250);
  // paced in real time: the recorder samples the canvas as the frames are drawn
  for (let f = 0; f < blank + total; f++) {
    frame(f);
    if (f % fps === 0) onProgress(f / (blank + total));
    await new Promise((r) => setTimeout(r, 1000 / fps));
  }
  rec.stop();
  await stopped;
  for (const t of stream.getTracks()) t.stop();
  free();
  return { blob: new Blob(chunks, { type: type.split(";")[0] }), type, ext, seconds };
}
