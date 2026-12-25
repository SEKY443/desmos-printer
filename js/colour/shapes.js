// Post-processing of a traced SVG (VTracer's stacked output): the colour regions and their stacking order are
// kept exactly as traced; only HOW each shape is drawn changes, the way an illustrator would draw it.
//   - a long, thin shape (a hair strand, an outline, a highlight line) becomes real strokes in its own colour
//   - every other shape is refitted straight-first (a straight line where the edge is straight, one gentle curve
//     where it bends), which also cuts the number of curve segments Desmos has to draw
// Pure functions on strings and arrays (no DOM), so it runs in a worker or under node.
import { parsePath, samplePolygon } from "../desmos/svg2desmos.js";
import { rasterPolygon, smoothContour, distanceTo, resampleClosed, lineMask, oklab, components, filledArea, traceOuter, fillUnder, mergeSmall, offsetContour } from "../shared/raster.js";
import { branchStrokes, fitStroke, strokesToSvg, brushOutline, smoothPolyline, joinStrokes } from "../shared/strokes.js";

const n2 = (v) => +v.toFixed(2);
const xy = (p) => `${n2(p[0])} ${n2(p[1])}`;

/** Closed path data from fitStroke segments. */
function segsToD(segs) {
  if (!segs.length) return "";
  let d = `M${xy(segs[0].p0)}`;
  for (const s of segs) d += s.type === "C" ? `C${xy(s.c1)} ${xy(s.c2)} ${xy(s.p1)}` : `L${xy(s.p1)}`;
  return d + "Z";
}

/** The <path> elements of an SVG as { d, fill, dx, dy } (only translate() transforms, which is what VTracer writes). */
export function readPaths(svg) {
  const out = [];
  for (const m of svg.matchAll(/<path\b([^>]*)\/?>/g)) {
    const a = m[1], get = (k) => (a.match(new RegExp(`\\b${k}="([^"]*)"`)) || [])[1];
    const d = get("d"), fill = get("fill");
    if (!d || !fill || fill === "none") continue;
    const t = (get("transform") || "").match(/translate\(\s*([-\d.eE+]+)[ ,]+([-\d.eE+]+)\s*\)/);
    out.push({ d, fill, dx: t ? +t[1] : 0, dy: t ? +t[2] : 0 });
  }
  return out;
}

const polyLen = (pts) => { let t = 0; for (let i = 1; i < pts.length; i++) t += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); return t; };

/** Pixels covered by round-capped strokes, on a bw x bh grid (pixel centres at +0.5). */
function inkOf(strokes, bw, bh) {
  const ink = new Uint8Array(bw * bh);
  for (const st of strokes) {
    const r = st.width / 2;
    for (const g of st.segments) {
      const P = g.type === "C" ? [g.p0, g.c1, g.c2, g.p1] : [g.p0, g.p0, g.p1, g.p1];
      const steps = Math.max(2, Math.ceil(Math.hypot(g.p1[0] - g.p0[0], g.p1[1] - g.p0[1])));
      for (let t = 0; t <= steps; t++) {
        const u = t / steps, v = 1 - u;
        const cx = v * v * v * P[0][0] + 3 * v * v * u * P[1][0] + 3 * v * u * u * P[2][0] + u * u * u * P[3][0] - 0.5;
        const cy = v * v * v * P[0][1] + 3 * v * v * u * P[1][1] + 3 * v * u * u * P[2][1] + u * u * u * P[3][1] - 0.5;
        for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(bh - 1, Math.ceil(cy + r)); y++) {
          for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(bw - 1, Math.ceil(cx + r)); x++) {
            if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) ink[y * bw + x] = 1;
          }
        }
      }
    }
  }
  return ink;
}

/**
 * A shape as strokes in image coordinates, or null when it should stay a colour block: it must be thin everywhere,
 * its strokes must cover `share` of it, and the strokes drawn back onto its pixel grid must match it (intersection
 * over union >= match), so a short wide blob or a fork is never swapped for round-capped strokes.
 */
