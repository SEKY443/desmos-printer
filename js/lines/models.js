// Running our models in the browser (onnxruntime-web, WebGPU first, WebAssembly otherwise). Used by the worker only.
//   strokeMap(data, w, h, ask) -> the line map (0-255) of a picture
//   findEyes(rgba, w, h, ask) -> boxes round the drawn eyes
//   findLids(rgba, w, h, eyes, ask) -> the upper lids of those eyes, 1 per pixel, or null
//   joinJudge(rgba, map, w, h, ask, onPairs) -> a judge for join.js: are two loose ends one line?
// ask: { onProgress(share), tick(seconds) }: told about a download and about a run that takes long.
import { pairCrop, pairNumbers, widthsIn, N as CROP, CH as CROP_CH, NUM as CROP_NUM } from "./join-judge.js";
import { decodeEyes, apartEyes } from "./eyes.js";
import { eyeCrop, addLid, SIDE } from "./eye-parts.js";
import { shrinkRGBA, classicLineMap } from "./model-input.js";

const model = (file) => new URL(`../../vendor/models/${file}`, import.meta.url).href;
// the lines (41 MB): the picture and its classical line map in, the pen strokes out (training/train.py)
const LINES = model("strokes-v20.onnx");
// line identity (1 MB): do two loose ends belong to one line? (training/train_link.py)
const JOIN = model("link-v1.onnx");
// eyes (3 MB): where they are (training/train_eyes.py)
const EYES = model("eyes-v2.onnx");
// the parts of an eye (5 MB): which pixel is the upper lid (training/train_eyeparts.py)
const PARTS = model("eyeparts-v5.onnx");

// onnxruntime-web, loaded on first use. A dynamic import: a static cross-origin `import` makes this module worker fail
// to start in Chrome (no error message), the dynamic one loads fine (checked in Chrome headless, 2026-12-06)
const ORT_URL = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort.webgpu.bundle.min.mjs";
let ort = null;

const CACHE = "desmos-printer-models-v1";
// models of earlier versions of the page (40 MB each) are cleared out of this browser
if (typeof caches !== "undefined") caches.open(CACHE).then(async (c) => { for (const r of await c.keys()) if (![LINES, JOIN, EYES, PARTS].includes(r.url)) await c.delete(r); }).catch(() => {});

/** The model's bytes: from the Cache API when stored, else downloaded with progress and stored. */
async function modelBytes(url, onProgress) {
  const cache = typeof caches !== "undefined" ? await caches.open(CACHE).catch(() => null) : null;
  const hit = cache && (await cache.match(url));
  if (hit) return new Uint8Array(await hit.arrayBuffer());
  const res = await fetch(url);
  if (!res.ok) throw new Error(`model download failed (${res.status})`);
  const total = +res.headers.get("content-length") || 0, reader = res.body.getReader(), parts = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); got += value.length;
    if (total) onProgress?.(got / total);
  }
  const bytes = new Uint8Array(got);
  let at = 0;
  for (const p of parts) { bytes.set(p, at); at += p.length; }
  if (cache) await cache.put(url, new Response(bytes, { headers: { "content-type": "application/octet-stream" } })).catch(() => {});
  return bytes;
}

const open = new Map(); // url -> { session, device, at }
let retryAfter = 0;
/**
 * A session that fell back to WebAssembly (WebGPU failed once, e.g. short of GPU memory on a big picture) is not kept
 * for good: call this for a new picture and WebGPU is tried again.
 */
export function retryGpu() { retryAfter = performance.now(); }

async function sessionOf(url, ask = {}, providers = ["webgpu", "wasm"]) {
  const have = open.get(url);
  if (have && providers.includes(have.device) && !(have.device === "wasm" && providers[0] === "webgpu" && have.at < retryAfter)) return have;
  ort ??= await import(ORT_URL);
  const bytes = await modelBytes(url, ask.onProgress);
  // a replaced session is released (its GPU memory given back)
  if (have) { open.delete(url); try { have.session.release?.(); } catch { /* already gone */ } }
  // WebGPU when the browser has it (about 1-2 s for a 1000 px image); WebAssembly otherwise (much slower)
  for (const device of providers) {
    try {
      const s = { session: await ort.InferenceSession.create(bytes, { executionProviders: [device] }), device, at: performance.now() };
      open.set(url, s);
      return s;
    } catch { /* next provider */ }
  }
  throw new Error("could not start the line model in this browser");
}

