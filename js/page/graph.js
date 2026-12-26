// Our own graph screen: it draws the Desmos expressions we export, by evaluating them, so the screen shows what the
// real Desmos will show (and a conversion mistake shows here too). It understands the subset of Desmos LaTeX that
// svg2desmos writes:
//   y = f(x) {a <= x <= b}, x = g(y) {...}              curves (lines, parabolas; lists draw several curves)
//   f(x) <= y <= g(x) {a <= x <= b}                       filled strips (piecewise {x < c: ..., ...} allowed)
//   conic inequalities (circles, ellipses turned with cos(30°), sin(30°))   filled shapes
//   polygon((x, y), ...), polygon([xs], [ys])             filled polygons
//   (X(t), Y(t)) with a parametric domain                 curves (B_{dp}(a,b,c,d,t): a function defined in the list)
//   (x, y) with a label                                   text
// Lists broadcast element by element, as in Desmos. Anything else is skipped and counted (unsupported).
// Line widths are screen pixels, as in Desmos; pan by dragging, zoom with the wheel or the + / - / home buttons.

// ---------- LaTeX subset: tokens ----------
const TOKENS = [
  [/^\\left\(/, "("], [/^\\right\)/, ")"], [/^\\left\[/, "["], [/^\\right\]/, "]"],
  [/^\\left\\\{/, "{{"], [/^\\right\\\}/, "}}"], [/^\\left\|/, "|"], [/^\\right\|/, "|"],
  [/^\\le(?![a-z])/, "<="], [/^\\ge(?![a-z])/, ">="], [/^\\lt(?![a-z])/, "<"], [/^\\gt(?![a-z])/, ">"],
  [/^\\cdot(?![a-z])/, "*"], [/^\\frac(?![a-z])/, "frac"], [/^\\operatorname\{([a-z]+)\}/, "id"],
  [/^\\(cos|sin|degree)(?![a-z])/, "id"],
  [/^([A-Za-z])_\{([A-Za-z0-9]+)\}/, "id"], [/^([A-Za-z])/, "id"],
  [/^(\d+\.?\d*|\.\d+)/, "num"], [/^<=/, "<="], [/^>=/, ">="],
  [/^[()[\]{}^,:=<>+\-*/]/, "op"],
];

export function tokenize(src) {
  const out = [];
  let s = String(src);
  while (s.length) {
    const ws = s.match(/^(\s+|\\ |\\,|\\!)/);
    if (ws) { s = s.slice(ws[0].length); continue; }
    let hit = null;
    for (const [re, kind] of TOKENS) {
      const m = s.match(re);
      if (!m) continue;
      if (kind === "id") hit = { t: "id", v: m[2] !== undefined ? `${m[1]}_${m[2]}` : m[1], len: m[0].length };
      else if (kind === "num") hit = { t: "num", v: Number(m[1]), len: m[0].length };
      else if (kind === "op") hit = { t: m[0] === "{" ? "{" : m[0] === "}" ? "}" : m[0], len: 1 };
      else hit = { t: kind, len: m[0].length };
      break;
    }
    if (!hit) throw new Error(`cannot read "${s.slice(0, 12)}"`);
    out.push(hit);
    s = s.slice(hit.len);
  }
  return out;
}

// ---------- LaTeX subset: parser (recursive descent into a small AST) ----------
const FUNCTIONS = new Set(["polygon", "cos", "sin"]);
const REL = new Set(["=", "<=", "<", ">=", ">"]);

export function parse(src, userFns = new Set()) {
  const tk = tokenize(src);
  let i = 0;
  const peek = () => tk[i]?.t, next = () => tk[i++];
  const expect = (t) => { if (peek() !== t) throw new Error(`expected ${t}, got ${peek() ?? "end"}`); return next(); };
  const startsFactor = () => ["num", "id", "(", "[", "{{", "frac", "{"].includes(peek());

  const relation = () => {
    const parts = [sum()], ops = [];
    while (REL.has(peek())) { ops.push(next().t); parts.push(sum()); }
    return ops.length ? { k: "rel", parts, ops } : parts[0];
  };
  const sum = () => {
    let a = term();
    while (peek() === "+" || peek() === "-") { const op = next().t; a = { k: op === "+" ? "add" : "sub", a, b: term() }; }
    return a;
  };
  const term = () => {
    let a = unary();
    for (;;) {
      if (peek() === "*") { next(); a = { k: "mul", a, b: unary() }; continue; }
      if (peek() === "/") { next(); a = { k: "div", a, b: unary() }; continue; }
      if (startsFactor()) { a = { k: "mul", a, b: power() }; continue; }
      return a;
    }
  };
  const unary = () => (peek() === "-" ? (next(), { k: "neg", a: unary() }) : peek() === "+" ? (next(), unary()) : power());
  const group = () => { expect("{"); const e = relation(); expect("}"); return e; };
  const power = () => {
    const a = primary();
    return peek() === "^" ? (next(), { k: "pow", a, b: peek() === "{" ? group() : primary() }) : a;
  };
  const items = (close) => {
    const out = [];
    if (peek() === close) return out;
    out.push(relation());
    while (peek() === ",") { next(); out.push(relation()); }
    return out;
  };
  const primary = () => {
    const t = next();
    if (!t) throw new Error("unexpected end");
    if (t.t === "num") return { k: "num", v: t.v };
    if (t.t === "id") {
      if ((FUNCTIONS.has(t.v) || userFns.has(t.v) || /_/.test(t.v)) && peek() === "(") {
        next(); const args = items(")"); expect(")");
        return { k: "call", name: t.v, args };
      }
      if (t.v === "degree") return { k: "num", v: Math.PI / 180 }; // 30° is 30 times this
      return { k: "var", name: t.v };
    }
    if (t.t === "(") { const xs = items(")"); expect(")"); return xs.length === 1 ? xs[0] : { k: "tuple", items: xs }; }
    if (t.t === "[") { const xs = items("]"); expect("]"); return { k: "list", items: xs }; }
    if (t.t === "{") { const e = relation(); expect("}"); return e; }
    if (t.t === "frac") { const a = group(), b = group(); return { k: "div", a, b }; }
    if (t.t === "{{") {
      const cases = [];
      for (;;) {
        const cond = relation();
        if (peek() === ":") { next(); cases.push({ cond, val: relation() }); }
        else cases.push(cond.k === "rel" ? { cond, val: null } : { cond: null, val: cond }); // a condition alone, or the default
        if (peek() === ",") { next(); continue; }
        break;
      }
      expect("}}");
      return { k: "brace", cases };
    }
    throw new Error(`unexpected ${t.t}`);
  };
  const e = relation();
  if (i < tk.length) throw new Error(`unexpected ${peek()}`);
  return e;
}

