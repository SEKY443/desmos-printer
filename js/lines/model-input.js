// The size the stroke model sees. The model learned lines up to about 8 px wide; the page enlarges small pictures (up
// to 3x, for thin pen lines), which makes the bold outlines of a small sticker 10-20 px wide: the model then takes
// them for colour blocks and draws almost nothing (test set F37 / F42, 2026-12-16: complete line art at the
// picture's own 600 px, scattered fragments at 2.7x). So the typical line width is measured first and, when the lines
// are too wide, the model runs on a smaller copy; its stroke map is enlarged back to the working size, where the
// tracing and colour work as before. Thin-line pictures are unchanged. Pure functions on typed arrays.
import { distanceTo } from "../shared/raster.js";

export const MODEL_LINE_WIDTH = 3.5; // px: the widest typical line width the model handles well (F37: clean at ~3 px, worse at ~5)

/** Dark-line mask: pixels clearly darker (luminance) than their neighbourhood (a window of about 2r px). */
export function darkLines(rgba, w, h, r = 12, drop = 0.06) {
  const n = w * h, L = new Float32Array(n);
  for (let i = 0; i < n; i++) L[i] = (0.299 * rgba[4 * i] + 0.587 * rgba[4 * i + 1] + 0.114 * rgba[4 * i + 2]) / 255;
  const S = new Float64Array((w + 1) * (h + 1)); // integral image
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) { row += L[y * w + x]; S[(y + 1) * (w + 1) + x + 1] = S[y * (w + 1) + x + 1] + row; }
  }
  const out = new Uint8Array(n);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
      const sum = S[y1 * (w + 1) + x1] - S[y0 * (w + 1) + x1] - S[y1 * (w + 1) + x0] + S[y0 * (w + 1) + x0];
      if (L[y * w + x] < sum / ((y1 - y0) * (x1 - x0)) - drop) out[y * w + x] = 1;
    }
  }
  return out;
}

/**
 * The typical width (px) of the lines in a mask: the median of 2 x the distance to the background over the mask's
 * ridge (pixels at a local maximum of that distance, i.e. on a line's centre). A big filled area adds only its thin
 * medial axis, so the many strokes decide. 0 when the mask is empty.
 */
export function maskLineWidth(mask, w, h) {
  const bg = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) bg[i] = mask[i] ? 0 : 1;
  const d = distanceTo(bg, w, h), widths = [];
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x, v = d[i];
    if (!mask[i] || v < 0.5) continue;
    if (v >= d[i - 1] && v >= d[i + 1] && v >= d[i - w] && v >= d[i + w] && (v > d[i - 1] || v > d[i + 1] || v > d[i - w] || v > d[i + w] || v <= 1)) widths.push(2 * v);
  }
  if (!widths.length) return 0;
  widths.sort((a, b) => a - b);
  return widths[widths.length >> 1];
}

/**
 * The scale (<= 1) of the model's input relative to the working picture: lines wider than MODEL_LINE_WIDTH shrink to
 * it, but never below half the working size (or below the picture's own size, if the page enlarged it more than 2x).
 */
export function modelScale(lineWidth, enlarge = 1) {
  if (!(lineWidth > MODEL_LINE_WIDTH)) return 1;
  // at most halved, or back to the picture's own size when the page enlarged it more than 2x (A07, a close-up eye
  // enlarged 1.16x with lashes ~8 px wide: "never below its own size" stopped at 0.86 and the model saw almost nothing)
  const floor = Math.min(0.5, 1 / Math.max(1, enlarge));
  return Math.max(floor, MODEL_LINE_WIDTH / lineWidth);
}

/** Shrink RGBA (w x h) to W x H by area averaging (W <= w, H <= h). */
export function shrinkRGBA(rgba, w, h, W, H) {
  const out = new Uint8ClampedArray(W * H * 4), sx = w / W, sy = h / H;
  for (let Y = 0; Y < H; Y++) {
    const y0 = Math.floor(Y * sy), y1 = Math.max(y0 + 1, Math.floor((Y + 1) * sy));
    for (let X = 0; X < W; X++) {
      const x0 = Math.floor(X * sx), x1 = Math.max(x0 + 1, Math.floor((X + 1) * sx));
      let r = 0, g = 0, b = 0, a = 0, c = 0;
      for (let y = y0; y < y1 && y < h; y++) for (let x = x0; x < x1 && x < w; x++) {
        const p = 4 * (y * w + x); r += rgba[p]; g += rgba[p + 1]; b += rgba[p + 2]; a += rgba[p + 3]; c++;
      }
      const q = 4 * (Y * W + X); out[q] = r / c; out[q + 1] = g / c; out[q + 2] = b / c; out[q + 3] = a / c;
    }
  }
  return out;
}