function strokesForShape(polys, [x0, y0, x1, y1], { maxWidth, share, match, tol, brush, brushOpts = {} }) {
  if (Math.min(x1 - x0, y1 - y0) <= 0) return null;
  // the shape's own pixels (even-odd over its subpaths), in a box around it
  const bx = Math.floor(x0) - 2, by = Math.floor(y0) - 2, bw = Math.ceil(x1) - bx + 3, bh = Math.ceil(y1) - by + 3;
  const mask = new Uint8Array(bw * bh);
  for (const q of polys) rasterPolygon(q.map(([x, y]) => [x - bx, y - by]), bw, bh, (i) => (mask[i] ^= 1));
  let area = 0;
  for (const v of mask) area += v;
  if (area < 6) return null;
  const depth = distanceTo(mask.map((v) => 1 - v), bw, bh);
  let deep = 0;
  for (let i = 0; i < bw * bh; i++) if (mask[i] && depth[i] > deep) deep = depth[i];
  if (deep > maxWidth / 2 + 0.5) return null;
  const L = branchStrokes(mask, bw, bh, { maxWidth, minSpur: 3, minLength: 4, maxGap: 3, tol: tol * 0.8, cornerDeg: 45 });
  let cov = 0;
  for (let i = 0; i < bw * bh; i++) if (L.pixels[i]) cov++;
  if (!L.strokes.length || cov < share * area) return null;
  if (brush) {
    // brush strokes: each stroke's own measured width profile with pointed tips, filled; scaled so the strokes
    // together cover the shape's area, then checked against the shape like the plain strokes
    const outlines = (k) => L.strokes.map((st) => brushOutline(smoothPolyline(st.points), st.profile.map((v) => v * k), brushOpts));
    const rasterOf = (polysB) => { const m = new Uint8Array(bw * bh); for (const q of polysB) if (q) rasterPolygon(q, bw, bh, (i) => (m[i] = 1)); return m; };
    let outs = outlines(1);
    if (outs.some((q) => !q)) return null; // a ring: keep it a block
    let cover = 0;
    for (const v of rasterOf(outs)) cover += v;
    const k = cover > 0 ? Math.min(1.8, Math.max(0.6, area / cover)) : 1;
    outs = outlines(k);
    const ink = rasterOf(outs);
    let both = 0, either = 0;
    for (let i = 0; i < bw * bh; i++) { if (ink[i] && mask[i]) both++; if (ink[i] || mask[i]) either++; }
    if (both / either < match) return null;
    // centrelines with their widths (x, y, width) in image coordinates, for joining pieces across shapes
    const lines = L.strokes.map((st) => { const pts = smoothPolyline(st.points); return pts.map((p, i) => [p[0] + bx, p[1] + by, st.profile[Math.min(i, st.profile.length - 1)] * k]); });
    return { brush: outs.map((q) => q.map(([x, y]) => [x + bx, y + by])), lines };
  }
  // width from the shape itself: its area spread over the strokes' total length (exact for a band of even width;
  // the per-pixel distance estimate runs about a pixel thin)
  let inked = 0;
  for (const st of L.strokes) inked += st.width * polyLen(st.points);
  const k = inked > 0 ? Math.min(1.6, Math.max(0.7, area / inked)) : 1;
  const sized = L.strokes.map((st) => ({ ...st, width: st.width * k }));
  const ink = inkOf(sized, bw, bh);
  let both = 0, either = 0;
  for (let i = 0; i < bw * bh; i++) { if (ink[i] && mask[i]) both++; if (ink[i] || mask[i]) either++; }
  if (both / either < match) return null;
  const at = (v) => [v[0] + bx, v[1] + by];
  return sized.map((st) => ({
    ...st,
    segments: st.segments.map((g) => (g.type === "C" ? { type: "C", p0: at(g.p0), c1: at(g.c1), c2: at(g.c2), p1: at(g.p1) } : { type: "L", p0: at(g.p0), p1: at(g.p1) })),
  }));
}

/**
 * Redraw a stacked SVG of size w x h. opts: tol (straight-first fit tolerance, px), smooth (contour pre-smoothing
 * radius, points), strokes (true: turn thin shapes into strokes), maxWidth (widest stroke, px), share (part of a
 * shape its strokes must cover to replace it), match (intersection over union the strokes must reach). Returns { svg, fills, strokes, segments }.
 */