// ---------- evaluation (numbers and lists, broadcast element by element) ----------
const isList = (v) => Array.isArray(v);
const lenOf = (vs) => { let n = Infinity, any = false; for (const v of vs) if (isList(v)) { any = true; n = Math.min(n, v.length); } return any ? n : -1; };
const at = (v, i) => (isList(v) ? v[i] : v);
function map2(a, b, f) {
  const n = lenOf([a, b]);
  if (n < 0) return f(a, b);
  const out = new Array(n);
  for (let i = 0; i < n; i++) out[i] = f(at(a, i), at(b, i));
  return out;
}
const map1 = (a, f) => (isList(a) ? a.map(f) : f(a));
const CMP = { "<=": (a, b) => a <= b + 1e-9, "<": (a, b) => a < b, ">=": (a, b) => a >= b - 1e-9, ">": (a, b) => a > b, "=": (a, b) => Math.abs(a - b) < 1e-9 };

export function evaluate(node, env, fns = {}) {
  const ev = (n) => evaluate(n, env, fns);
  switch (node.k) {
    case "num": return node.v;
    case "var": {
      if (!(node.name in env)) throw new Error(`unknown variable ${node.name}`);
      return env[node.name];
    }
    case "list": {
      const vs = node.items.map(ev);
      return vs.some(isList) ? vs.flat() : vs;
    }
    case "add": return map2(ev(node.a), ev(node.b), (a, b) => a + b);
    case "sub": return map2(ev(node.a), ev(node.b), (a, b) => a - b);
    case "mul": return map2(ev(node.a), ev(node.b), (a, b) => a * b);
    case "div": return map2(ev(node.a), ev(node.b), (a, b) => a / b);
    case "neg": return map1(ev(node.a), (a) => -a);
    case "pow": return map2(ev(node.a), ev(node.b), (a, b) => (Number.isInteger(b) && b > 0 && b <= 4 ? a ** b : Math.pow(a, b)));
    case "rel": {
      // a chain a <= b <= c as a condition: 1 where every link holds, else NaN
      const vs = node.parts.map(ev), n = lenOf(vs);
      const one = (i) => { for (let k = 0; k < node.ops.length; k++) if (!CMP[node.ops[k]](at(vs[k], i), at(vs[k + 1], i))) return NaN; return 1; };
      if (n < 0) return one(0);
      return Array.from({ length: n }, (_, i) => one(i));
    }
    case "brace": {
      // Desmos piecewise: the first case whose condition holds; {condition} alone is 1 there, undefined elsewhere
      const cs = node.cases.map((c) => ({ cond: c.cond ? ev(c.cond) : 1, val: c.val ? ev(c.val) : 1 }));
      const n = lenOf(cs.flatMap((c) => [c.cond, c.val]));
      const one = (i) => { for (const c of cs) { const k = at(c.cond, i); if (k === k && k !== 0) return at(c.val, i); } return NaN; };
      if (n < 0) return one(0);
      return Array.from({ length: n }, (_, i) => one(i));
    }
    case "call": {
      if (node.name === "cos" || node.name === "sin") return map1(ev(node.args[0]), Math[node.name]); // radians, as in a new Desmos graph
      const f = fns[node.name];
      if (!f) throw new Error(`unknown function ${node.name}`);
      const args = node.args.map(ev), local = { ...env };
      f.params.forEach((p, k) => { local[p] = args[k]; });
      return evaluate(f.body, local, fns);
    }
    case "tuple": throw new Error("a point is not a number");
    default: throw new Error(`cannot evaluate ${node.k}`);
  }
}

/** Does the expression use variable name (outside function bodies)? */
function uses(node, name) {
  if (!node || typeof node !== "object") return false;
  if (node.k === "var") return node.name === name;
  return Object.values(node).some((v) => (Array.isArray(v) ? v.some((x) => uses(x, name)) : typeof v === "object" && uses(v, name)));
}

