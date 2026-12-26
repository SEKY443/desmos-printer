// SVG -> Desmos expressions. Pure module (no DOM), so it runs in the browser and under `node --test`.
//
// Input is a small element tree: { tag, attrs: {name: value}, children: [...], text }.
// `fromDom()` in svg-parse.js builds it from a parsed SVG document.
// Every shape is flattened to cubic Bezier segments in SVG user space, transformed to the root
// coordinate system, then y is flipped (Desmos y points up).
//   stroke -> one parametric expression per element, its segments passed as lists (Desmos broadcasts
//             the curve over list elements, so one expression draws all segments)
//   fill   -> one polygon() per closed subpath, from points sampled along the curve
//   text   -> an invisible point carrying a label
// Output numbers are plain decimals; SVG strings never reach LaTeX, only label text (Desmos shows it as text).

const MAX_DEPTH = 64;
const MAX_SEGMENTS = 60000;
const MAX_USE_DEPTH = 8;

// ---------- small numeric helpers ----------
const round = (v, d = 2) => {
  const f = 10 ** d;
  const r = Math.round(v * f) / f;
  return Object.is(r, -0) ? 0 : r;
};
/** opacity-like value in [0,1]; missing or invalid -> 1 (SVG ignores invalid values) */
const unit = (v) => {
  if (v === undefined || v === null || v === "") return 1;
  const s = String(v).trim();
  const n = s.endsWith("%") ? parseFloat(s) / 100 : parseFloat(s);
  return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 1;
};
const num = (v) => {
  const s = String(round(v, 3));
  return s.includes("e") ? round(v, 3).toFixed(3) : s;
};

