// CURVES: which pieces are one line, decided the way a person sees it. At every place where lines meet, each line leaving it
// is written as a function (a parabola x(s), y(s) of the way s from there); two lines are one when their direction vectors
// agree there and their bends run on. The same over a gap. Then every line is drawn as a few long curves of one even width.
// Detail is protected (detail.js): where the picture is full of it lines hardly reach over a gap, stay as they are, and
// nothing is left out; where it is calm they reach far, are evened out, and crumbs beside a longer line go.
//   await longLines(svg, w, h, { detail, eyes, tidy, judge }) -> { svg, strokes, lines: [{ p: points }] }     svg: the lines as trace.js draws them
import { fairCurve } from "./trace.js";
import { fitStroke } from "../shared/strokes.js";

const INK = "#1a1a1a", dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const length = (p) => { let l = 0; for (let i = 1; i < p.length; i++) l += dist(p[i - 1], p[i]); return l; };
const angle = (a, b) => Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]);
const rotate = (v, t) => [v[0] * Math.cos(t) - v[1] * Math.sin(t), v[0] * Math.sin(t) + v[1] * Math.cos(t)];

/** The same way with a point every px. */
function even(p) {
  const out = [p[0]];
  let c = 0;
  for (let i = 1; i < p.length; i++) {
    let a = p[i - 1], l = dist(a, p[i]);
    while (c + l >= 1) { const t = (1 - c) / l; a = [a[0] + (p[i][0] - a[0]) * t, a[1] + (p[i][1] - a[1]) * t]; out.push(a); l = dist(a, p[i]); c = 0; }
    c += l;
  }
  if (out.length < 2) out.push(p[p.length - 1]);
  return out;
}

/** The lines of an SVG as points: only M and C, as trace.js writes them. */
function readLines(svg) {
  const out = [];
  for (const [, d] of svg.matchAll(/<path d="([^"]*)" data-widths="/g)) {
    const n = d.match(/-?\d+\.?\d*/g).map(Number), p = [[n[0], n[1]]];
    for (let i = 2; i + 5 < n.length; i += 6) {
      const a = p[p.length - 1];
      for (let j = 1; j <= 6; j++) { const t = j / 6, u = 1 - t; p.push([0, 1].map((q) => u * u * u * a[q] + 3 * u * u * t * n[i + q] + 3 * u * t * t * n[i + 2 + q] + t * t * t * n[i + 4 + q])); }
    }
    out.push(even(p));
  }
  return out;
}

function solve3(A, b) {
  const M = A.map((r, i) => [...r, b[i]]);
  for (let i = 0; i < 3; i++) {
    let p = i;
    for (let j = i + 1; j < 3; j++) if (Math.abs(M[j][i]) > Math.abs(M[p][i])) p = j;
    [M[i], M[p]] = [M[p], M[i]];
    if (Math.abs(M[i][i]) < 1e-9) return null;
    for (let j = 0; j < 3; j++) if (j !== i) { const f = M[j][i] / M[i][i]; for (let k = i; k < 4; k++) M[j][k] -= f * M[i][k]; }
  }
  return M.map((r, i) => r[3] / r[i]);
}

/** The line leaving its end e as a function: where it starts (o), its direction vector (d) and bend (k) there. The first few
 *  px, pulled about by the meeting itself, are left out; a short piece is taken as straight. */
export function leaving(p, e, U = 1) {
  const L = p.length, skip = L > 24 * U ? Math.round(5 * U) : L > 12 ? 2 : 0, n = Math.min(L - skip, Math.round(48 * U)), flat = n < 14 * U;
  const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], bx = [0, 0, 0], by = [0, 0, 0];
  for (let i = skip; i < skip + n; i++) {
    const v = e ? p[L - 1 - i] : p[i], r = [1, i, flat ? 0 : i * i], w = 1 / (1 + i / (30 * U));
    for (let a = 0; a < 3; a++) { for (let b = 0; b < 3; b++) A[a][b] += w * r[a] * r[b]; bx[a] += w * r[a] * v[0]; by[a] += w * r[a] * v[1]; }
  }
  if (flat) A[2][2] = 1;
  const X = solve3(A, bx), Y = solve3(A, by);
  if (!X || !Y) return { o: e ? p[L - 1] : p[0], d: [1, 0], k: 0 };
  const l = Math.hypot(X[1], Y[1]) || 1;
  return { o: [X[0], Y[0]], d: [X[1] / l, Y[1] / l], k: (2 * (X[1] * Y[2] - Y[1] * X[2])) / (l * l * l) };
}

