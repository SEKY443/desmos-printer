// Line art -> artist-like strokes: thin the line mask to centrelines, split the skeleton graph into separate
// paths, rejoin the ones that continue smoothly through a junction, and describe every path with as few
// straight lines / gentle cubics as possible (straight first).
//
// Coordinates: the pure functions below work in pixel-index space (pixel (x, y) is the point [x, y]).
// Only extractStrokes() shifts its output by +0.5 so strokes sit on pixel centres in the pixel-corner space
// that vectorize() in raster.js uses for its fills.
import { distanceTo, fitCubics } from "./raster.js";

const dist2 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const same = (a, b) => Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9;
const RAD = 180 / Math.PI;

function polyLength(pts) {
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += dist2(pts[i - 1], pts[i]);
  return s;
}
function dedupe(pts) {
  const out = [];
  for (const p of pts) if (!out.length || !same(out[out.length - 1], p)) out.push(p);
  return out;
}
const angleBetween = (a, b) => Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1]))) * RAD;
function unit(a) {
  const l = Math.hypot(a[0], a[1]);
  return l < 1e-12 ? [0, 0] : [a[0] / l, a[1] / l];
}

// ---------- 1. skeletonize ----------

/**
 * Zhang-Suen thinning (two alternating sub-iterations with the usual neighbour-count / transition-count tests) plus a clean-up that
 * removes pixels that are redundant for 8-connectivity (stair-step corners), so every junction is a genuine one.
 * Works on a zero-padded copy; only boundary pixels are re-examined after each pass, so big blobs stay cheap.
 */
export function skeletonize(mask, w, h) {
  const W = w + 2, H = h + 2;
  const img = new Uint8Array(W * H);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (mask[y * w + x]) img[(y + 1) * W + x + 1] = 1;
  zhangSuen(img, W, H);
  pruneRedundant(img, W, H);
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[y * w + x] = img[(y + 1) * W + x + 1];
  return out;
}

function zhangSuen(img, W, H) {
  const N = W * H;
  const off = [-W, -W + 1, 1, W + 1, W, W - 1, -1, -W - 1];
  const deletable = (p, pass) => {
    const p2 = img[p - W], p3 = img[p - W + 1], p4 = img[p + 1], p5 = img[p + W + 1];
    const p6 = img[p + W], p7 = img[p + W - 1], p8 = img[p - 1], p9 = img[p - W - 1];
    const B = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
    if (B < 2 || B > 6) return false;
    const A = (!p2 && p3) + (!p3 && p4) + (!p4 && p5) + (!p5 && p6) + (!p6 && p7) + (!p7 && p8) + (!p8 && p9) + (!p9 && p2);
    if (A !== 1) return false;
    return pass === 0 ? p2 * p4 * p6 === 0 && p4 * p6 * p8 === 0 : p2 * p4 * p8 === 0 && p2 * p6 * p8 === 0;
  };
  let cand = [];
  for (let p = W; p < N - W; p++) {
    if (!img[p]) continue;
    if (!(img[p - W] && img[p - W + 1] && img[p + 1] && img[p + W + 1] && img[p + W] && img[p + W - 1] && img[p - 1] && img[p - W - 1])) cand.push(p);
  }
  const stamp = new Int32Array(N);
  let mark = 0, changed = true;
  while (changed) {
    changed = false;
    for (let pass = 0; pass < 2; pass++) {
      const del = [];
      for (const p of cand) if (img[p] && deletable(p, pass)) del.push(p);
      if (!del.length) continue;
      changed = true;
      for (const p of del) img[p] = 0;
      // survivors stay candidates; so do set neighbours of deleted pixels (they just became boundary pixels)
      mark++;
      const next = [];
      for (const p of cand) if (img[p] && stamp[p] !== mark) { stamp[p] = mark; next.push(p); }
      for (const p of del) for (const o of off) { const q = p + o; if (img[q] && stamp[q] !== mark) { stamp[q] = mark; next.push(q); } }
      cand = next;
    }
  }
}

/**
 * Delete pixels whose set neighbours all stay 8-connected without them, except genuine junction pixels (three
 * or more separate neighbour groups). Leaves a skeleton where a pixel has 3+ neighbours only at real junctions.
 */
function pruneRedundant(img, W, H) {
  const pix = [];
  for (let p = W; p < W * H - W; p++) if (img[p]) pix.push(p);
  const r = new Uint8Array(8);
  const redundant = (p) => {
    r[0] = img[p - W]; r[1] = img[p - W + 1]; r[2] = img[p + 1]; r[3] = img[p + W + 1];
    r[4] = img[p + W]; r[5] = img[p + W - 1]; r[6] = img[p - 1]; r[7] = img[p - W - 1];
    let B = 0, A = 0;
    for (let i = 0; i < 8; i++) { B += r[i]; if (r[i] && !r[(i + 7) & 7]) A++; }
    if (B < 2 || A < 1 || A > 2) return false;
    if (A === 1) return true;
    // two groups: connected only through a diagonal contact between two edge neighbours (N-E, E-S, S-W, W-N)
    for (let i = 0; i < 8; i += 2) if (r[i] && r[(i + 2) & 7] && !r[(i + 1) & 7]) return true;
    return false;
  };
  let changed = true;
  while (changed) {
    changed = false;
    for (const p of pix) if (img[p] && redundant(p)) { img[p] = 0; changed = true; }
  }
}

