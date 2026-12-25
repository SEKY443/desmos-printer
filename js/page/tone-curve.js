// The Shading curve (Hatch / Tone): which lightness becomes black, 30 %, 20 %, 10 % or white; dragged on the screen.
import { $, state } from "./state.js";
import { lineOpts, redrawLine, previewShading } from "./draw.js";
import { oklab } from "../shared/raster.js";

// cuts: lightness (OKLab L) below cuts[0] is black, then 30 %, 20 %, 10 % up to cuts[3], white above.
// state.toneCuts: the user's curve (null: automatic); state.autoCuts: the curve the last drawing used
const TC_LEVELS = [1, 0.3, 0.2, 0.1, 0]; // ink of each step, black first
let tcHist = null, tcDrag = -1;
function toneHistogram(src) {
  const s = 96 / Math.max(src.w, src.h), w = Math.max(1, Math.round(src.w * s)), h = Math.max(1, Math.round(src.h * s));
  const c = new OffscreenCanvas(w, h), x = c.getContext("2d");
  x.drawImage(src.bmp, 0, 0, w, h);
  const d = x.getImageData(0, 0, w, h).data, bins = new Float64Array(64);
  for (let i = 0; i < w * h; i++) bins[Math.min(63, Math.floor(oklab(d[4 * i], d[4 * i + 1], d[4 * i + 2])[0] * 64))]++;
  const top = Math.max(...bins.map(Math.sqrt)) || 1;
  return Array.from(bins, (v) => Math.sqrt(v) / top);
}
/** A new picture: its own lightness, its own automatic curve. */
export function newToneCurve(src) { state.toneCuts = null; state.autoCuts = null; tcHist = toneHistogram(src); }

function curveCuts() { return state.toneCuts || state.autoCuts || [0.42, 0.52, 0.66, 0.78]; }
function drawToneCurve() {
  const cv = $("tc-canvas"), box = $("tone-curve");
  const show = !box.hidden;
  if (!show) return;
  const dpr = window.devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight;
  if (!W || !H) return;
  cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
  const x = cv.getContext("2d"), ink = getComputedStyle(cv).getPropertyValue("--ink").trim() || "#1d2617";
  x.setTransform(dpr, 0, 0, dpr, 0, 0);
  x.clearRect(0, 0, W, H);
  const pad = 6, gx = (l) => pad + l * (W - 2 * pad), gy = (v) => H - pad - v * (H - 2 * pad);
  // the picture's lightness, behind
  if (tcHist) { x.globalAlpha = 0.28; x.fillStyle = ink; const bw = (W - 2 * pad) / tcHist.length; tcHist.forEach((v, i) => x.fillRect(pad + i * bw, gy(v * 0.9), Math.max(1, bw - 0.5), gy(0) - gy(v * 0.9))); x.globalAlpha = 1; }
  // the staircase: black at the top, white at the bottom
  const c = curveCuts(), edges = [0, ...c, 1];
  x.strokeStyle = ink; x.lineWidth = 2; x.beginPath();
  for (let k = 0; k < 5; k++) { const y = gy(TC_LEVELS[k] * 0.9 + 0.05); if (k === 0) x.moveTo(gx(edges[k]), y); else x.lineTo(gx(edges[k]), y); x.lineTo(gx(edges[k + 1]), y); }
  x.stroke();
  // the four steps you can drag
  x.fillStyle = ink;
  for (const l of c) { x.fillRect(gx(l) - 1, pad, 2, H - 2 * pad); x.fillRect(gx(l) - 4, H - pad - 8, 8, 8); }
}
export function showToneCurve() {
  const manga = ["hatch", "tone"].includes(lineOpts().shade) && !!state.src;
  $("tone-curve").hidden = !manga;
  drawToneCurve();
}
{
  const cv = $("tc-canvas");
  const lAt = (e) => { const r = cv.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left - 6) / (r.width - 12))); };
  cv.addEventListener("pointerdown", (e) => {
    const l = lAt(e), c = curveCuts(), r = cv.getBoundingClientRect();
    let best = -1, bd = Infinity;
    c.forEach((v, k) => { const d = Math.abs(v - l) * (r.width - 12); if (d < bd) { bd = d; best = k; } });
    if (bd > 14) return;
    tcDrag = best; state.toneCuts = c.slice(); cv.setPointerCapture(e.pointerId);
  });
  cv.addEventListener("pointermove", (e) => {
    if (tcDrag < 0) return;
    const c = state.toneCuts, lo = tcDrag ? c[tcDrag - 1] + 0.02 : 0.05, hi = tcDrag < 3 ? c[tcDrag + 1] - 0.02 : 0.98;
    c[tcDrag] = +Math.max(lo, Math.min(hi, lAt(e))).toFixed(3);
    drawToneCurve();
    previewShading(); // the drawing itself follows on release
  });
  const end = () => { if (tcDrag >= 0) { tcDrag = -1; redrawLine(); } };
  cv.addEventListener("pointerup", end);
  cv.addEventListener("pointercancel", end);
  const auto = () => { state.toneCuts = null; drawToneCurve(); redrawLine(); };
  cv.addEventListener("dblclick", auto);
  $("tc-reset").onclick = auto;
  new ResizeObserver(drawToneCurve).observe(cv);
}
