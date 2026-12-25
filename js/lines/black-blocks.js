// Big black areas (black hair, a black coat) are colour blocks, not ink lines: an artist outlines them and fills them in.
// They are taken out of the line map and drawn as smooth filled shapes with the colour blocks; what sticks out of them
// (single strands, folds) stays in the line map and is traced as strokes. Bold outlines and single eyelashes stay lines.
// lids: the upper lids of the eyes (eye-parts.js), solid black too.
//   splitBlacks(map, rgba, w, h, { lids }) -> { lines: Uint8Array (the map without them), svg: "<path .../>...", lids: the same for the lids, count }
import { distanceTo } from "../shared/raster.js";
import { fitStroke } from "../shared/strokes.js";
import { fairCurve } from "./trace.js";
import { outlines, even } from "./edges.js";

/** A mask blurred by three box blurs of radius r (nearly a Gaussian), 0-255. */
function blurred(mask, w, h, r) {
  let a = Float32Array.from(mask, (v) => (v ? 255 : 0));
  for (let pass = 0; pass < 3; pass++) for (const [n, m, sn, sm] of [[w, h, 1, w], [h, w, w, 1]]) {
    const b = new Float32Array(w * h);
    for (let j = 0; j < m; j++) { let s = 0; const at = (i) => a[j * sm + Math.min(n - 1, Math.max(0, i)) * sn]; for (let i = -r; i <= r; i++) s += at(i); for (let i = 0; i < n; i++) { b[j * sm + i * sn] = s / (2 * r + 1); s += at(i + r + 1) - at(i - r); } }
    a = b;
  }
  return a;
}

