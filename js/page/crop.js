// Crop rectangle geometry, normalised to the image: { x, y, w, h } in 0..1. Pure functions (unit-tested).

export const FULL = Object.freeze({ x: 0, y: 0, w: 1, h: 1 });
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** Keep a rect inside the image and at least `min` wide and tall. */
export function clampRect(r, min = 0.05) {
  const w = clamp(r.w, min, 1), h = clamp(r.h, min, 1);
  return { x: clamp(r.x, 0, 1 - w), y: clamp(r.y, 0, 1 - h), w, h };
}

/**
 * Apply a drag to a rect. mode: "move", a handle ("n", "s", "e", "w", "ne", "nw", "se", "sw"), or "new" (draw from
 * the pointer-down point `from`). dx, dy and `from` are normalised. Opposite edges stay put while resizing.
 */
export function dragRect(start, mode, dx, dy, { min = 0.05, from = null } = {}) {
  if (mode === "move") return clampRect({ ...start, x: start.x + dx, y: start.y + dy }, min);
  if (mode === "new" && from) {
    const x0 = clamp(from[0], 0, 1), y0 = clamp(from[1], 0, 1);
    const x1 = clamp(from[0] + dx, 0, 1), y1 = clamp(from[1] + dy, 0, 1);
    return clampRect({ x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) }, min);
  }
  let left = start.x, top = start.y, right = start.x + start.w, bottom = start.y + start.h;
  if (mode.includes("w")) left = clamp(left + dx, 0, right - min);
  if (mode.includes("e")) right = clamp(right + dx, left + min, 1);
  if (mode.includes("n")) top = clamp(top + dy, 0, bottom - min);
  if (mode.includes("s")) bottom = clamp(bottom + dy, top + min, 1);
  return { x: left, y: top, w: right - left, h: bottom - top };
}

/** Integer pixel rect inside a w x h image. */
export function pixelRect(r, w, h) {
  const x = Math.min(w - 1, Math.round(r.x * w)), y = Math.min(h - 1, Math.round(r.y * h));
  return { x, y, w: Math.max(1, Math.min(w - x, Math.round(r.w * w))), h: Math.max(1, Math.min(h - y, Math.round(r.h * h))) };
}

export const isFull = (r) => !r || (r.x <= 0.001 && r.y <= 0.001 && r.w >= 0.999 && r.h >= 0.999);