/** How badly b carries a on: both functions run to the middle of the gap; the turn, the step sideways and the change of bend. */
function apart(a, b, za, zb, U) {
  const g = dist(za, zb), into = [-a.d[0], -a.d[1]], h = g / 2, fa = rotate(into, -a.k * h), fb = rotate([-b.d[0], -b.d[1]], -b.k * h);
  const ma = [a.o[0] + into[0] * h, a.o[1] + into[1] * h], mb = [b.o[0] - b.d[0] * h, b.o[1] - b.d[1] * h];
  return { turn: Math.min(Math.abs(angle(fa, [-fb[0], -fb[1]])), Math.abs(angle(into, b.d)) + 0.05), side: Math.abs((mb[1] - ma[1]) * fa[0] - (mb[0] - ma[0]) * fa[1]), bend: Math.abs(a.k + b.k) * 18 * U, g };
}

/** Every line cut where another one meets or crosses it; a cut remembers its two sides (t0, t1). */
function cutAtMeetings(S, U) {
  const C = 8 * U, R = 3.2 * U, key = (x, y) => x * 99991 + y, grid = new Map(), cell = (q) => [Math.floor(q[0] / C), Math.floor(q[1] / C)];
  S.forEach((s, i) => s.p.forEach((q, j) => { const k = key(...cell(q)), g = grid.get(k); g ? g.push([i, j]) : grid.set(k, [[i, j]]); }));
  const way = (p, k) => { const a = p[Math.max(0, k - 5)], b = p[Math.min(p.length - 1, k + 5)]; return [b[0] - a[0], b[1] - a[1]]; };
  return S.flatMap((s, i) => {
    if (s.eye) return [s];
    const seen = new Map(), cuts = new Set(); // per other line: the nearest point of each time it comes near
    s.p.forEach((q, j) => {
      const [x, y] = cell(q);
      for (let X = -1; X < 2; X++) for (let Y = -1; Y < 2; Y++) for (const [m, t] of grid.get(key(x + X, y + Y)) || []) {
        if (m === i || S[m].eye) continue;
        const d = dist(S[m].p[t], q);
        if (d > R) continue;
        const v = seen.get(m) || [], l = v[v.length - 1];
        if (!l || j - l.last > 12 * U) { v.push({ d, j, t, last: j }); seen.set(m, v); } else { l.last = j; if (d < l.d) Object.assign(l, { d, j, t }); }
      }
    });
    for (const [m, v] of seen) for (const { j, t } of v) {
      // the end of the other line, a crossing, or a corner of this one right where the other passes
      const o = S[m].p, tip = t < 5 * U || t > o.length - 1 - 5 * U, k = Math.round(8 * U), a = s.p[Math.max(0, j - k)], b = s.p[Math.min(s.p.length - 1, j + k)], q = s.p[j];
      const corner = j > k && j < s.p.length - k && Math.abs(angle([q[0] - a[0], q[1] - a[1]], [b[0] - q[0], b[1] - q[1]])) > 0.6;
      if (tip || corner || Math.abs(Math.sin(angle(way(s.p, j), way(o, t)))) > 0.3) cuts.add(j);
    }
    const c = [...cuts].filter((j) => j > 6 * U && j < s.p.length - 6 * U).sort((a, b) => a - b).filter((j, k, a) => !k || j - a[k - 1] > 6 * U), b = [0, ...c, s.p.length - 1], out = [];
    for (let k = 0; k + 1 < b.length; k++) { const p = s.p.slice(b[k], b[k + 1] + 1); if (p.length > 1) out.push({ ...s, p, l: length(p), of: s.l, t0: k ? `${i}:${k}` : null, t1: k + 2 < b.length ? `${i}:${k + 1}` : null }); }
    return out;
  });
}

