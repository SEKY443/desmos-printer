// Compare the rendered SVG with the image the model saw, and find the regions that differ most.
// Pure functions on RGBA arrays of the same size (no DOM), unit-tested under node.

/**
 * A pixel counts as wrong when no pixel within `slack` px in the other image is within `tol` (RGB distance),
 * so 1-2 px edge shifts are forgiven. Returns { match (0-1), cells: [{ x, y, w, h, wrong }], grid: [cols, rows] }
 * where `wrong` is the fraction of wrong pixels in each cell of `cell` x `cell` pixels.
 */
export function diffImages(ref, gen, w, h, { tol = 60, slack = 1, cell = 16 } = {}) {
  if (ref.length !== w * h * 4 || gen.length !== w * h * 4) throw new Error("size mismatch");
  const t2 = tol * tol;
  const close = (a, i, b, j) => {
    const dr = a[i] - b[j], dg = a[i + 1] - b[j + 1], db = a[i + 2] - b[j + 2];
    return dr * dr + dg * dg + db * db <= t2;
  };
  // wrong if the generated pixel matches nothing nearby in the reference, or the reverse
  const nearMatch = (a, b, x, y) => {
    const i = 4 * (y * w + x);
    for (let dy = -slack; dy <= slack; dy++) {
      const yy = y + dy;
      if (yy < 0 || yy >= h) continue;
      for (let dx = -slack; dx <= slack; dx++) {
        const xx = x + dx;
        if (xx >= 0 && xx < w && close(a, i, b, 4 * (yy * w + xx))) return true;
      }
    }
    return false;
  };
  const cols = Math.ceil(w / cell), rows = Math.ceil(h / cell);
  const wrongPer = new Uint32Array(cols * rows), totalPer = new Uint32Array(cols * rows);
  let wrong = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const c = Math.floor(y / cell) * cols + Math.floor(x / cell);
      totalPer[c]++;
      if (!nearMatch(gen, ref, x, y) || !nearMatch(ref, gen, x, y)) { wrongPer[c]++; wrong++; }
    }
  }
  const cells = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const k = r * cols + c;
      cells.push({ x: c * cell, y: r * cell, w: Math.min(cell, w - c * cell), h: Math.min(cell, h - r * cell), wrong: wrongPer[k] / totalPer[k] });
    }
  }
  return { match: 1 - wrong / (w * h), cells, grid: [cols, rows] };
}

/** Cells worth flagging: clearly wrong, ignoring lone cells (keep a cell if a neighbour is also wrong). */
export function flaggedCells(result, { threshold = 0.35 } = {}) {
  const [cols, rows] = result.grid;
  const bad = result.cells.map((c) => c.wrong >= threshold);
  return result.cells.filter((c, k) => {
    if (!bad[k]) return false;
    const r = Math.floor(k / cols), col = k % cols;
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      if (!dr && !dc) continue;
      const rr = r + dr, cc = col + dc;
      if (rr >= 0 && rr < rows && cc >= 0 && cc < cols && bad[rr * cols + cc]) return true;
    }
    return false;
  });
}

/** Ray-casting point-in-polygon; poly is [[x, y], ...]. */
export function pointInPolygon(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Share of a box [x, y, w, h] inside the polygon, estimated on a 5 x 5 grid of points. */
export function boxInside(box, poly) {
  let n = 0;
  for (let i = 0; i < 5; i++) for (let j = 0; j < 5; j++) {
    if (pointInPolygon(box[0] + (box[2] * (i + 0.5)) / 5, box[1] + (box[3] * (j + 0.5)) / 5, poly)) n++;
  }
  return n / 25;
}