/** All the models made ready (the page has just been opened), each run once on a blank: the first picture need not wait. */
export async function warmUp(onProgress = () => {}) {
  const all = [[LINES, 41], [EYES, 3], [PARTS, 5], [JOIN, 1]], sum = all.reduce((a, [, mb]) => a + mb, 0), blank = (dims) => new ort.Tensor("float32", new Float32Array(dims.reduce((a, b) => a * b)), dims);
  let done = 0;
  for (const [url, mb] of all) { await sessionOf(url, { onProgress: (p) => onProgress((done + p * mb) / sum) }); onProgress((done += mb) / sum); }
  const feeds = [[LINES, () => ({ image: blank([1, 4, 256, 256]) })], [EYES, () => ({ image: blank([1, 3, 256, 256]) })], [PARTS, () => ({ image: blank([1, 3, SIDE, SIDE]) })], [JOIN, () => ({ crops: blank([1, CROP_CH, CROP, CROP]), nums: blank([1, CROP_NUM]) })]];
  for (const [url, feed] of feeds) if (open.get(url).device === "webgpu") for (const out of Object.values(await run(open.get(url), feed(), null, 20))) out.dispose?.();
}

/** Where the line model runs: "webgpu" or "wasm" (starts it when needed). */
export const lineDevice = async (ask) => (await sessionOf(LINES, ask)).device;

/** One run, told about every 2 s; on WebGPU given up after `most` s (the caller then uses WebAssembly), so it cannot hang the page. */
async function run({ session, device }, feeds, tick, most = 60) {
  const t0 = performance.now(), timer = setInterval(() => tick?.(Math.round((performance.now() - t0) / 1000)), 2000);
  try {
    const p = session.run(feeds);
    if (device !== "webgpu") return await p;
    let to;
    return await Promise.race([p, new Promise((_, no) => { to = setTimeout(() => no(new Error(`WebGPU did not answer in ${most} s`)), 1000 * most); })]).finally(() => clearTimeout(to));
  } finally { clearInterval(timer); }
}

/**
 * The line model on a padded input x (C x H x W, H and W multiples of 16), in tiles of at most TILE x TILE with an
 * OVERLAP margin: each tile keeps only its middle (the margins see too little around them), so the seams do not
 * show. A browser gives WebGPU a limited amount of memory (Orion / Safari: a 1072 x 1952 picture failed, 1024 x 1024
 * ran), and one failed run lost the GPU for the rest of the page. Returns the raw outputs (OUT x H x W).
 */
const TILE = 1024, OVERLAP = 64, OUT = 2;
async function runTiled(s, x, C, H, W, tick) {
  const maps = async (t, h, w) => (await run(s, { image: new ort.Tensor("float32", t, [1, C, h, w]) }, tick)).maps.data;
  if (W * H <= TILE * TILE) return maps(x, H, W);
  const out = new Float32Array(OUT * H * W), step = TILE - 2 * OVERLAP;
  for (let ty = 0; ty < H; ty += step) for (let tx = 0; tx < W; tx += step) {
    // the tile: the kept part [tx, tx + step) plus a margin each side, inside the picture, sides multiples of 16
    const x0 = Math.max(0, tx - OVERLAP), y0 = Math.max(0, ty - OVERLAP), x1 = Math.min(W, x0 + TILE), y1 = Math.min(H, y0 + TILE);
    const tw = Math.floor((x1 - x0) / 16) * 16, th = Math.floor((y1 - y0) / 16) * 16;
    const sx = x1 - tw, sy = y1 - th; // a tile at the right or bottom edge ends at the edge
    const t = new Float32Array(C * tw * th);
    for (let c = 0; c < C; c++) for (let y = 0; y < th; y++) t.set(x.subarray(c * H * W + (sy + y) * W + sx, c * H * W + (sy + y) * W + sx + tw), c * tw * th + y * tw);
    const o = await maps(t, th, tw), kx1 = Math.min(W, tx + step), ky1 = Math.min(H, ty + step);
    for (let c = 0; c < OUT; c++) for (let y = ty; y < ky1; y++) for (let i = tx; i < kx1; i++) out[c * H * W + y * W + i] = o[c * tw * th + (y - sy) * tw + (i - sx)];
  }
  return out;
}

export async function strokeMap(data, w, h, ask = {}) {
  let s = await sessionOf(LINES, ask);
  // the network halves the size four times: pad to a multiple of 16 with white (and no classic line there)
  const W = Math.ceil(w / 16) * 16, H = Math.ceil(h / 16) * 16, plane = W * H, x = new Float32Array(4 * plane).fill(1), cl = classicLineMap(data, w, h, 12);
  x.fill(0, 3 * plane);
  for (let y = 0; y < h; y++) for (let i = 0; i < w; i++) {
    const p = 4 * (y * w + i), q = y * W + i;
    for (let c = 0; c < 3; c++) x[c * plane + q] = data[p + c] / 255;
    x[3 * plane + q] = cl[y * w + i] / 255;
  }
  let out;
  try {
    out = await runTiled(s, x, 4, H, W, ask.tick);
  } catch (e) {
    // WebGPU can fail mid-run (the GPU short of memory, or busy with other work: "Failed to download data from
    // buffer"): the same picture again on WebAssembly, slower but it finishes
    if (s.device !== "webgpu") throw e;
    s = await sessionOf(LINES, ask, ["wasm"]);
    out = await runTiled(s, x, 4, H, W, ask.tick);
  }
  // output 1: how likely each pixel is a pen stroke
  const prob = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let i = 0; i < w; i++) prob[y * w + i] = Math.round(255 / (1 + Math.exp(-out[plane + y * W + i])));
  return prob;
}