/** The {a <= v <= b} restriction multiplied onto an expression (its last factor), as [loNode, hiNode], or null. */
function restriction(node, v) {
  let n = node;
  while (n && (n.k === "mul" || n.k === "add" || n.k === "sub")) {
    if (n.k === "mul" && n.b.k === "brace") return fromBrace(n.b, v);
    n = n.b;
  }
  return n && n.k === "brace" ? fromBrace(n, v) : null;
}
function fromBrace(b, v) {
  const c = b.cases.length === 1 && b.cases[0].val === null ? b.cases[0].cond : null;
  if (!c || c.k !== "rel" || c.parts.length !== 3 || c.parts[1].k !== "var" || c.parts[1].name !== v) return null;
  if (!c.ops.every((o) => o === "<=" || o === "<")) return null;
  return [c.parts[0], c.parts[2]];
}

// ---------- expressions -> geometry in math coordinates ----------
const CURVE_N = 24, STRIP_N = 24, PARAM_N = 32, CONIC_N = 72;
const range = (lo, hi, k, N) => map2(lo, hi, (a, b) => a + ((b - a) * k) / (N - 1));
const num = (v, d) => { const x = typeof v === "number" ? v : parseFloat(v); return Number.isFinite(x) ? x : d; };

/** Fit G(x, y) = ax^2 + bxy + cy^2 + dx + ey + f exactly (G is a quadratic) and return the ellipse G <= 0 as points. */
function conicPolygon(G) {
  const P = [[0, 0], [1, 0], [0, 1], [1, 1], [2, 0], [0, 2], [-1, 1], [1, -1], [2, 2]];
  const rows = P.map(([x, y]) => [x * x, x * y, y * y, x, y, 1]), rhs = P.map(([x, y]) => G(x, y));
  // least squares via normal equations (9 points, 6 unknowns; exact for a true quadratic)
  const A = Array.from({ length: 6 }, (_, r) => Array.from({ length: 6 }, (_, c) => rows.reduce((s, row) => s + row[r] * row[c], 0)));
  const B = Array.from({ length: 6 }, (_, r) => rows.reduce((s, row, k) => s + row[r] * rhs[k], 0));
  for (let c = 0; c < 6; c++) {
    let p = c; for (let r = c + 1; r < 6; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]]; [B[c], B[p]] = [B[p], B[c]];
    if (Math.abs(A[c][c]) < 1e-12) return null;
    for (let r = 0; r < 6; r++) if (r !== c) { const f = A[r][c] / A[c][c]; for (let k = c; k < 6; k++) A[r][k] -= f * A[c][k]; B[r] -= f * B[c]; }
  }
  const [a, b, c, d, e, f] = B.map((v, k) => v / A[k][k]);
  if (P.some(([x, y], k) => Math.abs(a * x * x + b * x * y + c * y * y + d * x + e * y + f - rhs[k]) > 1e-6 * (1 + Math.abs(rhs[k])))) return null;
  // centre where the gradient is 0; then the quadratic form's axes
  const det = 4 * a * c - b * b;
  if (det <= 0) return null; // not an ellipse
  const cx = (b * e - 2 * c * d) / det, cy = (b * d - 2 * a * e) / det;
  const g0 = a * cx * cx + b * cx * cy + c * cy * cy + d * cx + e * cy + f;
  if (!(g0 < 0)) return null; // empty
  const th = 0.5 * Math.atan2(b, a - c), cs = Math.cos(th), sn = Math.sin(th);
  const l1 = a * cs * cs + b * cs * sn + c * sn * sn, l2 = a * sn * sn - b * cs * sn + c * cs * cs;
  const r1 = Math.sqrt(-g0 / l1), r2 = Math.sqrt(-g0 / l2);
  const pts = [];
  for (let k = 0; k < CONIC_N; k++) {
    const u = (2 * Math.PI * k) / CONIC_N, px = r1 * Math.cos(u), py = r2 * Math.sin(u);
    pts.push([cx + px * cs - py * sn, cy + px * sn + py * cs]);
  }
  return pts;
}

/** Turn the variable `v` samples of `node` into curves: [[x, y], ...] per list element. */
function sampleCurves(node, lo, hi, N, toPoint, env, fns) {
  const curves = [];
  for (let k = 0; k < N; k++) {
    const vs = range(lo, hi, k, N), out = evaluate(node, { ...env, x: vs, y: vs }, fns);
    const n = lenOf([vs, out]);
    for (let i = 0; i < Math.max(1, n); i++) {
      const p = toPoint(n < 0 ? vs : at(vs, i), n < 0 ? out : at(out, i));
      (curves[i] ||= []).push(p);
    }
  }
  return curves;
}

/** Split a polyline where it is undefined (NaN), dropping pieces of one point. */
function splitDefined(pts) {
  const out = []; let cur = [];
  for (const p of pts) { if (Number.isFinite(p[0]) && Number.isFinite(p[1])) cur.push(p); else { if (cur.length > 1) out.push(cur); cur = []; } }
  if (cur.length > 1) out.push(cur);
  return out;
}

/**
 * Compile Desmos expressions into drawable items: { kind: "stroke" | "fill" | "text", ... } in math coordinates.
 * world: { left, right, bottom, top } used when a curve has no restriction. Returns { items, unsupported }.
 */
