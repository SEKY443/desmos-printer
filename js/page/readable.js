// The selected object's equation in plain maths a person can read and edit, and back (pure, unit-tested).
// svg2desmos packs many pieces into one list equation; here each piece is one line with its own numbers:
//   44.807(x - 3.499)² + 2.3282 ≤ y ≤ -29.289(x - 3.4952)² + 2.622 {3.4426 ≤ x ≤ 3.5476}
// fromReadable turns a line back into Desmos LaTeX.

const LB = "\u0010", RB = "\u0011"; // LaTeX group braces while user brackets are being converted

/** The index of the bracket matching s[i] (open at i, searching forward; or close at i, searching back). */
function match(s, i, open, close, step) {
  let depth = 0;
  for (let j = i; j >= 0 && j < s.length; j += step) {
    if (s[j] === open) depth += step;
    else if (s[j] === close) depth -= step;
    if (depth === 0) return j;
  }
  return -1;
}

/** \frac{A}{B} -> (A)/(B), innermost first. */
function fracsToSlash(s) {
  for (let k = s.indexOf("\\frac{"); k >= 0; k = s.indexOf("\\frac{")) {
    const a0 = k + 5, a1 = match(s, a0, "{", "}", 1);
    const b1 = a1 >= 0 && s[a1 + 1] === "{" ? match(s, a1 + 1, "{", "}", 1) : -1;
    if (b1 < 0) break;
    s = `${s.slice(0, k)}(${s.slice(a0 + 1, a1)})/(${s.slice(a1 + 2, b1)})${s.slice(b1 + 1)}`;
  }
  return s;
}