export async function findEyes(rgba, w, h, ask = {}) {
  const { session } = await sessionOf(EYES, ask);
  let found = [];
  // at two sizes of the picture: close-ups and small faces
  for (const side of [640, 1024]) {
    const k = side / Math.max(w, h), sw = Math.max(32, Math.round(w * k)), sh = Math.max(32, Math.round(h * k)), W = Math.ceil(sw / 32) * 32, H = Math.ceil(sh / 32) * 32;
    const small = k < 1 ? shrinkRGBA(rgba, w, h, sw, sh) : null, a = small || rgba, x = new Float32Array(3 * W * H).fill(1);
    for (let y = 0; y < sh; y++) for (let i = 0; i < sw; i++) {
      const j = small ? 4 * (y * sw + i) : 4 * (Math.min(h - 1, Math.floor((y + 0.5) / k)) * w + Math.min(w - 1, Math.floor((i + 0.5) / k)));
      for (let c = 0; c < 3; c++) x[c * W * H + y * W + i] = a[j + c] / 255;
    }
    const out = (await session.run({ image: new ort.Tensor("float32", x, [1, 3, H, W]) })).eyes, o = out.getData ? await out.getData() : out.data;
    found = found.concat(decodeEyes(o, W / 4, H / 4, k));
    out.dispose?.();
  }
  return apartEyes(found);
}

export async function findLids(rgba, w, h, eyes, ask = {}) {
  const real = eyes.filter((b) => b[2] - b[0] >= 20); // a tinier eye: its lid is a line wide
  if (!real.length) return null;
  const { session } = await sessionOf(PARTS, ask), mask = new Uint8Array(w * h);
  for (const box of real) {
    const { x, at } = eyeCrop(rgba, w, h, box), out = (await session.run({ image: new ort.Tensor("float32", x, [1, 3, SIDE, SIDE]) })).parts;
    addLid(mask, w, h, out.getData ? await out.getData() : out.data, at);
    out.dispose?.();
  }
  return mask.includes(1) ? mask : null;
}

/**
 * (pairs, S) -> a cost per pair, 0 = one line, 1 = two. join.js asks in rounds, and most pairs of a round were there in the
 * one before (their pieces were joined to nothing): those keep their answer. onPairs(device): some more pairs were judged.
 */
export async function joinJudge(rgba, map, w, h, ask = {}, onPairs = () => {}) {
  let s = await sessionOf(JOIN, ask);
  const size = CROP_CH * CROP * CROP, bytes = new Uint8Array(size), BATCH = 256, names = new WeakMap(), known = new Map();
  let named = 0;
  const name = (piece) => { if (!names.has(piece)) names.set(piece, ++named); return names.get(piece); };
  const nameOf = ({ a, b }, S) => `${name(S[a.i])}${a.e ? "+" : "-"}${name(S[b.i])}${b.e ? "+" : "-"}`;
  const crops = (pairs, S) => {
    const x = new Float32Array(pairs.length * size), q = new Float32Array(pairs.length * CROP_NUM);
    pairs.forEach((p, k) => { pairCrop(p, S, rgba, map, w, h, bytes); for (let j = 0; j < size; j++) x[k * size + j] = bytes[j] / 255; q.set(pairNumbers(p, S), k * CROP_NUM); });
    return { n: pairs.length, x, q };
  };
  const answer = async ({ n, x, q }) => {
    const out = (await run(s, { crops: new ort.Tensor("float32", x, [n, CROP_CH, CROP, CROP]), nums: new ort.Tensor("float32", q, [n, CROP_NUM]) }, null, 15)).one, z = Float32Array.from(out.getData ? await out.getData() : out.data);
    out.dispose?.();
    return z;
  };
  const judge = async (pairs, S) => {
    const keys = pairs.map((p) => nameOf(p, S)), fresh = pairs.map((_, i) => i).filter((i) => !known.has(keys[i]));
    const part = (i) => (i < fresh.length ? crops(fresh.slice(i, i + BATCH).map((k) => pairs[k]), S) : null);
    for (let i = 0, now = part(0), next; now; i += BATCH, now = next) {
      const soon = answer(now).catch(async (e) => { // the GPU is short of memory or busy with other work: on with WebAssembly
        if (s.device !== "webgpu") throw e;
        s = await sessionOf(JOIN, ask, ["wasm"]);
        return answer(now);
      });
      next = part(i + BATCH); // made while the GPU works
      const z = await soon;
      for (let k = 0; k < now.n; k++) known.set(keys[fresh[i + k]], 1 / (1 + Math.exp(z[k])));
      onPairs(s.device);
    }
    return Float32Array.from(keys, (k) => known.get(k));
  };
  judge.widthOf = widthsIn(map, w, h); // (vectors.js asks about pieces it has cut itself)
  return judge;
}