export function refineSvg(svg, w, h, { tol = 0.8, smooth = 1, strokes = true, brush = true, brushOpts = {}, connect = 0, connectAngle = 30, maxWidth = Math.max(3, 0.02 * Math.max(w, h)), share = 0.85, match = 0.75 } = {}) {
  const body = [], pending = [];
  let nFill = 0, nStroke = 0, nSeg = 0;
  for (const p of readPaths(svg)) {
    const polys = parsePath(p.d).map((sp) => samplePolygon(sp.segs, 0.25).map(([x, y]) => [x + p.dx, y + p.dy])).filter((q) => q.length >= 3);
    if (!polys.length) continue;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const q of polys) for (const [x, y] of q) { if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y; }
    const asStrokes = strokes ? strokesForShape(polys, [x0, y0, x1, y1], { maxWidth, share, match, tol, brush, brushOpts }) : null;
    if (asStrokes && asStrokes.brush && connect > 0) {
      // kept aside: joined with pieces of the same line from other shapes after all shapes are read
      // each point carries its drawing position (slot), so a joined line goes back under the shapes that covered it
      const slot = body.length;
      body.push("");
      for (const ln of asStrokes.lines) pending.push({ pts: ln.map((q) => [q[0], q[1], q[2], slot]), fill: p.fill });
      continue;
    }
    if (asStrokes && asStrokes.brush) {
      // brush strokes are filled shapes: fitted straight-first like the blocks, but tighter so tips stay sharp
      let d = "";
      for (const q of asStrokes.brush) {
        const segs = fitStroke(q.concat([q[0]]), { tol: Math.min(tol, 0.5), cornerDeg: 50 });
        nSeg += segs.length;
        d += segsToD(segs);
      }
      body.push(`<path d="${d}" fill="${p.fill}" data-brush="1"/>`);
      nStroke += asStrokes.brush.length;
      continue;
    }
    if (asStrokes) {
      body.push(strokesToSvg(asStrokes, p.fill, w, h).replace(/'/g, '"'));
      nStroke += asStrokes.length;
      for (const st of asStrokes) nSeg += st.segments.length;
      continue;
    }
    // a colour block: each subpath refitted straight-first on a lightly smoothed outline
    let d = "";
    for (const q of polys) {
      // resample to ~1 px first: smoothing averages neighbouring points, and a long straight edge sampled with only
      // its two ends would pull a corner towards points far away and cut it off
      const soft = smoothContour(resampleClosed(q, 1), smooth);
      if (soft.length < 3) continue;
      const segs = fitStroke(soft.concat([soft[0]]), { tol, cornerDeg: 45 });
      nSeg += segs.length;
      d += segsToD(segs);
    }
    if (!d) continue;
    body.push(`<path d="${d}" fill="${p.fill}"/>`); // nonzero, as in the source: refitting keeps each subpath's direction
    nFill++;
  }
  if (pending.length) {
    // connect: pieces of one line that VTracer split across shapes are joined when their colours are close, their
    // ends point the same way and the gap is at most `connect` px; then drawn as brush strokes on top
    const groups = [];
    for (const it of pending) {
      const lab = oklab(...[1, 3, 5].map((k) => parseInt(it.fill.slice(k, k + 2), 16)));
      let g = groups.find((G) => Math.hypot(G.lab[0] - lab[0], G.lab[1] - lab[1], G.lab[2] - lab[2]) < 0.08);
      if (!g) groups.push((g = { lab, fill: it.fill, items: [] }));
      g.items.push(it.pts);
    }
    for (const g of groups) {
      for (const line of joinStrokes(g.items, { maxGap: connect, maxAngle: connectAngle })) {
        const q = brushOutline(line.map((p) => [p[0], p[1]]), line.map((p) => p[2] ?? 1), brushOpts);
        if (!q) continue;
        const segs = fitStroke(q.concat([q[0]]), { tol: Math.min(tol, 0.5), cornerDeg: 50 });
        nSeg += segs.length;
        nStroke++;
        let slot = Infinity;
        for (const p of line) if (p[3] < slot) slot = p[3];
        body[slot] += `<path d="${segsToD(segs)}" fill="${g.fill}" data-brush="1"/>`; // at its lowest piece's place
      }
    }
  }
  return { svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}">${body.join("")}</svg>`, fills: nFill, strokes: nStroke, segments: nSeg };
}

/**
 * A label map as stacked colour blocks: one block per connected area, largest enclosed area first (a block never
 * covers what it encloses, so no holes are needed); each outline traced on pixel corners, lightly smoothed, pushed
 * out by `bleed` (neighbours overlap instead of leaving hairline gaps) and fitted straight-first. Label < 0 = none.
 */
export function blocksFromLabels(labels, w, h, fillOf, { tol = 0.8, smooth = 1, bleed = 0.6 } = {}) {
  const { comp, regions } = components(labels, w, h);
  for (const r of regions) r.filled = filledArea(comp, w, r);
  regions.sort((a, b) => b.filled - a.filled || b.area - a.area);
  const paths = [];
  let segments = 0;
  for (const r of regions) {
    if (labels[r.seed] < 0) continue;
    const outline = offsetContour(smoothContour(resampleClosed(traceOuter(comp, w, h, r, { raw: true }), 1), smooth), bleed);
    if (outline.length < 3) continue;
    const segs = fitStroke(outline.concat([outline[0]]), { tol, cornerDeg: 45 });
    if (!segs.length) continue;
    segments += segs.length;
    paths.push(`<path d="${segsToD(segs)}" fill="${fillOf(labels[r.seed])}"/>`);
  }
  return { paths, segments };
}

/**
 * Colour the way cel animation is coloured: the line art splits the picture into closed areas (gaps up to 2 x gap
 * px closed first, like a paint bucket's "close gaps"), each area is filled flat with the median colour of its own
 * pixels away from the lines, small areas join the neighbour they touch most, and the colour runs on under the lines
 * (the lines are drawn on top). lineMask: 1 = ink. Returns { labels, colours (hex per label), parent (per label: the
 * area label a tones-split shadow belongs to, else the label itself) }.
 */
export function bucketFill(data, w, h, lineMask, { gap = 2, minArea = 40, tones = false, toneDiff = 0.06 } = {}) {
  // walls: the line pixels grown by `gap`, so a gap narrower than about 2 x gap no longer lets colour through
  const toInk = distanceTo(lineMask, w, h), wall = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) wall[i] = toInk[i] <= gap ? 1 : 0;
  const lab = new Int32Array(w * h);
  for (let i = 0; i < w * h; i++) lab[i] = wall[i] ? -1 : 0;
  const { comp, regions } = components(lab, w, h);
  // one label per open area; colour = median of its pixels (they are all at least gap px away from any line)
  const colours = [], parent = [], labels = new Int32Array(w * h).fill(-1), samples = new Map();
  for (let i = 0; i < w * h; i++) {
    if (wall[i]) continue;
    let a = samples.get(comp[i]);
    if (!a) samples.set(comp[i], (a = []));
    a.push(i);
  }
  const hexOf = (rgb) => "#" + rgb.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
  for (const r of regions) {
    const px = samples.get(r.id);
    if (!px) continue;
    const med = [0, 1, 2].map((c) => { const v = px.map((i) => data[4 * i + c]).sort((p, q) => p - q); return v[v.length >> 1]; });
    let id = colours.length;
    colours.push(hexOf(med)); parent.push(id);
    if (tones && px.length >= 4 * minArea) {
      // a second tone (a shadow) inside the area: 2-means on lightness; kept when the two differ enough and both
      // cover a real part of the area
      const L = px.map((i) => oklab(data[4 * i], data[4 * i + 1], data[4 * i + 2])[0]);
      let c1 = Infinity, c2 = -Infinity; // (a loop: spreading a whole area into Math.min overflows the stack)
      for (const v of L) { if (v < c1) c1 = v; if (v > c2) c2 = v; }
      for (let it = 0; it < 8; it++) {
        let s1 = 0, n1 = 0, s2 = 0, n2 = 0;
        for (const v of L) if (Math.abs(v - c1) <= Math.abs(v - c2)) { s1 += v; n1++; } else { s2 += v; n2++; }
        if (n1) c1 = s1 / n1;
        if (n2) c2 = s2 / n2;
      }
      const dark = px.filter((_, k) => Math.abs(L[k] - c1) < Math.abs(L[k] - c2));
      if (c2 - c1 > toneDiff && dark.length > 0.15 * px.length && dark.length < 0.85 * px.length) {
        const light = px.filter((_, k) => Math.abs(L[k] - c1) >= Math.abs(L[k] - c2));
        const medOf = (set) => [0, 1, 2].map((c) => { const v = set.map((i) => data[4 * i + c]).sort((p, q) => p - q); return v[v.length >> 1]; });
        colours[id] = hexOf(medOf(light));
        const shade = colours.length;
        colours.push(hexOf(medOf(dark))); parent.push(id);
        for (const i of light) labels[i] = id;
        for (const i of dark) labels[i] = shade;
        continue;
      }
    }
    for (const i of px) labels[i] = id;
  }
  // small areas and shade specks join their neighbour; then the colours run on under the walls
  let out = mergeSmall(labels, w, h, minArea);
  const under = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) under[i] = out[i] < 0 ? 1 : 0;
  out = fillUnder(out, under, w, h);
  return { labels: out, colours, parent }; // parent[label]: the area a shadow tone belongs to (itself for an area)
}