export function splitBlacks(map, rgba, w, h, { factor = 5.5, least = 0.0065, share = 0.35, lids = null } = {}) {
  const n = w * h, paper = new Uint8Array(n), half = [], none = { lines: map, svg: "", lids: "", count: 0 };
  for (let i = 0; i < n; i++) paper[i] = map[i] >= 128 ? 0 : 1;
  const d = distanceTo(paper, w, h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; if (d[i] > 0 && d[i] >= d[i - 1] && d[i] >= d[i + 1] && d[i] >= d[i - w] && d[i] >= d[i + w]) half.push(d[i]); }
  if (!half.length) return none;
  half.sort((a, b) => a - b);
  // far thicker than the drawing's lines: about 11 usual line widths across, and 1.3 % of the long side
  const R = Math.max(factor * half[half.length >> 1], least * Math.max(w, h), 7), far = new Uint8Array(n);
  let any = false;
  for (let i = 0; i < n; i++) if (d[i] >= R) { far[i] = 1; any = true; }
  if (!any && !lids) return none;
  const near = distanceTo(far, w, h), block = new Uint8Array(n), lab = new Int32Array(n).fill(-1), groups = [], st = [];
  const flood = (is, each) => { // 4-connected patches of is(i)
    const seen = new Uint8Array(n);
    for (let s = 0; s < n; s++) { if (seen[s] || !is(s)) continue; const px = []; seen[s] = 1; st.push(s); while (st.length) { const i = st.pop(), x = i % w; px.push(i); for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) if (j >= 0 && j < n && !seen[j] && is(j)) { seen[j] = 1; st.push(j); } } each(px); }
  };
  // the whole black patch round each very thick place: on through everything clearly thicker than a line, with its own
  // edge. Mostly thick = a filled area; thick only here and there = a bold outline with fat corners, which stays a line
  const r2 = Math.max(2.5, 1.3 * half[half.length >> 1]), body = new Uint8Array(n);
  flood((i) => d[i] >= r2, (px) => { let t = 0; for (const i of px) if (near[i] <= R) t++; if (t >= share * px.length && t >= 4 * R * R) for (const i of px) body[i] = 1; });
  if (!body.includes(1) && !lids) return none;
  const round = distanceTo(body, w, h);
  for (let i = 0; i < n; i++) if ((!paper[i] && round[i] <= r2 + 0.5) || lids?.[i]) block[i] = 1;
  // white cracks and flecks inside a block (hair shine a few px wide is a light strand, kept; specks are not)
  flood((i) => paper[i], (px) => { if (px.length > 40) return; let b = 0; for (const i of px) { const x = i % w; if ((x > 1 && block[i - 2]) || (x < w - 2 && block[i + 2])) b++; } if (b > px.length / 2) for (const i of px) block[i] = 1; });
  // what is left over right against a block (its own corners, rounded off above) belongs to it; what reaches out is a line
  const off = distanceTo(block, w, h), reach = 5;
  flood((i) => !paper[i] && !block[i], (px) => { let m = 0; for (const i of px) m = Math.max(m, off[i]); if (m > 0 && m <= reach) for (const i of px) block[i] = 1; });
  flood((i) => block[i], (px) => { const id = groups.length; for (const i of px) lab[i] = id; groups.push({ px, d: "" }); });
  if (!groups.length) return none;
  // 80: below ink for the tracer, but a strand that starts in the block is still drawn on into it
  const lines = Uint8Array.from(map);
  for (let i = 0; i < n; i++) if (block[i]) lines[i] = 80;
  const r1 = (v) => Math.round(v * 10) / 10;
  for (const o of outlines(blurred(block, w, h, 1), w, h, 118)) {
    // which patch this is the outline of: the one most of it runs along (a small one may touch it)
    const votes = new Map();
    for (const [x, y] of o) for (let Y = -1; Y <= 1; Y++) for (let X = -1; X <= 1; X++) { const a = Math.floor(x) + X, b = Math.floor(y) + Y; if (a >= 0 && b >= 0 && a < w && b < h && lab[b * w + a] >= 0) votes.set(lab[b * w + a], (votes.get(lab[b * w + a]) || 0) + 1); }
    const id = [...votes].reduce((m, v) => (v[1] > m[1] ? v : m), [-1, 0])[0];
    if (id < 0 || o.length < 12) continue;
    // smooth between its real corners (over 50 degrees within 6 px)
    const p = even(o), m = p.length, T = p.map((q, i) => { const a = p[(i - 6 + m) % m], b = p[(i + 6) % m], u = [q[0] - a[0], q[1] - a[1]], v = [b[0] - q[0], b[1] - q[1]]; return Math.abs(Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1])); });
    const c = [];
    for (let i = 0; i < m; i++) { if (T[i] < 0.87) continue; let top = true; for (let k = -6; k <= 6; k++) if (T[(i + k + m) % m] > T[i]) top = false; if (top && (!c.length || i - c[c.length - 1] > 6)) c.push(i); }
    if (!c.length) c.push(0);
    let s = "", first = null;
    for (let k = 0; k < c.length; k++) {
      const a = c[k], b = k + 1 < c.length ? c[k + 1] : c[0] + m, run = [];
      for (let i = a; i <= b; i++) run.push(p[i % m]);
      if (run.length < 2) continue;
      for (const g of fitStroke(fairCurve(run, Math.min(1.6, 0.3 + 0.03 * run.length)), { tol: 0.35, cornerDeg: 179 })) {
        if (!first) { first = g.p0; s = `M${r1(g.p0[0])} ${r1(g.p0[1])}`; }
        s += g.type === "C" ? `C${r1(g.c1[0])} ${r1(g.c1[1])} ${r1(g.c2[0])} ${r1(g.c2[1])} ${r1(g.p1[0])} ${r1(g.p1[1])}` : `L${r1(g.p1[0])} ${r1(g.p1[1])}`;
      }
    }
    if (s) groups[id].d += s + "Z";
  }
  let svg = "", lidSvg = "", count = 0;
  for (const g of groups) {
    if (!g.d) continue;
    let lid = 0;
    if (lids) for (const i of g.px) lid += lids[i];
    const step = Math.max(1, Math.floor(g.px.length / 500)), c = lid > 0.02 * g.px.length ? [26, 26, 26] : [0, 1, 2].map((k) => { const v = []; for (let i = 0; i < g.px.length; i += step) v.push(rgba[4 * g.px[i] + k]); return v.sort((a, b) => a - b)[v.length >> 1]; });
    const path = `<path d="${g.d}" fill="#${c.map((v) => v.toString(16).padStart(2, "0")).join("")}" fill-rule="evenodd" data-ink="1"/>`;
    if (lid > 0.02 * g.px.length || (lid && g.px.length < 4 * R * R)) lidSvg += path; else svg += path;
    count++;
  }
  return { lines, svg, lids: lidSvg, count };
}
