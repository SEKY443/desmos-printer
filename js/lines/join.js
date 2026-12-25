// Which pieces are one line? The eye goes by the run of a line: a piece goes on in the piece that carries its bend on,
// over a crossing, a small gap or a change of shade. So: strokes are first cut where they turn sharply (a turn is often
// the wrong way taken at a junction), then every loose end is weighed against every other end near it by how smooth the
// line through both would be, and the best pairs are joined first, each end once.
//   linkStrokes(strokes, map, w, h, dist, options) -> [{ pts, cuts }]

const arc = (p) => { const s = [0]; for (let i = 1; i < p.length; i++) s.push(s[i - 1] + Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1])); return s; };
const signed = (a, b) => Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]);
const angle = (a, b) => Math.abs(Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]));

/** The way a stroke leaves at one end: heading and bend (radians per px), from a parabola through its last px. */
function leaving(pts, atEnd, wid, look) {
  const p = atEnd ? pts.slice().reverse() : pts, s = arc(p), len = s[s.length - 1];
  // the last bit near a junction is pulled towards it: skipped when the stroke is long enough
  const from = Math.min(0.6 * wid + 1, len * 0.25), to = Math.min(len, from + look);
  let n = 0, S1 = 0, S2 = 0, S3 = 0, S4 = 0;
  const X = [0, 0, 0], Y = [0, 0, 0];
  for (let i = 0; i < p.length; i++) {
    if (s[i] < from || s[i] > to) continue;
    const t = s[i];
    n++; S1 += t; S2 += t * t; S3 += t ** 3; S4 += t ** 4;
    X[0] += p[i][0]; X[1] += p[i][0] * t; X[2] += p[i][0] * t * t;
    Y[0] += p[i][1]; Y[1] += p[i][1] * t; Y[2] += p[i][1] * t * t;
  }
  const fallback = () => { const q = p[Math.min(p.length - 1, 6)], l = Math.hypot(p[0][0] - q[0], p[0][1] - q[1]) || 1; return { dir: [(p[0][0] - q[0]) / l, (p[0][1] - q[1]) / l], bend: 0, len }; };
  if (n < 4) return fallback();
  const line = () => { const d = n * S2 - S1 * S1 || 1; return [(n * X[1] - S1 * X[0]) / d, (n * Y[1] - S1 * Y[0]) / d]; };
  let v, bend = 0;
  if (to - from >= 10) {
    const det = n * (S2 * S4 - S3 * S3) - S1 * (S1 * S4 - S2 * S3) + S2 * (S1 * S3 - S2 * S2);
    if (Math.abs(det) < 1e-6) return fallback();
    const sol = (R) => [
      (n * (R[1] * S4 - R[2] * S3) - R[0] * (S1 * S4 - S2 * S3) + S2 * (S1 * R[2] - S2 * R[1])) / det,
      (n * (S2 * R[2] - S3 * R[1]) - S1 * (S1 * R[2] - S2 * R[1]) + R[0] * (S1 * S3 - S2 * S2)) / det];
    const a = sol(X), b = sol(Y);
    v = [a[0], b[0]]; // the slope at the end itself
    const l = Math.hypot(...v) || 1;
    bend = Math.max(-0.12, Math.min(0.12, (2 * (v[0] * b[1] - v[1] * a[1])) / l ** 3));
  } else v = line();
  const l = Math.hypot(...v);
  if (l < 1e-6) return fallback();
  return { dir: [-v[0] / l, -v[1] / l], bend, len };
}