export function compile(expressions, world = { left: -20, right: 20, bottom: -20, top: 20 }) {
  const fns = {}, userFns = new Set(), items = [], unsupported = [];
  // the line layer: expressions in a folder named for lines (svg2desmos: "Drawing: lines"), brush strokes included
  const lineFolders = new Set(expressions.filter((e) => e.type === "folder" && /\blines\b/i.test(e.title || "")).map((e) => e.id));
  const lidFolders = new Set(expressions.filter((e) => e.type === "folder" && /\blids\b/i.test(e.title || "")).map((e) => e.id));
  // function definitions first (Desmos allows any order)
  for (const e of expressions) {
    const m = typeof e.latex === "string" && e.latex.match(/^([A-Za-z]_\{[A-Za-z0-9]+\}|[A-Za-z])\(([a-z,\s]+)\)=/);
    if (!m) continue;
    try {
      const name = m[1].replace(/_\{(.+)\}/, "_$1");
      const body = parse(e.latex.slice(m[0].length));
      fns[name] = { params: m[2].split(",").map((s) => s.trim()), body };
      userFns.add(name);
    } catch (err) { unsupported.push({ id: e.id, why: err.message }); }
  }
  for (const e of expressions) {
    if (e.type === "folder" || !e.latex || e.hidden) continue;
    if (/^([A-Za-z]_\{[A-Za-z0-9]+\}|[A-Za-z])\([a-z,\s]+\)=/.test(e.latex)) continue;
    try {
      const style = {
        color: e.color || "#2d70b3",
        fillOpacity: num(e.fillOpacity, 0.4), lineOpacity: num(e.lineOpacity, 0.9),
        lineWidth: typeof e.lineWidth === "string" && e.lineWidth.includes("[") ? evaluate(parse(e.lineWidth), {}, fns) : num(e.lineWidth, 2.5),
      };
      const widthOf = (i) => (isList(style.lineWidth) ? num(style.lineWidth[i], 2.5) : style.lineWidth);
      const node = parse(e.latex, userFns);
      const env = {};
      // every drawn piece knows its object: expression id, element i of its lists, n elements (1: a plain expression)
      // src: the source shape (svg2desmos' dpSrc), so a click selects the whole shape
      const srcOf = (i) => (Array.isArray(e.dpSrc) ? e.dpSrc[i] : e.dpSrc);
      const line = lineFolders.has(e.folderId), lid = lidFolders.has(e.folderId);
      const add = (kind, polys, i = 0, n = 1) => { for (const pts of polys) items.push({ kind, pts, ...style, lineWidth: widthOf(i), id: e.id, elem: i, n, src: srcOf(i), line, ...(lid ? { lid } : {}) }); };
      if (node.k === "rel" && node.ops.length === 1 && node.ops[0] === "=" && node.parts[0].k === "var" && ["x", "y"].includes(node.parts[0].name)) {
        // y = f(x) or x = g(y)
        const dep = node.parts[0].name, ind = dep === "y" ? "x" : "y", rhs = node.parts[1];
        if (uses(rhs, dep)) throw new Error("implicit equation");
        const r = restriction(rhs, ind);
        const lo = r ? evaluate(r[0], {}, fns) : dep === "y" ? world.left : world.bottom;
        const hi = r ? evaluate(r[1], {}, fns) : dep === "y" ? world.right : world.top;
        const curves = sampleCurves(rhs, lo, hi, CURVE_N, (u, w) => (dep === "y" ? [u, w] : [w, u]), env, fns);
        curves.forEach((c, i) => add("stroke", splitDefined(c), i, curves.length));
      } else if (node.k === "rel" && node.ops.length === 2 && node.ops.every((o) => o === "<=" || o === "<") && node.parts[1].k === "var" && ["x", "y"].includes(node.parts[1].name)) {
        // f(x) <= y <= g(x) {a <= x <= b}: filled strips; or lying down, f(y) <= x <= g(y) {a <= y <= b}
        const up = node.parts[1].name === "y", v = up ? "x" : "y", [lo, , hi] = node.parts, r = restriction(hi, v) || restriction(lo, v), turn = up ? (u, w) => [u, w] : (u, w) => [w, u];
        const a = r ? evaluate(r[0], {}, fns) : up ? world.left : world.bottom, b = r ? evaluate(r[1], {}, fns) : up ? world.right : world.top;
        const bottom = sampleCurves(lo, a, b, STRIP_N, turn, env, fns), top = sampleCurves(hi, a, b, STRIP_N, turn, env, fns);
        const n = Math.max(bottom.length, top.length);
        for (let i = 0; i < n; i++) {
          const B = bottom[Math.min(i, bottom.length - 1)], T = top[Math.min(i, top.length - 1)];
          const poly = [];
          for (let k = 0; k < STRIP_N; k++) if (Number.isFinite(B[k][0] + B[k][1]) && Number.isFinite(T[k][0] + T[k][1])) poly.push(B[k]);
          for (let k = STRIP_N - 1; k >= 0; k--) if (Number.isFinite(B[k][0] + B[k][1]) && Number.isFinite(T[k][0] + T[k][1])) poly.push(T[k]);
          if (poly.length > 2) add("fill", [poly], i, n);
        }
      } else if (node.k === "rel" && node.ops.length === 1 && ["<=", "<"].includes(node.ops[0])) {
        // a conic inequality in x and y (circle, ellipse)
        const [L, R] = node.parts;
        const pts = conicPolygon((x, y) => evaluate(L, { x, y }, fns) - evaluate(R, { x, y }, fns));
        if (!pts) throw new Error("not an ellipse");
        add("fill", [pts]);
      } else if (node.k === "call" && node.name === "polygon") {
        const args = node.args;
        if (args.length === 2 && args.every((a) => a.k !== "tuple")) {
          const xs = evaluate(args[0], {}, fns), ys = evaluate(args[1], {}, fns);
          add("fill", [xs.map((x, k) => [x, ys[k]])]);
        } else {
          add("fill", [args.map((p) => { if (p.k !== "tuple") throw new Error("polygon point"); return [evaluate(p.items[0], {}, fns), evaluate(p.items[1], {}, fns)]; })]);
        }
      } else if (node.k === "tuple" && node.items.length === 2) {
        if (uses(node, "t")) {
          const d = e.parametricDomain || { min: "0", max: "1" }, t0 = num(d.min, 0), t1 = num(d.max, 1);
          const curves = [];
          for (let k = 0; k < PARAM_N; k++) {
            const t = t0 + ((t1 - t0) * k) / (PARAM_N - 1);
            const X = evaluate(node.items[0], { t }, fns), Y = evaluate(node.items[1], { t }, fns), n = lenOf([X, Y]);
            for (let i = 0; i < Math.max(1, n); i++) (curves[i] ||= []).push([n < 0 ? X : at(X, i), n < 0 ? Y : at(Y, i)]);
          }
          curves.forEach((c, i) => add("stroke", splitDefined(c), i, curves.length));
        } else if (e.label && e.showLabel) {
          const x = evaluate(node.items[0], {}, fns), y = evaluate(node.items[1], {}, fns);
          items.push({ kind: "text", id: e.id, elem: 0, n: 1, src: Array.isArray(e.dpSrc) ? e.dpSrc[0] : e.dpSrc, x, y, text: String(e.label).replace(/\u200b/g, ""), color: style.color, size: num(e.labelSize, 1), side: /LEFT/i.test(e.labelOrientationKey || e.labelOrientation || "") ? "left" : "right" });
        } else throw new Error("a point");
      } else throw new Error(`form not supported (${node.k}${node.ops ? " " + node.ops.join(" ") : ""})`);
    } catch (err) {
      unsupported.push({ id: e.id, why: err.message });
    }
  }
  return { items, unsupported };
}