// ---------- affine matrices [a, b, c, d, e, f] (SVG convention) ----------
export const IDENTITY = [1, 0, 0, 1, 0, 0];
export function mul(m, n) {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const scaleOf = (m) => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1;

const NUM_RE = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g;
const nums = (s) => (String(s ?? "").match(NUM_RE) || []).map(Number);

export function parseTransform(str) {
  let m = IDENTITY;
  if (!str) return m;
  for (const [, fn, args] of String(str).matchAll(/(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g)) {
    const a = nums(args);
    let t = IDENTITY;
    if (fn === "matrix" && a.length === 6) t = a;
    else if (fn === "translate") t = [1, 0, 0, 1, a[0] || 0, a[1] || 0];
    else if (fn === "scale") t = [a[0] ?? 1, 0, 0, a[1] ?? a[0] ?? 1, 0, 0];
    else if (fn === "rotate") {
      const r = ((a[0] || 0) * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
      t = [c, s, -s, c, 0, 0];
      if (a.length >= 3) t = mul(mul([1, 0, 0, 1, a[1], a[2]], t), [1, 0, 0, 1, -a[1], -a[2]]);
    } else if (fn === "skewX") t = [1, 0, Math.tan(((a[0] || 0) * Math.PI) / 180), 1, 0, 0];
    else if (fn === "skewY") t = [1, Math.tan(((a[0] || 0) * Math.PI) / 180), 0, 1, 0, 0];
    if (t.some((v) => !Number.isFinite(v))) continue;
    m = mul(m, t);
  }
  return m;
}

// ---------- path data -> subpaths of cubic segments ----------
// A subpath is { segs: [[x0,y0,x1,y1,x2,y2,x3,y3], ...], closed: bool }.

const line = (x0, y0, x1, y1) => [x0, y0, x0 + (x1 - x0) / 3, y0 + (y1 - y0) / 3, x0 + (2 * (x1 - x0)) / 3, y0 + (2 * (y1 - y0)) / 3, x1, y1];
const quad = (x0, y0, qx, qy, x1, y1) => [x0, y0, x0 + (2 / 3) * (qx - x0), y0 + (2 / 3) * (qy - y0), x1 + (2 / 3) * (qx - x1), y1 + (2 / 3) * (qy - y1), x1, y1];

// SVG arc (endpoint parameterization) -> cubic segments. SVG 1.1 implementation notes, F.6.
export function arcToCubics(x0, y0, rx, ry, phiDeg, largeArc, sweep, x, y) {
  if (x0 === x && y0 === y) return [];
  rx = Math.abs(rx); ry = Math.abs(ry);
  if (!rx || !ry) return [line(x0, y0, x, y)];
  const phi = (phiDeg * Math.PI) / 180, cp = Math.cos(phi), sp = Math.sin(phi);
  const dx = (x0 - x) / 2, dy = (y0 - y) / 2;
  const x1p = cp * dx + sp * dy, y1p = -sp * dx + cp * dy;
  const lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lam > 1) { const s = Math.sqrt(lam); rx *= s; ry *= s; }
  const sign = largeArc === sweep ? -1 : 1;
  const num_ = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
  const co = sign * Math.sqrt(Math.max(0, num_ / den));
  const cxp = (co * rx * y1p) / ry, cyp = (-co * ry * x1p) / rx;
  const cx = cp * cxp - sp * cyp + (x0 + x) / 2, cy = sp * cxp + cp * cyp + (y0 + y) / 2;
  const ang = (ux, uy, vx, vy) => {
    const a = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    return a;
  };
  const t1 = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let dt = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (!sweep && dt > 0) dt -= 2 * Math.PI;
  else if (sweep && dt < 0) dt += 2 * Math.PI;
  const n = Math.max(1, Math.ceil(Math.abs(dt) / (Math.PI / 2) - 1e-9));
  const step = dt / n, k = (4 / 3) * Math.tan(step / 4);
  const pt = (t) => {
    const ct = Math.cos(t), st = Math.sin(t);
    return [cx + rx * ct * cp - ry * st * sp, cy + rx * ct * sp + ry * st * cp, -rx * st * cp - ry * ct * sp, -rx * st * sp + ry * ct * cp];
  };
  const out = [];
  let [px, py, dxa, dya] = pt(t1);
  for (let i = 1; i <= n; i++) {
    const [qx, qy, dxb, dyb] = pt(t1 + i * step);
    const ex = i === n ? x : qx, ey = i === n ? y : qy;
    out.push([px, py, px + k * dxa, py + k * dya, ex - k * dxb, ey - k * dyb, ex, ey]);
    px = ex; py = ey; dxa = dxb; dya = dyb;
  }
  return out;
}

export function parsePath(d) {
  const tokens = String(d ?? "").match(/[MmLlHhVvCcSsQqTtAaZz]|[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g) || [];
  const subpaths = [];
  let cur = null, x = 0, y = 0, sx = 0, sy = 0, cmd = null, prevC = null, prevQ = null, i = 0;
  const isCmd = (t) => /^[A-Za-z]$/.test(t);
  const take = (n) => {
    const out = [];
    for (let k = 0; k < n; k++) {
      if (i >= tokens.length || isCmd(tokens[i])) return null;
      out.push(Number(tokens[i++]));
    }
    return out;
  };
  // Arc flags may be written without separators ("a10 10 0 0110 10"); split them off a numeric token.
  const takeFlag = () => {
    if (i >= tokens.length || isCmd(tokens[i])) return null;
    const t = tokens[i];
    if (t[0] === "0" || t[0] === "1") {
      if (t.length === 1) { i++; return Number(t); }
      tokens[i] = t.slice(1);
      return Number(t[0]);
    }
    i++;
    return Number(t) ? 1 : 0;
  };
  const ensure = () => {
    if (!cur) { cur = { segs: [], closed: false }; subpaths.push(cur); sx = x; sy = y; }
  };
  while (i < tokens.length) {
    if (isCmd(tokens[i])) cmd = tokens[i++];
    else if (!cmd) { i++; continue; }
    const rel = cmd === cmd.toLowerCase() && cmd !== "z" && cmd !== "Z" ? 1 : 0;
    const ox = rel ? x : 0, oy = rel ? y : 0;
    const C = cmd.toUpperCase();
    let seg = null, a;
    if (C === "Z") {
      if (cur) {
        if (x !== sx || y !== sy) cur.segs.push(line(x, y, sx, sy));
        cur.closed = true;
      }
      x = sx; y = sy; cur = null; prevC = prevQ = null;
      cmd = null;
      continue;
    } else if (C === "M") {
      if (!(a = take(2))) { cmd = null; continue; }
      x = ox + a[0]; y = oy + a[1];
      cur = { segs: [], closed: false }; subpaths.push(cur); sx = x; sy = y;
      cmd = rel ? "l" : "L"; prevC = prevQ = null;
      continue;
    } else if (C === "L") {
      if (!(a = take(2))) { cmd = null; continue; }
      ensure(); seg = line(x, y, ox + a[0], oy + a[1]);
      prevC = prevQ = null;
    } else if (C === "H") {
      if (!(a = take(1))) { cmd = null; continue; }
      ensure(); seg = line(x, y, ox + a[0], y); prevC = prevQ = null;
    } else if (C === "V") {
      if (!(a = take(1))) { cmd = null; continue; }
      ensure(); seg = line(x, y, x, oy + a[0]); prevC = prevQ = null;
    } else if (C === "C" || C === "S") {
      if (C === "C") {
        if (!(a = take(6))) { cmd = null; continue; }
        a = [ox + a[0], oy + a[1], ox + a[2], oy + a[3], ox + a[4], oy + a[5]];
      } else {
        if (!(a = take(4))) { cmd = null; continue; }
        const [rx, ry] = prevC ? [2 * x - prevC[0], 2 * y - prevC[1]] : [x, y];
        a = [rx, ry, ox + a[0], oy + a[1], ox + a[2], oy + a[3]];
      }
      ensure(); seg = [x, y, ...a]; prevC = [a[2], a[3]]; prevQ = null;
    } else if (C === "Q" || C === "T") {
      let q;
      if (C === "Q") {
        if (!(a = take(4))) { cmd = null; continue; }
        q = [ox + a[0], oy + a[1]]; a = [ox + a[2], oy + a[3]];
      } else {
        if (!(a = take(2))) { cmd = null; continue; }
        q = prevQ ? [2 * x - prevQ[0], 2 * y - prevQ[1]] : [x, y];
        a = [ox + a[0], oy + a[1]];
      }
      ensure(); seg = quad(x, y, q[0], q[1], a[0], a[1]); prevQ = q; prevC = null;
    } else if (C === "A") {
      const r = take(3);
      const fa = r && takeFlag(), fs = r && fa !== null ? takeFlag() : null;
      const e = fs !== null && fs !== undefined ? take(2) : null;
      if (!r || fa === null || fs === null || !e) { cmd = null; continue; }
      ensure();
      const ex = ox + e[0], ey = oy + e[1];
      for (const s of arcToCubics(x, y, r[0], r[1], r[2], fa, fs, ex, ey)) cur.segs.push(s);
      x = ex; y = ey; prevC = prevQ = null;
      continue;
    } else { cmd = null; continue; }
    if (seg.every(Number.isFinite)) cur.segs.push(seg);
    x = seg[6]; y = seg[7];
  }
  return subpaths.filter((s) => s.segs.length);
}

// ---------- basic shapes -> subpaths ----------
const K = 0.5522847498307936; // 4/3*(sqrt(2)-1): quarter circle as one cubic
function ellipseSubpath(cx, cy, rx, ry) {
  if (!(rx > 0 && ry > 0)) return [];
  const kx = rx * K, ky = ry * K;
  return [{
    closed: true,
    segs: [
      [cx + rx, cy, cx + rx, cy + ky, cx + kx, cy + ry, cx, cy + ry],
      [cx, cy + ry, cx - kx, cy + ry, cx - rx, cy + ky, cx - rx, cy],
      [cx - rx, cy, cx - rx, cy - ky, cx - kx, cy - ry, cx, cy - ry],
      [cx, cy - ry, cx + kx, cy - ry, cx + rx, cy - ky, cx + rx, cy],
    ],
  }];
}
function polySubpath(points, closed) {
  const p = nums(points);
  if (p.length < 4) return [];
  const segs = [];
  for (let k = 2; k + 1 < p.length; k += 2) segs.push(line(p[k - 2], p[k - 1], p[k], p[k + 1]));
  if (closed) segs.push(line(p[p.length - 2 - (p.length % 2)], p[p.length - 1 - (p.length % 2)], p[0], p[1]));
  return [{ segs, closed }];
}
const len = (v, ref = 0) => {
  if (v === undefined || v === null || v === "") return undefined;
  const s = String(v).trim();
  const n = parseFloat(s);
  if (!Number.isFinite(n)) return undefined;
  return s.endsWith("%") ? (n / 100) * ref : n;
};

export function shapeSubpaths(el, ref = { w: 0, h: 0 }) {
  const a = el.attrs || {};
  const L = (k, r = 0, dflt = 0) => len(a[k], r) ?? dflt;
  switch (el.tag) {
    case "path": return parsePath(a.d);
    case "line": return polySubpath([L("x1", ref.w), L("y1", ref.h), L("x2", ref.w), L("y2", ref.h)].join(" "), false);
    case "polyline": return polySubpath(a.points, false);
    case "polygon": return polySubpath(a.points, true);
    case "circle": { const r = L("r", Math.hypot(ref.w, ref.h) / Math.SQRT2); return ellipseSubpath(L("cx", ref.w), L("cy", ref.h), r, r); }
    case "ellipse": return ellipseSubpath(L("cx", ref.w), L("cy", ref.h), L("rx", ref.w), L("ry", ref.h));
    case "rect": {
      const x = L("x", ref.w), y = L("y", ref.h), w = L("width", ref.w), h = L("height", ref.h);
      if (!(w > 0 && h > 0)) return [];
      let rx = len(a.rx, ref.w), ry = len(a.ry, ref.h);
      if (rx === undefined) rx = ry; if (ry === undefined) ry = rx;
      rx = Math.min(Math.max(rx || 0, 0), w / 2); ry = Math.min(Math.max(ry || 0, 0), h / 2);
      if (!rx || !ry) return polySubpath(`${x} ${y} ${x + w} ${y} ${x + w} ${y + h} ${x} ${y + h}`, true);
      return parsePath(`M${x + rx} ${y}H${x + w - rx}A${rx} ${ry} 0 0 1 ${x + w} ${y + ry}V${y + h - ry}A${rx} ${ry} 0 0 1 ${x + w - rx} ${y + h}H${x + rx}A${rx} ${ry} 0 0 1 ${x} ${y + h - ry}V${y + ry}A${rx} ${ry} 0 0 1 ${x + rx} ${y}Z`);
    }
    default: return [];
  }
}

/**
 * What a <circle>, <ellipse>, <polygon> or square-cornered <rect> is, in root user space, so that its fill can be written
 * as that very shape: { c: [x, y], u, v } (an ellipse: centre and two conjugate half-axes, whatever the transform) or
 * { pts } (a polygon whose edges do not cross). null for everything else.
 */
function primitiveOf(el, m, ref, subpaths) {
  const a = el.attrs || {};
  if (el.tag === "circle" || el.tag === "ellipse") {
    const s = shapeSubpaths(el, ref)[0]?.segs;
    if (!s) return null;
    const rx = (s[0][0] - s[1][6]) / 2, ry = (s[0][7] - s[2][7]) / 2, cx = s[0][0] - rx, cy = s[0][1];
    return { c: apply(m, cx, cy), u: [m[0] * rx, m[1] * rx], v: [m[2] * ry, m[3] * ry] };
  }
  if (el.tag !== "polygon" && el.tag !== "rect") return null;
  if (subpaths.length !== 1 || !subpaths[0].segs.every(isStraight)) return null; // (a rect with round corners)
  const pts = subpaths[0].segs.map((s) => [s[0], s[1]]).filter((p, i, q) => { const o = q[(i + 1) % q.length]; return Math.hypot(p[0] - o[0], p[1] - o[1]) > 1e-9; });
  return pts.length >= 3 && pts.length <= 500 && !crosses(pts) ? { pts } : null;
}
/** Whether two edges of a closed polygon cross or touch (a star drawn in one go): its fill rule matters then. */
function crosses(q) {
  const n = q.length, side = (a, b, p) => Math.sign((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]));
  const on = (a, b, p) => side(a, b, p) === 0 && Math.min(a[0], b[0]) <= p[0] && p[0] <= Math.max(a[0], b[0]) && Math.min(a[1], b[1]) <= p[1] && p[1] <= Math.max(a[1], b[1]);
  for (let i = 0; i < n; i++) for (let j = i + 2; j < n; j++) {
    if (i === 0 && j === n - 1) continue; // neighbours
    const a = q[i], b = q[i + 1], c = q[j], d = q[(j + 1) % n];
    if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return true;
    if (on(a, b, c) || on(a, b, d) || on(c, d, a) || on(c, d, b)) return true;
  }
  return false;
}

// ---------- colors ----------
const NAMED = {
  black: "#000000", white: "#ffffff", red: "#ff0000", green: "#008000", blue: "#0000ff", yellow: "#ffff00",
  orange: "#ffa500", purple: "#800080", gray: "#808080", grey: "#808080", silver: "#c0c0c0", maroon: "#800000",
  navy: "#000080", teal: "#008080", olive: "#808000", lime: "#00ff00", aqua: "#00ffff", cyan: "#00ffff",
  fuchsia: "#ff00ff", magenta: "#ff00ff", brown: "#a52a2a", pink: "#ffc0cb", gold: "#ffd700",
  darkgray: "#a9a9a9", darkgrey: "#a9a9a9", lightgray: "#d3d3d3", lightgrey: "#d3d3d3", darkblue: "#00008b",
  darkgreen: "#006400", darkred: "#8b0000", skyblue: "#87ceeb", steelblue: "#4682b4", tomato: "#ff6347",
  coral: "#ff7f50", salmon: "#fa8072", khaki: "#f0e68c", beige: "#f5f5dc", ivory: "#fffff0", tan: "#d2b48c",
  chocolate: "#d2691e", crimson: "#dc143c", indigo: "#4b0082", violet: "#ee82ee", orchid: "#da70d6",
  turquoise: "#40e0d0", lightblue: "#add8e6", lightgreen: "#90ee90", whitesmoke: "#f5f5f5", gainsboro: "#dcdcdc",
  dimgray: "#696969", dimgrey: "#696969", slategray: "#708090", slategrey: "#708090", forestgreen: "#228b22",
  seagreen: "#2e8b57", royalblue: "#4169e1", dodgerblue: "#1e90ff", firebrick: "#b22222", goldenrod: "#daa520",
  sienna: "#a0522d", peru: "#cd853f", wheat: "#f5deb3", linen: "#faf0e6", snow: "#fffafa", lavender: "#e6e6fa",
};
const hex2 = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0");

/** Returns { hex, alpha } or null for none/transparent/unknown. `named` may extend the table. */
export function parseColor(v, named) {
  if (v === undefined || v === null) return null;
  const s = String(v).trim().toLowerCase();
  if (!s || s === "none" || s === "transparent") return null;
  let m;
  if ((m = s.match(/^#([0-9a-f]{3,8})$/))) {
    let h = m[1];
    if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join("");
    if (h.length !== 6 && h.length !== 8) return null;
    return { hex: "#" + h.slice(0, 6), alpha: h.length === 8 ? parseInt(h.slice(6), 16) / 255 : 1 };
  }
  if ((m = s.match(/^rgba?\(([^)]*)\)$/))) {
    const parts = m[1].split(/[\s,/]+/).filter(Boolean);
    if (parts.length < 3) return null;
    const ch = parts.slice(0, 3).map((p) => (p.endsWith("%") ? (parseFloat(p) * 255) / 100 : parseFloat(p)));
    if (ch.some((c) => !Number.isFinite(c))) return null;
    let alpha = 1;
    if (parts[3] !== undefined) alpha = parts[3].endsWith("%") ? parseFloat(parts[3]) / 100 : parseFloat(parts[3]);
    return { hex: "#" + ch.map(hex2).join(""), alpha: Number.isFinite(alpha) ? Math.max(0, Math.min(1, alpha)) : 1 };
  }
  const n = NAMED[s] || named?.[s];
  return n ? { hex: n, alpha: 1 } : null;
}

// ---------- style resolution ----------
const INHERITED = ["fill", "stroke", "stroke-width", "fill-opacity", "stroke-opacity", "fill-rule", "font-size", "visibility", "stroke-linecap", "stroke-linejoin"];
const NON_INHERITED = ["opacity", "display"];

function parseStyleAttr(s) {
  const out = {};
  for (const decl of String(s ?? "").split(";")) {
    const k = decl.indexOf(":");
    if (k < 0) continue;
    const name = decl.slice(0, k).trim().toLowerCase();
    const value = decl.slice(k + 1).replace(/!important/i, "").trim();
    if (name) out[name] = value;
  }
  return out;
}

/** Minimal CSS from <style>: simple selectors only (.class, #id, tag, comma lists). Later rules win. */
export function parseCss(text) {
  const rules = [];
  const clean = String(text ?? "").replace(/\/\*[\s\S]*?\*\//g, "");
  for (const [, sel, body] of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const decls = parseStyleAttr(body);
    for (const one of sel.split(",")) {
      const t = one.trim();
      if (/^[.#]?[A-Za-z_][\w-]*$/.test(t)) rules.push({ sel: t, decls });
    }
  }
  return rules;
}

function ownStyle(el, css) {
  const a = el.attrs || {};
  const out = {};
  for (const k of [...INHERITED, ...NON_INHERITED]) if (a[k] !== undefined) out[k] = String(a[k]).trim();
  if (css.length) {
    const classes = String(a.class ?? "").split(/\s+/).filter(Boolean);
    for (const r of css) {
      const s = r.sel;
      const hit = s[0] === "." ? classes.includes(s.slice(1)) : s[0] === "#" ? a.id === s.slice(1) : el.tag === s;
      if (hit) Object.assign(out, r.decls);
    }
  }
  Object.assign(out, parseStyleAttr(a.style));
  return out;
}

const DEFAULT_STYLE = { fill: "#000000", stroke: "none", "stroke-width": "1", "fill-opacity": "1", "stroke-opacity": "1", "font-size": "16", visibility: "visible" };

// ---------- tree walk ----------
const SKIP = new Set(["defs", "clipPath", "mask", "pattern", "marker", "symbol", "title", "desc", "metadata", "style", "script", "foreignObject", "filter", "linearGradient", "radialGradient", "image", "switch"]);
const SHAPES = new Set(["path", "rect", "circle", "ellipse", "line", "polyline", "polygon"]);

function collectIds(root) {
  const ids = new Map();
  const stack = [[root, 0]];
  while (stack.length) {
    const [el, depth] = stack.pop();
    if (depth > MAX_DEPTH) continue;
    if (el.attrs?.id) ids.set(String(el.attrs.id), el);
    for (const c of el.children || []) stack.push([c, depth + 1]);
  }
  return ids;
}

function gradientColor(ref, ids, named) {
  const m = String(ref).match(/^url\(\s*['"]?#([^'")]+)['"]?\s*\)/);
  if (!m) return parseColor(ref, named);
  let g = ids.get(m[1]);
  // gradients may inherit their stops through href
  for (let k = 0; g && k < 4 && !(g.children || []).some((c) => c.tag === "stop"); k++) {
    const h = g.attrs?.href ?? g.attrs?.["xlink:href"];
    g = h && String(h).startsWith("#") ? ids.get(String(h).slice(1)) : null;
  }
  const stops = (g?.children || []).filter((c) => c.tag === "stop");
  const cols = stops.map((s) => {
    const st = { ...s.attrs, ...parseStyleAttr(s.attrs?.style) };
    const c = parseColor(st["stop-color"] ?? "#000", named);
    return c && { ...c, alpha: c.alpha * (parseFloat(st["stop-opacity"] ?? 1) || 0) };
  }).filter(Boolean);
  if (!cols.length) return null;
  // average colour of the stops: a flat stand-in for the gradient
  const avg = [0, 0, 0];
  for (const c of cols) for (let k = 0; k < 3; k++) avg[k] += parseInt(c.hex.slice(1 + 2 * k, 3 + 2 * k), 16) / cols.length;
  return { hex: "#" + avg.map(hex2).join(""), alpha: cols.reduce((s, c) => s + c.alpha, 0) / cols.length };
}

/**
 * Walk the tree and return drawable items in paint order, in root user space (y down):
 *   { kind: "shape", subpaths, fill: {hex, alpha}|null, stroke: {hex, alpha}|null, strokeWidth }
 *   { kind: "text", x, y, text, size, color }
 */
export function collect(root, { named } = {}) {
  if (!root || root.tag !== "svg") throw new Error("Not an SVG document");
  const ids = collectIds(root);
  const css = [];
  (function findStyles(el, depth) {
    if (depth > MAX_DEPTH) return;
    if (el.tag === "style") css.push(...parseCss(el.text));
    for (const c of el.children || []) findStyles(c, depth + 1);
  })(root, 0);

  const vb = nums(root.attrs?.viewBox);
  const ref = vb.length === 4 ? { w: vb[2], h: vb[3] } : { w: len(root.attrs?.width) || 0, h: len(root.attrs?.height) || 0 };
  const items = [];
  let segCount = 0;
  let truncated = false;

  // origin: the element an item is attributed to (a <use> for everything it instantiates), for editing tools
  // group: id of the outermost named <g> above an element (the model names its parts: "hair", "face", ...)
  const visit = (el, matrix, inherited, depth, useDepth, origin = null, group = null) => {
    if (depth > MAX_DEPTH || truncated) return;
    if (!group && el.tag === "g" && el.attrs?.id) group = String(el.attrs.id);
    const own = ownStyle(el, css);
    if (own.display === "none") return;
    const style = { ...inherited };
    for (const k of INHERITED) if (own[k] !== undefined && own[k] !== "inherit") style[k] = own[k];
    const opacity = (inherited.__opacity ?? 1) * unit(own.opacity);
    style.__opacity = opacity;
    const m = el === root ? matrix : mul(matrix, parseTransform(el.attrs?.transform));

    if (el.tag === "use") {
      const h = el.attrs?.href ?? el.attrs?.["xlink:href"];
      const target = h && String(h).startsWith("#") ? ids.get(String(h).slice(1)) : null;
      if (!target || useDepth >= MAX_USE_DEPTH) return;
      const t = mul(m, [1, 0, 0, 1, len(el.attrs?.x) || 0, len(el.attrs?.y) || 0]);
      const node = target.tag === "symbol" ? { ...target, tag: "g" } : target;
      visit(node, t, style, depth + 1, useDepth + 1, origin || el, group);
      return;
    }
    if (SKIP.has(el.tag)) return;
    if (style.visibility === "hidden" || style.visibility === "collapse") {
      // hidden parents may still have visible children, so only skip drawing this element itself
    } else if (SHAPES.has(el.tag)) {
      const local = shapeSubpaths(el, ref);
      if (local.length) {
        const fill = el.tag === "line" ? null : gradientColor(style.fill, ids, named);
        const stroke = gradientColor(style.stroke, ids, named);
        if (fill) fill.alpha *= unit(style["fill-opacity"]) * opacity;
        if (stroke) stroke.alpha *= unit(style["stroke-opacity"]) * opacity;
        const sw = (len(style["stroke-width"], Math.hypot(ref.w, ref.h) / Math.SQRT2) ?? 1) * scaleOf(m);
        const subpaths = local.map((sp) => ({
          closed: sp.closed,
          segs: sp.segs.map((s) => {
            const out = [];
            for (let k = 0; k < 8; k += 2) out.push(...apply(m, s[k], s[k + 1]));
            return out;
          }),
        }));
        segCount += subpaths.reduce((n, sp) => n + sp.segs.length, 0);
        if (segCount > MAX_SEGMENTS) { truncated = true; return; }
        if ((fill && fill.alpha > 0) || (stroke && stroke.alpha > 0 && sw > 0)) {
          // data-widths (optional, on a stroked path): one width per segment, so a line can swell and taper; Desmos
          // draws a list of segments with a list of line widths in one expression
          const dw = el.attrs?.["data-widths"] ? String(el.attrs["data-widths"]).trim().split(/[\s,]+/).map(Number) : null;
          const widths = dw && dw.every(Number.isFinite) ? dw.map((v) => Math.max(0, v) * scaleOf(m)) : null;
          items.push({ kind: "shape", tag: el.tag, prim: fill && fill.alpha > 0 ? primitiveOf(el, m, ref, subpaths) : null, src: origin || el, group, flat: el.attrs?.["data-flat"] !== undefined, brush: el.attrs?.["data-brush"] !== undefined, subpaths, fill: fill && fill.alpha > 0 ? fill : null, stroke: stroke && stroke.alpha > 0 && sw > 0 ? stroke : null, strokeWidth: sw, widths, ink: el.attrs?.["data-ink"] === "1" });
        }
      }
    } else if (el.tag === "text" || el.tag === "tspan") {
      const content = String(el.text ?? "").replace(/\s+/g, " ").trim();
      if (content) {
        const x = nums(el.attrs?.x)[0] ?? inherited.__tx ?? 0, y = nums(el.attrs?.y)[0] ?? inherited.__ty ?? 0;
        const [px, py] = apply(m, x, y);
        const color = gradientColor(style.fill, ids, named);
        const size = (len(style["font-size"]) ?? 16) * scaleOf(m);
        if (color && color.alpha * opacity > 0) items.push({ kind: "text", src: origin || el, group, x: px, y: py, text: content.slice(0, 200), size, color: { ...color, alpha: color.alpha * opacity }, anchor: el.attrs?.["text-anchor"] ?? style["text-anchor"] });
      }
      if (el.tag === "text") {
        style.__tx = nums(el.attrs?.x)[0]; style.__ty = nums(el.attrs?.y)[0];
      }
    }
    for (const c of el.children || []) visit(c, m, style, depth + 1, useDepth, origin, group);
  };
  visit(root, IDENTITY, { ...DEFAULT_STYLE }, 0, 0);
  return { items, viewBox: vb.length === 4 && vb[2] > 0 && vb[3] > 0 ? vb : null, truncated, segments: Math.min(segCount, MAX_SEGMENTS) };
}

// ---------- geometry helpers for output ----------
function bezierPoint(s, t) {
  const u = 1 - t, a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
  return [a * s[0] + b * s[2] + c * s[4] + d * s[6], a * s[1] + b * s[3] + c * s[5] + d * s[7]];
}
const isStraight = (s) => {
  const dx = s[6] - s[0], dy = s[7] - s[1], L2 = dx * dx + dy * dy;
  if (!L2) return true;
  const dist = (px, py) => Math.abs((px - s[0]) * dy - (py - s[1]) * dx) / Math.sqrt(L2);
  return dist(s[2], s[3]) < 1e-6 * Math.sqrt(L2) + 1e-9 && dist(s[4], s[5]) < 1e-6 * Math.sqrt(L2) + 1e-9;
};

/** Sample a closed subpath into a polygon. tol: max chord error (user units). */
export function samplePolygon(segs, tol) {
  const pts = [];
  for (const s of segs) {
    let n = 1;
    if (!isStraight(s)) {
      const ctrl = Math.hypot(s[2] - s[0], s[3] - s[1]) + Math.hypot(s[4] - s[2], s[5] - s[3]) + Math.hypot(s[6] - s[4], s[7] - s[5]);
      n = Math.max(2, Math.min(48, Math.ceil(Math.sqrt(ctrl / Math.max(tol, 1e-6)))));
    }
    for (let k = 0; k < n; k++) pts.push(bezierPoint(s, k / n));
  }
  // drop consecutive duplicates after rounding
  const out = [];
  for (const p of pts) {
    const q = [round(p[0]), round(p[1])];
    const last = out[out.length - 1];
    if (!last || last[0] !== q[0] || last[1] !== q[1]) out.push(q);
  }
  return out;
}

const list = (arr) => `\\left[${arr.map(num).join(",")}\\right]`;


// ---------- holes ----------
const signedArea = (q) => { let a = 0; for (let i = 0; i < q.length; i++) { const p = q[i], r = q[(i + 1) % q.length]; a += p[0] * r[1] - r[0] * p[1]; } return a / 2; };
function inside(pt, q) {
  let c = false;
  for (let i = 0, j = q.length - 1; i < q.length; j = i++) {
    const a = q[i], b = q[j];
    if ((a[1] > pt[1]) !== (b[1] > pt[1]) && pt[0] < ((b[0] - a[0]) * (pt[1] - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
}
/**
 * Desmos' polygon() cannot cut holes: a shape with an inner outline (a ring) would come out as two filled polygons,
 * the hole painted over. Each hole (a subpath inside an odd number of others) is joined to the outline around it
 * by a zero-width cut at their closest points ("keyhole"), giving one simple polygon that leaves the hole empty.
 */
export function mergeHoles(polys) {
  const depth = polys.map((q, i) => polys.reduce((n, r, j) => n + (j !== i && inside(q[0], r) ? 1 : 0), 0));
  const outers = polys.map((q, i) => (depth[i] % 2 === 0 ? q.slice() : null));
  for (let i = 0; i < polys.length; i++) {
    if (depth[i] % 2 === 0) continue;
    // parent: the smallest outer polygon that contains it
    let best = -1, area = Infinity;
    for (let j = 0; j < polys.length; j++) {
      if (!outers[j] || !inside(polys[i][0], polys[j])) continue;
      const a = Math.abs(signedArea(polys[j]));
      if (a < area) { area = a; best = j; }
    }
    if (best < 0) { outers[i] = polys[i].slice(); continue; }
    const out = outers[best];
    let hole = polys[i].slice();
    if (Math.sign(signedArea(hole)) === Math.sign(signedArea(out))) hole.reverse();
    let bi = 0, bj = 0, bd = Infinity;
    for (let a = 0; a < out.length; a++) for (let b = 0; b < hole.length; b++) {
      const d = (out[a][0] - hole[b][0]) ** 2 + (out[a][1] - hole[b][1]) ** 2;
      if (d < bd) { bd = d; bi = a; bj = b; }
    }
    const ring = hole.slice(bj).concat(hole.slice(0, bj + 1));
    outers[best] = out.slice(0, bi + 1).concat(ring, out.slice(bi));
  }
  return outers.filter(Boolean);
}

// ---------- school functions: lines as y = mx + b, curves as parabolas, each with a domain ----------
const sig = (v) => { const r = Math.abs(v) < 1e-9 ? 0 : Number(Number(v).toPrecision(5)); return Object.is(r, -0) ? "0" : String(r).includes("e") ? r.toFixed(6) : String(r); };
/** "a·t" with its sign written out: plus(" x", 2) -> "+2x", plus("", -3) -> "-3"; zero terms dropped. */
const term = (c, v, first = false) => {
  const r = Math.abs(c) < 1e-9 ? 0 : Number(Number(c).toPrecision(5));
  if (r === 0) return first ? "0" : "";
  const abs = sig(Math.abs(r)), body = v && abs === "1" ? v : abs + v;
  return (r < 0 ? "-" : first ? "" : "+") + body;
};

/** Least-squares y = a u^2 + b u + c over u (centred); returns [a, b, c]. */
function quadFit(us, vs) {
  let s0 = us.length, s1 = 0, s2 = 0, s3 = 0, s4 = 0, t0 = 0, t1 = 0, t2 = 0;
  for (let i = 0; i < us.length; i++) { const u = us[i], v = vs[i], u2 = u * u; s1 += u; s2 += u2; s3 += u2 * u; s4 += u2 * u2; t0 += v; t1 += u * v; t2 += u2 * v; }
  // solve [[s4,s3,s2],[s3,s2,s1],[s2,s1,s0]] [a,b,c] = [t2,t1,t0] (Cramer)
  const det = (m) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const M = [[s4, s3, s2], [s3, s2, s1], [s2, s1, s0]], D = det(M);
  if (Math.abs(D) < 1e-18) return null;
  const col = (k, r) => M.map((row, i) => row.map((v, j) => (j === k ? r[i] : v)));
  const R = [t2, t1, t0];
  return [det(col(0, R)) / D, det(col(1, R)) / D, det(col(2, R)) / D];
}

/** One line or parabola (upright or on its side) through a run of points, within tol; null when none fits. */
function schoolFit(P, tol) {
  if (P.length === 2) P = [P[0], [(P[0][0] + P[1][0]) / 2, (P[0][1] + P[1][1]) / 2], P[1]];
  for (const ax of Math.abs(P[P.length - 1][0] - P[0][0]) >= Math.abs(P[P.length - 1][1] - P[0][1]) ? [0, 1] : [1, 0]) {
    const iv = P.map((p) => p[ax]), dv = P.map((p) => p[1 - ax]);
    const mono = iv.every((v, i) => i === 0 || v > iv[i - 1]) || iv.every((v, i) => i === 0 || v < iv[i - 1]);
    if (!mono) continue;
    const lo = Math.min(...iv), hi = Math.max(...iv), mid = (lo + hi) / 2, half = (hi - lo) / 2;
    if (half < 1e-9) continue;
    const us = iv.map((v) => v - mid), f = quadFit(us, dv);
    if (!f) continue;
    const [a, b, c] = f;
    const err = Math.max(...us.map((u, i) => Math.abs(a * u * u + b * u + c - dv[i])));
    if (err > tol) continue;
    const X = ax === 0 ? "x" : "y", Yv = ax === 0 ? "y" : "x";
    const dom = `\\left\\{${sig(lo)}\\le ${X}\\le ${sig(hi)}\\right\\}`;
    if (Math.abs(a) * half * half < tol / 2) {
      // a line: v = m (x - mid) + c  ->  m x + (c - m mid)
      const m = b, q = c - b * mid;
      return { kind: "line", latex: `${Yv}=${term(m, X, true)}${term(q, "")}${dom}`, ax, m, q, lo, hi };
    }
    const h = mid - b / (2 * a), k = c - (b * b) / (4 * a);
    const shift = h === 0 ? X : `\\left(${X}${term(-h, "")}\\right)`;
    return { kind: "parabola", latex: `${Yv}=${term(a, shift + "^{2}", true)}${term(k, "")}${dom}`, ax, a, h, k, lo, hi };
  }
  return null;
}

/**
 * A whole stroke as few functions: its points in Desmos coordinates, each line or parabola as long as it still fits (the way
 * someone draws by hand in Desmos), the next one starting where it ends. null when a stretch fits none.
 */
export function strokePieces(P, tol) {
  const out = [];
  for (let i = 0; i < P.length - 1;) {
    let best = null, end = i + 1, step = 4;
    const take = (e) => { const f = schoolFit(P.slice(i, e + 1), tol); if (f) { best = f; end = e; } return !!f; };
    if (!take(end)) return null;
    while (end < P.length - 1 && step >= 1) { if (take(Math.min(P.length - 1, end + step))) step *= 2; else step = step > 1 ? step >> 1 : 0; }
    out.push(best); i = end;
  }
  return out;
}

/**
 * One cubic segment (already in Desmos coordinates, [x0,y0,x1,y1,x2,y2,x3,y3]) as school functions: a line
 * y = mx + b (or x = my + b when steep) or a parabola y = a(x - h)^2 + k (or x = a(y - h)^2 + k), each with a
 * domain {lo <= x <= hi}. A curve one parabola cannot follow within `tol` is split in half (up to `depth` times);
 * null when it still does not fit (the caller keeps the parametric form).
 */
export function schoolPieces(s, tol, depth = 4) {
  const P = [];
  for (let i = 0; i <= 16; i++) { const t = i / 16, u = 1 - t; P.push([u * u * u * s[0] + 3 * u * u * t * s[2] + 3 * u * t * t * s[4] + t * t * t * s[6], u * u * u * s[1] + 3 * u * u * t * s[3] + 3 * u * t * t * s[5] + t * t * t * s[7]]); }
  const one = schoolFit(P, tol);
  if (one) return [one];
  if (depth <= 0) return null;
  // split at t = 1/2 (de Casteljau) and fit both halves
  const L = (p, q) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
  const p0 = [s[0], s[1]], p1 = [s[2], s[3]], p2 = [s[4], s[5]], p3 = [s[6], s[7]];
  const a = L(p0, p1), b = L(p1, p2), c = L(p2, p3), d = L(a, b), e = L(b, c), m = L(d, e);
  const left = schoolPieces([...p0, ...a, ...d, ...m], tol, depth - 1), right = schoolPieces([...m, ...e, ...c, ...p3], tol, depth - 1);
  return left && right ? [...left, ...right] : null;
}


// ---------- simple shapes: a colour block as a circle, an ellipse, a triangle or a quadrilateral ----------
/** Intersection over union of a polygon and a shape (inside(x, y)), sampled on a g x g grid over both boxes. */
function overlap(poly, insideShape, box, g = 32) {
  const [x0, y0, x1, y1] = box;
  let both = 0, either = 0;
  for (let j = 0; j < g; j++) for (let i = 0; i < g; i++) {
    const x = x0 + ((i + 0.5) / g) * (x1 - x0), y = y0 + ((j + 0.5) / g) * (y1 - y0);
    const a = inside([x, y], poly), b = insideShape(x, y);
    if (a && b) both++;
    if (a || b) either++;
  }
  return either ? both / either : 0;
}
/** Visvalingam: drop the vertex spanning the smallest triangle until k are left. */
function reduceTo(poly, k) {
  let p = poly.slice();
  const tri = (a, b, c) => Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2;
  while (p.length > k) {
    let mi = 0, ma = Infinity;
    for (let i = 0; i < p.length; i++) { const a = tri(p[(i - 1 + p.length) % p.length], p[i], p[(i + 1) % p.length]); if (a < ma) { ma = a; mi = i; } }
    p.splice(mi, 1);
  }
  return p;
}
/**
 * The filled ellipse with semi-axes a, b turned by th, the way a person types it into Desmos: the angle in degrees inside
 * cos and sin, the lengths as squares: ((x - h)cos(30°) + (y - k)sin(30°))²/4² + ... <= 1. A circle when a = b: ... <= r².
 */
function ellipseLatex(cx, cy, a, b, th) {
  const X = term(-cx, "") ? `\\left(x${term(-cx, "")}\\right)` : "x", Y = term(-cy, "") ? `\\left(y${term(-cy, "")}\\right)` : "y", sq = (v) => `${sig(v)}^{2}`;
  if (a === b) return `${X}^{2}+${Y}^{2}\\le ${sq(a)}`;
  const deg = Math.round((th * 18000) / Math.PI) / 100, t = Math.abs(deg);
  if (t === 0 || t === 90) return `\\frac{${X}^{2}}{${sq(t ? b : a)}}+\\frac{${Y}^{2}}{${sq(t ? a : b)}}\\le 1`;
  // a turn the other way: the signs of the sines change, so the angle itself stays positive
  const cos = `\\cos\\left(${sig(t)}\\degree\\right)`, sin = `\\sin\\left(${sig(t)}\\degree\\right)`;
  const U = `${X}${cos}${deg > 0 ? "+" : "-"}${Y}${sin}`, V = deg > 0 ? `-${X}${sin}+${Y}${cos}` : `${X}${sin}+${Y}${cos}`;
  return `\\frac{\\left(${U}\\right)^{2}}{${sq(a)}}+\\frac{\\left(${V}\\right)^{2}}{${sq(b)}}\\le 1`;
}
/**
 * The fill of a primitive (primitiveOf; at: its points -> Desmos coordinates, dir: the same for a direction) as the shape
 * itself: { kind, latex, box }. null when it is too thin or too small to write down well.
 */
function primitiveShape(prim, at, dir) {
  if (prim.pts) {
    const q = prim.pts.map(at), xs = q.map((p) => p[0]), ys = q.map((p) => p[1]);
    if (Math.abs(signedArea(q)) < 1e-6) return null;
    return { kind: "polygon", latex: `\\operatorname{polygon}\\left(${q.map((p) => `\\left(${sig(p[0])},${sig(p[1])}\\right)`).join(",")}\\right)`, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] };
  }
  // the ellipse c + u cos t + v sin t: its axes are the eigenvectors of u u' + v v'
  const [cx, cy] = at(prim.c), u = dir(prim.u), v = dir(prim.v);
  const p = u[0] * u[0] + v[0] * v[0], q = u[0] * u[1] + v[0] * v[1], r = u[1] * u[1] + v[1] * v[1], disc = Math.hypot((p - r) / 2, q);
  let a = Math.sqrt((p + r) / 2 + disc), b = Math.abs(u[0] * v[1] - u[1] * v[0]) / a;
  if (!(b > 0.01) || a / b > 200) return null;
  const round = a - b < 1e-6 * a;
  if (round) a = b = (a + b) / 2;
  const hw = Math.sqrt(p), hh = Math.sqrt(r);
  return { kind: round ? "circle" : "ellipse", latex: ellipseLatex(cx, cy, a, b, 0.5 * Math.atan2(2 * q, p - r)), box: [cx - hw, cy - hh, cx + hw, cy + hh] };
}
/**
 * The simplest shape that covers a polygon (Desmos coordinates) with intersection over union >= minIoU:
 * circle, ellipse (with the polygon's own area and second moments, rotated as needed), triangle or quadrilateral.
 * Returns { kind, latex } (the latex fills: an inequality or polygon()), or null to keep the polygon.
 */
export function simpleShape(poly, minIoU = 0.9) {
  if (poly.length < 3) return null;
  // area, centroid and second moments of the polygon (Green's theorem)
  let A = 0, cx = 0, cy = 0, sxx = 0, syy = 0, sxy = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x0, y0] = poly[i], [x1, y1] = poly[(i + 1) % poly.length], c = x0 * y1 - x1 * y0;
    A += c; cx += (x0 + x1) * c; cy += (y0 + y1) * c;
    sxx += (x0 * x0 + x0 * x1 + x1 * x1) * c; syy += (y0 * y0 + y0 * y1 + y1 * y1) * c; sxy += (x0 * y1 + 2 * x0 * y0 + 2 * x1 * y1 + x1 * y0) * c;
  }
  A /= 2;
  if (Math.abs(A) < 1e-9) return null;
  cx /= 6 * A; cy /= 6 * A;
  const Ixx = sxx / (12 * A) - cx * cx, Iyy = syy / (12 * A) - cy * cy, Ixy = sxy / (24 * A) - cx * cy;
  let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
  for (const [x, y] of poly) { bx0 = Math.min(bx0, x); by0 = Math.min(by0, y); bx1 = Math.max(bx1, x); by1 = Math.max(by1, y); }
  // ellipse with the same second moments: semi-axes 2 sqrt(eigenvalues)
  const tr = Ixx + Iyy, det = Ixx * Iyy - Ixy * Ixy, disc = Math.sqrt(Math.max(0, (tr * tr) / 4 - det));
  const l1 = tr / 2 + disc, l2 = Math.max(1e-12, tr / 2 - disc), a = 2 * Math.sqrt(l1), b = 2 * Math.sqrt(l2);
  const th = 0.5 * Math.atan2(2 * Ixy, Ixx - Iyy), co = Math.cos(th), si = Math.sin(th);
  const pad = Math.max(a, b);
  const box = [Math.min(bx0, cx - pad), Math.min(by0, cy - pad), Math.max(bx1, cx + pad), Math.max(by1, cy + pad)];
  const inEll = (x, y) => { const u = (x - cx) * co + (y - cy) * si, v = -(x - cx) * si + (y - cy) * co; return (u * u) / (a * a) + (v * v) / (b * b) <= 1; };
  const wide = (b) => [Math.min(b[0], bx0), Math.min(b[1], by0), Math.max(b[2], bx1), Math.max(b[3], by1)]; // never smaller than the polygon
  if (overlap(poly, inEll, box) >= minIoU) {
    if (b / a > 0.93) {
      const r = Math.sqrt(a * b);
      return { kind: "circle", latex: ellipseLatex(cx, cy, r, r, 0), box: wide([cx - r, cy - r, cx + r, cy + r]) };
    }
    const hw = Math.hypot(a * co, b * si), hh = Math.hypot(a * si, b * co), ebox = wide([cx - hw, cy - hh, cx + hw, cy + hh]);
    return { kind: "ellipse", latex: ellipseLatex(cx, cy, a, b, th), box: ebox };
  }
  for (const k of [3, 4]) {
    if (poly.length <= k) continue;
    const q = reduceTo(poly, k);
    if (overlap(poly, (x, y) => inside([x, y], q), [bx0, by0, bx1, by1]) >= minIoU) {
      return { kind: k === 3 ? "triangle" : "quad", latex: `\\operatorname{polygon}\\left(${q.map((p) => `\\left(${sig(p[0])},${sig(p[1])}\\right)`).join(",")}\\right)`, box: wide([Math.min(...q.map((p) => p[0])), Math.min(...q.map((p) => p[1])), Math.max(...q.map((p) => p[0])), Math.max(...q.map((p) => p[1]))]) };
    }
  }
  return null;
}


// ---------- function regions: a colour block as f(x) <= y <= g(x), with f and g made of parabola pieces ----------
/**
 * Piecewise fit of a chain (xs increasing, ys) with parabolas/lines in vertex form, each piece within tol; greedy:
 * a piece grows while one quadratic still fits. Returns [{ x0, x1, latex, kind, ... }] where the numbers of the piece
 * come along: kind "line" -> m, q (y = m x + q), kind "parabola" -> a, h, k (y = a (x - h)^2 + k).
 */
export function fitChain(xs, ys, tol) {
  const out = [];
  let i = 0;
  const fitRange = (a, b) => {
    const mid = (xs[a] + xs[b]) / 2, us = [], vs = [];
    for (let k = a; k <= b; k++) { us.push(xs[k] - mid); vs.push(ys[k]); }
    if (us.length < 3) {
      const m = us.length === 2 && us[1] !== us[0] ? (vs[1] - vs[0]) / (us[1] - us[0]) : 0, c = us.length === 2 ? (vs[0] + vs[1]) / 2 - (m * (us[0] + us[1])) / 2 : vs[0];
      return { a: 0, b: m, c, mid, err: 0 };
    }
    const f = quadFit(us, vs);
    if (!f) return null;
    const err = Math.max(...us.map((u, k) => Math.abs(f[0] * u * u + f[1] * u + f[2] - vs[k])));
    return { a: f[0], b: f[1], c: f[2], mid, err };
  };
  while (i < xs.length) {
    let j = Math.min(xs.length - 1, i + 1), best = fitRange(i, j);
    // grow in steps, then back off to the last fitting end
    for (let step = 4; j < xs.length - 1; ) {
      const nj = Math.min(xs.length - 1, j + step), f = fitRange(i, nj);
      if (!f || f.err > tol) break;
      j = nj; best = f;
    }
    while (j < xs.length - 1) { const f = fitRange(i, j + 1); if (!f || f.err > tol) break; j++; best = f; }
    const { a, b, c, mid } = best;
    let latex, nums_;
    if (Math.abs(a) * ((xs[j] - xs[i]) / 2) ** 2 < tol / 2) {
      latex = `${term(b, "x", true)}${term(c - b * mid, "")}`;
      nums_ = { kind: "line", m: b, q: c - b * mid };
    } else {
      const h = mid - b / (2 * a), k = c - (b * b) / (4 * a);
      latex = `${term(a, (h === 0 ? "x" : `\\left(x${term(-h, "")}\\right)`) + "^{2}", true)}${term(k, "")}`;
      nums_ = { kind: "parabola", a, h, k };
    }
    out.push({ x0: xs[i], x1: xs[j], latex, ...nums_ });
    i = j + 1 < xs.length ? j : xs.length; // the next piece starts where this one ends (shared point)
    if (i === j && i === xs.length - 1) break;
  }
  return out;
}
const piecewise = (pcs) => (pcs.length === 1 ? pcs[0].latex : `\\left\\{${pcs.slice(0, -1).map((p) => `x<${sig(p.x1)}:${p.latex}`).join(",")},${pcs[pcs.length - 1].latex}\\right\\}`);

/**
 * A filled shape (subpaths in Desmos coordinates, even-odd) as regions between two functions: vertical scan lines
 * every `step` units give the shape's runs; runs that continue one another (overlapping, no split or merge) form a
 * piece with one bottom and one top edge; each edge is fitted with parabolas. Returns latex strings
 * "f(x) <= y <= g(x) {a <= x <= b}".
 */
export function functionRegions(polys, step, tol) {
  return regionPieces(polys, step, tol).map((p) => `${piecewise(p.lo)}\\le y\\le ${piecewise(p.hi)}\\left\\{${sig(p.a)}\\le x\\le ${sig(p.b)}\\right\\}`);
}

/** The scan-line decomposition behind functionRegions: [{ a, b, lo, hi }], lo/hi = fitChain pieces of the bottom and top edge. */
function regionPieces(polys, step, tol) {
  let x0 = Infinity, x1 = -Infinity;
  for (const q of polys) for (const [x] of q) { if (x < x0) x0 = x; if (x > x1) x1 = x; }
  const runsAt = (x) => {
    const ys = [];
    for (const q of polys) for (let i = 0; i < q.length; i++) {
      const [ax, ay] = q[i], [bx, by] = q[(i + 1) % q.length];
      if ((ax <= x) !== (bx <= x)) ys.push(ay + ((x - ax) / (bx - ax)) * (by - ay));
    }
    ys.sort((p, q) => p - q);
    const r = [];
    for (let k = 0; k + 1 < ys.length; k += 2) if (ys[k + 1] - ys[k] > 1e-9) r.push([ys[k], ys[k + 1]]);
    return r;
  };
  const done = [];
  let open = []; // pieces still growing: { xs, lo, hi, last: [lo, hi] }
  for (let x = x0 + step / 2; x < x1; x += step) {
    const runs = runsAt(x), next = [];
    const touches = (r, p) => r[0] <= p.last[1] && r[1] >= p.last[0];
    for (const r of runs) {
      const prev = open.filter((p) => touches(r, p));
      // continue a piece only when it is the one run on each side (no split, no merge)
      if (prev.length === 1 && runs.filter((q) => touches(q, prev[0])).length === 1 && !next.includes(prev[0])) {
        const p = prev[0];
        p.xs.push(x); p.lo.push(r[0]); p.hi.push(r[1]); p.last = r; next.push(p);
      } else next.push({ xs: [x], lo: [r[0]], hi: [r[1]], last: r });
    }
    for (const p of open) if (!next.includes(p)) done.push(p);
    open = next;
  }
  done.push(...open);
  const out = [];
  for (const p of done) {
    if (p.xs.length === 1) { p.xs = [p.xs[0] - step / 2, p.xs[0] + step / 2]; p.lo.push(p.lo[0]); p.hi.push(p.hi[0]); }
    const a = p.xs[0] - step / 2, b = p.xs[p.xs.length - 1] + step / 2;
    out.push({ a, b, lo: fitChain(p.xs, p.lo, tol), hi: fitChain(p.xs, p.hi, tol) });
  }
  return out;
}

/** A fitChain piece as the shared strip template A (x - H)^2 + M x + K: a line has A = 0 (H = 0), a parabola M = 0. */
const stripFn = (pc) => (pc.kind === "line" ? { A: 0, H: 0, M: pc.m, K: pc.q } : { A: pc.a, H: pc.h, M: 0, K: pc.k });

/**
 * The same regions as functionRegions, but as uniform strips: every region is cut at the union of the breakpoints of its
 * bottom and top piecewise functions, so each strip has ONE bottom and ONE top function over [L, R]:
 *   Ab (x - Hb)^2 + Mb x + Kb <= y <= At (x - Ht)^2 + Mt x + Kt   {L <= x <= R}
 * Returns one array of strips per region: [{ L, R, Ab, Hb, Mb, Kb, At, Ht, Mt, Kt }], numbers unrounded. A line is
 * Ab = 0 with its slope in Mb: a parabola with a = 0 alone could not carry a slope, hence the extra linear term.
 * Piece selection follows the piecewise latex ("x < x1: piece", the last piece otherwise).
 */
export function regionStrips(polys, step, tol) {
  return regionPieces(polys, step, tol).map(({ a, b, lo, hi }) => {
    const cuts = [a, b];
    for (const pcs of [lo, hi]) for (const p of pcs.slice(0, -1)) if (p.x1 > a && p.x1 < b) cuts.push(p.x1);
    cuts.sort((p, q) => p - q);
    const pick = (pcs, x) => { for (const p of pcs.slice(0, -1)) if (x < p.x1) return p; return pcs[pcs.length - 1]; };
    const strips = [];
    for (let i = 0; i + 1 < cuts.length; i++) {
      const L = cuts[i], R = cuts[i + 1];
      if (R - L < 1e-9) continue;
      const f = stripFn(pick(lo, (L + R) / 2)), g = stripFn(pick(hi, (L + R) / 2));
      strips.push({ L, R, Ab: f.A, Hb: f.H, Mb: f.M, Kb: f.K, At: g.A, Ht: g.H, Mt: g.M, Kt: g.K });
    }
    return strips;
  });
}

/** y-range of the strip's two edges over [L, R] (the extreme of a parabola may sit inside the range): [ymin, ymax]. */
export function stripExtent(s) {
  const at = (A, H, M, K, x) => A * (x - H) ** 2 + M * x + K;
  const xsOf = (A, H, M) => { const v = [s.L, s.R]; if (A) { const x = H - M / (2 * A); if (x > s.L && x < s.R) v.push(x); } return v; };
  const lo = Math.min(...xsOf(s.Ab, s.Hb, s.Mb).map((x) => at(s.Ab, s.Hb, s.Mb, s.Kb, x)));
  const hi = Math.max(...xsOf(s.At, s.Ht, s.Mt).map((x) => at(s.At, s.Ht, s.Mt, s.Kt, x)));
  return [lo, hi];
}

// ---------- merging pieces into list expressions ----------
// Desmos draws one curve per element when an expression uses lists ("y = A(x-H)^2+K {L<=x<=R}" with list A, H, ...).
// Measured in the page: 1000 pieces as one list expression draw in 0.7 s instead of 2.8 s. A list expression has one
// colour, so pieces are grouped by style. Desmos caps lists at 10,000 elements.
const LIST_MAX = 10000;
const listOf = (vs) => `\\left[${vs.map(sig).join(",")}\\right]`;
/** One list expression's latex for school pieces of one kind and axis (all from schoolPieces). */
export function mergedPiecesLatex(kind, ax, pcs) {
  const X = ax === 0 ? "x" : "y", Yv = ax === 0 ? "y" : "x";
  const dom = `\\left\\{${listOf(pcs.map((p) => p.lo))}\\le ${X}\\le ${listOf(pcs.map((p) => p.hi))}\\right\\}`;
  if (kind === "line") return `${Yv}=${listOf(pcs.map((p) => p.m))}${X}+${listOf(pcs.map((p) => p.q))}${dom}`;
  return `${Yv}=${listOf(pcs.map((p) => p.a))}\\left(${X}-${listOf(pcs.map((p) => p.h))}\\right)^{2}+${listOf(pcs.map((p) => p.k))}${dom}`;
}

/** One list expression's latex for fill strips (regionStrips) of one colour. Terms that are zero in every strip are left out. */
export function mergedStripsLatex(strips, ax = 0) {
  const col = (key) => listOf(strips.map((s) => s[key]));
  const side = (A, H, M, K) => {
    const useA = strips.some((s) => s[A]), useM = strips.some((s) => s[M]);
    return `${useA ? `${col(A)}\\left(x-${col(H)}\\right)^{2}+` : ""}${useM ? `${col(M)}x+` : ""}${col(K)}`;
  };
  const out = `${side("Ab", "Hb", "Mb", "Kb")}\\le y\\le ${side("At", "Ht", "Mt", "Kt")}\\left\\{${col("L")}\\le x\\le ${col("R")}\\right\\}`;
  // lying down (ax 1): the same with x and y changed over
  return ax ? out.replace(/x|y/g, (v) => (v === "x" ? "y" : "x")) : out;
}

// ---------- Desmos expressions ----------
const PRIMITIVES_MAX = 500; // each is an expression of its own: a picture of thousands of dots stays a few lists
/**
 * Build Desmos expression objects (for calculator.setExpressions) from an SVG element tree.
 * opts: { pxPerUnit (screen px per SVG unit, for stroke width; number or (view) => number), crop: [x,y,w,h] in SVG units,
 *         fills (default true), strokes (default true), text (default true), named,
 *         size (default 20): the drawing is centred on the origin and its longer side scaled to `size` Desmos units;
 *         size: null keeps raw SVG coordinates (only y flipped),
 *         dropBackground (default true): skip a near-white unstroked shape covering >= 90% of the view,
 *         primitives (default false; the page turns it on): fill <circle>, <ellipse>, <polygon> and square-cornered <rect> as
 *         that very shape (x^2 + y^2 <= r^2, polygon(...)), one expression each; past PRIMITIVES_MAX of them as any other fill,
 *         src: also give every expression dpSrc, the index of the source shape of it (or of each list element) }
 */
export function toDesmos(root, opts = {}) {
  const { items, viewBox, truncated, segments } = collect(root, opts);
  const view = opts.crop || viewBox || boundsOf(items) || [0, 0, 100, 100];
  // pxPerUnit may be a function of the view, so callers can size strokes for their screen in one pass
  const pxPerUnit = (typeof opts.pxPerUnit === "function" ? opts.pxPerUnit(view) : opts.pxPerUnit) ?? 600 / Math.max(view[2], view[3]);
  const tol = Math.max(view[2], view[3]) / 1500;
  // SVG user space -> Desmos: centre the view on the origin, scale the longer side to opts.size, flip y
  const size = opts.size === undefined ? 20 : opts.size;
  const k = size ? size / Math.max(view[2], view[3]) : 1;
  const cx = size ? view[0] + view[2] / 2 : 0, cy = size ? view[1] + view[3] / 2 : 0;
  const X = (x) => (x - cx) * k, Y = (y) => -(y - cy) * k;
  const exprs = [
    // every id starts with "dp" and the helper is B_{dp}, so drawing into an existing graph cannot clash with it
    { id: "dpbz", type: "folder", title: "Desmos Printer helpers", hidden: true, collapsed: true },
    { id: "dpB", folderId: "dpbz", latex: "B_{dp}(a,b,c,d,t)=(1-t)^{3}a+3(1-t)^{2}tb+3(1-t)t^{2}c+t^{3}d", hidden: true },
  ];
  // One Desmos folder per run of items from the same SVG group, in paint order (Desmos draws in list order, so
  // folders must not reorder shapes). Ungrouped runs go to "Drawing: other".
  let folder = null, lastGroup, groupCount = 0;
  const folderFor = (g) => {
    if (folder && g === lastGroup) return folder;
    lastGroup = g;
    folder = groupCount++ === 0 ? "dp" : `dpg${groupCount}`;
    exprs.push({ id: folder, type: "folder", title: `Drawing: ${groupTitle(g)}`, collapsed: true });
    return folder;
  };
  const stats = { shapes: 0, strokes: 0, fills: 0, lines: 0, curves: 0, texts: 0, segments, truncated };
  let n = 0;
  const id = (p) => `dp${p}${++n}`;
  const merge = opts.merge !== false;
  // Open buckets: one list expression per style (+ kind + axis for school pieces). A bucket owns a slot in `exprs` from the
  // moment it opens, so everything that joins it later is painted at that early position. That is only valid when the
  // newcomer overlaps nothing of a different bucket/expression that was added after the slot, so every open bucket
  // remembers the bounding boxes ([x0, y0, x1, y1]) of those later items (`later`).
  const open = new Map(); // key -> { kind, style, ax, folder, items, later }
  const LATER_MAX = 2000; // beyond this the boxes collapse into their union (still safe, only merges less)
  const hit = (p, q) => p[0] < q[2] - 1e-9 && q[0] < p[2] - 1e-9 && p[1] < q[3] - 1e-9 && q[1] < p[3] - 1e-9;
  // same (sameStyle, optional): buckets drawn in that very style are not barred: two pieces of one colour and opacity
  // look the same whichever is painted first, so they need not keep their order (a line-art drawing of one colour
  // then stays a few list expressions instead of one per place where its kinds of piece overlap)
  const barrier = (box, exceptKey, sameStyle = null) => {
    for (const [key, b] of open) {
      if (key === exceptKey || (sameStyle !== null && b.styleKey === sameStyle)) continue;
      b.later.push(box);
      if (b.later.length > LATER_MAX) {
        b.later = [b.later.reduce((u, q) => [Math.min(u[0], q[0]), Math.min(u[1], q[1]), Math.max(u[2], q[2]), Math.max(u[3], q[3])])];
      }
    }
  };
  // dpSrc (page-only, not part of Desmos): which source shape each expression, or each element of a list, came from,
  // so the graph screen can select a whole shape (all its strips and pieces). desmosState drops it.
  let cur = -1, mark = 0;
  const tag = () => { if (opts.src) for (let k = mark; k < exprs.length; k++) if (exprs[k].latex !== undefined && exprs[k].dpSrc === undefined && cur >= 0) exprs[k].dpSrc = cur; mark = exprs.length; };
  const place = (key, init, item, box, group) => {
    item.src = cur;
    let b = open.get(key);
    if (b && b.later.some((l) => hit(l, box))) { open.delete(key); b = null; } // would jump over an overlapping item: new bucket
    // flat colour (data-flat: blocks that lie side by side, none over another) needs no order among itself: one list per colour
    const styleKey = init.kind === "fill" ? (init.flat ? "flat" : null) : JSON.stringify([init.style?.color, init.style?.lineOpacity ?? 1]);
    if (!b) {
      b = { ...init, styleKey, folder: folderFor(group), items: [], later: [] };
      open.set(key, b);
      exprs.push({ bucket: b });
    }
    b.items.push(item);
    barrier(box, key, styleKey);
  };
  // a plain fill (polygon, simple shape, ...) is written at once; it closes the open line buckets (it may cover them)
  const closeLines = () => { for (const [key, b] of open) if (b.kind !== "fill") open.delete(key); };
  const boxOfSegs = (segs, pad) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const sg of segs) for (let i = 0; i < 8; i += 2) { const x = X(sg[i]), y = Y(sg[i + 1]); x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    return [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
  };
  const boxOfPts = (pts) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of pts) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    return [x0, y0, x1, y1];
  };
  const expand = (b) => {
    const out = [];
    for (let i = 0; i < b.items.length; i += LIST_MAX) {
      const part = b.items.slice(i, i + LIST_MAX);
      if (b.kind === "fill") out.push({ folderId: b.folder, id: id("r"), latex: mergedStripsLatex(part, b.ax), ...b.style, ...(opts.src ? { dpSrc: part.map((p) => p.src) } : {}) });
      else {
        // vw: pieces of lines with their own widths (data-widths): the merged list gets a list of line widths
        const lw = b.vw ? { lineWidth: part.length === 1 ? num(part[0].w) : list(part.map((p) => p.w)) } : {};
        out.push({ folderId: b.folder, id: id(b.kind === "line" ? "L" : "P"), latex: part.length === 1 ? part[0].latex : mergedPiecesLatex(b.kind, b.ax, part), ...b.style, ...lw, ...(opts.src ? { dpSrc: part.length === 1 ? part[0].src : part.map((p) => p.src) } : {}) });
      }
    }
    return out;
  };
  stats.background = 0;
  const primitives = opts.primitives && items.reduce((c, it) => c + (it.prim ? 1 : 0), 0) <= PRIMITIVES_MAX;
  mark = exprs.length;
  for (const it of items) {
    tag(); cur++;
    // A near-white, unstroked shape covering the whole view is a background: drawing it would hide the grid.
    if (opts.dropBackground !== false && isBackground(it, view)) { stats.background++; continue; }
    if (it.kind === "text") {
      if (opts.text === false) continue;
      stats.texts++;
      // Desmos cannot centre a label on its point: anchor start -> label RIGHT of the point,
      // end -> LEFT, middle -> RIGHT of a point moved left by about half the text width.
      const half = it.anchor === "middle" ? 0.28 * it.size * it.text.length : 0;
      exprs.push({
        folderId: folderFor(it.group), id: id("t"), latex: `\\left(${num(X(it.x - half))},${num(Y(it.y - 0.35 * it.size))}\\right)`, color: it.color.hex,
        // Desmos evaluates ${...} in labels: keep it literal
        label: it.text.replace(/\$\{/g, "$\u200b{"), showLabel: true,
        labelSize: num(Math.max(0.3, Math.min(6, (0.8 * it.size * pxPerUnit) / 16))), // Desmos label font runs ~1.25x wider
        labelOrientationKey: it.anchor === "end" ? "LEFT" : "RIGHT",
        // Desmos hides the label of a transparent point, so keep it opaque but 1 px
        pointOpacity: 1, pointSize: 1,
      });
      continue;
    }
    stats.shapes++;
    // data-ink: a solid black shape (black hair, a lash, a pupil): ink, not colouring; it stays when fills are off
    if (it.fill && (opts.fills !== false || it.ink)) {
      closeLines(); // a fill may cover earlier lines: they stay before it
      const own = primitives && it.prim ? primitiveShape(it.prim, (p) => [X(p[0]), Y(p[1])], (d) => [d[0] * k, -d[1] * k]) : null;
      if (own) {
        stats.fills++;
        stats[own.kind + "s"] = (stats[own.kind + "s"] || 0) + 1;
        exprs.push({ folderId: folderFor(it.group), id: id("s"), latex: own.latex, color: it.fill.hex, fillOpacity: num(Math.min(1, it.fill.alpha)), lineOpacity: 0, lineWidth: 0.1 });
        barrier(own.box, null);
      }
      const sampled = own ? [] : it.subpaths.map((sp) => samplePolygon(sp.segs, tol)).filter((q) => q.length >= 3);
      if (opts.regions && sampled.length) {
        // the whole block (holes included) as regions between two functions, unless one simple shape fits it
        const sh = opts.shapes && sampled.length === 1 ? simpleShape(sampled[0].map((p) => [X(p[0]), Y(p[1])]), opts.shapeIoU ?? 0.9) : null;
        const style = { color: it.fill.hex, fillOpacity: num(Math.min(1, it.fill.alpha)), lineOpacity: 0, lineWidth: 0.1 };
        if (sh) {
          stats.fills++;
          stats[sh.kind + "s"] = (stats[sh.kind + "s"] || 0) + 1;
          exprs.push({ folderId: folderFor(it.group), id: id("s"), latex: sh.latex, ...style });
          barrier(sh.box, null);
        } else {
          const polysD = sampled.map((q) => q.map((p) => [X(p[0]), Y(p[1])]));
          if (merge) {
            // (the group too: a brush line the colour of a colour block stays in its own folder, the line layer)
            const fillKey = JSON.stringify(["fill", style.color, style.fillOpacity, it.group || "", it.flat ? 1 : 0]);
            // a stroke of the brush is thin: cut finely, and lying down when that takes fewer pieces (a steep line)
            const cut = (p) => regionStrips(p, it.brush ? 0.45 * k : 1.2 * k, it.brush ? 0.6 * k : 0.9 * k), up = cut(polysD), down = it.brush ? cut(polysD.map((q) => q.map(([x, y]) => [y, x]))) : null, size = (r) => r.reduce((a, q) => a + q.length, 0), ax = down && size(down) < size(up) ? 1 : 0;
            for (const strips of ax ? down : up) {
              stats.fills++;
              stats.regions = (stats.regions || 0) + 1;
              for (const s of strips) {
                const [lo, hi] = stripExtent(s);
                stats.strips = (stats.strips || 0) + 1;
                place(ax ? fillKey + "x" : fillKey, { kind: "fill", style, flat: it.flat, ax }, s, ax ? [lo, s.L, hi, s.R] : [s.L, lo, s.R, hi], it.group);
              }
            }
          } else {
            for (const latex of functionRegions(polysD, 1.2 * k, 0.6 * k)) {
              stats.fills++;
              stats.regions = (stats.regions || 0) + 1;
              exprs.push({ folderId: folderFor(it.group), id: id("r"), latex, ...style });
            }
          }
        }
        if (!(it.stroke && opts.strokes !== false)) continue;
      }
      for (const pts of sampled.length > 1 ? mergeHoles(sampled) : sampled) {
        if (opts.shapes) {
          // a recognisable shape when one fits: circle, ellipse, triangle, quadrilateral (a filled inequality or a
          // short polygon), as someone drawing in Desmos would write it
          const sh = sampled.length === 1 ? simpleShape(pts.map((p) => [X(p[0]), Y(p[1])]), opts.shapeIoU ?? 0.9) : null;
          if (sh) {
            stats.fills++;
            stats[sh.kind + "s"] = (stats[sh.kind + "s"] || 0) + 1;
            exprs.push({ folderId: folderFor(it.group), id: id("s"), latex: sh.latex, color: it.fill.hex, fillOpacity: num(Math.min(1, it.fill.alpha)), lineOpacity: 0, lineWidth: 0.1 });
            barrier(sh.box, null);
            continue;
          }
        }
        stats.fills++;
        exprs.push({
          folderId: folderFor(it.group), id: id("f"),
          latex: `\\operatorname{polygon}\\left(${list(pts.map((p) => X(p[0])))},${list(pts.map((p) => Y(p[1])))}\\right)`,
          color: it.fill.hex, fillOpacity: num(Math.min(1, it.fill.alpha)), lineOpacity: 0, lineWidth: 0.1,
        });
        barrier(boxOfPts(pts.map((p) => [X(p[0]), Y(p[1])])), null);
      }
    }
    if (it.stroke && opts.strokes !== false) {
      const segs = it.subpaths.flatMap((sp) => sp.segs);
      if (it.widths && it.widths.length === segs.length && !opts.school) {
        // one width per segment: lists of up to 10000 segments, each with its own lineWidth (straight and curved apart)
        const px = (v) => Math.max(0.5, Math.min(30, v * pxPerUnit));
        const maxW = Math.max(...it.widths);
        const style0 = { color: it.stroke.hex, lineOpacity: num(Math.min(1, it.stroke.alpha)) };
        stats.strokes++;
        for (const straightPart of [true, false]) {
          const idx = segs.map((s, i) => i).filter((i) => isStraight(segs[i]) === straightPart);
          for (let a = 0; a < idx.length; a += 10000) {
            const part = idx.slice(a, a + 10000), ss = part.map((i) => segs[i]);
            const c = (i) => list(ss.map((sg) => (i % 2 ? Y(sg[i]) : X(sg[i]))));
            const lw = list(part.map((i) => px(it.widths[i])));
            const latex = straightPart
              ? `\\left(${c(0)}+\\left(${c(6)}-${c(0)}\\right)t,${c(1)}+\\left(${c(7)}-${c(1)}\\right)t\\right)`
              : `\\left(B_{dp}\\left(${c(0)},${c(2)},${c(4)},${c(6)},t\\right),B_{dp}\\left(${c(1)},${c(3)},${c(5)},${c(7)},t\\right)\\right)`;
            if (straightPart) stats.lines += ss.length; else stats.curves += ss.length;
            exprs.push({ folderId: folderFor(it.group), id: id(straightPart ? "l" : "c"), latex, parametricDomain: { min: "0", max: "1" }, ...style0, lineWidth: lw });
            barrier(boxOfSegs(ss, (maxW * k) / 2), null);
          }
        }
        continue;
      }
      const straight = segs.filter(isStraight), curved = segs.filter((s) => !isStraight(s));
      const width = num(Math.max(0.5, Math.min(30, it.strokeWidth * pxPerUnit)));
      const style = { color: it.stroke.hex, lineOpacity: num(Math.min(1, it.stroke.alpha)), lineWidth: width };
      const pad = (it.strokeWidth * k) / 2; // half the stroke, in Desmos units
      stats.strokes++;
      if (opts.school) {
        // every segment as a school function with its own domain; a curve no parabola chain fits stays parametric
        const keep = [];
        const tolD = 0.6 * tol * k * 4; // about 0.6 px of the drawing at the 1500-px sampling scale x4
        const vw = it.widths && it.widths.length === segs.length; // one width per segment
        const vstyle = { color: style.color, lineOpacity: style.lineOpacity };
        // an even line: the stroke as a whole (each run of segments that hang together)
        const runs = [];
        if (!vw && merge) {
          segs.forEach((sg) => { const r = runs[runs.length - 1], l = r?.[r.length - 1]; if (l && Math.abs(l[6] - sg[0]) + Math.abs(l[7] - sg[1]) < 1e-6) r.push(sg); else runs.push([sg]); });
          for (let r = 0; r < runs.length; r++) {
            const P = [[X(runs[r][0][0]), Y(runs[r][0][1])]];
            for (const sg of runs[r]) { const m = Math.max(6, Math.min(40, Math.ceil(Math.hypot(sg[6] - sg[0], sg[7] - sg[1]) * k / (4 * tolD)))); for (let t = 1; t <= m; t++) { const f = t / m, u = 1 - f; P.push([X(u * u * u * sg[0] + 3 * u * u * f * sg[2] + 3 * u * f * f * sg[4] + f * f * f * sg[6]), Y(u * u * u * sg[1] + 3 * u * u * f * sg[3] + 3 * u * f * f * sg[5] + f * f * f * sg[7])]); } }
            const pieces = strokePieces(P.filter((p, i) => !i || Math.hypot(p[0] - P[i - 1][0], p[1] - P[i - 1][1]) > 1e-9), tolD);
            if (!pieces) continue; // piece by piece below
            for (const pc of pieces) {
              if (pc.kind === "line") stats.lines++; else stats.parabolas = (stats.parabolas || 0) + 1;
              place(JSON.stringify([style, pc.kind, pc.ax, it.group || ""]), { style, kind: pc.kind, ax: pc.ax }, pc, boxOfSegs(runs[r], pad), it.group);
            }
            runs[r] = null;
          }
        }
        (runs.length ? runs.filter(Boolean).flat() : segs).forEach((sg, si) => {
          const d = [X(sg[0]), Y(sg[1]), X(sg[2]), Y(sg[3]), X(sg[4]), Y(sg[5]), X(sg[6]), Y(sg[7])];
          const pieces = schoolPieces(d, tolD);
          if (!pieces) { keep.push(sg); return; }
          const w = vw ? num(Math.max(0.5, Math.min(30, it.widths[si] * pxPerUnit))) : null;
          for (const pc of pieces) {
            if (pc.kind === "line") stats.lines++; else stats.parabolas = (stats.parabolas || 0) + 1;
            if (!merge) { exprs.push({ folderId: folderFor(it.group), id: id(pc.kind === "line" ? "l" : "p"), latex: pc.latex, ...style, ...(vw ? { lineWidth: w } : {}) }); continue; }
            if (vw) {
              const key = JSON.stringify([vstyle, "vw", pc.kind, pc.ax, it.group || ""]);
              place(key, { style: vstyle, vw: true, kind: pc.kind, ax: pc.ax }, { ...pc, w }, boxOfSegs([sg], (it.widths[si] * k) / 2), it.group);
            } else {
              const key = JSON.stringify([style, pc.kind, pc.ax, it.group || ""]);
              place(key, { style, kind: pc.kind, ax: pc.ax }, pc, boxOfSegs([sg], pad), it.group);
            }
          }
        });
        if (keep.length) {
          const c = (i) => list(keep.map((sg) => (i % 2 ? Y(sg[i]) : X(sg[i]))));
          stats.curves += keep.length;
          exprs.push({ folderId: folderFor(it.group), id: id("c"), latex: `\\left(B_{dp}\\left(${c(0)},${c(2)},${c(4)},${c(6)},t\\right),B_{dp}\\left(${c(1)},${c(3)},${c(5)},${c(7)},t\\right)\\right)`, parametricDomain: { min: "0", max: "1" }, ...style });
          barrier(boxOfSegs(keep, pad), null);
        }
        continue;
      }
      if (straight.length) {
        // straight segments: linear interpolation is cheaper to evaluate than the cubic
        const c = (i) => list(straight.map((s) => (i % 2 ? Y(s[i]) : X(s[i]))));
        stats.lines += straight.length;
        exprs.push({ folderId: folderFor(it.group), id: id("l"), latex: `\\left(${c(0)}+\\left(${c(6)}-${c(0)}\\right)t,${c(1)}+\\left(${c(7)}-${c(1)}\\right)t\\right)`, parametricDomain: { min: "0", max: "1" }, ...style });
        barrier(boxOfSegs(straight, pad), null);
      }
      if (curved.length) {
        const c = (i) => list(curved.map((s) => (i % 2 ? Y(s[i]) : X(s[i]))));
        stats.curves += curved.length;
        exprs.push({ folderId: folderFor(it.group), id: id("c"), latex: `\\left(B_{dp}\\left(${c(0)},${c(2)},${c(4)},${c(6)},t\\right),B_{dp}\\left(${c(1)},${c(3)},${c(5)},${c(7)},t\\right)\\right)`, parametricDomain: { min: "0", max: "1" }, ...style });
        barrier(boxOfSegs(curved, pad), null);
      }
    }
  }
  tag();
  const final = exprs.flatMap((e) => (e.bucket ? expand(e.bucket) : [e]));
  const pad = Math.max(view[2], view[3]) * 0.04;
  return {
    expressions: final,
    bounds: { left: X(view[0] - pad), right: X(view[0] + view[2] + pad), bottom: Y(view[1] + view[3] + pad), top: Y(view[1] - pad) },
    stats,
  };
}

function isBackground(it, view) {
  if (it.kind !== "shape" || !it.fill || it.stroke) return false;
  const h = it.fill.hex;
  if ([1, 3, 5].some((i) => parseInt(h.slice(i, i + 2), 16) < 245)) return false; // not near-white
  const b = boundsOf([it]);
  if (!b) return false;
  const ix = Math.max(0, Math.min(b[0] + b[2], view[0] + view[2]) - Math.max(b[0], view[0]));
  const iy = Math.max(0, Math.min(b[1] + b[3], view[1] + view[3]) - Math.max(b[1], view[1]));
  return ix * iy >= 0.9 * view[2] * view[3];
}

/** Folder title for an SVG group id: "diagonal-strike" -> "diagonal strike"; plain text, at most 40 characters. */
export function groupTitle(g) {
  if (!g) return "other";
  const t = String(g).replace(/[-_.]+/g, " ").replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim();
  return t ? t.slice(0, 40) : "other";
}

/** [x, y, w, h] of items in root user space (y down), or null. */
export function boundsOf(items) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const it of items) {
    const pts = it.kind === "text" ? [[it.x, it.y]] : it.subpaths.flatMap((sp) => sp.segs.flatMap((s) => [[s[0], s[1]], [s[6], s[7]]]));
    for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  }
  return Number.isFinite(x0) && x1 > x0 && y1 > y0 ? [x0, y0, x1 - x0, y1 - y0] : null;
}