// ---------- 2. traceStrokes ----------

/**
 * Split a skeleton into separate paths at junctions and endpoints. Junction pixels that touch each other form one
 * node (placed at their centroid, so strokes that meet there share an end point). Spurs shorter than `minSpur`
 * are dropped and the junction re-merged; junctions closer together than `minSpur` collapse into one.
 * Optional `dist` (distance-to-background field, w*h) widens the spur limit to `spurWidth` x the local half-width
 * so the forks thinning leaves at the ends and corners of thick lines go away too.
 * Pure rings with no junction come back as closed polylines (first point repeated at the end).
 */
export function traceStrokes(skel, w, h, { minSpur = 4, dist = null, spurWidth = 1.5, linkWidth = 6, trim = 0 } = {}) {
  const W = w + 2, H = h + 2, N = W * H;
  const S = new Uint8Array(N);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (skel[y * w + x]) S[(y + 1) * W + x + 1] = 1;
  pruneRedundant(S, W, H);
  const off = [-W, -W + 1, 1, W + 1, W, W - 1, -1, -W - 1];
  const px = (p) => p % W - 1, py = (p) => ((p / W) | 0) - 1;

  const pix = [], B = new Uint8Array(N);
  for (let p = W; p < N - W; p++) {
    if (!S[p]) continue;
    pix.push(p);
    let b = 0;
    for (const o of off) b += S[p + o];
    B[p] = b;
  }

  // nodes: every endpoint (1 neighbour) and every cluster of junction pixels (3+ neighbours)
  const nodes = []; // {x, y, n}
  const nodeOf = new Int32Array(N).fill(-1);
  const isJ = (p) => S[p] && B[p] >= 3;
  for (const p of pix) {
    if (B[p] === 1) { nodeOf[p] = nodes.length; nodes.push({ x: px(p), y: py(p), n: 1 }); }
  }
  for (const p of pix) {
    if (!isJ(p) || nodeOf[p] >= 0) continue;
    const id = nodes.length, stack = [p], node = { x: 0, y: 0, n: 0 };
    nodeOf[p] = id;
    while (stack.length) {
      const q = stack.pop();
      node.x += px(q); node.y += py(q); node.n++;
      for (const o of off) { const m = q + o; if (isJ(m) && nodeOf[m] < 0) { nodeOf[m] = id; stack.push(m); } }
    }
    node.x /= node.n; node.y /= node.n;
    nodes.push(node);
  }

  // edges: walk from each node pixel along degree-2 pixels to the next node pixel
  const visited = new Uint8Array(N);
  const edges = [];
  const addEdge = (a, b, pts) => {
    pts[0] = [nodes[a].x, nodes[a].y];
    pts[pts.length - 1] = [nodes[b].x, nodes[b].y];
    edges.push({ a, b, pts, len: polyLength(pts), dead: false });
  };
  for (const q of pix) {
    if (nodeOf[q] < 0) continue;
    for (const o of off) {
      const m = q + o;
      if (!S[m]) continue;
      if (nodeOf[m] >= 0) {
        if (nodeOf[m] === nodeOf[q] || q > m) continue; // same cluster, or the edge is created from the other side
        addEdge(nodeOf[q], nodeOf[m], [[px(q), py(q)], [px(m), py(m)]]);
        continue;
      }
      if (visited[m]) continue;
      const pts = [[px(q), py(q)]];
      let prev = q, cur = m;
      for (let guard = 0; guard < N; guard++) {
        visited[cur] = 1;
        pts.push([px(cur), py(cur)]);
        let next = -1;
        for (const o2 of off) { const k = cur + o2; if (S[k] && k !== prev) { next = k; break; } }
        if (next < 0) { next = prev; } // dead end (cannot happen on a cleaned skeleton)
        if (nodeOf[next] >= 0) { pts.push([px(next), py(next)]); prev = cur; cur = next; break; }
        prev = cur; cur = next;
      }
      if (nodeOf[cur] >= 0) addEdge(nodeOf[q], nodeOf[cur], pts);
    }
  }

  // contract and prune the graph
  const parent = nodes.map((_, i) => i);
  const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  const halfWidth = (r) => {
    if (!dist) return 0;
    const x = Math.min(w - 1, Math.max(0, Math.round(nodes[r].x))), y = Math.min(h - 1, Math.max(0, Math.round(nodes[r].y)));
    return dist[y * w + x];
  };
  const limit = (r) => Math.max(minSpur, spurWidth * halfWidth(r));
  const linkLimit = (r) => Math.max(minSpur, linkWidth * halfWidth(r));
  for (let round = 0; round < 64; round++) {
    let changed = false;
    const deg = new Map();
    const bump = (r) => deg.set(r, (deg.get(r) || 0) + 1);
    for (const e of edges) if (!e.dead) { bump(find(e.a)); bump(find(e.b)); }
    // spurs: dead-end edges shorter than the limit at a junction
    const spursAt = new Map();
    for (const e of edges) {
      if (e.dead) continue;
      const ra = find(e.a), rb = find(e.b);
      if (ra === rb) continue;
      let far = -1;
      if (deg.get(ra) === 1 && deg.get(rb) >= 3) far = rb;
      else if (deg.get(rb) === 1 && deg.get(ra) >= 3) far = ra;
      if (far < 0 || e.len >= limit(far)) continue;
      if (!spursAt.has(far)) spursAt.set(far, []);
      spursAt.get(far).push(e);
    }
    for (const [far, list] of spursAt) {
      list.sort((a, b) => b.len - a.len);
      // when every arm is short (a tiny cross) keep the two longest so a short line through it survives
      const keep = deg.get(far) - list.length >= 1 ? 0 : Math.min(2, list.length);
      for (let i = keep; i < list.length; i++) { list[i].dead = true; changed = true; }
    }
    // contract short links between two junctions (thinning often splits a crossing into two close T-junctions)
    const deg2 = new Map();
    for (const e of edges) if (!e.dead) { const a = find(e.a), b = find(e.b); deg2.set(a, (deg2.get(a) || 0) + 1); deg2.set(b, (deg2.get(b) || 0) + 1); }
    const links = edges.filter((e) => !e.dead).sort((a, b) => a.len - b.len);
    for (const e of links) {
      const ra = find(e.a), rb = find(e.b);
      if (ra === rb || deg2.get(ra) < 3 || deg2.get(rb) < 3 || e.len >= Math.max(linkLimit(ra), linkLimit(rb))) continue;
      const A = nodes[ra], Bn = nodes[rb], n = A.n + Bn.n;
      A.x = (A.x * A.n + Bn.x * Bn.n) / n; A.y = (A.y * A.n + Bn.y * Bn.n) / n; A.n = n;
      parent[rb] = ra;
      deg2.set(ra, deg2.get(ra) + deg2.get(rb) - 2);
      e.dead = true; changed = true;
    }
    if (!changed) break;
  }

  // assemble chains: nodes of degree 2 are pass-through, everything else starts or ends a stroke
  const alive = edges.filter((e) => !e.dead);
  const inc = new Map();
  const attach = (r, ent) => { if (!inc.has(r)) inc.set(r, []); inc.get(r).push(ent); };
  for (const e of alive) { attach(find(e.a), { e, end: 0 }); attach(find(e.b), { e, end: 1 }); }
  const pos = (r) => [nodes[r].x, nodes[r].y];
  // Near a junction of thick lines the thinned centreline bends toward the other arms, and the junction centroid
  // can sit a few pixels off the arm's own axis. With `trim` > 0 the points within trim x half-width of such a
  // junction are dropped and the arm instead ends at the point of its own straight axis closest to the centroid.
  const trimHead = (pts, node) => {
    const rho = trim * halfWidth(node);
    if (rho <= 0 || polyLength(pts) < 2.5 * rho) return pts;
    let acc = 0, i = 1;
    while (i < pts.length - 1 && acc < rho) { acc += dist2(pts[i - 1], pts[i]); i++; }
    const rest = pts.slice(i), q = rest[0];
    let far = rest[rest.length - 1], run = 0;
    for (let k = 1; k < rest.length; k++) { run += dist2(rest[k - 1], rest[k]); if (run >= Math.max(6, rho)) { far = rest[k]; break; } }
    const d = unit([q[0] - far[0], q[1] - far[1]]), c = pts[0];
    const t = Math.max(0, (c[0] - q[0]) * d[0] + (c[1] - q[1]) * d[1]);
    return [[q[0] + d[0] * t, q[1] + d[1] * t]].concat(rest);
  };
  const orient = (e, end) => { // points of e starting from end `end`, with the node ends snapped to the merged node positions
    let pts = end === 0 ? e.pts.slice() : e.pts.slice().reverse();
    const r0 = find(end === 0 ? e.a : e.b), r1 = find(end === 0 ? e.b : e.a);
    pts[0] = pos(r0);
    pts[pts.length - 1] = pos(r1);
    if (trim > 0) {
      if (inc.get(r0).length >= 3) pts = trimHead(pts, r0);
      if (inc.get(r1).length >= 3) pts = trimHead(pts.reverse(), r1).reverse();
    }
    return pts;
  };
  const used = new Set(), out = [];
  const walk = (first) => {
    let e = first.e, end = first.end;
    const pts = orient(e, end);
    used.add(e);
    for (;;) {
      const cur = find(end === 0 ? e.b : e.a);
      const lst = inc.get(cur);
      if (lst.length !== 2) break;
      const nxt = lst.find((x) => x.e !== e);
      if (!nxt || used.has(nxt.e)) break;
      const seg = orient(nxt.e, nxt.end);
      used.add(nxt.e);
      for (let i = 1; i < seg.length; i++) pts.push(seg[i]);
      e = nxt.e; end = nxt.end;
    }
    return pts;
  };
  for (const [r, lst] of inc) {
    if (lst.length === 2) continue;
    for (const ent of lst) if (!used.has(ent.e)) out.push(walk(ent));
  }
  for (const e of alive) if (!used.has(e)) out.push(walk({ e, end: 0 })); // rings made of degree-2 nodes only

  // rings of plain pixels (no node at all)
  for (const s of pix) {
    if (visited[s] || nodeOf[s] >= 0 || B[s] !== 2) continue;
    const pts = [];
    let prev = -1, cur = s;
    for (let guard = 0; guard < N; guard++) {
      visited[cur] = 1;
      pts.push([px(cur), py(cur)]);
      let next = -1;
      for (const o of off) { const k = cur + o; if (S[k] && k !== prev && !(visited[k] && k !== s)) { next = k; break; } }
      if (next < 0) break;
      prev = cur; cur = next;
      if (cur === s) break;
    }
    pts.push(pts[0].slice());
    out.push(pts);
  }
  return out.map(dedupe).filter((p) => p.length >= 2);
}