/** Desmos LaTeX (one piece: lists of one element) -> plain maths. */
export function toReadable(latex) {
  let s = String(latex);
  s = s.replace(/\\left\[([^[\]\\]*)\\right\]/g, (_, b) => (b.includes(",") ? `[${b}]` : b));
  s = s.replace(/\\operatorname\{(\w+)\}/g, "$1").replace(/B_\{dp\}/g, "B");
  s = s.replace(/\\left\(/g, "(").replace(/\\right\)/g, ")").replace(/\\left\\\{/g, "{").replace(/\\right\\\}/g, "}");
  s = s.replace(/\\left\[/g, "[").replace(/\\right\]/g, "]");
  s = fracsToSlash(s);
  s = s.replace(/\\le(?![a-z])\s*/g, "≤").replace(/\\ge(?![a-z])\s*/g, "≥").replace(/\\lt(?![a-z])\s*/g, "<").replace(/\\gt(?![a-z])\s*/g, ">");
  s = s.replace(/\\cdot\s*/g, "·").replace(/\\degree\s*/g, "°").replace(/\\(cos|sin)/g, "$1");
  s = s.replace(/\^\{2\}/g, "²").replace(/\^\{3\}/g, "³").replace(/\^\{([^{}]*)\}/g, "^$1");
  s = s.replace(/\s+/g, "");
  s = s.replace(/--/g, "+").replace(/\+-/g, "-");
  s = s.replace(/([xy])(cos|sin)/g, "$1#$2"); // x cos(30°), not xcos(30°)
  // spacing: around relations, around binary + and - (after an operand), after commas, before a restriction
  s = s.replace(/(≤|≥|=|<|>)/g, " $1 ");
  s = s.replace(/([\w)\]²³.])([+-])/g, "$1 $2 ");
  s = s.replace(/,/g, ", ").replace(/([^\s(])\{/g, "$1 {");
  return dropZeroTerms(s.replace(/#/g, " ").replace(/\s+/g, " ").trim());
}

/** Leave out terms that are zero (0(x - a)², 0x) and a zero shift ((x - 0)² is x²): svg2desmos writes every piece
 * of a list in one form, so many pieces carry them. */
function dropZeroTerms(s) {
  const T = String.raw`0(?:\([^()]*\)[²³]?|[xy])(?![\w.(²³])`;
  let prev;
  do {
    prev = s;
    s = s.replace(new RegExp(String.raw`(^|[(]|[=≤≥<>] )${T} ([+-]) `), (_, pre, sign) => `${pre}${sign === "-" ? "-" : ""}`); // a leading zero term
    s = s.replace(new RegExp(String.raw` [+-] ${T}`), ""); // a zero term after another
  } while (s !== prev);
  return s.replace(/\(([xy]) [+-] 0\)/g, "$1");
}

/** (A)/(B) -> \frac{A}{B} (with LB/RB group braces); a "/" without brackets on both sides is an error. */
function slashToFracs(s) {
  for (let k = s.indexOf("/"); k >= 0; k = s.indexOf("/")) {
    if (s[k - 1] !== ")" || s[k + 1] !== "(") throw new Error('write a division as (top)/(bottom)');
    const a0 = match(s, k - 1, "(", ")", -1), b1 = match(s, k + 1, "(", ")", 1);
    if (a0 < 0 || b1 < 0) throw new Error("a bracket is not closed");
    s = `${s.slice(0, a0)}\\frac${LB}${s.slice(a0 + 1, k - 1)}${RB}${LB}${s.slice(k + 2, b1)}${RB}${s.slice(b1 + 1)}`;
  }
  return s;
}

/** Plain maths (one line) -> Desmos LaTeX. Throws on what it cannot read. */
export function fromReadable(text) {
  let s = String(text).replace(/[−–]/g, "-").replace(/\s+/g, "");
  if (!s) throw new Error("empty line");
  if (/\\/.test(s)) return s; // already LaTeX: used as typed
  s = s.replace(/<=/g, "≤").replace(/>=/g, "≥");
  for (const [o, c] of [["(", ")"], ["[", "]"], ["{", "}"]]) if (s.split(o).length !== s.split(c).length) throw new Error(`the ${o} ${c} brackets do not pair up`);
  s = slashToFracs(s);
  s = s.replace(/²/g, `^${LB}2${RB}`).replace(/³/g, `^${LB}3${RB}`).replace(/\^(-?\d+\.?\d*|\.\d+|[a-z])/g, `^${LB}$1${RB}`);
  s = s.replace(/≤/g, "\\le ").replace(/≥/g, "\\ge ").replace(/[·*]/g, "\\cdot ");
  s = s.replace(/°/g, "\\degree ").replace(/(cos|sin)\(/g, "\\$1(");
  s = s.replace(/\bpolygon\(/g, `\\operatorname${LB}polygon${RB}(`).replace(/(^|[^A-Za-z_\\])B\(/g, `$1B_${LB}dp${RB}(`);
  s = s.replace(/\(/g, "\\left(").replace(/\)/g, "\\right)").replace(/\[/g, "\\left[").replace(/\]/g, "\\right]");
  s = s.replace(/\{/g, "\\left\\{").replace(/\}/g, "\\right\\}");
  return s.replace(new RegExp(LB, "g"), "{").replace(new RegExp(RB, "g"), "}");
}

const NUM = /-?(?:\d+\.?\d*|\.\d+)/g;

export function joinLineGroups(lines) {
  // a minus before a number after an operand is "+ -number", so a sign change does not change the line's form
  const norm = lines.map((l) => l.replace(/--/g, "+").replace(/([\w)}\]])-(?=\d|\.\d)/g, "$1+-"));
  const groups = new Map(); // form -> the number lists of its lines
  norm.forEach((l, k) => {
    const form = l.replace(NUM, "#");
    if (!groups.has(form)) groups.set(form, []);
    groups.get(form).push({ nums: l.match(NUM) || [], line: lines[k] });
  });
  return [...groups].map(([form, rows]) => {
    if (rows.length === 1) return { latex: rows[0].line, pieces: 1 };
    const pieces = form.split("#");
    let out = pieces[0];
    for (let k = 0; k < pieces.length - 1; k++) {
      const vals = rows.map((r) => r.nums[k]);
      out += vals.every((v) => v === vals[0]) ? vals[0] : `\\left[${vals.join(",")}\\right]`;
      out += pieces[k + 1];
    }
    const lists = out.includes("\\left[");
    return { latex: out.replace(/\+-(?=\d|\.\d)/g, "-"), pieces: lists ? rows.length : 1 };
  });
}
