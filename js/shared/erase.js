// What the user deleted from a drawing stays away when the same picture is drawn again another way (pure functions).
// The page (page/erased.js) hands over two masks of the picture: where colour was deleted, where lines were.
//   erasedAt(mask, W, H, w, h)               the mask at another size
//   wipe(labels, erased, w, h, { reach })    labels set to nothing there
//   leaveOut(svg, mask, W, H, w, h)          -> { svg, gone }: without the paths that lie in the mask
import { components, distanceTo } from "./raster.js";

export function erasedAt(mask, W, H, w, h) {
  if (W === w && H === h) return mask;
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) { const Y = Math.min(H - 1, Math.floor(((y + 0.5) * H) / h)); for (let x = 0; x < w; x++) out[y * w + x] = mask[Y * W + Math.min(W - 1, Math.floor(((x + 0.5) * W) / w))]; }
  return out;
}

/**
 * Another way of drawing puts the edge of a patch a few px elsewhere (under a line, beside it). So a patch (of one label)
 * that is mostly erased loses what is left of it within `reach` px too, and a patch that mostly stays keeps the thin rim the
 * mask only grazes. none: the label that draws nothing.
 */
export function wipe(labels, erased, w, h, { none = -1, reach = 6, graze = 3 } = {}) {
  const n = w * h, { comp, regions } = components(labels, w, h), hit = new Float64Array(regions.length), gone = new Uint8Array(n), stays = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (erased[i]) hit[comp[i]]++;
  const area = new Float64Array(regions.length);
  for (let i = 0; i < n; i++) area[comp[i]]++;
  const most = (i) => hit[comp[i]] >= 0.5 * area[comp[i]];
  // patches that mostly stay: only where the mask goes deep into them
  let any = false;
  for (let i = 0; i < n; i++) if (!(erased[i] && !most(i))) stays[i] = 1; else any = true;
  if (any) {
    const deep = distanceTo(stays, w, h), core = new Uint8Array(n);
    let cored = false;
    for (let i = 0; i < n; i++) if (!stays[i] && deep[i] > graze) { core[i] = 1; cored = true; }
    if (cored) { const from = distanceTo(core, w, h); for (let i = 0; i < n; i++) if (!stays[i] && from[i] <= graze + 1) gone[i] = 1; }
  }
  let edge = [];
  for (let i = 0; i < n; i++) if (erased[i] && most(i)) { gone[i] = 1; edge.push(i); }
  for (let r = 0; r < reach; r++) {
    const next = [];
    for (const i of edge) {
      const x = i % w;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) if (j >= 0 && j < n && !gone[j] && comp[j] === comp[i]) { gone[j] = 1; next.push(j); }
    }
    edge = next;
  }
  for (let i = 0; i < n; i++) if (gone[i]) labels[i] = none;
  return labels;
}

/** Points along a path (absolute M L C Z commands, as our own drawings have them), with its translate(). */
function pointsOf(tag) {
  const d = tag.match(/\sd="([^"]*)"/)?.[1] || "", t = tag.match(/translate\(\s*([-\d.]+)[ ,]+([-\d.]+)/), dx = t ? +t[1] : 0, dy = t ? +t[2] : 0, out = [];
  let at = null;
  for (const [, c, nums] of d.matchAll(/([MLC])([^A-Za-z]*)/g)) {
    const v = (nums.match(/-?\d*\.?\d+(?:e-?\d+)?/gi) || []).map(Number), size = c === "C" ? 6 : 2;
    for (let k = 0; k + size <= v.length; k += size) {
      const p = [v[k + size - 2], v[k + size - 1]];
      if (at && c !== "M") { const n = Math.min(40, Math.ceil(Math.hypot(p[0] - at[0], p[1] - at[1]) / 4)); for (let s = 1; s < n; s++) out.push([at[0] + ((p[0] - at[0]) * s) / n + dx, at[1] + ((p[1] - at[1]) * s) / n + dy]); }
      out.push([p[0] + dx, p[1] + dy]); at = p;
    }
  }
  return out;
}

export function leaveOut(svg, mask, W, H, w, h) {
  let gone = 0;
  const near = (x, y) => { const X = Math.floor((x * W) / w), Y = Math.floor((y * H) / h); for (let b = -2; b <= 2; b++) for (let a = -2; a <= 2; a++) { const p = X + a, q = Y + b; if (p >= 0 && q >= 0 && p < W && q < H && mask[q * W + p]) return true; } return false; };
  const out = svg.replace(/<path\b[^>]*\/>/g, (tag) => {
    const p = pointsOf(tag);
    if (!p.length || p.filter(([x, y]) => near(x, y)).length < 0.75 * p.length) return tag;
    gone++; return "";
  });
  return { svg: out, gone };
}