/** Enlarge a one-channel map (w x h, 0-255) to W x H, bilinear (pixel centres aligned). */
export function enlargeMap(map, w, h, W, H) {
  const out = new Uint8Array(W * H);
  for (let Y = 0; Y < H; Y++) {
    const fy = Math.min(h - 1, Math.max(0, (Y + 0.5) * h / H - 0.5)), y0 = Math.floor(fy), y1 = Math.min(h - 1, y0 + 1), ty = fy - y0;
    for (let X = 0; X < W; X++) {
      const fx = Math.min(w - 1, Math.max(0, (X + 0.5) * w / W - 0.5)), x0 = Math.floor(fx), x1 = Math.min(w - 1, x0 + 1), tx = fx - x0;
      const top = map[y0 * w + x0] * (1 - tx) + map[y0 * w + x1] * tx, bot = map[y1 * w + x0] * (1 - tx) + map[y1 * w + x1] * tx;
      out[Y * W + X] = Math.round(top * (1 - ty) + bot * ty);
    }
  }
  return out;
}

/**
 * A classical line map (0-255, like the model's stroke map), no model: a pixel is line when it is clearly darker than
 * its neighbourhood (adaptive threshold) or dark ink outright (darker than the picture's darkest few per cent plus a
 * margin, so the inside of a thick line counts too and it gives one centreline, not two edges). Dark ink counts only
 * where it is as thin as a line: an area much wider than the picture's typical line width (black hair, a dark hat) keeps
 * only its rim as line and its inside goes to the colour, as the models do (a whole black area as "line" became one
 * solid shape with its highlights cut out as small white holes, and was drawn in the video's line phase). The page's
 * "Classic" choice. Lost 13-3 to the v2 model in a blind review on 2026-12-16, but needs no 40 MB download and is near instant.
 */
export function classicLineMap(rgba, w, h, radius = 0) {
  const n = w * h, L = new Float32Array(n);
  for (let i = 0; i < n; i++) L[i] = (0.299 * rgba[4 * i] + 0.587 * rgba[4 * i + 1] + 0.114 * rgba[4 * i + 2]) / 255;
  // radius: the window half-size (default 12 px per 1600 px of long edge; the line model was trained with 12)
  const r = radius || Math.max(1, Math.round(12 * Math.max(w, h) / 1600)), S = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) { row += L[y * w + x]; S[(y + 1) * (w + 1) + x + 1] = S[y * (w + 1) + x + 1] + row; }
  }
  const sorted = Float32Array.from(L).sort(), ink = Math.min(0.42, sorted[Math.floor(0.08 * (n - 1))] + 0.12);
  // dark ink, and how deep inside it each pixel is: deeper than a thick line's half width = the inside of an area
  const inkMask = new Uint8Array(n), light = new Uint8Array(n);
  for (let i = 0; i < n; i++) { inkMask[i] = L[i] < ink ? 1 : 0; light[i] = 1 - inkMask[i]; }
  const depth = distanceTo(light, w, h), reach = Math.max(4, 0.75 * maskLineWidth(inkMask, w, h));
  const out = new Uint8Array(n);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1), i = y * w + x;
      const mean = (S[y1 * (w + 1) + x1] - S[y0 * (w + 1) + x1] - S[y1 * (w + 1) + x0] + S[y0 * (w + 1) + x0]) / ((y1 - y0) * (x1 - x0));
      const v = Math.max((mean - L[i] - 0.06) / 0.12, depth[i] <= reach ? (ink - L[i]) / 0.08 + 1 : 0);
      out[i] = Math.round(255 * Math.min(1, Math.max(0, v)));
    }
  }
  return out;
}