/**
 * One pass of detail removal on a label map of colour groups: each connected piece that is thin (area / half
 * perimeter < thin) or small (area < minArea) is relabelled to the neighbour it shares most border with, when the two
 * colours differ by less than keepDiff (OKLab). Pieces under lines (label -1) are left alone. keep (optional, 1 per
 * pixel): the detail brush; a piece mostly inside it is only absorbed when it is a speck under KEEP_MIN px (thin
 * pieces stay: a 1 px pen stroke and a 1 px grey edge cannot be told apart by width, and the brush asks for detail).
 */
const KEEP_MIN = 3;
function absorbDetails(labels, w, h, groups, { thin, minArea, keepDiff, keep = null, noise = null, keepColour = 0 }) {
  const { comp, regions } = components(labels, w, h);
  const perim = new Float64Array(regions.length), border = new Map(), kept = new Float64Array(regions.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, c = comp[i];
    if (keep && keep[i]) kept[c]++;
    for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) {
      if (j < 0) { perim[c]++; continue; }
      if (comp[j] === c) continue;
      perim[c]++;
      if (labels[j] < 0) continue;
      let m = border.get(c);
      if (!m) border.set(c, (m = new Map()));
      m.set(labels[j], (m.get(labels[j]) || 0) + 1);
    }
  }
  const lab = labels.slice(), to = new Int32Array(regions.length).fill(-2);
  for (const r of regions) {
    if (r.label < 0 || !border.get(r.id)) continue;
    const brushed = keep && 2 * kept[r.id] >= r.area;
    const isThin = !brushed && r.area / (perim[r.id] / 2) < thin, isSmall = r.area < (brushed ? KEEP_MIN : minArea);
    if (!isThin && !isSmall) continue;
    let best = -1, bc = -1, second = -1, sc = -1;
    for (const [l, n] of border.get(r.id)) {
      if (n > bc) { second = best; sc = bc; bc = n; best = l; } else if (n > sc) { second = l; sc = n; }
    }
    const a = groups[r.label].lab, b = groups[best].lab;
    // dynamic merging keeps faint details, but never the anti-aliased fringe of an edge: a thin piece whose colour lies
    // between the two colours it separates (grey between a black line and white paper) is absorbed as before
    if (noise && isThin && second >= 0 && second !== best && betweenColours(a, b, groups[second].lab)) { to[r.id] = best; continue; }
    // dynamic: a piece is absorbed only when its colour step is within what the local noise can explain; on a clean
    // drawing a faint grey hatch line (a small step, far above the noise) stays, in heavy JPEG it goes
    let limit = noise ? noiseKeepDiff(noise, (r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2, keepDiff) : keepDiff;
    if (keepColour && !isThin && r.area >= SPECK) limit = Math.min(limit, keepColour); // small but its own colour: keep
    if (Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < limit) to[r.id] = best;
  }
  for (let i = 0; i < w * h; i++) { const t = to[comp[i]]; if (t !== -2) lab[i] = t; }
  return lab;
}

