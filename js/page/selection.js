// Editing objects on the graph: click one to change its colour, width or equations, or to delete it.
import { $, state, status } from "./state.js";
import { compile } from "./graph.js";
import { objectsParts, removeParts, splitParts, updateExpressions, freshId } from "./edit-equations.js";
import { eraseObjects } from "./erased.js";
import { toReadable, fromReadable, joinLineGroups } from "./readable.js";

// An object is a source shape (all its pieces, in one or more list expressions; svg2desmos' dpSrc says which), or one
// piece when there is no dpSrc. Edits change state.exprs, so the TO DESMOS key carries them; a new print or an option
// change draws the picture again: what was deleted stays away (erased.js), other edits are dropped.
let selected = []; // the selected objects: [{ sel: { src } | { id, elem, n }, kind }]
const KIND = { stroke: "line", fill: "filled shape", text: "text" };
const selsOf = (objs) => objs.map((o) => o.sel);

export function showSelection(objs) {
  objs = (objs || []).filter((o) => o.sel);
  const parts = objs.length && state.exprs ? objectsParts(state.exprs, selsOf(objs)).filter((p) => state.exprs.some((e) => e.id === p.id)) : [];
  selected = parts.length ? objs : [];
  $("sel").hidden = !selected.length;
  // while an object is selected the screen shows its editor in place of the status details (no scrolling)
  document.querySelector(".side")?.classList.toggle("selecting", !!selected.length);
  $("sel-error").textContent = "";
  if (!selected.length) return;
  const first = state.exprs.find((e) => e.id === parts[0].id), items = state.view.selectedItems();
  const pieces = parts.reduce((sum, p) => sum + (p.whole ? p.n : p.idx.length), 0);
  const kinds = new Set(objs.map((o) => o.kind));
  const what = objs.length === 1 ? KIND[objs[0].kind] || "object" : `${objs.length} ${kinds.size === 1 ? `${KIND[objs[0].kind] || "object"}s` : "objects"}`;
  $("sel-info").textContent = `${what[0].toUpperCase()}${what.slice(1)} · ${pieces} piece${pieces > 1 ? "s" : ""} in ${parts.length} equation${parts.length > 1 ? "s" : ""}`;
  $("sel-color").value = /^#[0-9a-f]{6}$/i.test(first.color || "") ? first.color : "#2d70b3";
  const strokes = kinds.size === 1 && kinds.has("stroke");
  $("sel-width").disabled = !strokes;
  $("sel-width").value = strokes && items[0] ? String(items[0].lineWidth) : "";
  // the equations can be edited for one object (or one equation): every piece on its own line, in plain maths
  const editable = parts.length === 1 || objs.length === 1;
  shownPieces = editable ? parts.flatMap((p) => pieceLatexes(state.exprs.find((e) => e.id === p.id), p)) : [];
  $("sel-latex").disabled = !editable;
  $("sel-latex").value = !editable ? `(${objs.length} objects: colour and width only)` : shownPieces.map(toReadable).join("\n\n"); // a blank line between pieces: a long one wraps
  shownEquation = $("sel-latex").value;
}
// what the equation box showed, and each line's own LaTeX: a line left as it was keeps its equation exactly
let shownEquation = "", shownPieces = [];

/** The LaTeX of each piece of a part of expression e (its list elements one by one). */
function pieceLatexes(e, part) {
  if (part.n <= 1) return [e.latex];
  const idx = part.whole ? [...Array(part.n).keys()] : part.idx;
  // one-element lists are written as plain numbers (x - -a as x + a), so the lines can be joined into lists again
  return idx.map((i) => splitParts([e], [{ id: e.id, idx: [i], n: part.n, whole: false }], () => "x").exprs[1].latex
    .replace(/\\left\[([^[\]\\,]*)\\right\]/g, "$1").replace(/--/g, "+").replace(/\+-/g, "-"));
}

/**
 * Expression e with new pieces (LaTeX lines): one equation when the lines share a form (their numbers become lists),
 * else one equation per line. Its source tags and a per-piece line width follow the new piece count.
 */
function withPieces(e, lines, newId) {
  const eqs = joinLineGroups(lines), srcs = [].concat(e.dpSrc ?? []);
  return eqs.map(({ latex, pieces: n }, j) => {
    const out = { ...e, id: j ? newId(e.id) : e.id, latex };
    if (srcs.length) out.dpSrc = n === srcs.length && n > 1 ? e.dpSrc : n > 1 ? Array(n).fill(srcs[0]) : srcs[0];
    if (typeof e.lineWidth === "string" && e.lineWidth.includes("\\left[")) {
      const ws = e.lineWidth.replace(/\\left\[|\\right\]/g, "").split(",");
      if (ws.length !== n) out.lineWidth = ws[0];
    }
    return out;
  });
}

function setExprs(next, objs) {
  state.undo.push({ exprs: state.exprs, erased: state.erased, gone: state.gone, svg: state.svg });
  if (state.undo.length > 50) state.undo.shift();
  state.exprs = next;
  state.view.setExpressions(next);
  state.view.select(selsOf(objs || []));
  showSelection(objs || []);
}

