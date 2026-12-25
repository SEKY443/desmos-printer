// The EYE DETAIL switch: with Hatch, Tone or lines only the eyes keep their colour blocks, under the lines like all colour.
// They are made as Colour makes its blocks (flat.js), only from the picture at its full size: an eye is small.
//   eyeWindow(box, w, h) -> [x0, y0, x1, y1], the part of the picture to colour for an eye (with some of what is round it)
//   eyeColours(svg, box, x, y) -> the paths of svg (the colour blocks of a part whose corner is x, y) that belong to the eye
//   box: [x0, y0, x1, y1] in picture px

const PAD = 0.1; // a block of the eye lies in its box, grown by this share: skin and hair run on out of it

export function eyeWindow(box, w, h) {
  const px = 0.5 * (box[2] - box[0]), py = 0.5 * (box[3] - box[1]);
  return [Math.max(0, Math.floor(box[0] - px)), Math.max(0, Math.floor(box[1] - py)), Math.min(w, Math.ceil(box[2] + px)), Math.min(h, Math.ceil(box[3] + py))];
}

export function eyeColours(svg, box, x = 0, y = 0) {
  const bw = box[2] - box[0], bh = box[3] - box[1], cx = (box[0] + box[2]) / 2, cy = (box[1] + box[3]) / 2;
  let out = "";
  for (const [, d, fill] of svg.matchAll(/<path d="([^"]*)" fill="([^"]*)"/g)) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const moved = d.replace(/(-?[\d.]+) (-?[\d.]+)/g, (_, a, b) => {
      const X = +a + x, Y = +b + y;
      x0 = Math.min(x0, X); x1 = Math.max(x1, X); y0 = Math.min(y0, Y); y1 = Math.max(y1, Y);
      return `${+X.toFixed(1)} ${+Y.toFixed(1)}`;
    });
    if (x0 < box[0] - PAD * bw || x1 > box[2] + PAD * bw || y0 < box[1] - PAD * bh || y1 > box[3] + PAD * bh) continue;
    // a scrap of skin or hair in a corner of the box is not the eye: that is as round as its lids
    if (Math.hypot(((x0 + x1) / 2 - cx) / bw, ((y0 + y1) / 2 - cy) / bh) > 0.4) continue;
    out += `<path d="${moved}" fill="${fill}" data-ink="1"/>`; // data-ink: it stays when Fills is off, like solid black
  }
  return out;
}
