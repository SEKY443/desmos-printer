// Editing the exported Desmos expressions one object at a time (pure functions, unit-tested).
// svg2desmos merges same-coloured pieces into list expressions: element i of every list is piece i, and (with its src
// option) dpSrc[i] says which source shape piece i came from. An object is a source shape: all its pieces, in one or
// more expressions. Without dpSrc an object is one piece, (expression id, element i).
// Our lists are flat lists of numbers, \left[a,b,c\right]; lists of other lengths in the same expression are left alone.

const LIST_RE = /\\left\[([^\\[\]]*)\\right\]/g;
const NUMBER = /^-?(\d+\.?\d*|\.\d+)$/;

/** Rewrite every number list of length n in latex with f(items) (items: the n strings). */
function mapLists(latex, n, f) {
  return latex.replace(LIST_RE, (whole, body) => {
    const items = body.split(",");
    if (items.length !== n || !items.every((s) => NUMBER.test(s.trim()))) return whole;
    return `\\left[${f(items).join(",")}\\right]`;
  });
}

/** Keep the list elements of expression e for which keep(i) holds (latex, a list line width, dpSrc). */
function pick(e, n, keep) {
  const f = (xs) => xs.filter((_, i) => keep(i));
  const out = { ...e, latex: mapLists(e.latex, n, f) };
  if (typeof e.lineWidth === "string" && e.lineWidth.includes("\\left[")) out.lineWidth = mapLists(e.lineWidth, n, f);
  if (Array.isArray(e.dpSrc)) { const s = e.dpSrc.filter((_, i) => keep(i)); out.dpSrc = s.length === 1 ? s[0] : s; }
  return out;
}

/**
 * The parts of an object: [{ id, idx: [element indices], n, whole }]. sel: { src } (a source shape) or
 * { id, elem, n } (one piece, when the expressions carry no dpSrc).
 */
export function objectParts(exprs, sel) {
  if (sel.src === undefined) return [{ id: sel.id, idx: [sel.elem], n: sel.n || 1, whole: (sel.n || 1) <= 1 }];
  const parts = [];
  for (const e of exprs) {
    if (Array.isArray(e.dpSrc)) {
      const idx = e.dpSrc.flatMap((s, i) => (s === sel.src ? [i] : []));
      if (idx.length) parts.push({ id: e.id, idx, n: e.dpSrc.length, whole: idx.length === e.dpSrc.length });
    } else if (e.dpSrc === sel.src) parts.push({ id: e.id, idx: [], n: 1, whole: true });
  }
  return parts;
}

/** Remove an object: whole expressions go, list expressions lose the object's elements. */
export function removeParts(exprs, parts) {
  const by = new Map(parts.map((p) => [p.id, p]));
  const out = [];
  for (const e of exprs) {
    const p = by.get(e.id);
    if (!p) { out.push(e); continue; }
    if (p.whole) continue;
    const sel = new Set(p.idx);
    out.push(pick(e, p.n, (i) => !sel.has(i)));
  }
  return out;
}

/**
 * Give an object expressions of its own (so its colour or width can change alone): each list expression it shares
 * keeps the other elements, and a new expression right after it holds the object's elements. newId(id) names them.
 * Returns { exprs, ids } (the ids of the object's expressions now).
 */
export function splitParts(exprs, parts, newId) {
  const by = new Map(parts.map((p) => [p.id, p]));
  const out = [], ids = [];
  for (const e of exprs) {
    const p = by.get(e.id);
    if (!p) { out.push(e); continue; }
    if (p.whole) { out.push(e); ids.push(e.id); continue; }
    const sel = new Set(p.idx), id = newId(e.id, out);
    out.push(pick(e, p.n, (i) => !sel.has(i)));
    out.push({ ...pick(e, p.n, (i) => sel.has(i)), id });
    ids.push(id);
  }
  return { exprs: out, ids };
}

/** Change fields (color, lineWidth, latex, ...) of the expressions with these ids. */
export function updateExpressions(exprs, ids, fields) {
  const set = new Set(ids);
  return exprs.map((e) => (set.has(e.id) ? { ...e, ...fields } : e));
}

/** A fresh expression id derived from id ("dp" prefix and length kept within what inject.js accepts). */
export function freshId(exprs, id) {
  const used = new Set(exprs.map((e) => e.id)), base = String(id).slice(0, 18);
  for (let k = 1; ; k++) { const c = `${base}s${k}`; if (!used.has(c)) return c; }
}

/** The parts of several objects together, one part per expression (their elements merged). */
export function objectsParts(exprs, sels) {
  const by = new Map();
  for (const sel of sels) for (const p of objectParts(exprs, sel)) {
    const q = by.get(p.id) || { id: p.id, n: p.n, idx: new Set(), whole: false };
    if (p.whole) q.whole = true; else for (const i of p.idx) q.idx.add(i);
    by.set(p.id, q);
  }
  return [...by.values()].map((q) => {
    const idx = [...q.idx].sort((a, b) => a - b), whole = q.whole || idx.length === q.n;
    return { id: q.id, n: q.n, idx: whole ? [] : idx, whole };
  });
}