/** One round of pairing: all ends near each other weighed, the best set of pairs as a whole. far: over gaps too. */
async function pairUp(S, U, far, busyAt, judge, trust, ease) {
  const reach = (far ? 60 : 7) * U, C = 60 * U, ends = [], grid = new Map();
  S.forEach((s, i) => { if (!s.eye) for (const e of [0, 1]) { const z = e ? s.p[s.p.length - 1] : s.p[0], o = { i, e, z, f: leaving(s.p, e, U), id: ends.length }, k = Math.floor(z[0] / C) * 9999 + Math.floor(z[1] / C); ends.push(o); grid.has(k) ? grid.get(k).push(o) : grid.set(k, [o]); } });
  // a gap may not be bridged through another line: that one lies in front
  const B = 3, row = 1 << 14, ink = new Map();
  if (far) S.forEach((s, i) => { for (let j = 0; j < s.p.length; j += 2) { const k = Math.floor(s.p[j][0] / B) + Math.floor(s.p[j][1] / B) * row, g = ink.get(k); g ? g.add(i) : ink.set(k, new Set([i])); } });
  const through = (a, b, g) => {
    const n = Math.ceil(g / 2);
    for (let t = 1; t < n; t++) {
      if ((Math.min(t, n - t) * g) / n < 4 * U) continue;
      for (const m of ink.get(Math.floor((a.z[0] + ((b.z[0] - a.z[0]) * t) / n) / B) + Math.floor((a.z[1] + ((b.z[1] - a.z[1]) * t) / n) / B) * row) || []) if (m !== a.i && m !== b.i && S[m].l > 20 * U) return true;
    }
    return false;
  };
  const pairs = [];
  for (const a of ends) for (let X = -1; X < 2; X++) for (let Y = -1; Y < 2; Y++) for (const b of grid.get((Math.floor(a.z[0] / C) + X) * 9999 + Math.floor(a.z[1] / C) + Y) || []) {
    if (b.id <= a.id || b.i === a.i) continue;
    const g = dist(a.z, b.z), short = Math.min(S[a.i].l, S[b.i].l), D = Math.max(busyAt(a.z), busyAt(b.z));
    if (g > reach * (far ? 1 - 0.85 * D * (judge ? 1 - ease : 1) : 1) || (far && g > 0.6 * short + 12 * U)) continue;
    if (far) {
      const u = [(b.z[0] - a.z[0]) / (g || 1), (b.z[1] - a.z[1]) / (g || 1)];
      if (g > 6 * U && (Math.abs(angle([-a.f.d[0], -a.f.d[1]], u)) > 0.4 || Math.abs(angle(u, b.f.d)) > 0.4)) continue;
      if (g > 10 * U && through(a, b, g)) continue;
    }
    const v = apart(a.f, b.f, a.z, b.z, U), weak = Math.min(1, short / (16 * U));
    const c = v.turn / (far ? 0.3 : 0.5) + (0.5 * v.side) / ((2.5 + (0.06 * g) / U) * U) + 0.5 * v.bend + (far ? (0.35 * g) / reach : 0) + (1 - weak) * 0.25 + (far ? 0.45 : 0.12) * D * (judge ? 1 - ease : 1);
    if (c < (judge ? 1.6 : 1)) pairs.push([c, a.id, b.id]);
  }
  // the trained model may join what the directions alone would leave apart, not the other way round: on real pictures it is
  // the more careful of the two, and cut long lines up (P05: half the ink in strokes over 158 px -> 134)
  if (judge && pairs.length) {
    const T = S.map((s) => ({ pts: s.p, wid: judge.widthOf(s.p) })), end = (o) => ({ i: o.i, e: !!o.e, pt: o.z, dir: [-o.f.d[0], -o.f.d[1]], len: S[o.i].l });
    const says = await judge(pairs.map(([c, a, b]) => ({ a: end(ends[a]), b: end(ends[b]), g: dist(ends[a].z, ends[b].z), c })), T);
    pairs.forEach((q, i) => { const c = (1 - trust) * q[0] + trust * 2 * says[i]; q[0] = Math.min(q[0], c); });
    for (let i = pairs.length - 1; i >= 0; i--) if (pairs[i][0] >= 1) pairs.splice(i, 1);
  }
  pairs.sort((x, y) => x[0] - y[0]);
  const mate = new Map(), cost = new Map(pairs.map(([c, a, b]) => [a * 1e6 + b, c])), worth = (a, b) => { const c = cost.get(Math.min(a, b) * 1e6 + Math.max(a, b)); return c === undefined ? undefined : 1.05 - c; };
  const join = (a, b) => { mate.set(a, b); mate.set(b, a); };
  for (const [, a, b] of pairs) if (!mate.has(a) && !mate.has(b)) join(a, b);
  // swaps while the whole gets better
  for (let t = 0; t < 3; t++) for (const [, a, b] of pairs) {
    const x = mate.get(a), y = mate.get(b);
    if (x === b) continue;
    const other = x !== undefined && y !== undefined ? worth(x, y) : undefined;
    if (worth(a, b) + (other || 0) <= (x !== undefined ? worth(a, x) : 0) + (y !== undefined ? worth(b, y) : 0) + 1e-6) continue;
    if (x !== undefined) mate.delete(x);
    if (y !== undefined) mate.delete(y);
    join(a, b);
    if (other !== undefined) join(x, y);
  }
  // along the chains of pairs
  const at = new Map(ends.map((o) => [o.i * 2 + o.e, o.id])), done = new Set(), out = S.filter((s) => s.eye);
  let joined = 0;
  const walk = (i, e) => {
    const t0 = e ? S[i].t1 : S[i].t0;
    let p = [], of = 0, t1 = null;
    for (;;) {
      done.add(i);
      const q = e ? S[i].p.slice().reverse() : S[i].p;
      of = Math.max(of, S[i].of || 0); t1 = e ? S[i].t0 : S[i].t1;
      if (p.length) { const cut = Math.min(3, Math.floor(Math.min(p.length, q.length) / 4)); p.length -= cut; for (let k = cut; k < q.length; k++) p.push(q[k]); joined++; } else p = q.slice();
      const m = mate.get(at.get(i * 2 + (e ? 0 : 1)));
      if (m === undefined || done.has(ends[m].i)) break;
      ({ i, e } = ends[m]);
    }
    p = even(p);
    out.push({ p, l: length(p), of: Math.max(of, length(p)), eye: false, t0, t1 });
  };
  S.forEach((s, i) => { if (s.eye) return; for (const e of [0, 1]) if (!done.has(i) && mate.get(at.get(i * 2 + e)) === undefined) walk(i, e); });
  S.forEach((s, i) => { if (!s.eye && !done.has(i)) walk(i, 0); }); // closed rings
  return { S: out, joined };
}

