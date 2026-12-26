// What the drawing can be taken away as: the Desmos state, a share link, an SVG file, a time-lapse video.
import { $, state, status, updateButtons } from "./state.js";
import { useSvg, drawInDesmos } from "./screen.js";
import { desmosState, stateText } from "../desmos/desmos-state.js";
import { encodeShare, decodeShare } from "./share-link.js";

for (const id of ["o-fill", "o-stroke", "o-text"]) $(id).onchange = () => state.svg && drawInDesmos(state.svg, { fit: false }).catch((e) => status(e.message, true));
$("o-grid").onchange = () => state.view?.setGrid($("o-grid").checked);

const timers = new WeakMap();
function report(button, ok, okText = "Copied") {
  const tip = button.nextElementSibling;
  clearTimeout(timers.get(button));
  tip.textContent = "";
  requestAnimationFrame(() => (tip.textContent = ok ? okText : "Copy failed"));
  timers.set(button, setTimeout(() => (tip.textContent = ""), 2000));
}

// Copy synchronously inside the click (no await before writeText): browsers may refuse clipboard writes that
// happen after an async gap. If the write is still refused, show the text selected so Cmd/Ctrl+C works.
function copyOrShow(button, text, okText, label) {
  navigator.clipboard.writeText(text).then(
    () => { report(button, true, okText); $("manual-copy").hidden = true; },
    () => {
      report(button, false);
      const box = $("manual-copy");
      box.hidden = false;
      $("manual-copy-label").textContent = `${label}: press Cmd/Ctrl+C to copy`;
      const field = $("manual-copy-text");
      field.value = text;
      field.focus();
      field.select();
    });
}
$("copy-state").onclick = (e) => {
  if (!state.exprs) return status("Print a picture first.", true);
  // plain state JSON: pasted into the equation list on desmos.com/calculator, Desmos loads it as the whole graph
  copyOrShow(e.currentTarget, stateText(desmosState(state.exprs, state.view.viewport())), "Copied", "Drawing");
  status("Copied. Now paste it into an empty line on desmos.com.");
};
$("copy-link").onclick = (e) => {
  if (!state.shareUrl) return status(state.shareError || "The link is not ready yet, try again in a moment.", true);
  copyOrShow(e.currentTarget, state.shareUrl, "Link copied", "Share link");
  status("Link copied. It opens this drawing on this page.");
};
export async function prepareShareUrl(svgText) {
  state.shareUrl = null;
  state.shareError = null;
  try {
    const url = `${location.origin}${location.pathname}#svg=${await encodeShare(svgText)}`;
    if (state.svg !== svgText) return; // a newer SVG arrived meanwhile
    if (url.length > 1_500_000) state.shareError = "This SVG is too large for a share link; download it instead.";
    else state.shareUrl = url;
  } catch (e) {
    state.shareError = `Could not build a share link: ${e.message}`;
  }
}
$("dl-svg").onclick = () => {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([state.svg], { type: "image/svg+xml" }));
  a.download = "desmos-printer.svg";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};

let timelapseUrl = null;
async function recordTimelapse() {
  if (state.makingVideo) return;
  if (!state.view?.items.length) return status("Print a picture first.", true);
  const { makeGraphTimelapse, timelapseSupported } = await import("./timelapse.js");
  if (!timelapseSupported()) { status("This browser cannot record a time-lapse video.", true); return; }
  state.makingVideo = true; updateButtons();
  // stop and drop the previous video first: a looping video keeps decoding while the next one is made
  const v = $("timelapse-video");
  v.pause(); v.removeAttribute("src"); v.load();
  $("timelapse-out").hidden = true;
  $("video-opts").hidden = false;
  if (timelapseUrl) { URL.revokeObjectURL(timelapseUrl); timelapseUrl = null; }
  status("Making the time-lapse video… 0 %");
  let blob, ext, seconds;
  try {
    // the screen as it is now: its pieces (with edits and the option keys) and its grid
    // (framed to the whole drawing, not the screen's current zoom)
    ({ blob, ext, seconds } = await makeGraphTimelapse(state.view, { ...videoOptions(), onProgress: (p) => status(`Making the time-lapse video… ${Math.round(100 * p)} %`) }));
  } catch (e) {
    status(`The video failed: ${e.message}`, true);
    $("video-opts").hidden = true;
    return;
  } finally {
    state.makingVideo = false; updateButtons();
  }
  if (state.videoAgain) { state.videoAgain = false; return recordTimelapse(); }
  if (!videoLength) { $("v-length").value = seconds; $("v-length").dispatchEvent(new Event("input")); } // the length it chose
  timelapseUrl = URL.createObjectURL(blob);
  // no player controls over the picture: it loops on its own (muted), a click pauses or plays it
  v.src = timelapseUrl;
  v.onclick = () => (v.paused ? v.play() : v.pause());
  v.play().catch(() => {}); // a browser that refuses autoplay shows the first frame; a click starts it
  // Save: a download of the video (a temporary link, clicked; same button style as Close)
  $("timelapse-save").onclick = () => Object.assign(document.createElement("a"), { href: timelapseUrl, download: `desmos-printer-timelapse.${ext}` }).click();
  $("timelapse-out").hidden = false;
  $("timelapse-close").onclick = () => { $("timelapse-video").pause(); $("timelapse-out").hidden = $("video-opts").hidden = true; };
  status(`Time-lapse video ready (${(blob.size / 1e6).toFixed(1)} MB, ${ext.toUpperCase()}).`);
}
$("make-video").onclick = recordTimelapse;
// the video's options (on the green screen): the video is made again with them; once more when one moves meanwhile
function videoOptions() {
  const functions = $("v-functions").checked;
  for (const id of ["v-pace", "v-rows"]) $(id).closest(".dial").hidden = !functions;
  return { seconds: videoLength ? +$("v-length").value : 0, lead: +$("v-lead").value, equations: functions ? state.exprs : null, pace: +$("v-pace").value, rows: +$("v-rows").value, eyes: state.eyes };
}
let videoLength = false; // the Length dial was turned (else: by the number of pieces)
for (const id of ["v-functions", "v-length", "v-lead", "v-pace", "v-rows"]) $(id).onchange = () => {
  if (id === "v-length") videoLength = true;
  videoOptions();
  if (state.makingVideo) state.videoAgain = true; else recordTimelapse();
};

// a share link carries the drawing in its #svg= part
export async function openShared() {
  const m = location.hash.match(/^#svg=([A-Za-z0-9_-]+)$/);
  if (!m) return;
  try {
    await useSvg(await decodeShare(m[1]), "Shared SVG");
  } catch (e) {
    status(`Share link: ${e.message}`, true);
  }
}
window.addEventListener("hashchange", openShared);