// ---------- 3. joinStrokes ----------

// direction of travel towards the end of a polyline (atStart: the first point), ignoring the last pixel or two
// where thinning bends the skeleton toward a junction
function endDirection(pts, atStart) {
  const p = atStart ? pts.slice().reverse() : pts; // now the end of interest is last
  const n = p.length;
  const total = polyLength(p);
  const far = Math.min(10, total * 0.6), near = Math.min(3, far * 0.3);
  const at = (back) => { // point `back` px before the end along the polyline
    let acc = 0;
    for (let i = n - 1; i > 0; i--) {
      const s = dist2(p[i], p[i - 1]);
      if (acc + s >= back) { const t = (back - acc) / (s || 1); return [p[i][0] + (p[i - 1][0] - p[i][0]) * t, p[i][1] + (p[i - 1][1] - p[i][1]) * t]; }
      acc += s;
    }
    return p[0];
  };
  const a = at(far), b = at(near);
  return unit([b[0] - a[0], b[1] - a[1]]);
}

/**
 * Merge strokes whose ends meet (gap <= maxGap px) and whose directions continue smoothly (turn <= maxAngle deg),
 * so a line running through a junction stays one stroke. Candidate pairs are ranked by turn + gap and accepted
 * greedily, each end used once; closed polylines pass through untouched.
 */