/**
 * Local JPEG/scan noise of an image, for dynamic clean-up and merging. Measured only where the picture is FLAT (no
 * stroke, no edge: a pixel whose 3 x 3 neighbourhood spans < 0.08 OKLab lightness), as the pixel's OKLab distance
 * to the mean of that neighbourhood; summarised per cell x cell block by the median. A fine pen stroke is not flat,
 * so it never counts as noise. A block with too few flat pixels takes the image's median.
 * Returns { grid: Float32Array, cell, gw, gh }.
 */
export function noiseGrid(data, w, h, cell = 16) {
  const n = w * h, L = new Float32Array(n), A = new Float32Array(n), B = new Float32Array(n);
  for (let i = 0; i < n; i++) { const c = oklab(data[4 * i], data[4 * i + 1], data[4 * i + 2]); L[i] = c[0]; A[i] = c[1]; B[i] = c[2]; }
  const gw = Math.ceil(w / cell), gh = Math.ceil(h / cell), grid = new Float32Array(gw * gh).fill(-1), vals = [];
  for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
    vals.length = 0;
    for (let y = Math.max(1, gy * cell); y < Math.min(h - 1, (gy + 1) * cell); y++) for (let x = Math.max(1, gx * cell); x < Math.min(w - 1, (gx + 1) * cell); x++) {
      let lo = 1, hi = 0, mL = 0, mA = 0, mB = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const j = (y + dy) * w + x + dx; lo = Math.min(lo, L[j]); hi = Math.max(hi, L[j]); mL += L[j]; mA += A[j]; mB += B[j]; }
      if (hi - lo >= 0.08) continue; // a stroke or an edge passes here
      const i = y * w + x;
      vals.push(Math.hypot(L[i] - mL / 9, A[i] - mA / 9, B[i] - mB / 9));
    }
    if (vals.length >= cell * cell * 0.2) { vals.sort((a, b) => a - b); grid[gy * gw + gx] = vals[vals.length >> 1]; }
  }
  const known = Array.from(grid).filter((v) => v >= 0).sort((a, b) => a - b), fallback = known.length ? known[known.length >> 1] : 0;
  for (let k = 0; k < grid.length; k++) if (grid[k] < 0) grid[k] = fallback;
  return { grid, cell, gw, gh };
}
const SPECK = 6; // px: pieces below this are specks whatever their colour
/**
 * Colour first: mergeSmall absorbs every piece under minArea whatever its colour, which loses eye highlights, blush,
 * pupils. Give back each piece of `fine` (pre merged only to SPECK) that is not thin (anti-aliased edge fringes are
 * thin) and whose colour differs from what it was absorbed into by more than keepColour (OKLab).
 */