// ---------- graph paper ----------
/** A nice grid step (1, 2 or 5 times a power of ten) of at least `raw`, and its minor step, as Desmos picks them. */
export function gridSteps(raw) {
  const p = 10 ** Math.floor(Math.log10(raw));
  const m = [1, 2, 5, 10].find((n) => n * p >= raw * 0.999) ?? 10;
  const major = m * p;
  return { major, minor: major / (m === 2 ? 4 : 5) };
}

/** Desmos-style axis number: integers plainly, decimals trimmed, a real minus sign. */
function axisLabel(v) {
  const t = Math.abs(v) < 1e-9 ? "0" : String(Number(v.toPrecision(10)));
  return t.replace("-", "−");
}

/**
 * Paint Desmos graph paper on ctx (W x H px): origin at (ox, oy) px, P px per unit, s = px per CSS px.
 * Faint minor lines, darker major lines, near-black axes, numbers with a white halo; grid: false = plain white.
 */
export function paintGraphPaper(ctx, W, H, ox, oy, P, s, grid = true) {
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, W, H);
  if (!grid) return;
  const { major, minor } = gridSteps((110 * s) / P); // major lines about 110 CSS px apart, as on the calculator
  const lines = (step, style, width) => {
    ctx.beginPath();
    for (let i = Math.ceil(-ox / P / step); i * step * P + ox <= W; i++) { const x = Math.round(ox + i * step * P) + 0.5; ctx.moveTo(x, 0); ctx.lineTo(x, H); }
    for (let i = Math.ceil((oy - H) / P / step); oy - i * step * P >= 0; i++) { const y = Math.round(oy - i * step * P) + 0.5; ctx.moveTo(0, y); ctx.lineTo(W, y); }
    ctx.strokeStyle = style; ctx.lineWidth = width; ctx.stroke();
  };
  lines(minor, "rgb(0 0 0 / .07)", Math.max(1, s));
  lines(major, "rgb(0 0 0 / .2)", Math.max(1, s));
  ctx.beginPath();
  ctx.moveTo(0, Math.round(oy) + 0.5); ctx.lineTo(W, Math.round(oy) + 0.5);
  ctx.moveTo(Math.round(ox) + 0.5, 0); ctx.lineTo(Math.round(ox) + 0.5, H);
  ctx.strokeStyle = "rgb(0 0 0 / .85)"; ctx.lineWidth = Math.max(1, 1.5 * s); ctx.stroke();
  // numbers on the axes, kept inside the frame when an axis is off screen
  ctx.font = `${Math.round(13 * s)}px Arial, Helvetica, sans-serif`;
  ctx.lineJoin = "round"; ctx.lineWidth = 3 * s; ctx.strokeStyle = "#fff"; ctx.fillStyle = "#222";
  const label = (text, x, y, align, base) => { ctx.textAlign = align; ctx.textBaseline = base; ctx.strokeText(text, x, y); ctx.fillText(text, x, y); };
  const pad = 4 * s;
  const ly = Math.min(H - 18 * s, Math.max(0, oy + pad));
  for (let i = Math.ceil(-ox / P / major); i * major * P + ox <= W; i++) {
    if (i === 0) continue;
    const x = ox + i * major * P;
    if (x < 10 * s || x > W - 10 * s) continue;
    label(axisLabel(i * major), x, ly, "center", "top");
  }
  const lx = Math.max(30 * s, Math.min(W, ox - pad));
  for (let i = Math.ceil((oy - H) / P / major); oy - i * major * P >= 0; i++) {
    if (i === 0) continue;
    const y = oy - i * major * P;
    if (y < 10 * s || y > H - 10 * s) continue;
    label(axisLabel(i * major), lx, y, "right", "middle");
  }
  if (ox > 0 && ox < W && oy > 0 && oy < H) label("0", ox - pad, oy + pad, "right", "top");
}