export function joinStrokes(polylines, { maxGap = 6, maxAngle = 35 } = {}) {
  const strokes = polylines.map((p) => dedupe(p)).filter((p) => p.length >= 2);
  const isClosed = (p) => p.length > 3 && same(p[0], p[p.length - 1]);
  const ends = []; // {s, atStart, pt, dir}
  strokes.forEach((p, s) => {
    if (isClosed(p)) return;
    ends.push({ s, atStart: true, pt: p[0], dir: endDirection(p, true) });
    ends.push({ s, atStart: false, pt: p[p.length - 1], dir: endDirection(p, false) });
  });
  const cell = Math.max(1, maxGap), key = (cx, cy) => (cx + 4096) * 65536 + (cy + 4096);
  const grid = new Map();
  ends.forEach((e, i) => {
    const k = key(Math.floor(e.pt[0] / cell), Math.floor(e.pt[1] / cell));
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(i);
  });
  const cands = [];
  ends.forEach((u, i) => {
    const cx = Math.floor(u.pt[0] / cell), cy = Math.floor(u.pt[1] / cell);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      for (const j of grid.get(key(cx + dx, cy + dy)) || []) {
        const v = ends[j];
        if (j <= i || v.s === u.s) continue;
        const gap = dist2(u.pt, v.pt);
        if (gap > maxGap) continue;
        const back = [-v.dir[0], -v.dir[1]];
        const turn = angleBetween(u.dir, back);
        if (turn > maxAngle) continue;
        if (gap > 1.5) { // the connector itself must also head the same way as both strokes
          const gv = unit([v.pt[0] - u.pt[0], v.pt[1] - u.pt[1]]);
          if (angleBetween(u.dir, gv) > maxAngle || angleBetween(gv, back) > maxAngle) continue;
        }
        cands.push({ i, j, score: turn + gap });
      }
    }
  });
  cands.sort((a, b) => a.score - b.score || a.i - b.i || a.j - b.j);
  const root = strokes.map((_, i) => i);
  const find = (i) => { while (root[i] !== i) { root[i] = root[root[i]]; i = root[i]; } return i; };
  const link = new Map(); // end index -> end index
  for (const c of cands) {
    if (link.has(c.i) || link.has(c.j)) continue;
    const a = find(ends[c.i].s), b = find(ends[c.j].s);
    if (a === b) continue; // would close a ring
    root[a] = b;
    link.set(c.i, c.j); link.set(c.j, c.i);
  }
  // rebuild: ends are stored in pairs (2k = start, 2k + 1 = end of an open stroke), so partner(i) = i ^ 1
  const partner = (i) => i ^ 1;
  const firstEnd = new Map(); // stroke -> index of its start end
  ends.forEach((e, i) => { if (e.atStart) firstEnd.set(e.s, i); });
  const done = new Set(), out = [];
  strokes.forEach((p, s) => {
    if (done.has(s)) return;
    if (isClosed(p)) { done.add(s); out.push(p); return; }
    // walk to the free end of this chain, then collect strokes from there
    let free = firstEnd.get(s);
    for (let guard = 0; guard <= strokes.length; guard++) {
      const other = link.get(free);
      if (other === undefined) break;
      free = partner(other);
    }
    const pts = [];
    for (let guard = 0; guard <= strokes.length; guard++) {
      const e = ends[free];
      done.add(e.s);
      const seq = e.atStart ? strokes[e.s] : strokes[e.s].slice().reverse();
      for (const pt of seq) if (!pts.length || !same(pts[pts.length - 1], pt)) pts.push(pt);
      const other = link.get(partner(free));
      if (other === undefined) break;
      free = other;
    }
    out.push(pts);
  });
  return out;
}