function deleteSelected() {
  if (!selected.length) return;
  const n = selected.length, sources = selected.map((o) => o.sel.src).filter((x) => x !== undefined);
  setExprs(removeParts(state.exprs, objectsParts(state.exprs, selsOf(selected))), []);
  // on a picture they stay away when it is drawn again with other keys
  const svg = sources.length ? eraseObjects([...state.gone, ...sources], sources) : null;
  if (svg) { state.gone = [...state.gone, ...sources]; state.keepSvg(svg); }
  status(`${n > 1 ? `${n} objects` : "Object"} deleted. Undo with Cmd/Ctrl+Z.`);
}

function applySelected() {
  if (!selected.length) return;
  const parts = objectsParts(state.exprs, selsOf(selected));
  // nothing changed: leave the equations as they are (no split, no undo step)
  const first = state.exprs.find((e) => e.id === parts[0].id), items = state.view.selectedItems();
  if ($("sel-latex").value === shownEquation && $("sel-color").value.toLowerCase() === String(first?.color || "#2d70b3").toLowerCase()
    && ($("sel-width").disabled || $("sel-width").value === "" || Number($("sel-width").value) === Number(items[0]?.lineWidth))) {
    return status("Nothing changed.");
  }
  const used = new Set(state.exprs.map((e) => e.id));
  const newId = (id) => { const n = freshId([...used].map((x) => ({ id: x })), id); used.add(n); return n; };
  // the selection's list elements get expressions of their own first, so the rest keep their colour and width
  let { exprs, ids } = splitParts(state.exprs, parts, newId);
  const fields = { color: $("sel-color").value };
  if (!$("sel-width").disabled && $("sel-width").value !== "") fields.lineWidth = String(Math.max(0, Math.min(40, Number($("sel-width").value) || 0)));
  exprs = updateExpressions(exprs, ids, fields);
  // the equation box (one piece per line, plain maths): read back only when it was changed
  const text = $("sel-latex").value;
  if (!$("sel-latex").disabled && text !== shownEquation) {
    const rows = text.split("\n").map((l) => l.trim()).filter(Boolean);
    if (!rows.length) { $("sel-error").textContent = "No equation: to remove the object, press Delete."; return; }
    const kept = new Map(); // shown text -> its original LaTeX (a queue: two pieces may read the same)
    for (const l of shownPieces) { const t = toReadable(l); kept.set(t, [...(kept.get(t) || []), l]); }
    const lines = [];
    for (const [k, row] of rows.entries()) {
      const same = kept.get(row);
      if (same?.length) { lines.push(same.shift()); continue; }
      try { lines.push(fromReadable(row)); } catch (e) { $("sel-error").textContent = `Piece ${k + 1}: ${e.message}`; return; }
    }
    // the object's equations are replaced by the new ones, where its first equation was
    const base = exprs.find((e) => e.id === ids[0]), made = withPieces(base, lines, newId);
    exprs = exprs.flatMap((e) => (e.id === ids[0] ? made : ids.includes(e.id) ? [] : [e]));
    ids = made.map((e) => e.id);
  }
  // the graph screen must be able to draw it (the same check keeps the export loadable)
  const bad = compile(exprs).unsupported.find((u) => ids.includes(u.id));
  if (bad) { $("sel-error").textContent = `Cannot draw this equation: ${bad.why}`; return; }
  // pieces without a source shape now live in their own expression
  const objs = selected.map((o) => (o.sel.src !== undefined ? o : { ...o, sel: { id: ids[0], elem: 0, n: 1 } }));
  setExprs(exprs, selected.length === 1 || objs.every((o) => o.sel.src !== undefined) ? objs : []);
  status(`${selected.length > 1 ? `${selected.length} objects` : "Object"} changed. Undo with Cmd/Ctrl+Z.`);
}

function undoEdit() {
  const prev = state.undo.pop();
  if (!prev) {
    // deleted before the picture was drawn again: it is drawn once more, with the last deletion back
    if (!state.erased.length || !state.src || state.busy) return status("Nothing to undo.");
    state.erased = state.erased.slice(0, -1);
    return state.redraw();
  }
  state.exprs = prev.exprs; state.erased = prev.erased; state.gone = prev.gone;
  if (prev.svg !== state.svg) state.keepSvg(prev.svg);
  state.view.setExpressions(prev.exprs);
  state.view.select([]); showSelection([]);
  status("Undone.");
}

/** The graph screen tells what is clicked (called by screen.js once it has made the screen). */
export function followSelection(view) {
  view.onSelect = (list) => showSelection(list.map(({ sel, item }) => ({ sel: sel.src !== undefined ? sel : { ...sel, n: item.n }, kind: item.kind })));
  view.onDeleteKey = deleteSelected;
}
$("sel-delete").onclick = deleteSelected;
$("sel-apply").onclick = applySelected;
$("sel-undo").onclick = undoEdit;
$("sel-close").onclick = () => { state.view?.select([]); showSelection([]); };
window.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "z" && !e.target.closest?.("input, textarea") && (state.undo.length || state.erased.length)) {
    e.preventDefault(); undoEdit();
  }
});