// ---------- the screen ----------
export class GraphView {
  constructor(el) {
    this.el = el;
    this.canvas = document.createElement("canvas");
    this.canvas.className = "graph-canvas";
    this.canvas.setAttribute("role", "img");
    this.canvas.setAttribute("aria-label", "Graph: click an object to select it, Shift+drag to select every object inside a box, Shift+click to add or remove one");
    this.canvas.tabIndex = 0;
    this.sel = []; // the selected objects: { src } (a source shape) or { id, elem } (one piece)
    this.onSelect = null; // (objects: [{ sel, item }]) => {}
    this.box = null; // the selection box being dragged (Shift+drag), CSS px
    this.onDeleteKey = null; // () => {}
    const bar = document.createElement("div");
    bar.className = "graph-zoom";
    for (const [label, title, fn] of [["+", "Zoom in", () => this.zoom(1 / 1.5)], ["−", "Zoom out", () => this.zoom(1.5)], ["⌂", "Fit the drawing", () => this.fit()]]) {
      const b = document.createElement("button");
      b.type = "button"; b.textContent = label; b.title = title; b.setAttribute("aria-label", title); b.onclick = fn;
      bar.append(b);
    }
    el.replaceChildren(this.canvas, bar);
    this.items = []; this.grid = true; this.home = { left: -10, right: 10, bottom: -10, top: 10 };
    this.view = { cx: 0, cy: 0, unit: 30 }; // centre in math units, CSS px per unit
    this.fit();
    new ResizeObserver(() => this.redraw()).observe(el);
    this.bindPointer();
  }

  /** Draw these expressions (Desmos expression objects). Returns the expressions that could not be drawn. */
  setExpressions(exprs) {
    const { items, unsupported } = compile(exprs, this.home);
    this.items = items;
    this.redraw();
    return unsupported;
  }
  clear() { this.items = []; this.redraw(); }
  /** Show `image` over the maths rectangle `rect` {left, right, bottom, top} instead of the pieces (lines: but under the drawn lines); null ends it. */
  setPreview(image, rect, { lines = false } = {}) { this.preview = image ? { image, rect, lines } : null; this.redraw(); }
  setGrid(on) { this.grid = !!on; this.redraw(); }

  /** Fit math bounds { left, right, bottom, top } into the screen, keeping x and y units equal. */
  setBounds(b) {
    this.home = { ...b };
    this.fit();
  }
  fit() {
    const b = this.home, w = this.el.clientWidth || 600, h = this.el.clientHeight || 400;
    this.view = { cx: (b.left + b.right) / 2, cy: (b.bottom + b.top) / 2, unit: Math.min(w / (b.right - b.left), h / (b.top - b.bottom)) };
    this.redraw();
  }
  zoom(f, px = null, py = null) {
    const w = this.el.clientWidth, h = this.el.clientHeight, v = this.view;
    const mx = px === null ? v.cx : v.cx + (px - w / 2) / v.unit, my = py === null ? v.cy : v.cy - (py - h / 2) / v.unit;
    const unit = Math.min(1e6, Math.max(1e-3, v.unit / f));
    this.view = { unit, cx: mx - (mx - v.cx) * (v.unit / unit), cy: my - (my - v.cy) * (v.unit / unit) };
    this.redraw(true);
  }
  /** Select objects (a list of { src } or { id, elem }; null or [] for none); they are outlined. */
  select(sels) { this.sel = Array.isArray(sels) ? sels : sels ? [sels] : []; this.redraw(); }
  /** The drawn pieces of the selected objects. */
  selectedItems() {
    if (!this.sel.length) return [];
    const keys = new Set(this.sel.map(selKey));
    return this.items.filter((it) => keys.has(selKey(selOf(it))));
  }
  /** The objects completely inside the screen rectangle (CSS px), one { sel, item } each. */
  objectsIn(x0, y0, x1, y1) {
    const v = this.view, w = this.el.clientWidth, h = this.el.clientHeight;
    const mx = (px) => v.cx + (px - w / 2) / v.unit, my = (py) => v.cy - (py - h / 2) / v.unit;
    const L = mx(Math.min(x0, x1)), R = mx(Math.max(x0, x1)), T = my(Math.min(y0, y1)), B = my(Math.max(y0, y1));
    const objs = new Map(), outside = new Set();
    for (const it of this.items) {
      const k = selKey(selOf(it));
      if (outside.has(k)) continue;
      const bb = boxOf(it);
      if (bb[0] < L || bb[2] > R || bb[1] < B || bb[3] > T) { outside.add(k); objs.delete(k); continue; }
      if (!objs.has(k)) objs.set(k, { sel: selOf(it), item: it });
    }
    return [...objs.values()];
  }
  /** Tell the page what is selected now. */
  emitSelection() {
    const items = new Map();
    for (const it of this.selectedItems()) { const k = selKey(selOf(it)); if (!items.has(k)) items.set(k, it); }
    this.onSelect?.(this.sel.map((s) => ({ sel: s, item: items.get(selKey(s)) })).filter((o) => o.item));
  }

