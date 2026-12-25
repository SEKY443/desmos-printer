// Compare: the drawing over the picture's place, where it differs most, and a lasso to delete the shapes of an area.
import { $, state, status } from "./state.js";
import { useSvg } from "./screen.js";
import { eraseNodes } from "./erased.js";
import { diffImages, flaggedCells } from "./compare.js";
import { renderSvg, scaleImage, deleteInRegion } from "./edit-svg.js";

let previewUrl = null;
/** Final SVGs are shown through <img>: SVG images never run scripts or load external resources, so <style> works safely. */
export function showSvg(svgText) {
  $("gen").hidden = false;
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = URL.createObjectURL(new Blob([svgText], { type: "image/svg+xml" }));
  // a stage with the SVG's aspect ratio, so the compare marks and the lasso line up with the drawing
  const vb = svgText.match(/<svg\b[^>]*\bviewBox\s*=\s*["']\s*[-\d.eE+]+[\s,]+[-\d.eE+]+[\s,]+([\d.eE+]+)[\s,]+([\d.eE+]+)/);
  const aw = vb ? parseFloat(vb[1]) : 4, ah = vb ? parseFloat(vb[2]) : 3;
  const stage = document.createElement("div");
  stage.className = "stage marks-off"; // the compare view opens on the main screen only when asked (Show marks / Circle)
  $("marks-toggle").textContent = "Show marks";
  $("marks-toggle").setAttribute("aria-pressed", "false");
  stage.style.aspectRatio = `${aw > 0 ? aw : 4} / ${ah > 0 ? ah : 3}`;
  stage.style.setProperty("--ar", String(aw > 0 && ah > 0 ? aw / ah : 4 / 3)); // caps the height at 480 px
  const img = document.createElement("img");
  img.alt = "SVG preview";
  img.src = previewUrl;
  const marks = Object.assign(document.createElement("canvas"), { className: "marks" });
  const lasso = Object.assign(document.createElement("canvas"), { className: "lasso" });
  stage.append(img, marks, lasso);
  $("preview").replaceChildren(stage);
  setupLasso(stage, lasso);
  $("check").hidden = true;
  $("region-actions").hidden = true;
}

const COMPARE_PX = 480; // long edge of the comparison raster
/** Diff an SVG against the picture. Returns { result, flagged, w, h }. */
async function diffWithImage(svg) {
  const ref = state.image;
  const k = COMPARE_PX / Math.max(ref.width, ref.height);
  const w = Math.max(8, Math.round(ref.width * k)), h = Math.max(8, Math.round(ref.height * k));
  const [a, b] = await Promise.all([scaleImage(ref, w, h), renderSvg(svg, w, h)]);
  const result = diffImages(a, b, w, h, { cell: 16, tol: 60, slack: 1 });
  return { result, flagged: flaggedCells(result), w, h };
}

export async function runCompare() {
  const svg = state.svg;
  if (!state.image || !svg) return;
  try {
    const { result, flagged, w, h } = await diffWithImage(svg);
    if (svg !== state.svg) return; // replaced meanwhile
    const canvas = $("preview").querySelector("canvas.marks");
    if (canvas) {
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext("2d");
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = "rgb(255 59 48 / .35)";
      for (const c of flagged) ctx.fillRect(c.x, c.y, c.w, c.h); // adjacent cells merge into one soft area
    }
    const pct = Math.round(result.match * 100);
    const area = Math.round((100 * flagged.length) / result.cells.length);
    $("match").textContent = flagged.length ? `Match ${pct}% · ${area}% marked` : `Match ${pct}% · nothing marked`;
    $("match").dataset.kind = flagged.length && area >= 5 ? "warn" : "ok";
    $("check").hidden = false;
    $("marks-toggle").hidden = !flagged.length;
  } catch (e) {
    status(`Compare failed: ${e.message}`, true);
  }
}

$("marks-toggle").onclick = () => {
  const stage = $("preview").querySelector(".stage");
  const off = stage?.classList.toggle("marks-off");
  $("marks-toggle").textContent = off ? "Show marks" : "Hide marks";
  $("marks-toggle").setAttribute("aria-pressed", String(!off));
};
$("lasso").onclick = () => {
  const stage = $("preview").querySelector(".stage");
  if (!stage) return;
  const on = stage.classList.toggle("lasso-on");
  $("lasso").setAttribute("aria-pressed", String(on));
  $("lasso").textContent = on ? "Drawing… (drag around an area)" : "Circle an area";
};

function setupLasso(stage, canvas) {
  let pts = null;
  const norm = (e) => {
    const r = canvas.getBoundingClientRect();
    return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))];
  };
  const draw = (closed) => {
    const r = canvas.getBoundingClientRect();
    canvas.width = Math.round(r.width * devicePixelRatio);
    canvas.height = Math.round(r.height * devicePixelRatio);
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!pts?.length) return;
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i ? ctx.lineTo : ctx.moveTo).call(ctx, x * canvas.width, y * canvas.height));
    if (closed) ctx.closePath();
    ctx.fillStyle = "rgb(45 106 227 / .15)";
    if (closed) ctx.fill();
    ctx.setLineDash([6 * devicePixelRatio, 4 * devicePixelRatio]);
    ctx.lineWidth = 2 * devicePixelRatio;
    ctx.strokeStyle = "rgb(45 106 227)";
    ctx.stroke();
  };
  let drawing = false;
  canvas.onpointerdown = (e) => {
    try { canvas.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
    drawing = true;
    pts = [norm(e)];
    state.region = null;
    $("region-actions").hidden = true;
    draw(false);
  };
  canvas.onpointermove = (e) => {
    if (!pts || !drawing) return;
    const p = norm(e), last = pts[pts.length - 1];
    if (Math.hypot(p[0] - last[0], p[1] - last[1]) > 0.004) { pts.push(p); draw(false); }
  };
  canvas.onpointerup = canvas.onpointercancel = () => {
    drawing = false;
    if (!pts) return;
    if (pts.length < 6) { pts = null; draw(false); return; } // a click, not a circle
    draw(true);
    state.region = { poly: pts };
    pts = null;
    $("region-actions").hidden = false;
  };
  state.clearLasso = () => { pts = null; state.region = null; draw(false); };
}

function endLasso() {
  state.clearLasso?.();
  $("region-actions").hidden = true;
  const stage = $("preview").querySelector(".stage");
  stage?.classList.remove("lasso-on");
  $("lasso").setAttribute("aria-pressed", "false");
  $("lasso").textContent = "Circle an area";
}
$("region-cancel").onclick = endLasso;

$("region-delete").onclick = async () => {
  if (!state.region || !state.svg) return;
  try {
    const { svg, removed } = deleteInRegion(state.svg, state.region.poly, eraseNodes);
    endLasso();
    if (!removed) return status("No shapes are mostly inside that area.");
    await useSvg(svg, "Edited SVG");
    status(`Deleted ${removed} shape${removed > 1 ? "s" : ""} in the circled area.`);
  } catch (e) {
    status(`Delete failed: ${e.message}`, true);
  }
};

// Compare: one comparison of the current drawing with the image, when pressed
$("compare").onclick = async () => {
  if (!state.svg || !state.image) return status("Print a picture first.", true);
  status("Comparing with the image…");
  await runCompare();
  if (!$("status").classList.contains("error")) status($("match").textContent || "Compared.");
};