// ---------- 4. fitStroke ----------

const CORNER_REACH = 4; // px of path on each side used to measure a turn: ignores pixel stair-steps, keeps real corners

// turn angle (deg) at every vertex between the chord reaching back ~CORNER_REACH px and the chord reaching forward
function turnAngles(pts, closed) {
  const n = pts.length, turn = new Float64Array(n);
  if (n < 3) return turn;
  const step = (i, j) => dist2(pts[i], pts[j]);
  for (let i = 0; i < n; i++) {
    if (!closed && (i === 0 || i === n - 1)) continue;
    let acc = 0, j = i, ok = false;
    for (let s = 0; s < n; s++) {
      const k = closed ? (j - 1 + n) % n : j - 1;
      if (k < 0) break;
      acc += step(k, j); j = k;
      if (acc >= CORNER_REACH) { ok = true; break; }
    }
    if (!ok) continue;
    acc = 0;
    let f = i, ok2 = false;
    for (let s = 0; s < n; s++) {
      const k = closed ? (f + 1) % n : f + 1;
      if (k >= n) break;
      acc += step(f, k); f = k;
      if (acc >= CORNER_REACH) { ok2 = true; break; }
    }
    if (!ok2 || f === j) continue;
    const vin = unit([pts[i][0] - pts[j][0], pts[i][1] - pts[j][1]]), vout = unit([pts[f][0] - pts[i][0], pts[f][1] - pts[i][1]]);
    turn[i] = angleBetween(vin, vout);
  }
  return turn;
}

function distToSegment(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
  if (l2 === 0) return dist2(p, a);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

const bezierAt = (c, t) => {
  const u = 1 - t, a = u * u * u, b = 3 * u * u * t, d = 3 * u * t * t, e = t * t * t;
  return [a * c[0][0] + b * c[1][0] + d * c[2][0] + e * c[3][0], a * c[0][1] + b * c[1][1] + d * c[2][1] + e * c[3][1]];
};

// largest distance from any polyline point to the sampled curve
function curveDeviation(c, pts, length) {
  const m = Math.max(12, Math.min(160, Math.ceil(length / 1.5)));
  const s = [];
  for (let i = 0; i <= m; i++) s.push(bezierAt(c, i / m));
  let worst = 0;
  for (const p of pts) {
    let best = Infinity;
    for (let i = 1; i < s.length; i++) { const d = distToSegment(p, s[i - 1], s[i]); if (d < best) best = d; }
    if (best > worst) worst = best;
  }
  return worst;
}

// one cubic for the whole piece, or null when it would need to bulge outside the piece's box or miss `tol`
function singleCubic(pts, tol) {
  const n = pts.length;
  if (n < 4) return null;
  const arc = [0];
  for (let i = 1; i < n; i++) arc.push(arc[i - 1] + dist2(pts[i - 1], pts[i]));
  const L = arc[n - 1];
  const pointAt = (s) => {
    let i = 1;
    while (i < n - 1 && arc[i] < s) i++;
    const seg = arc[i] - arc[i - 1] || 1, t = Math.max(0, Math.min(1, (s - arc[i - 1]) / seg));
    return [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t];
  };
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pts) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }
  const inBox = (c) => c.every((p) => p[0] >= x0 - 2 && p[0] <= x1 + 2 && p[1] >= y0 - 2 && p[1] <= y1 + 2);
  const first = pts[0], last = pts[n - 1];
  for (const frac of [0.25, 0.4, 0.12]) { // end tangents from a few path lengths: pixel noise makes any single choice fragile
    const a = Math.min(L / 2, Math.max(3, frac * L));
    const t1 = unit([pointAt(a)[0] - first[0], pointAt(a)[1] - first[1]]);
    const t2 = unit([pointAt(L - a)[0] - last[0], pointAt(L - a)[1] - last[1]]);
    const res = fitCubics(pts.map((p) => [p[0], p[1]]), t1, t2, tol);
    if (res.length !== 1) continue;
    const c = res[0];
    if (c.some((p) => !Number.isFinite(p[0]) || !Number.isFinite(p[1]))) continue;
    if (inBox(c) && curveDeviation(c, pts, L) <= tol + 0.3) return c;
  }
  return null;
}

function fitPiece(pts, tol) {
  const n = pts.length, p0 = pts[0], p1 = pts[n - 1];
  let worst = 0, at = n >> 1;
  for (let i = 1; i < n - 1; i++) { const d = distToSegment(pts[i], p0, p1); if (d > worst) { worst = d; at = i; } }
  if (n <= 2 || worst <= tol) return [{ type: "L", p0: p0.slice(), p1: p1.slice() }];
  const c = singleCubic(pts, tol);
  if (c) return [{ type: "C", p0: c[0].slice(), c1: c[1].slice(), c2: c[2].slice(), p1: c[3].slice() }];
  at = Math.min(n - 2, Math.max(1, at));
  return fitPiece(pts.slice(0, at + 1), tol).concat(fitPiece(pts.slice(at), tol));
}