function* linkSteps(strokes, map, w, h, dist, { look = 16, reach = 7, blank = 10, maxTurn = 0.6, cutTurn = 0.6, rounds = 4, junctions = false, judged = false, maxCost = 1.5, onPairs = null, far = 45, farTurn = 0.3, detail = null } = {}) {
  const at = (a, q) => a[Math.min(h - 1, Math.max(0, Math.floor(q[1]))) * w + Math.min(w - 1, Math.max(0, Math.floor(q[0])))];
  const widthOf = (pts) => { const d = pts.map((q) => at(dist, q)).sort((a, b) => a - b); return Math.max(1, 2 * d[d.length >> 1] - 0.5); };
  // junctions: also cut where another stroke's end comes up to this one's side, so that the way through is chosen afresh
  const tips = new Map(), tk = (x, y) => Math.floor(y / 8) * 65536 + Math.floor(x / 8);
  if (junctions) strokes.forEach((st, i) => { for (const q of [st.pts[0], st.pts[st.pts.length - 1]]) { const k = tk(...q); if (!tips.has(k)) tips.set(k, []); tips.get(k).push([q[0], q[1], i]); } });
  // cut at sharp turns
  let S = [];
  for (const [si, st] of strokes.entries()) {
    const p = st.pts, wid = widthOf(p), k = Math.max(4, Math.round(wid + 2)), cuts = [];
    if (cutTurn > 0 && p.length > 2 * k + 2) {
      const T = p.map((_, i) => (i < k || i >= p.length - k ? 0 : angle([p[i][0] - p[i - k][0], p[i][1] - p[i - k][1]], [p[i + k][0] - p[i][0], p[i + k][1] - p[i][1]])));
      for (let i = k; i < p.length - k; i++) if (T[i] > cutTurn && T.slice(Math.max(0, i - k), i + k + 1).every((t) => t <= T[i]) && (!cuts.length || i - cuts[cuts.length - 1] >= k)) cuts.push(i);
    }
    if (junctions && p.length > 2 * k + 2) {
      const near = new Map(); // per tip: the nearest point of this stroke
      for (let i = k; i < p.length - k; i++) for (let Y = -1; Y <= 1; Y++) for (let X = -1; X <= 1; X++) for (const t of tips.get(tk(p[i][0] + 8 * X, p[i][1] + 8 * Y)) || []) {
        if (t[2] === si) continue;
        const d = Math.hypot(t[0] - p[i][0], t[1] - p[i][1]);
        if (d <= Math.min(8, wid + 2) && (!near.has(t) || d < near.get(t)[0])) near.set(t, [d, i]);
      }
      for (const [, i] of near.values()) if (cuts.every((c) => Math.abs(c - i) >= k)) cuts.push(i);
      cuts.sort((x, y) => x - y);
    }
    const b = [0, ...cuts, p.length - 1];
    for (let i = 0; i + 1 < b.length; i++) S.push({ pts: p.slice(b[i], b[i + 1] + 1), wid, closed: !cuts.length && p.length > 12 && Math.hypot(p[0][0] - p[p.length - 1][0], p[0][1] - p[p.length - 1][1]) < 2 });
  }
  for (let round = 0; round < rounds; round++) {
    const ends = [], grid = new Map(), cell = 16, key = (x, y) => Math.floor(y / cell) * 65536 + Math.floor(x / cell);
    S.forEach((s, i) => {
      if (s.closed || s.pts.length < 3) return;
      for (const e of [false, true]) { const pt = e ? s.pts[s.pts.length - 1] : s.pts[0], kk = key(...pt); if (!grid.has(kk)) grid.set(kk, []); grid.get(kk).push(ends.length); ends.push({ i, e, pt, ...leaving(s.pts, e, s.wid, look) }); }
    });
    const pairs = [];
    ends.forEach((a, k) => {
      const R = Math.ceil(Math.max(reach * S[a.i].wid + blank, far) / cell);
      for (let Y = -R; Y <= R; Y++) for (let X = -R; X <= R; X++) for (const m of grid.get(key(a.pt[0] + X * cell, a.pt[1] + Y * cell)) || []) {
        const b = ends[m];
        if (m <= k || b.i === a.i) continue;
        const wa = S[a.i].wid, wb = S[b.i].wid, W0 = Math.min(wa, wb), W1 = Math.max(wa, wb);
        if (W1 > 2.5 * W0 + 1.5) continue;
        const gx = b.pt[0] - a.pt[0], gy = b.pt[1] - a.pt[1], g = Math.hypot(gx, gy);
        let paper = 0;
        const n = Math.max(1, Math.ceil(g));
        for (let t = 0; t <= n; t++) if (at(map, [a.pt[0] + (gx * t) / n, a.pt[1] + (gy * t) / n]) < 90) paper++;
        // a longer gap (the line map lost a stretch): one line when the two point at each other across it, and the
        // way over bends to one side only, by little; both pieces must be long enough to show where they are going
        if (far > 0 && !onPairs && W1 < 1.4 * W0 + 0.3 && (g > reach * W0 + blank || paper > blank) && g <= Math.min(far, 0.8 * Math.min(a.len, b.len) + 4)) {
          const u = [gx / g, gy / g], t1 = signed(a.dir, u), t2 = signed(u, [-b.dir[0], -b.dir[1]]), most = Math.max(Math.abs(t1), Math.abs(t2)), other = t1 * t2 < 0 ? Math.min(Math.abs(t1), Math.abs(t2)) : 0;
          if (Math.abs(t1) + Math.abs(t2) <= farTurn && other < 0.07) { pairs.push({ k, m, g, c: 0, far: 0.15 + 0.35 * (most / farTurn) + (0.2 * g) / far + 0.25 * Math.log(W1 / W0) }); continue; }
        }
        if (g > reach * W0 + blank) continue;
        // paper between them: only a short gap may be crossed
        if (paper > blank) continue;
        // where each would be half way over, going on with its bend; the headings must meet there
        const go = (q) => { const f = -q.bend * g / 2, c = Math.cos(f), s = Math.sin(f); return [q.dir[0] * c - q.dir[1] * s, q.dir[0] * s + q.dir[1] * c]; };
        const da = go(a), db = go(b), turn = Math.min(angle(da, [-db[0], -db[1]]), angle(a.dir, [-b.dir[0], -b.dir[1]]));
        if (turn > maxTurn) continue;
        // the gap lies along the line, not beside it (sideways step, in line widths)
        const ux = a.dir[0] - b.dir[0], uy = a.dir[1] - b.dir[1], ul = Math.hypot(ux, uy) || 1, side = Math.abs(gx * uy - gy * ux) / ul, along = (gx * ux + gy * uy) / ul;
        if (along < -(W1 + 2) || side > 0.5 * W1 + 1 + 0.35 * Math.max(0, along)) continue;
        pairs.push({ k, m, g, c: turn / maxTurn + (0.6 * side) / (0.5 * W1 + 1) + (0.5 * g) / (reach * W0 + blank) + (0.8 * paper) / Math.max(1, blank) + 0.5 * Math.log(W1 / W0) + (Math.min(a.len, b.len) < 8 ? 0.3 : 0) });
      }
    });
    if (onPairs) { onPairs(pairs.map((q) => ({ a: ends[q.k], b: ends[q.m], g: q.g, c: q.c })), S); break; }
    // judged: a trained model's cost for each pair (0 = surely one line, 1 = surely two) in place of the rule's
    const ask = judged ? pairs.filter((q) => !q.far) : [];
    if (ask.length) { const cost = yield { pairs: ask.map((q) => ({ a: ends[q.k], b: ends[q.m], g: q.g, c: q.c })), S }; ask.forEach((q, i) => { q.c = cost[i]; }); }
    for (const q of pairs) if (q.far) q.c = q.far * maxCost;
    // where the picture is full of detail (detail.js) two lines are one only when it is quite sure, and nothing is joined
    // across a gap; where it is calm, a little more readily
    if (detail) for (const q of pairs) { const a = ends[q.k].pt, b = ends[q.m].pt, d = detail.at((a[0] + b[0]) / 2, (a[1] + b[1]) / 2); q.c += d > 0.35 ? (q.far && d > 0.55 ? 9 : 0.7 * (d - 0.35)) : -0.35 * (0.35 - d); }
    pairs.sort((p, q) => p.c - q.c);
    const taken = new Set(), gone = new Set();
    let joined = 0;
    for (const { k, m, c } of pairs) {
      if (c > maxCost) break;
      if (taken.has(k) || taken.has(m)) continue;
      taken.add(k); taken.add(m); // both ends have found their match, also when a stroke must wait for the next round
      const a = ends[k], b = ends[m];
      if (gone.has(a.i) || gone.has(b.i)) continue;
      const A = S[a.i], B = S[b.i];
      let p = a.e ? A.pts : A.pts.slice().reverse(), q = b.e ? B.pts.slice().reverse() : B.pts;
      // ends that ran past each other, or were pulled into the junction: a little of both is left out and bridged
      const trim = (r) => Math.min(Math.floor(r.length / 4), Math.round(0.5 * Math.min(A.wid, B.wid) + 1));
      p = p.slice(0, p.length - trim(p)); q = q.slice(trim(q));
      const u = p[p.length - 1], v = q[0], g = Math.hypot(v[0] - u[0], v[1] - u[1]), mid = [];
      for (let t = 1; t < g; t++) mid.push([u[0] + ((v[0] - u[0]) * t) / g, u[1] + ((v[1] - u[1]) * t) / g]);
      S[a.i] = { pts: p.concat(mid, q), wid: (A.wid * p.length + B.wid * q.length) / (p.length + q.length), closed: false };
      S[b.i] = null; gone.add(a.i); gone.add(b.i); joined++;
    }
    S = S.filter(Boolean);
    if (!joined) break;
  }
  return S.map((s) => ({ pts: s.pts, cuts: [] }));
}

/** By the rule alone (how smoothly one end runs on into the other). */
export function linkStrokes(strokes, map, w, h, dist, options = {}) {
  return linkSteps(strokes, map, w, h, dist, { ...options, judged: false }).next().value;
}

/** With a trained model's word on every pair: judge(pairs, S) -> promise of a cost per pair (0 one line, 1 two). */
export async function linkStrokesJudged(strokes, map, w, h, dist, judge, options = {}) {
  const steps = linkSteps(strokes, map, w, h, dist, { junctions: true, maxTurn: 1.3, maxCost: 0.5, ...options, judged: true });
  let r = steps.next();
  while (!r.done) r = steps.next(await judge(r.value.pairs, r.value.S));
  return r.value;
}