/** A corner drawn in one go (the tip of a petal or a lock): its two sides fit nobody else, so the stroke keeps its corner. */
function keepCorners(S, U) {
  for (let again = true; again;) {
    again = false;
    const open = new Map();
    for (let i = 0; i < S.length && !again; i++) for (const e of S[i].eye ? [] : [0, 1]) {
      const tag = e ? S[i].t1 : S[i].t0;
      if (!tag) continue;
      if (!open.has(tag)) { open.set(tag, [i, e]); continue; }
      const [j, f] = open.get(tag), a = S[j], b = S[i];
      if (j === i) { if (e) b.t1 = null; else b.t0 = null; continue; }
      const p = f ? a.p : a.p.slice().reverse(), q = e ? b.p.slice().reverse() : b.p, tip = p[p.length - 1];
      if (dist(tip, q[0]) > 5 * U) continue;
      const r = p.concat(q);
      S[j] = { p: r, l: length(r), of: Math.max(a.of || 0, b.of || 0, length(r)), eye: false, t0: f ? a.t0 : a.t1, t1: e ? b.t0 : b.t1, corners: [...(a.corners || []), ...(b.corners || []), tip] };
      S.splice(i, 1); again = true;
      break;
    }
  }
  return S;
}

export async function longLines(svg, w, h, { detail = null, eyes = [], tidy = true, judge = null, trust = 0.6, ease = 0.6 } = {}) {
  const U = Math.max(w, h) / 1600; // sizes below are for a picture 1600 px long
  const inEye = (q) => eyes.some((b) => { const x = 0.15 * (b[2] - b[0]), y = 0.2 * (b[3] - b[1]); return q[0] > b[0] - x && q[0] < b[2] + x && q[1] > b[1] - y && q[1] < b[3] + y; });
  // 0 calm - 1 full of detail
  const busyAt = (q) => { if (!detail) return 0; const t = Math.max(0, Math.min(1, (detail.at(q[0], q[1]) - 0.2) / 0.4)); return t * t * (3 - 2 * t); };
  const busy = (p) => { let a = 0, n = 0; for (let i = 0; i < p.length; i += 3) { a += detail ? detail.at(p[i][0], p[i][1]) : 0; n++; } const t = Math.max(0, Math.min(1, (a / n - 0.2) / 0.4)); return t * t * (3 - 2 * t); };
  let S = cutAtMeetings(readLines(svg).map((p) => ({ p, l: length(p), of: length(p), eye: inEye(p[p.length >> 1]) })), U);
  for (let round = 0; round < 7; round++) { const r = await pairUp(S, U, round > 1, busyAt, judge, trust, ease); S = r.S; if (!r.joined && round > 1) break; }
  S = keepCorners(S, U);
  if (tidy) {
    const near = new Uint8Array(w * h), R = Math.round(16 * U);
    for (const s of S) if (s.l >= 34 * U) for (let i = 0; i < s.p.length; i += 4) for (let b = -R; b <= R; b++) for (let a = -R; a <= R; a++) { const X = Math.round(s.p[i][0] + a), Y = Math.round(s.p[i][1] + b); if (a * a + b * b <= R * R && X >= 0 && Y >= 0 && X < w && Y < h) near[Y * w + X] = 1; }
    const beside = (q) => near[Math.max(0, Math.min(h - 1, Math.round(q[1]))) * w + Math.max(0, Math.min(w - 1, Math.round(q[0])))] === 1;
    S = S.filter((s) => s.eye || (s.l >= 2 * U && (s.l >= 30 * U * (1 - busy(s.p)) || s.of >= 45 * U || !beside(s.p[s.p.length >> 1]))));
  }
  const r1 = (v) => Math.round(v * 10) / 10, body = [];
  for (const s of S.sort((a, b) => b.l - a.l)) {
    const D = s.eye ? 1 : busy(s.p), cut = [0];
    for (const c of s.corners || []) { let b = -1, d = 4 * U; s.p.forEach((v, i) => { const g = dist(v, c); if (g < d) { d = g; b = i; } }); if (b > 4 && b < s.p.length - 5) cut.push(b); }
    cut.sort((a, b) => a - b); cut.push(s.p.length - 1);
    let d = "", last = null;
    for (let k = 0; k + 1 < cut.length; k++) {
      let p = s.p.slice(cut[k], cut[k + 1] + 1);
      if (p.length < 2 || (p.length < 3 && cut.length > 2)) continue;
      if (p.length > 8) p = fairCurve(p, s.eye ? 0.5 * U : Math.min((2 - 1.4 * D) * U, 0.4 * U * (1 - 0.4 * D) + 0.011 * (1 - 0.75 * D) * length(p)));
      if (last) p[0] = last;
      last = p[p.length - 1];
      for (const g of fitStroke(p, { tol: (s.eye ? 0.35 : 0.5) * U, cornerDeg: 179 })) {
        if (!d) d = `M${r1(g.p0[0])} ${r1(g.p0[1])}`;
        const c1 = g.c1 || g.p0, c2 = g.c2 || g.p1; // (straight pieces as curves too)
        d += `C${r1(c1[0])} ${r1(c1[1])} ${r1(c2[0])} ${r1(c2[1])} ${r1(g.p1[0])} ${r1(g.p1[1])}`;
      }
    }
    if (d) body.push(`<path d="${d}" fill="none" stroke="${INK}" stroke-width="${r1((s.eye ? 1.5 : 1.9 * (1 - 0.36 * D)) * U)}" stroke-linecap="round" stroke-linejoin="round"/>`);
  }
  return { svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}"><g id="lines">${body.join("")}</g></svg>`, strokes: body.length, lines: S };
}
