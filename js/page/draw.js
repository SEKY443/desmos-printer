// The PRINT key: the picture goes to the drawing engine (js/worker.js) with the options of the keys and dials.
import { $, state, status, updateButtons } from "./state.js";
import { useSvg, showStage, showShading, showEngine } from "./screen.js";
import { showToneCurve } from "./tone-curve.js";
import { pixelRect } from "./crop.js";
import { erasedMasks } from "./erased.js";

/** The options of the drawing engine (see js/worker.js), from the keys and dials. */
export function lineOpts() {
  const pick = (name) => document.querySelector(`input[name="${name}"]:checked`)?.value;
  // shading is optional: no shading key lit = the lines only
  const shade = ["colour", "hatch", "tone"].includes(pick("lo-shade")) ? pick("lo-shade") : "none";
  const weight = [0.6, 1, 1.5, 2.1, 2.8][+$("lo-weight").value - 1] || 1; // slider 1-5, 2 = the default width
  // ink blocks join the lines: the Size dial 1-10 (exponential, see flat.js absorbSize; off: 0)
  const absorb = $("o-absorb").checked ? +$("o-absorb-size").value : 0;
  // Smooth dial 0-8: how different two neighbouring colour blocks may be and still merge into one (OKLab), exponential;
  // 2 is the old fixed 0.031. Higher: fewer, flatter colour blocks (soft shading, blush, texture merge away)
  const smooth = +$("lo-smooth").value;
  const o = { brush: pick("lo-lines") === "brush", shade, hatch: { weight }, absorb, merge: { diff: +(0.031 * Math.pow(1.35, smooth - 2)).toFixed(4) }, smooth };
  // the Shading curve (Hatch / Tone), when it was moved; otherwise the automatic one
  if (state.toneCuts) o.toneCuts = state.toneCuts.slice();
  o.twice = $("fn-twice").checked; // the line model reads its own map a second time (spare setting)
  o.boost = $("fn-eyes").checked; // eyes and other detailed places read again, enlarged (zoom.js)
  o.detail = $("fn-detail").checked; // Curves: lines kept apart or tidied by how much the picture shows there (detail.js)
  o.eyes = $("eye-detail").checked; // the eyes keep their colour blocks without Colour too (eye-colours.js)
  o.clean = +$("fn-clean").value; // how much is tidied away
  if (state.erased.length) o.erased = state.erased.at(-1).id; // what the user deleted stays away (erased.js)
  if ($("o-dark").checked) o.dark = +$("o-dark-level").value; // only the darker lines, level 1 (pale ones out) to 5 (black only)
  return o;
}
/** Only the dials that do something now are on the screen; a switch without effect is dimmed. */
function matchDials() {
  const { shade } = lineOpts();
  const use = { "lo-weight": shade === "hatch", "lo-smooth": shade !== "none", "o-absorb-size": shade !== "none" && $("o-absorb").checked, "o-dark-level": $("o-dark").checked };
  for (const [id, on] of Object.entries(use)) { $(id).disabled = !on; $(id).closest(".dial").hidden = !on; }
  $("o-absorb").disabled = shade === "none"; // ink blocks are colour blocks
  $("eye-detail").disabled = shade === "colour"; // the colours are all there already
}
matchDials();
// each dial shows its number, and fills up to its thumb
for (const el of document.querySelectorAll('.dial input[type="range"]')) {
  const show = () => { el.nextElementSibling.value = el.value; el.style.setProperty("--filled", `${(100 * (el.value - el.min)) / (el.max - el.min)}%`); };
  el.addEventListener("input", show);
  show();
}
// changing an option redraws the current picture: the worker keeps what it found in it, so only the changed part is redone
// a shading key turns off when pressed again (radios cannot do that themselves): then the drawing is lines only
for (const r of document.querySelectorAll('input[name="lo-shade"]')) {
  const key = r.closest("label");
  key.addEventListener("pointerdown", () => { r.dataset.was = r.checked ? "1" : ""; });
  key.addEventListener("click", (e) => {
    if (e.target !== r || !r.dataset.was) return; // the label's click reaches the radio once
    r.dataset.was = "";
    r.checked = false;
    r.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
for (const r of document.querySelectorAll('input[name="lo-lines"], input[name="lo-shade"], #lo-weight, #lo-smooth, #o-absorb, #o-absorb-size, #o-dark, #o-dark-level, #fn-clean, #fn-jpeg, #fn-twice, #fn-eyes, #fn-detail, #eye-detail')) {
  // the Size dial redraws while it is dragged (input), the other keys when they change
  r.addEventListener(r.id === "o-absorb-size" || r.id === "o-dark-level" || r.id === "fn-clean" ? "input" : "change", () => {
    matchDials(); showToneCurve();
    redrawLine();
  });
}
/** Redraw the current picture with the current line options (one more when a redraw is running: the newest settings). */
export function redrawLine() {
  if (state.src && !state.svg) return drawAhead(); // not printed yet: made ready with these options
  if (!state.svg || !state.src) return;
  if (state.busy) { state.rerun = true; return; }
  printPicture({ quick: true });
}
state.redraw = redrawLine; // (Undo, selection.js)

// The engine works at the picture's own size: thin pen strokes need every pixel. A small picture is enlarged (up to 3x)
// to LINE_MIN on its long edge (1600: blind-tested sharper than 1200), so a 1-2 px stroke becomes wide enough for the
// model and the tracer; a huge one is reduced to LINE_MAX (memory and time grow with the pixel count)
const LINE_MIN = 1600, LINE_MAX = 2400;
const workScale = (long) => (long < LINE_MIN ? Math.min(3, LINE_MIN / long) : Math.min(1, LINE_MAX / long));

let worker = null, requests = 0;
/** The engine; a new one loads its models at once. */
function engine() {
  if (worker) return worker;
  worker = new Worker(new URL("../worker.js", import.meta.url), { type: "module" });
  worker.postMessage({ id: ++requests, warm: true });
  return worker;
}

/** The page has been opened: the models load now, told on the screen as long as it has nothing else to say. */
export function loadModels() {
  const w = engine(), quiet = () => !state.src && !state.svg && !state.busy;
  if (quiet()) status("Loading the models…");
  const on = ({ data }) => {
    if (data.progress !== undefined && quiet()) status(`Loading the models… ${Math.round(100 * data.progress)} %`);
    if (data.warmed === undefined) return;
    w.removeEventListener("message", on);
    if (quiet()) status(data.warmed ? "Ready. Open an image." : "Open an image.");
  };
  w.addEventListener("message", on);
}
/** One request to the engine -> its answer; its stages are shown on the way. state.stop() ends it. */
function askWorker(message, transfer) {
  const id = ++requests, w = engine();
  return new Promise((resolve, reject) => {
    const done = () => { state.stop = null; w.removeEventListener("message", on); w.removeEventListener("error", fail); };
    const on = ({ data }) => {
      if (data.id !== id || data.warmed !== undefined) return; // (the models are loaded: told to the page, no drawing yet)
      // (a model already downloaded reports 100 % at once: that would hide the stage being shown)
      if (data.progress !== undefined) { if (data.progress < 0.99) status(`Downloading the model (once)… ${Math.round(100 * data.progress)} %`); return; }
      if (data.stage) { status(data.stage); if (data.pic) showStage(data.pic); return; }
      done();
      data.error ? reject(new Error(data.error)) : resolve(data);
    };
    // a worker that cannot start (a module that fails to load) reports only an error event: do not wait forever
    const fail = (e) => { done(); worker = null; reject(new Error(`the line model could not start${e.message ? `: ${e.message}` : ""}`)); };
    // Stop: the worker is ended (it cannot be interrupted); the next Print starts a new one
    state.stop = () => { done(); w.terminate(); worker = null; asked = false; reject(new Error("stopped")); };
    w.addEventListener("message", on);
    w.addEventListener("error", fail);
    w.postMessage({ id, ...message }, transfer);
  });
}

let asked = false, again = false, drawnSize = null;
/** The Shading curve is being dragged: its hatching or tone under the drawn lines, as fast as the engine makes it. */
export function previewShading() {
  if (!worker || state.busy || !state.svg || !state.src || !state.view) return;
  if (asked) { again = true; return; }
  asked = true; again = false;
  const id = ++requests, w = worker;
  const on = ({ data }) => {
    if (data.id !== id) return;
    w.removeEventListener("message", on); asked = false;
    if (state.busy || !state.toneCuts) { data.preview?.close(); return; } // let go meanwhile: the drawing itself is on its way
    if (data.preview) showShading(data.preview);
    if (again) previewShading();
  };
  w.addEventListener("message", on);
  w.postMessage({ id, preview: true, opts: lineOpts(), erased: drawnSize && erasedMasks(...drawnSize) });
}

/** The picture (its crop) at the engine's size, with the options as they are now. */
function request() {
  const src = state.src, pr = pixelRect(state.crop, src.w, src.h), k = workScale(Math.max(pr.w, pr.h));
  const w = Math.max(1, Math.round(pr.w * k)), h = Math.max(1, Math.round(pr.h * k)), x = new OffscreenCanvas(w, h).getContext("2d");
  x.fillStyle = "#fff";
  x.fillRect(0, 0, w, h);
  x.imageSmoothingQuality = "high";
  x.drawImage(src.bmp, pr.x, pr.y, pr.w, pr.h, 0, 0, w, h);
  const buf = x.getImageData(0, 0, w, h).data.buffer;
  return { buf, message: { buf, w, h, key: `${src.id}|${pr.x},${pr.y},${pr.w},${pr.h}`, enlarge: k, jpeg: +$("fn-jpeg").value, opts: lineOpts(), erased: erasedMasks(w, h) } };
}

let soon = 0;
/** A new picture (or crop): the engine starts on it before PRINT is pressed, unseen; PRINT then finds most of it done. */
export function drawAhead() {
  clearTimeout(soon);
  soon = setTimeout(() => {
    if (!state.src || state.busy) return;
    try {
      const { message, buf } = request();
      engine().postMessage({ id: ++requests, ahead: true, ...message }, [buf]);
    } catch (e) { console.warn("not drawn ahead:", e?.message || e); }
  }, 300);
}

/** quick: an option changed on the same picture. */
async function printPicture({ quick = false } = {}) {
  state.busy = true;
  updateButtons();
  $("gen").hidden = false;
  status("Preparing the image…");
  try {
    const { message, buf } = request();
    status("Finding the pen strokes…");
    const out = await askWorker(message, [buf]);
    status(quick ? "Redrawing…" : `Drawing ${(out.svg.match(/<path /g) || []).length} shapes into Desmos…`);
    await useSvg(out.svg, "Line model");
    const s = out.stats;
    showEngine(`${out.device === "webgpu" ? "GPU" : "CPU"} ${(out.ms / 1000).toFixed(1)} s`);
    drawnSize = [message.w, message.h];
    { const [w, h] = drawnSize, k = 20 / Math.max(w, h); state.eyes = (s.eyes || []).map(([x0, y0, x1, y1]) => [(x0 - w / 2) * k, (h / 2 - y1) * k, (x1 - w / 2) * k, (h / 2 - y0) * k]); }
    if (s.cuts) state.autoCuts = s.cuts; // the curve this drawing used (automatic or the user's)
    showToneCurve();
    status(`${s.strokes} ${s.exact ? "ink shapes" : "lines"}, ${state.exprs?.length ?? 0} equations.${state.erased.length ? " Deleted parts stay out (Cmd/Ctrl+Z: back)." : ""}`);
  } catch (e) {
    if (e.message === "stopped") { state.rerun = false; status("Stopped."); } else status(`Tracing failed: ${e.message}`, true);
  } finally {
    state.busy = false;
    updateButtons();
    // a key moved while this ran: draw once more with the newest settings
    if (state.rerun) { state.rerun = false; setTimeout(() => printPicture({ quick: true })); }
  }
}

$("run").onclick = () => {
  if (state.busy) return;
  if (state.src) return printPicture();
  status("Open an image first.", true);
  $("drop").focus();
};
$("stop").onclick = () => state.stop?.();