  /** The topmost object under screen point (px, py) in CSS px, or null. Strokes get a few px of slack. */
  pick(px, py) {
    const v = this.view, w = this.el.clientWidth, h = this.el.clientHeight;
    const mx = v.cx + (px - w / 2) / v.unit, my = v.cy - (py - h / 2) / v.unit;
    const ctx = (this.hit ||= new OffscreenCanvas(1, 1).getContext("2d"));
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    for (let k = this.items.length - 1; k >= 0; k--) {
      const it = this.items[k];
      if (it.kind === "text") {
        const tw = (0.55 * 16 * it.size * it.text.length) / v.unit, th = (16 * it.size) / v.unit, x0 = it.side === "left" ? it.x - tw : it.x;
        if (mx >= x0 && mx <= x0 + tw && Math.abs(my - it.y) <= th / 2) return it;
        continue;
      }
      if (!it.path) { it.path = new Path2D(); it.pts.forEach(([x, y], j) => (j ? it.path.lineTo(x, y) : it.path.moveTo(x, y))); if (it.kind === "fill") it.path.closePath(); }
      if (it.kind === "fill" && it.fillOpacity > 0 && ctx.isPointInPath(it.path, mx, my)) return it;
      if (it.kind === "stroke" || it.lineOpacity > 0) {
        ctx.lineWidth = (Math.max(1, it.lineWidth) + 8) / v.unit;
        if (ctx.isPointInStroke(it.path, mx, my)) return it;
      }
    }
    return null;
  }

  /** The visible math rectangle, for the exported Desmos state. */
  viewport() {
    const w = this.el.clientWidth || 600, h = this.el.clientHeight || 400, v = this.view;
    return { xmin: v.cx - w / 2 / v.unit, xmax: v.cx + w / 2 / v.unit, ymin: v.cy - h / 2 / v.unit, ymax: v.cy + h / 2 / v.unit };
  }

