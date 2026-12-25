// Taking a picture (or an SVG) in: the Open key, Import SVG, drop, paste, and the crop editor.
import { drawAhead } from "./draw.js";
import { $, state, status, updateButtons } from "./state.js";
import { useSvg, showEngine } from "./screen.js";
import { newToneCurve } from "./tone-curve.js";
import { MAX_SVG_BYTES } from "./svg-parse.js";
import { FULL, dragRect, pixelRect, isFull } from "./crop.js";

let pictures = 0; // numbers them, so the worker knows a picture it has seen
async function useImage(blob) {
  let bmp;
  try {
    bmp = await createImageBitmap(blob, { imageOrientation: "from-image" });
  } catch {
    status("Could not read that image.", true);
    return;
  }
  state.src?.bmp.close?.();
  if (state.src?.url) URL.revokeObjectURL(state.src.url);
  state.src = { bmp, url: URL.createObjectURL(blob), w: bmp.width, h: bmp.height, id: ++pictures };
  showEngine("");
  newToneCurve(state.src);
  state.crop = FULL;
  closeCropEditor();
  await buildInput();
  $("crop-bar").hidden = false;
  updateButtons();
  status(`${bmp.width} × ${bmp.height}. Press Print.`);
}

/** The picture (or its crop) on white, its long edge scaled to 2048 px: what Compare checks the drawing against. */
async function buildInput() {
  const src = state.src;
  const pr = pixelRect(state.crop, src.w, src.h);
  const k = 2048 / Math.max(pr.w, pr.h), box = { w: Math.max(1, Math.round(pr.w * k)), h: Math.max(1, Math.round(pr.h * k)) };
  const canvas = new OffscreenCanvas(box.w, box.h);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, box.w, box.h);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(src.bmp, pr.x, pr.y, pr.w, pr.h, 0, 0, box.w, box.h);
  state.image = { data: ctx.getImageData(0, 0, box.w, box.h).data.buffer, width: box.w, height: box.h };
  // the drop zone shows what will be drawn
  const img = $("src");
  if (state.cropUrl) { URL.revokeObjectURL(state.cropUrl); state.cropUrl = null; }
  if (isFull(state.crop)) img.src = src.url;
  else {
    const c = new OffscreenCanvas(pr.w, pr.h);
    c.getContext("2d").drawImage(src.bmp, pr.x, pr.y, pr.w, pr.h, 0, 0, pr.w, pr.h);
    img.src = state.cropUrl = URL.createObjectURL(await c.convertToBlob({ type: "image/png" }));
  }
  img.hidden = false;
  const full = isFull(state.crop);
  $("crop-reset").hidden = full;
  $("crop-edit").textContent = full ? "Crop" : "Edit";
  state.eyes = [];
  state.erased = []; // another picture, or another part of it: nothing is deleted yet
  drawAhead();
}

// ---------- crop editor ----------
let cropDraft = FULL;
function drawCropBox() {
  const b = $("crop-box").style;
  b.left = `${cropDraft.x * 100}%`; b.top = `${cropDraft.y * 100}%`;
  b.width = `${cropDraft.w * 100}%`; b.height = `${cropDraft.h * 100}%`;
  if (state.src) {
    const pr = pixelRect(cropDraft, state.src.w, state.src.h);
    $("crop-dims").textContent = `${pr.w} × ${pr.h} px`;
  }
}
function openCropEditor() {
  if (!state.src || state.busy) return;
  cropDraft = { ...state.crop };
  $("crop-img").src = state.src.url;
  $("crop-editor").hidden = $("crop-panel").hidden = false;
  drawCropBox();
}
function closeCropEditor() { $("crop-editor").hidden = $("crop-panel").hidden = true; }

$("crop-edit").onclick = openCropEditor;
$("crop-cancel").onclick = closeCropEditor;
$("crop-apply").onclick = async () => {
  if (state.busy) return status("Wait for the conversion to finish first.", true);
  state.crop = cropDraft;
  closeCropEditor();
  await buildInput();
  const pr = pixelRect(state.crop, state.src.w, state.src.h);
  status(isFull(state.crop) ? "Using the full image." : `Cropped to ${pr.w} × ${pr.h} px.`);
};
$("crop-reset").onclick = async () => {
  if (state.busy) return;
  state.crop = FULL;
  closeCropEditor();
  await buildInput();
  status("Using the full image.");
};
{
  const stage = $("crop-stage");
  let drag = null;
  const pos = (e) => {
    const r = stage.getBoundingClientRect();
    return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
  };
  stage.onpointerdown = (e) => {
    e.preventDefault();
    try { stage.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
    const mode = e.target.dataset?.h || "new";
    drag = { mode, from: pos(e), start: { ...cropDraft } };
  };
  stage.onpointermove = (e) => {
    if (!drag) return;
    const p = pos(e);
    cropDraft = dragRect(drag.start, drag.mode, p[0] - drag.from[0], p[1] - drag.from[1], { from: drag.from });
    drawCropBox();
  };
  stage.onpointerup = stage.onpointercancel = () => { drag = null; };
}

async function useFile(file) {
  if (!file) return;
  const isSvg = file.type === "image/svg+xml" || /\.svg$/i.test(file.name || "");
  if (isSvg) {
    if (file.size > MAX_SVG_BYTES) return status("SVG is larger than 8 MB.", true);
    $("src").hidden = true;
    state.image = null;
    state.src = null;
    state.erased = []; state.eyes = [];
    $("crop-bar").hidden = true;
    closeCropEditor();
    showEngine("SVG file");
    return useSvg(await file.text(), file.name || "SVG");
  }
  if (file.type.startsWith("image/")) return useImage(file);
  status("Unsupported file type.", true);
}

// #drop is a <label for="file">: the browser opens the file picker on click by itself (works even without JS)
$("drop").onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); $("file").click(); } };
$("file").onchange = (e) => { useFile(e.target.files?.[0]); e.target.value = ""; };
// Import SVG: a drawing of your own goes straight to equations (no tracing)
$("import-svg").onclick = () => $("file-svg").click();
$("file-svg").onchange = (e) => {
  const file = e.target.files?.[0];
  e.target.value = "";
  if (!file) return;
  if (state.busy) return status("Wait for the drawing to finish (or press Stop) first.", true);
  if (file.type !== "image/svg+xml" && !/\.svg$/i.test(file.name)) return status("That is not an SVG file. For a picture use the Open key.", true);
  useFile(file);
};
$("drop").ondragover = (e) => { e.preventDefault(); $("drop").classList.add("over"); };
$("drop").ondragleave = () => $("drop").classList.remove("over");
$("drop").ondrop = (e) => {
  e.preventDefault();
  $("drop").classList.remove("over");
  useFile([...(e.dataTransfer?.files ?? [])][0]);
};
// a file dropped anywhere else on the page (the screen, the body) counts too
window.addEventListener("dragover", (e) => { if (e.dataTransfer?.types?.includes("Files")) e.preventDefault(); });
window.addEventListener("drop", (e) => {
  const f = e.dataTransfer?.files?.[0];
  if (!f || e.defaultPrevented) return;
  e.preventDefault();
  useFile(f);
});
window.addEventListener("paste", (e) => {
  const item = [...(e.clipboardData?.items ?? [])].find((x) => x.kind === "file");
  if (item) return useFile(item.getAsFile());
  const text = e.clipboardData?.getData("text/plain");
  if (text && /<svg[\s>]/i.test(text) && !e.target.closest?.("input, textarea")) useSvg(text, "Pasted SVG");
});