function restoreColourPieces(pre, labels, w, h, groups, { thin, keepColour }) {
  const fine = mergeSmall(pre, w, h, SPECK), { comp, regions } = components(fine, w, h), perim = new Float64Array(regions.length);
  const into = new Map(); // region -> Map(merged label -> pixels)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, c = comp[i];
    for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) if (j < 0 || comp[j] !== c) perim[c]++;
    if (fine[i] < 0 || labels[i] === fine[i]) continue;
    let m = into.get(c);
    if (!m) into.set(c, (m = new Map()));
    m.set(labels[i], (m.get(labels[i]) || 0) + 1);
  }
  const back = new Uint8Array(regions.length);
  for (const r of regions) {
    const m = into.get(r.id);
    if (!m || r.label < 0 || r.area < SPECK || r.area / (perim[r.id] / 2) < thin) continue;
    let best = -1, bc = -1;
    for (const [l, n] of m) if (n > bc) { bc = n; best = l; }
    if (best < 0) continue;
    const a = groups[r.label].lab, b = groups[best].lab;
    if (Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) > keepColour) back[r.id] = 1;
  }
  const out = labels.slice();
  for (let i = 0; i < w * h; i++) if (back[comp[i]]) out[i] = fine[i];
  return out;
}
const NOISE_K = 3, NOISE_MIN_DIFF = 0.02, NOISE_CLEAN = 0.006;
/** Is colour c (OKLab) on the way from p to q: within 0.03 of the segment p-q, strictly inside it? */
function betweenColours(c, p, q) {
  const d = [q[0] - p[0], q[1] - p[1], q[2] - p[2]], dd = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
  if (dd < 1e-6) return false; // the same colour on both sides: c is a line of its own, not a fringe
  const t = ((c[0] - p[0]) * d[0] + (c[1] - p[1]) * d[1] + (c[2] - p[2]) * d[2]) / dd;
  if (t <= 0.05 || t >= 0.95) return false;
  return Math.hypot(c[0] - p[0] - t * d[0], c[1] - p[1] - t * d[1], c[2] - p[2] - t * d[2]) < 0.03;
}
/** The noise around (x, y): the largest cell value in the 3 x 3 cells around it. */
export function noiseAt(noise, x, y) {
  const cx = Math.min(noise.gw - 1, Math.floor(x / noise.cell)), cy = Math.min(noise.gh - 1, Math.floor(y / noise.cell));
  let v = 0;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const X = cx + dx, Y = cy + dy;
    if (X >= 0 && Y >= 0 && X < noise.gw && Y < noise.gh) v = Math.max(v, noise.grid[Y * noise.gw + X]);
  }
  return v;
}
/** Colour step under which a piece counts as noise at (x, y): 3 x the local noise, between 0.02 and keepDiff. */
function noiseKeepDiff(noise, x, y, keepDiff) {
  return Math.min(keepDiff, Math.max(NOISE_MIN_DIFF, NOISE_K * noiseAt(noise, x, y)));
}

/**
 * Merge colour blocks under the lines: blocks of (nearly) the same colour that are cut apart only by a line or a
 * thin gap become one block, and the lines are drawn on top. Pixels under a line belong to whichever colour is
 * around them (the line covers the seam), so where two different colours meet under a line the boundary runs
 * along the line's middle.
 * Input: a refined SVG (colour blocks as plain fills; lines as brush fills with data-brush or stroked paths), its
 * size, and: diff (OKLab distance under which two colours count as one), thin and minArea (slivers narrower than thin
 * px and specks under minArea px are absorbed: the details the eye ignores), tol and smooth (edge fit tolerance and
 * smoothing), keep (the detail brush: 1 per pixel; there only specks under 3 px are absorbed). Returns
 * { svg, blocks, lines, segments, labels, fills }.
 */
