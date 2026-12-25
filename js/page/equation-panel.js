// The strip under the time-lapse that tells what is being drawn and with which function, as the expression list of Desmos
// shows it: numbered rows, each with its round colour button and the equation in maths type; the newest row is the active one.
//   pieceLatex(e, elem, n) -> the LaTeX of one piece of a list expression
//   functionName(latex) -> "parabola", "straight line", ...
//   mathRuns(text) -> [{ t, style: "it" | "up" | "sup" }], what the maths type draws
//   equationPanel(exprs, { width, k }) -> { height, show(items, what, smooth), step(), draw(ctx, y), done(text) }
import { toReadable } from "./readable.js";

const cuts = new WeakMap(); // an expression -> its LaTeX cut at its lists: a video asks for every piece of it, one by one
export function pieceLatex(e, elem = 0, n = 1) {
  if (n <= 1) return e.latex;
  let c = cuts.get(e);
  if (c?.latex !== e.latex || c.n !== n) {
    // (as edit-equations.js: only lists of n plain numbers are the pieces' own)
    const parts = e.latex.split(/\\left\[([^\\[\]]*)\\right\]/).map((s, i) => { if (i % 2 === 0) return s; const v = s.split(","); return v.length === n && v.every((t) => /^-?(\d+\.?\d*|\.\d+)$/.test(t.trim())) ? v : `\\left[${s}\\right]`; });
    cuts.set(e, (c = { latex: e.latex, n, parts }));
  }
  return c.parts.map((p) => (Array.isArray(p) ? p[elem] : p)).join("").replace(/\\left\[([^[\]\\,]*)\\right\]/g, "$1").replace(/--/g, "+").replace(/\+-/g, "-");
}

export function functionName(latex) {
  const s = toReadable(latex), body = s.replace(/\{[^}]*\}/g, "");
  if (/polygon/.test(body)) return "polygon";
  if (/B\(/.test(body)) return "Bézier curve";
  const x2 = /x[^=≤≥]*²/.test(body), y2 = /y[^=≤≥]*²/.test(body);
  if (x2 && y2) return "circle or ellipse";
  if ((body.match(/[≤≥]/g) || []).length >= 2) return x2 || y2 ? "area between two parabolas" : "area between two lines";
  if (y2) return "parabola on its side";
  return x2 ? "parabola" : "straight line";
}

const LAYERS = { lines: "Line", "colour blocks": "Colour", hatching: "Shading", black: "Black", eyes: "Eye colour", lids: "Eyelid" };
/** What an expression belongs to, from its folder ("Drawing: lines"). */
export function layerName(exprs, e) {
  const t = exprs.find((f) => f.type === "folder" && f.id === e.folderId)?.title?.replace(/^Drawing:\s*/, "").replace(/-/g, " ").toLowerCase();
  return LAYERS[t] || "Shape";
}

/** Plain maths as runs of type: variables italic, numbers and signs upright, powers small and raised. */
export function mathRuns(text) {
  return [...text.matchAll(/([²³]|\^\w+)|([A-Za-z]+)|([^A-Za-z²³^]+)/g)].map(([, sup, word, rest]) => (sup ? { t: { "²": "2", "³": "3" }[sup] || sup.slice(1), style: "sup" } : word ? { t: word, style: word.length === 1 ? "it" : "up" } : { t: rest, style: "up" }));
}

const SERIF = '"Times New Roman", Times, serif', SANS = 'Arial, Helvetica, sans-serif', BLUE = "#2f72dc";

const lightColour = (c) => /^#[0-9a-f]{6}$/i.test(c) && [1, 3, 5].reduce((a, i, j) => a + parseInt(c.slice(i, i + 2), 16) * [0.299, 0.587, 0.114][j], 0) > 190;