  bindPointer() {
    const c = this.canvas;
    let drag = null;
    const local = (e) => { const r = c.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    c.addEventListener("pointerdown", (e) => {
      // Shift: a selection box (and Shift+click adds or removes one object); otherwise dragging pans
      drag = { x: e.clientX, y: e.clientY, cx: this.view.cx, cy: this.view.cy, moved: false, shift: e.shiftKey };
      c.setPointerCapture(e.pointerId); c.classList.add(e.shiftKey ? "boxing" : "dragging");
    });
    c.addEventListener("pointermove", (e) => {
      if (!drag) return;
      if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 4) drag.moved = true;
      if (!drag.moved) return;
      if (drag.shift) {
        const [x0, y0] = local({ clientX: drag.x, clientY: drag.y }), [x1, y1] = local(e);
        this.box = [x0, y0, x1, y1]; this.redraw(true);
        return;
      }
      this.view = { ...this.view, cx: drag.cx - (e.clientX - drag.x) / this.view.unit, cy: drag.cy + (e.clientY - drag.y) / this.view.unit };
      this.redraw(true);
    });
    const end = () => { drag = null; this.box = null; c.classList.remove("dragging", "boxing"); };
    c.addEventListener("pointerup", (e) => {
      const d = drag, box = this.box;
      end();
      if (!d) return;
      if (d.shift && box) {
        // Shift+drag: add every object completely inside the box
        const keys = new Set(this.sel.map(selKey)), add = this.objectsIn(...box).map((o) => o.sel).filter((s) => !keys.has(selKey(s)));
        this.select([...this.sel, ...add]); this.emitSelection();
        return;
      }
      if (d.moved) return; // a pan
      const it = this.pick(...local(e));
      if (d.shift) {
        // Shift+click: add the object, or remove it when it is already selected
        if (!it) return;
        const k = selKey(selOf(it)), had = this.sel.some((s) => selKey(s) === k);
        this.select(had ? this.sel.filter((s) => selKey(s) !== k) : [...this.sel, selOf(it)]);
      } else this.select(it ? [selOf(it)] : []); // a plain click: just this object, or nothing
      this.emitSelection();
    });
    c.addEventListener("pointercancel", end);
    c.addEventListener("keydown", (e) => {
      if (!this.sel.length) return;
      if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); this.onDeleteKey?.(); }
      else if (e.key === "Escape") { this.select([]); this.emitSelection(); }
    });
    c.addEventListener("wheel", (e) => {
      e.preventDefault();
      const r = c.getBoundingClientRect();
      this.zoom(Math.exp(e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
    }, { passive: false });
  }

  /**
   * moving: only the view changed (a drag, the wheel, a selection box). The pieces painted last are moved and stretched then,
   * and painted afresh once it stands still: thousands of them on every step made scrolling stutter.
   */
  redraw(moving = false) {
    if (!moving) this.stale = true;
    clearTimeout(this.settle);
    if (moving) this.settle = setTimeout(() => this.redraw(), 160);
    if (this.pending) return;
    this.pending = requestAnimationFrame(() => { this.pending = 0; this.paint(!this.stale); });
  }
  paint(moving = false) {
    const s = window.devicePixelRatio || 1, w = this.el.clientWidth, h = this.el.clientHeight;
    if (!w || !h) return;
    const W = Math.round(w * s), H = Math.round(h * s), layer = (this.layer ||= document.createElement("canvas"));
    if (this.canvas.width !== W || this.canvas.height !== H) { this.canvas.width = W; this.canvas.height = H; }
    if (!moving || layer.width !== W || layer.height !== H || !this.layerView) this.paintPieces(layer, W, H, s);
    this.stale = false;
    const ctx = this.canvas.getContext("2d"), v = this.view, P = v.unit * s;
    const ox = W / 2 - v.cx * P, oy = H / 2 + v.cy * P;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    paintGraphPaper(ctx, W, H, ox, oy, P, s, this.grid);
    const X = (x) => ox + x * P, Y = (y) => oy - y * P;
    // the pieces, where this view has them (moving: from the view they were painted for)
    const u = this.layerView, k = v.unit / u.unit;
    ctx.imageSmoothingEnabled = k !== 1;
    ctx.drawImage(layer, W / 2 + (u.cx - v.cx) * P - (W / 2) * k, H / 2 - (u.cy - v.cy) * P - (H / 2) * k, W * k, H * k);
    // the selected object: a blue outline over it
    for (const it of this.selectedItems()) {
      ctx.setLineDash([6 * s, 4 * s]); ctx.strokeStyle = "#2f6fe4"; ctx.lineWidth = 2 * s;
      if (it.kind === "text") {
        const tw = 0.55 * 16 * it.size * it.text.length * s, th = 18 * it.size * s, x0 = it.side === "left" ? X(it.x) - tw - 6 * s : X(it.x) + 4 * s;
        ctx.strokeRect(x0, Y(it.y) - th / 2, tw + 4 * s, th);
      } else {
        ctx.beginPath();
        it.pts.forEach(([x, y], k) => (k ? ctx.lineTo(X(x), Y(y)) : ctx.moveTo(X(x), Y(y))));
        if (it.kind === "fill") {
          // a filled shape is many strips: a blue tint over them all reads as one shape (outlines would stripe it)
          ctx.closePath(); ctx.globalAlpha = 0.35; ctx.fillStyle = "#2f6fe4"; ctx.fill(); ctx.globalAlpha = 1;
        } else {
          ctx.setLineDash([]); ctx.globalAlpha = 0.45; ctx.strokeStyle = "#2f6fe4"; ctx.lineWidth = (it.lineWidth + 6) * s; ctx.stroke(); ctx.globalAlpha = 1;
        }
      }
      ctx.setLineDash([]);
    }
    if (this.box) {
      const [x0, y0, x1, y1] = this.box.map((v2) => v2 * s);
      ctx.fillStyle = "rgb(47 111 228 / .12)"; ctx.fillRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
      ctx.setLineDash([5 * s, 3 * s]); ctx.strokeStyle = "#2f6fe4"; ctx.lineWidth = 1.5 * s;
      ctx.strokeRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0)); ctx.setLineDash([]);
    }
  }
  /** All the pieces (or the preview standing in for them) on a canvas of their own, for the view as it is now. */
  paintPieces(layer, W, H, s) {
    layer.width = W; layer.height = H;
    const ctx = layer.getContext("2d"), v = (this.layerView = { ...this.view }), P = v.unit * s, ox = W / 2 - v.cx * P, oy = H / 2 + v.cy * P;
    const X = (x) => ox + x * P, Y = (y) => oy - y * P;
    // a quick preview layer (an image over the drawing's maths rectangle) stands in for the pieces while they are made
    if (this.preview) {
      const { image, rect } = this.preview;
      ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high";
      ctx.drawImage(image, X(rect.left), Y(rect.top), (rect.right - rect.left) * P, (rect.top - rect.bottom) * P);
      if (!this.preview.lines) return;
    }
    ctx.lineCap = "round"; ctx.lineJoin = "round";
    for (const it of this.items) {
      if (this.preview && !it.line) continue;
      if (it.kind === "text") {
        ctx.globalAlpha = 1;
        ctx.font = `${Math.round(16 * it.size * s)}px Arial, Helvetica, sans-serif`;
        ctx.fillStyle = it.color; ctx.textBaseline = "middle"; ctx.textAlign = it.side === "left" ? "right" : "left";
        ctx.fillText(it.text, X(it.x) + (it.side === "left" ? -6 : 6) * s, Y(it.y));
        continue;
      }
      ctx.beginPath();
      it.pts.forEach(([x, y], k) => (k ? ctx.lineTo(X(x), Y(y)) : ctx.moveTo(X(x), Y(y))));
      if (it.kind === "fill") {
        ctx.closePath();
        ctx.globalAlpha = Math.max(0, Math.min(1, it.fillOpacity));
        ctx.fillStyle = it.color; ctx.fill();
        // an opaque fill gets a hairline in its own colour: neighbouring strips meet without a light seam
        if (it.fillOpacity >= 1 && !(it.lineOpacity > 0)) { ctx.strokeStyle = it.color; ctx.lineWidth = 0.75 * s; ctx.stroke(); }
      }
      if (it.lineOpacity > 0 && it.lineWidth > 0) {
        ctx.globalAlpha = Math.max(0, Math.min(1, it.lineOpacity));
        ctx.strokeStyle = it.color; ctx.lineWidth = it.lineWidth * s; ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
  }
}

/** The selector of an item's object: its source shape when known, else the piece. */
function selOf(it) { return it.src !== undefined ? { src: it.src } : { id: it.id, elem: it.elem }; }
function selKey(s) { return s.src !== undefined ? `s${s.src}` : `${s.id}#${s.elem}`; }
/** An item's bounding box in math units, [x0, y0, x1, y1] (cached). */
function boxOf(it) {
  if (it.bb) return it.bb;
  if (it.kind === "text") return (it.bb = [it.x, it.y, it.x, it.y]);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of it.pts) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return (it.bb = [x0, y0, x1, y1]);
}