export function mergeBlocksSvg(svg, w, h, { diff = 0.03, tol = 0.8, smooth = 1, minArea = 12, thin = 1.5, keepDiff = 0.2, bleed = 0.6, gap = 3, under: extraUnder = null, inkL = 0.35, keep = null, noise = null, keepColour = 0 } = {}) {
  const elems = svg.match(/<path\b[^>]*\/>/g) || [];
  const isLine = (e) => /data-brush="1"/.test(e) || /\bstroke="#/.test(e);
  const attr = (e, k) => (e.match(new RegExp(`\\b${k}="([^"]*)"`)) || [])[1];
  const polysOf = (d) => parsePath(d).map((sp) => samplePolygon(sp.segs, 0.25)).filter((q) => q.length >= 3);
  // 1. the visible block under every pixel, in stacking order; 2. the pixels the lines cover
  const top = new Int32Array(w * h).fill(-1), under = new Uint8Array(w * h);
  const blocks = [], lines = [];
  for (const e of elems) {
    if (isLine(e)) {
      lines.push(e);
      if (/data-brush/.test(e)) {
        // even-odd over the subpaths, so a ring-shaped line keeps its hole
        const cover = new Map();
        for (const q of polysOf(attr(e, "d"))) rasterPolygon(q, w, h, (i) => cover.set(i, (cover.get(i) || 0) ^ 1));
        for (const [i, v] of cover) if (v) under[i] = 1;
      } else {
        // a stroked line: stamp discs of its width along it
        const r = (+attr(e, "stroke-width") || 1) / 2;
        for (const sp of parsePath(attr(e, "d"))) for (const [x, y] of samplePolygon(sp.segs, 0.25)) {
          for (let yy = Math.max(0, Math.floor(y - r)); yy <= Math.min(h - 1, Math.ceil(y + r)); yy++) for (let xx = Math.max(0, Math.floor(x - r)); xx <= Math.min(w - 1, Math.ceil(x + r)); xx++) {
            if ((xx + 0.5 - x) ** 2 + (yy + 0.5 - y) ** 2 <= r * r) under[yy * w + xx] = 1;
          }
        }
      }
      continue;
    }
    const fill = attr(e, "fill");
    if (!fill || fill === "none") continue;
    const k = blocks.length;
    blocks.push(fill);
    // nonzero fill of all subpaths: a hole subpath (opposite direction) is cut out by even-odd parity per pixel
    const cover = new Map();
    for (const q of polysOf(attr(e, "d"))) rasterPolygon(q, w, h, (i) => cover.set(i, (cover.get(i) || 0) ^ 1));
    for (const [i, v] of cover) if (v) top[i] = k;
  }
  const visible = new Float64Array(blocks.length);
  for (let i = 0; i < w * h; i++) if (top[i] >= 0) visible[top[i]]++;
  // extra "under a line" pixels from outside (a line-extraction model's map): the lines drawn there cover them, so
  // the grey fringe pieces VTracer made around those lines are absorbed into the colour around them
  // Real ink is never absorbed: a pixel whose visible block is dark (OKLab L < inkL) keeps its block, so a thick
  // outline the extractor drew thinner does not break into dashes
  if (extraUnder) {
    const Lof = blocks.map((fill) => oklab(...[1, 3, 5].map((k) => parseInt(fill.slice(k, k + 2), 16)))[0]);
    for (let i = 0; i < w * h; i++) if (extraUnder[i] && !(top[i] >= 0 && Lof[top[i]] < inkL)) under[i] = 1;
  }
  // 3. colour groups: biggest visible blocks first, each joins the first group within diff of its seed colour;
  // a group is painted in the area-weighted mean of its members (so a big background keeps its own colour)
  const rgbOf = (fill) => [1, 3, 5].map((k) => parseInt(fill.slice(k, k + 2), 16));
  const groups = [], gOf = new Int32Array(blocks.length);
  for (const k of blocks.map((_, k) => k).sort((a, b) => visible[b] - visible[a])) {
    const rgb = rgbOf(blocks[k]), lab = oklab(...rgb);
    let g = groups.findIndex((G) => Math.hypot(G.lab[0] - lab[0], G.lab[1] - lab[1], G.lab[2] - lab[2]) < diff);
    if (g < 0) { g = groups.length; groups.push({ lab, sum: [0, 0, 0], n: 0 }); }
    gOf[k] = g;
    const wt = Math.max(1, visible[k]);
    for (let c = 0; c < 3; c++) groups[g].sum[c] += wt * rgb[c];
    groups[g].n += wt;
  }
  for (const G of groups) G.fill = "#" + G.sum.map((v) => Math.round(v / G.n).toString(16).padStart(2, "0")).join("");
  // 4. a label map by colour group; pixels under lines (and uncovered ones) take the colour around them
  let labels = new Int32Array(w * h);
  const dontCare = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) { if (under[i] || top[i] < 0) { dontCare[i] = 1; labels[i] = 0; } else labels[i] = gOf[top[i]]; }
  labels = fillUnder(labels, dontCare, w, h);
  // ignore details the eye ignores: slivers narrower than `thin` px (JPEG halos along edges: the in-between colours
  // that make edges look blurry) and specks smaller than minArea go to the block they share most border with, but
  // only when their colour is close to it (< keepDiff): a bright highlight in an eye is small yet stays
  for (let pass = 0; pass < 3; pass++) labels = absorbDetails(labels, w, h, groups, { thin, minArea, keepDiff, keep, noise, keepColour });
  // the background (the group along the image border) must not spread through the pixels under lines: it would
  // join the outside with white areas inside the drawing (a face, a bow) into one block, which is then dropped as
  // background and leaves those areas see-through. Line pixels it took stay unassigned (-1); lines cover them
  const border = new Map();
  for (let x = 0; x < w; x++) for (const y of [0, h - 1]) { const l = labels[y * w + x]; border.set(l, (border.get(l) || 0) + 1); }
  let bg = -1, most = 0;
  for (const [l, c] of border) if (c > most) { most = c; bg = l; }
  for (let i = 0; i < w * h; i++) if (dontCare[i] && labels[i] === bg) labels[i] = -1;
  // ...and white inside the drawing that reaches the outside only through a narrow gap in an outline is inside
  // too: flood from the border through the background colour, but only where the passage is wider than 2 x gap px;
  // what the flood does not reach becomes its own block (same colour) instead of part of the dropped background
  if (bg >= 0) {
    const notBg = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) notBg[i] = labels[i] === bg ? 0 : 1;
    const room = distanceTo(notBg, w, h), seen = new Uint8Array(w * h), stack = [];
    for (let x = 0; x < w; x++) for (const y of [0, h - 1]) { const i = y * w + x; if (room[i] > gap && !seen[i]) { seen[i] = 1; stack.push(i); } }
    for (let y = 0; y < h; y++) for (const x of [0, w - 1]) { const i = y * w + x; if (room[i] > gap && !seen[i]) { seen[i] = 1; stack.push(i); } }
    while (stack.length) {
      const i = stack.pop(), x = i % w;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
        if (j >= 0 && j < w * h && !seen[j] && room[j] > gap) { seen[j] = 1; stack.push(j); }
      }
    }
    const reach = distanceTo(seen, w, h);
    const inner = groups.length;
    groups.push({ ...groups[bg] });
    for (let i = 0; i < w * h; i++) if (labels[i] === bg && reach[i] > gap + 1) labels[i] = inner;
  }
  // specks go to their neighbour; under the detail brush only the tiniest (KEEP_MIN px) do
  const pre = labels;
  labels = mergeSmall(pre, w, h, minArea);
  if (keepColour) labels = restoreColourPieces(pre, labels, w, h, groups, { thin, keepColour });
  if (keep || noise) {
    // the brush, and (dynamic merging) clean parts of the picture: only specks under KEEP_MIN px go there
    const fine = mergeSmall(pre, w, h, KEEP_MIN);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if ((keep && keep[i]) || (noise && noiseAt(noise, x, y) < NOISE_CLEAN)) labels[i] = fine[i];
    }
  }
  // 5. one block per connected area, stacked largest enclosed area first
  const traced = blocksFromLabels(labels, w, h, (l) => groups[l].fill, { tol, smooth, bleed });
  const body = traced.paths;
  let nSeg = traced.segments;
  for (const e of lines) {
    nSeg += ((attr(e, "d") || "").match(/[CL]/g) || []).length;
    body.push(e);
  }
  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}">${body.join("")}</svg>`, blocks: body.length - lines.length, lines: lines.length, segments: nSeg,
    labels, fills: groups.map((G) => G.fill), // the merged colour map (label per pixel, -1 = under a line) and its colours
  };
}
