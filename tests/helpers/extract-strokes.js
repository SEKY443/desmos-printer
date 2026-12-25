// Mask -> strokes through the whole chain of js/shared/strokes.js (the page uses its parts one by one).
import { skeletonize, traceStrokes, joinStrokes, fitStroke, strokeWidths, smoothPolyline } from "../../js/shared/strokes.js";
import { distanceTo } from "../../js/shared/raster.js";

export function extractStrokes(given, w, h, { minSpur = 4, minLength = 6, maxGap = 6, maxAngle = 35, tol = 1.2, cornerDeg = 45 } = {}) {
  const mask = Uint8Array.from(given, (v) => (v ? 1 : 0)), dist = distanceTo(mask.map((v) => 1 - v), w, h), shift = (p) => [p[0] + 0.5, p[1] + 0.5], out = [];
  for (const poly of joinStrokes(traceStrokes(skeletonize(mask, w, h), w, h, { minSpur, dist, trim: 2 }), { maxGap, maxAngle })) {
    if (poly.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - poly[i][0], p[1] - poly[i][1]), 0) < minLength) continue;
    const width = Math.min(Math.max(w, h), strokeWidths(poly, dist, w)), segments = fitStroke(smoothPolyline(poly), { tol: tol + 0.15 * Math.max(0, width - 2), cornerDeg });
    if (segments.length) out.push({ segments: segments.map((s) => (s.type === "L" ? { type: "L", p0: shift(s.p0), p1: shift(s.p1) } : { type: "C", p0: shift(s.p0), c1: shift(s.c1), c2: shift(s.c2), p1: shift(s.p1) })), width, points: poly.map(shift) });
  }
  return out;
}
