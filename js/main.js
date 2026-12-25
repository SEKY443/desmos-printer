// Desmos Printer's page: a picture becomes a drawing (worker.js), the drawing becomes Desmos equations (desmos/), shown
// on our own graph screen. Each part of the page sets up its own keys when it is loaded:
import { $, state, updateButtons, DEBUG } from "./page/state.js";
import { useSvg } from "./page/screen.js";
import { runCompare } from "./page/check.js";
import { openShared } from "./page/outputs.js";
import "./page/picture.js";
import { loadModels } from "./page/draw.js";
import "./page/tone-curve.js";
import "./page/selection.js";

// keys never leave the keypad (the layout must not move): a key the page hides only dims and stops taking input
for (const id of ["stop", "crop-reset", "crop-bar"]) {
  const el = $(id), sync = () => { el.inert = el.hidden; };
  new MutationObserver(sync).observe(el, { attributes: true, attributeFilter: ["hidden"] });
  sync();
}

// what an earlier version (an AI engine) left in this browser goes: 2.5 GB of weights, its settings
if ("caches" in window) caches.delete("transformers-cache").catch(() => {});
try { for (const k of ["dp-auto-restart", "dp-warn-repeat", "dp-line-model"]) localStorage.removeItem(k); sessionStorage.removeItem("dp-partial"); } catch { /* storage is off */ }

if (DEBUG) window.__dp = { state, useSvg, runCompare }; // ?debug: hooks for automated tests
if (location.hash.startsWith("#svg=")) openShared(); // (somebody's drawing, only looked at: no 50 MB of models)
else loadModels();
updateButtons();