/**
 * Polyline -> segments. Splits at corners (turn > cornerDeg), then per piece: one straight line if every point is
 * within `tol` of the chord; else one gently curved cubic (controls inside the piece's bounding box + 2 px, within
 * `tol`); else split at the point farthest from the chord and repeat. A closed polyline (first == last point)
 * is rotated to start at a corner so a square comes out as four sides, not five.
 */
export function fitStroke(polyline, { tol = 1.2, cornerDeg = 45 } = {}) {
  let pts = dedupe(polyline.map((p) => [p[0], p[1]]));
  if (pts.length < 2) return [];
  const closed = pts.length > 3 && same(pts[0], pts[pts.length - 1]);
  if (closed) pts.pop();
  const n = pts.length;
  const turn = turnAngles(pts, closed);
  const arc = [0];
  for (let i = 1; i < n; i++) arc.push(arc[i - 1] + dist2(pts[i - 1], pts[i]));
  const total = closed ? arc[n - 1] + dist2(pts[n - 1], pts[0]) : arc[n - 1];
  const cand = [];
  for (let i = 0; i < n; i++) if (turn[i] > cornerDeg) cand.push(i);
  cand.sort((a, b) => turn[b] - turn[a] || a - b);
  const corners = [];
  for (const i of cand) {
    const clear = corners.every((j) => {
      const d = Math.abs(arc[i] - arc[j]);
      return (closed ? Math.min(d, total - d) : d) >= CORNER_REACH;
    });
    if (clear) corners.push(i);
  }
  corners.sort((a, b) => a - b);

  let bounds;
  if (closed) {
    let cs = corners.length === 0 ? [0, n >> 1] : corners.length === 1 ? [corners[0], (corners[0] + (n >> 1)) % n] : corners;
    cs = cs.slice().sort((a, b) => a - b);
    const start = cs[0];
    pts = pts.slice(start).concat(pts.slice(0, start));
    pts.push(pts[0].slice());
    bounds = cs.map((c) => (c - start + n) % n).concat([n]);
  } else {
    bounds = [0].concat(corners.filter((c) => c > 0 && c < n - 1), [n - 1]);
  }
  const segs = [];
  for (let k = 0; k + 1 < bounds.length; k++) {
    if (bounds[k + 1] <= bounds[k]) continue;
    for (const s of fitPiece(pts.slice(bounds[k], bounds[k + 1] + 1), tol)) segs.push(s);
  }
  return segs;
}

// ---------- 5. strokeWidths ----------

/**
 * Median of 2 * dist - 1 at the polyline points (at least 1). `dist` is the distance from line pixels to the nearest non-line
 * pixel, as a flat row-major array whose row length is `w` (pass it as the third argument, or attach it as
 * `dist.w`), as a function (x, y) -> distance, or as an object { data, w }.
 */
export function strokeWidths(polyline, dist, w) {
  let at;
  if (typeof dist === "function") at = dist;
  else {
    const data = dist.data || dist.dist || dist;
    const row = w || dist.w;
    if (!row) throw new Error("strokeWidths: row length w is required for a flat distance array");
    const rows = Math.floor(data.length / row);
    at = (x, y) => data[Math.min(rows - 1, Math.max(0, y)) * row + Math.min(row - 1, Math.max(0, x))];
  }
  // distances run between pixel centres, so a 1 px line measures 1 from its centre: width = 2 * dist - 1
  const v = polyline.map((p) => Math.max(1, 2 * at(Math.round(p[0]), Math.round(p[1])) - 1)).sort((a, b) => a - b);
  if (!v.length) return 0;
  const m = v.length >> 1;
  return v.length & 1 ? v[m] : (v[m - 1] + v[m]) / 2;
}

// ---------- 6. extractStrokes ----------

// two [1 2 1] / 4 passes: removes the +-1 px stair noise of a thinned line without moving a corner by more than
// about half a pixel; open polylines keep their end points, closed ones wrap around
export function smoothPolyline(pts, passes = 2) {
  const n = pts.length, closed = n > 3 && same(pts[0], pts[n - 1]);
  if (n < 3) return pts;
  let cur = closed ? pts.slice(0, -1) : pts;
  const m = cur.length;
  for (let k = 0; k < passes; k++) {
    const next = cur.map((p, i) => {
      if (!closed && (i === 0 || i === m - 1)) return p;
      const a = cur[(i - 1 + m) % m], b = cur[(i + 1) % m];
      return [(a[0] + 2 * p[0] + b[0]) / 4, (a[1] + 2 * p[1] + b[1]) / 4];
    });
    cur = next;
  }
  return closed ? cur.concat([cur[0].slice()]) : cur;
}

// ---------- 6b. branchStrokes ----------

/**
 * Strokes judged per skeleton branch, colour-blind: the mask is thinned once and every branch between junctions is
 * a stroke when it is narrow (width = 2 x median distance - 1 <= maxWidth), long (length >= lengthRatio x width)
 * and even (std / median of the distance <= maxCv). Hair masses have wide or uneven branches and stay fills; an
 * outline leaving the hair is narrow and even. Returns the fitted strokes and the pixels they cover (discs of the
 * local half-width along each kept branch, inside the mask), so the colour under them can be filled in.
 */
