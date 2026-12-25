// Desmos Printer injector for https://www.desmos.com/calculator. The Desmos Printer page copies this whole file
// plus a final `DesmosPrinterInject.start("<site url>")` call; the user pastes that into the DevTools console.
// Pasting (instead of loading it with <script src>) means desmos.com never fetches anything from our site, so it
// also works when the site is plain http on localhost (Safari blocks that as mixed content).
// It opens Desmos Printer in a popup and draws whatever that popup sends into the open graph; the user then clicks
// Save in Desmos. Classic script, no modules; also loaded by the unit tests.
(function (global) {
  "use strict";

  const KEYS = ["id", "type", "folderId", "latex", "color", "label", "showLabel", "labelSize", "labelOrientationKey",
    "pointOpacity", "pointSize", "lineOpacity", "lineWidth", "fillOpacity", "parametricDomain", "hidden", "collapsed", "title"];

  /**
   * Validate a message from the popup and rebuild it from allowed fields only. Returns null if it is not a
   * Desmos Printer drawing: every id starts with "dp", only expressions and folders, bounded sizes.
   */
  function sanitizeDraw(m) {
    if (!m || typeof m !== "object" || m.type !== "desmos-printer:draw" || !Array.isArray(m.expressions)) return null;
    if (m.expressions.length > 50000) return null;
    const out = [];
    let size = 0;
    for (const e of m.expressions) {
      if (!e || typeof e !== "object" || typeof e.id !== "string" || !/^dp[A-Za-z0-9]{0,24}$/.test(e.id)) return null;
      if (e.type !== undefined && e.type !== "expression" && e.type !== "folder") return null;
      if (e.latex !== undefined && typeof e.latex !== "string") return null;
      if (e.folderId !== undefined && (typeof e.folderId !== "string" || !/^dp/.test(e.folderId))) return null;
      const o = {};
      for (const k of KEYS) {
        const v = e[k];
        if (v === undefined) continue;
        if (k === "parametricDomain") {
          if (!v || typeof v.min !== "string" || typeof v.max !== "string" || !/^-?[\d.]+$/.test(v.min + v.max)) return null;
          o[k] = { min: v.min, max: v.max };
        } else if (["string", "number", "boolean"].includes(typeof v)) {
          o[k] = v;
          size += String(v).length;
        } else return null;
      }
      out.push(o);
    }
    if (size > 20e6) return null;
    const b = m.bounds;
    const bounds = b && ["left", "right", "bottom", "top"].every((k) => Number.isFinite(b[k])) && b.right > b.left && b.top > b.bottom
      ? { left: b.left, right: b.right, bottom: b.bottom, top: b.top } : null;
    return { expressions: out, bounds, fit: m.fit === true };
  }

  /** The API's setExpressions ignores folderId, but calculator states keep it: move our items into their folders. */
  function putInFolders(C, exprs) {
    const want = new Map(exprs.filter((e) => e.folderId).map((e) => [e.id, e.folderId]));
    const collapse = new Set(exprs.filter((e) => e.type === "folder" && e.collapsed).map((e) => e.id));
    if (!want.size && !collapse.size) return;
    const st = C.getState();
    let changed = false;
    for (const e of st.expressions.list) {
      const f = want.get(e.id);
      if (f && e.folderId !== f) { e.folderId = f; changed = true; }
      if (collapse.has(e.id) && !e.collapsed) { e.collapsed = true; changed = true; } // also ignored by setExpressions
    }
    if (changed) C.setState(st, { allowUndo: true });
  }

  function draw(C, D, m) {
    const old = C.getExpressions().filter((e) => /^dp/.test(e.id)).map((e) => ({ id: e.id }));
    if (old.length) C.removeExpressions(old);
    C.setExpressions(m.expressions.map((e) => {
      if (!e.labelOrientationKey) return e;
      const { labelOrientationKey, ...rest } = e;
      return { ...rest, labelOrientation: D.LabelOrientations[labelOrientationKey] || D.LabelOrientations.DEFAULT };
    }));
    putInFolders(C, m.expressions);
    if (m.fit && m.bounds) {
      // keep x and y units equal for the current graph size so circles stay round
      const p = C.graphpaperBounds.pixelCoordinates, a = p.width / p.height, b = m.bounds;
      const cx = (b.left + b.right) / 2, cy = (b.top + b.bottom) / 2;
      const W = Math.max(b.right - b.left, (b.top - b.bottom) * a), H = W / a;
      C.setMathBounds({ left: cx - W / 2, right: cx + W / 2, bottom: cy - H / 2, top: cy + H / 2 });
    }
  }

  function start(siteUrl) {
    const C = global.Calc, D = global.Desmos;
    if (!C || !D || global.location.origin !== "https://www.desmos.com") {
      console.warn("[Desmos Printer] Run this on https://www.desmos.com/calculator");
      return;
    }
    // the site this script was loaded from is the only one allowed to send drawings
    // the only site allowed to send drawings: the one that produced this snippet
    let site;
    try { site = new URL(".", siteUrl).href; } catch { console.warn("[Desmos Printer] Missing site URL"); return; }
    if (!/^https?:$/.test(new URL(site).protocol)) return;
    const origin = new URL(site).origin;
    const px = C.graphpaperBounds.pixelCoordinates;
    const url = `${site}?desmos=1&w=${Math.round(px.width)}&h=${Math.round(px.height)}`;
    const open = () => {
      const w = global.__dpWin;
      if (w && !w.closed) { w.focus(); return true; }
      global.__dpWin = global.open(url, "desmos-printer", "popup,width=480,height=900");
      return !!global.__dpWin;
    };
    if (!open()) {
      // the script loads asynchronously, so the browser may not count it as a click: offer a real button
      let b = document.getElementById("desmos-printer-open");
      if (!b) {
        b = document.createElement("button");
        b.id = "desmos-printer-open";
        b.type = "button";
        b.textContent = "Open Desmos Printer";
        b.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:2147483647;padding:8px 14px;border-radius:8px;"
          + "border:1px solid #2f6fdb;background:#2f6fdb;color:#fff;font:14px system-ui,sans-serif;cursor:pointer";
        b.onclick = () => { if (open()) b.remove(); };
        document.body.append(b);
      }
      console.info("[Desmos Printer] Click the \"Open Desmos Printer\" button at the bottom right.");
    }
    if (global.__dpListener) global.removeEventListener("message", global.__dpListener);
    global.__dpListener = (ev) => {
      if (ev.origin !== origin || ev.source !== global.__dpWin) return; // only our site, only the window we opened
      const m = sanitizeDraw(ev.data);
      if (m) draw(C, D, m);
    };
    global.addEventListener("message", global.__dpListener);
    console.info("[Desmos Printer] Connected. Convert an image in the popup; click Save here to keep the drawing.");
  }

  global.DesmosPrinterInject = { sanitizeDraw, start };
})(globalThis);