export function equationPanel(exprs, { width, k = 1, rows = 4 }) {
  const byId = new Map(exprs.map((e) => [e.id, e])), R = Math.round(58 * k), head = Math.round(44 * k), gutter = Math.round(62 * k), height = 2 * Math.round((head + rows * R) / 2);
  const list = []; // the newest last: { no, color, runs, w }
  let title = "", count = 0, slide = 0, last = null;
  const font = (style, size) => `${style === "it" ? "italic " : ""}${size}px ${SERIF}`;
  const sizeOf = (r, px) => (r.style === "sup" ? px * 0.66 : px);
  const measure = (ctx, runs, px) => runs.reduce((a, r) => { ctx.font = font(r.style, sizeOf(r, px)); return a + ctx.measureText(r.t).width; }, 0);
  return {
    height,
    /** The pieces drawn in this step (graph items), all of them: each gets its row and number, and they flash by. */
    show(items, what = "", smooth = false) {
      items = items.filter((it) => it && byId.get(it.id)?.latex);
      if (items.length === 1 && `${items[0].id}#${items[0].elem}` === last) return;
      if (!items.length) return;
      count += items.length;
      const seen = items.slice(-rows - 1); // the others are gone again before the frame is over
      seen.forEach((item, i) => {
        const e = byId.get(item.id), latex = pieceLatex(e, item.elem, item.n);
        if (i === seen.length - 1) { title = [what || layerName(exprs, e), functionName(latex)].join("  ·  "); this.now = item; last = `${item.id}#${item.elem}`; }
        list.push({ no: count - seen.length + 1 + i, color: item.color, runs: mathRuns(toReadable(latex).replace(/-/g, "\u2212")) });
      });
      while (list.length > rows + 1) list.shift();
      slide = smooth ? 1 : 0;
    },
    step() { slide = Math.max(0, slide - 0.25); }, // one frame on: a new row slides in within four frames
    restart() { list.length = 0; count = 0; last = null; },
    now: null, // the piece of the active row: marked in the drawing
    done(text) { title = text; this.now = null; },
    draw(ctx, y0) {
      ctx.save();
      ctx.beginPath(); ctx.rect(0, y0, width, height); ctx.clip();
      ctx.fillStyle = "#fff"; ctx.fillRect(0, y0, width, height);
      const top = y0 + head;
      ctx.textBaseline = "middle";
      ctx.save(); ctx.beginPath(); ctx.rect(0, top, width, height - head); ctx.clip();
      ctx.fillStyle = "#f6f6f6"; ctx.fillRect(0, top, gutter, height - head);
      const shown = list.slice(-rows - 1), full = list.length > rows; // rows fill up from the top, then scroll
      shown.forEach((q, i) => {
        const y = top + (full ? i - (shown.length - rows) + slide : i) * R, on = i === shown.length - 1;
        if (on) { ctx.fillStyle = BLUE; ctx.fillRect(0, y, gutter, R); }
        ctx.fillStyle = on ? "#fff" : "#888"; ctx.font = `${Math.round(13 * k)}px ${SANS}`; ctx.textAlign = "left"; ctx.fillText(String(q.no), 5 * k, y + 11 * k);
        // the round button with its little curve
        const cx = gutter * 0.56, cy = y + R * 0.56, r = 14 * k;
        ctx.beginPath(); ctx.arc(cx, cy, r, 0, 2 * Math.PI); ctx.fillStyle = q.color; ctx.fill(); ctx.strokeStyle = on ? "#fff" : "rgb(0 0 0 / .22)"; ctx.lineWidth = (on ? 1.8 : 1) * k; ctx.stroke();
        ctx.beginPath(); ctx.moveTo(cx - 8 * k, cy + 4 * k); ctx.bezierCurveTo(cx - 3 * k, cy - 12 * k, cx + 3 * k, cy + 12 * k, cx + 8 * k, cy - 4 * k); ctx.strokeStyle = lightColour(q.color) ? "#555" : "#fff"; ctx.lineWidth = 2.4 * k; ctx.lineCap = "round"; ctx.stroke();
        // the equation, smaller when it is long
        const room = width - gutter - 28 * k;
        let px = 25 * k;
        px = Math.max(9 * k, Math.min(px, (px * room) / Math.max(1, measure(ctx, q.runs, px))));
        let x = gutter + 14 * k;
        ctx.fillStyle = "#000";
        for (const run of q.runs) { ctx.font = font(run.style, sizeOf(run, px)); ctx.fillText(run.t, x, y + R / 2 - (run.style === "sup" ? px * 0.36 : 0)); x += ctx.measureText(run.t).width; }
        ctx.fillStyle = "#ddd"; ctx.fillRect(0, y + R - 1, width, 1);
      });
      ctx.restore();
      // the bar above the list: what this step draws
      ctx.fillStyle = "#ededed"; ctx.fillRect(0, y0, width, head); ctx.fillStyle = "#c9c9c9"; ctx.fillRect(0, y0, width, 1); ctx.fillRect(0, y0 + head - 1, width, 1);
      ctx.fillStyle = "#333"; ctx.textAlign = "left"; ctx.font = `600 ${Math.round(18 * k)}px ${SANS}`; ctx.fillText(title, 14 * k, y0 + head / 2);
      ctx.restore();
    },
  };
}