export function branchStrokes(mask, w, h, opts = {}) {
  const { maxWidth = 12, lengthRatio = 3, maxCv = 0.35, minSpur = 4, minLength = 6, maxGap = 6, maxAngle = 35, tol = 1.2, cornerDeg = 45, trim = 2, inkMask = null, widthAt = null } = opts;
  const m = new Uint8Array(w * h), outside = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) { m[i] = mask[i] ? 1 : 0; outside[i] = 1 - m[i]; }
  const dist = distanceTo(outside, w, h);
  // junction merging and spur limits scale with the local half-width; inside a hair mass that is tens of pixels,
  // which would merge far-apart junctions and snap thin branch ends onto them, so the width is capped for tracing
  const capped = dist.map((v) => Math.min(v, maxWidth / 2));
  // trim: how far (x half-width) branch ends are cut back at a junction; right for thick lines, but on thin clean
  // lines (a line-extraction model's map) it only opens gaps, so it can be 0
  const traced = traceStrokes(skeletonize(m, w, h), w, h, { minSpur, dist: capped, trim });
  const at = (p) => dist[Math.min(h - 1, Math.max(0, Math.round(p[1]))) * w + Math.min(w - 1, Math.max(0, Math.round(p[0])))];
  // inkMask (optional): the real ink, wider than the stroke map on bold lines (a model's map runs narrow there). The
  // width then follows the ink, but at most 2.2 x the map's (a line crossing a black area must not turn huge)
  let inkAt = null;
  if (inkMask) {
    const out2 = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) out2[i] = inkMask[i] || m[i] ? 0 : 1;
    const di = distanceTo(out2, w, h);
    inkAt = (p) => { const i = Math.min(h - 1, Math.max(0, Math.round(p[1]))) * w + Math.min(w - 1, Math.max(0, Math.round(p[0]))); return Math.max(dist[i], Math.min(di[i], 2.2 * dist[i])); };
  }
  // a branch is cut wherever consecutive points jump (a snapped end), so no stroke bridges empty space, and where
  // it runs into an area too wide for any stroke (an outline's centreline continuing into a hair mass), so the
  // outline part is judged on its own
  const paths = [], wide = maxWidth / 2 + 1;
  for (const poly of traced) {
    let cur = [];
    for (let i = 0; i < poly.length; i++) {
      const jump = i > 0 && dist2(poly[i - 1], poly[i]) > Math.max(3, 2 * Math.min(at(poly[i - 1]), at(poly[i])) + 1);
      if (jump || at(poly[i]) > wide) { if (cur.length > 1) paths.push(cur); cur = []; }
      if (at(poly[i]) <= wide) cur.push(poly[i]);
    }
    if (cur.length > 1) paths.push(cur);
  }
  const kept = [];
  for (const poly of paths) {
    const d = poly.map(at).sort((a, b) => a - b);
    if (!d.length) continue;
    const med = d[d.length >> 1], width = 2 * med - 1;
    let sd = 0;
    for (const v of d) sd += (v - med) ** 2;
    sd = Math.sqrt(sd / d.length);
    if (width <= maxWidth && polyLength(poly) >= Math.max(minLength, lengthRatio * width) && sd / med <= maxCv) kept.push(poly);
  }
  const strokes = [];
  const shift = (p) => [p[0] + 0.5, p[1] + 0.5];
  for (const poly of joinStrokes(kept, { maxGap, maxAngle })) {
    if (polyLength(poly) < minLength) continue;
    // widthAt (optional): the line's width from another source than the mask (the map's coverage, when the mask was
    // made from a smoothed map and runs wider than the ink), as a distance to the edge like dist
    const width = Math.min(Math.max(w, h), strokeWidths(poly, widthAt || (inkAt ? (x, y) => inkAt([x, y]) : dist), w));
    const segments = fitStroke(smoothPolyline(poly, 2), { tol: tol + 0.15 * Math.max(0, width - 2), cornerDeg });
    if (!segments.length) continue;
    strokes.push({
      segments: segments.map((s) => (s.type === "L" ? { type: "L", p0: shift(s.p0), p1: shift(s.p1) } : { type: "C", p0: shift(s.p0), c1: shift(s.c1), c2: shift(s.c2), p1: shift(s.p1) })),
      // profile: the measured width at every centreline point (2 x distance to the edge), for brush-shaped strokes
      width, points: poly.map(shift), raw: poly, profile: poly.map((p) => 2 * (widthAt ? widthAt(Math.round(p[0]), Math.round(p[1])) : inkAt ? inkAt(p) : at(p))),
    });
  }
  // pixels covered by the strokes actually drawn (not by branches dropped after joining), so the colour under
  // them is only replaced where a stroke will cover it
  const pixels = new Uint8Array(w * h), cover = new Float32Array(w * h); // cover: width of the stroke over a pixel
  for (const { raw: poly, width: sw } of strokes) {
    for (const p of poly) {
      const r = at(p) + 0.5, cx = Math.round(p[0]), cy = Math.round(p[1]), R = Math.ceil(r);
      for (let y = Math.max(0, cy - R); y <= Math.min(h - 1, cy + R); y++) for (let x = Math.max(0, cx - R); x <= Math.min(w - 1, cx + R); x++) {
        if (m[y * w + x] && (x - p[0]) ** 2 + (y - p[1]) ** 2 <= r * r) { pixels[y * w + x] = 1; cover[y * w + x] = Math.max(cover[y * w + x], sw); }
      }
    }
  }
  return { strokes, pixels, cover };
}

// ---------- 6c. brush outline ----------

/**
 * The outline of a hand-inked stroke: the centreline offset by half the local width on both sides, closed by
 * pointed tips at both ends, so the stroke swells and tapers the way a pressure-sensitive pen draws it (a constant
 * width with round caps looks mechanical). widths: one per point; smoothed over `win` points on each side so pixel
 * noise does not make the edges wobble; never thinner than minWidth. Returns a closed polygon, or null for a closed
 * centreline (a ring has no tips).
 */
export function brushOutline(pts, widths, { win = 3, minWidth = 0.5, taper = 0, smoothing = "average", lambda = 0.15 } = {}) {
  const n = pts.length;
  if (n < 2 || (n > 3 && same(pts[0], pts[n - 1]))) return null;
  let wd;
  if (smoothing === "laplacian") {
    // spikes out with a 5-point median, then a smooth profile that stays near the measurements:
    // minimise sum (w_i - w_i+1)^2 + lambda sum (w_i - measured_i)^2 (Jacobi iterations on the tridiagonal system)
    const med = widths.map((_, i) => { const a = widths.slice(Math.max(0, i - 2), i + 3).sort((x, y) => x - y); return a[a.length >> 1]; });
    wd = med.slice();
    for (let it = 0; it < 60; it++) {
      const next = wd.slice();
      for (let i = 0; i < n; i++) {
        const l = i > 0 ? wd[i - 1] : wd[i], r = i < n - 1 ? wd[i + 1] : wd[i];
        next[i] = (lambda * med[i] + l + r) / (lambda + 2);
      }
      wd = next;
    }
  } else {
    wd = widths.map((_, i) => {
      let s = 0, c = 0;
      for (let k = Math.max(0, i - win); k <= Math.min(n - 1, i + win); k++) { s += widths[k]; c++; }
      return s / c;
    });
  }
  if (taper > 0) {
    // free ends taper like a pressure pen: an ease-out over `taper` of the stroke length at each end
    const arc = [0];
    for (let i = 1; i < n; i++) arc.push(arc[i - 1] + dist2(pts[i - 1], pts[i]));
    const L = arc[n - 1], zone = Math.max(1e-6, taper * L);
    wd = wd.map((w, i) => {
      const a = Math.min(1, arc[i] / zone), b = Math.min(1, (L - arc[i]) / zone);
      return w * (a * (2 - a)) * (1 - (1 - b) ** 3);
    });
  }
  wd = wd.map((w) => Math.max(minWidth, w));
  const left = [], right = [];
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
    const t = unit([b[0] - a[0], b[1] - a[1]]), nx = -t[1], ny = t[0], r = wd[i] / 2;
    left.push([pts[i][0] + nx * r, pts[i][1] + ny * r]);
    right.push([pts[i][0] - nx * r, pts[i][1] - ny * r]);
  }
  // pointed tips: the outline meets the centreline a little past each end
  const tip = (p, q, r) => { const d = unit([p[0] - q[0], p[1] - q[1]]); return [p[0] + d[0] * r, p[1] + d[1] * r]; };
  const end = tip(pts[n - 1], pts[Math.max(0, n - 3)], wd[n - 1] / 2), start = tip(pts[0], pts[Math.min(n - 1, 2)], wd[0] / 2);
  return [...left, end, ...right.reverse(), start];
}

// ---------- 7. strokesToSvg ----------

/**
 * <path> elements (no <svg> wrapper), one per stroke: round caps and joins, no fill, coordinates with one decimal.
 * `w` and `h` are accepted for symmetry with the other functions and are not needed to write the paths.
 */
export function strokesToSvg(strokes, color, w, h) { // eslint-disable-line no-unused-vars
  const f = (v) => { const s = v.toFixed(1); return s === "-0.0" ? "0.0" : s; };
  const xy = (p) => `${f(p[0])} ${f(p[1])}`;
  const paint = String(color).replace(/&/g, "&amp;").replace(/'/g, "&apos;").replace(/</g, "&lt;");
  const out = [];
  for (const st of strokes) {
    if (!st.segments || !st.segments.length) continue;
    let d = "", prev = null, moves = 0;
    for (const s of st.segments) {
      if (!prev || dist2(prev, s.p0) > 0.05) { d += `M${xy(s.p0)}`; moves++; }
      d += s.type === "C" ? `C${xy(s.c1)} ${xy(s.c2)} ${xy(s.p1)}` : `L${xy(s.p1)}`;
      prev = s.p1;
    }
    if (moves === 1 && st.segments.length > 1 && dist2(st.segments[0].p0, prev) <= 0.05) d += "Z";
    const width = Number.isFinite(st.width) && st.width > 0 ? st.width : 1;
    out.push(`<path d='${d}' fill='none' stroke='${paint}' stroke-width='${f(width)}' stroke-linecap='round' stroke-linejoin='round'/>`);
  }
  return out.join("");
}

// ---------- 7. line mask from a line-extraction map ----------

