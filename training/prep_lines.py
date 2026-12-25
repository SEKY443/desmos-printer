"""Turn clean line drawings (black lines on white, e.g. generated original characters) into training samples for
train.py --pairs: each drawing is coloured N ways by colourize.py (exactly aligned, since the lines are the drawing's
own), and saved like prep_svg.py, except that each colouring has its own fill: inputs (N colourings), fills (each
colouring without its lines), stroke, centre, width.

usage: python prep_lines.py OUT_DIR N lines.png [lines.png ...]
"""
import os
import sys

import numpy as np
from PIL import Image
from scipy import ndimage

from colourize import colourize


def centreline(stroke):
    """The ridge of the line pixels: where the distance to the paper is a local maximum (no thinning library)."""
    d = ndimage.distance_transform_edt(stroke)
    return stroke & (d >= ndimage.maximum_filter(d, 3) - 0.5) & (d > 0), d


def line_pixels(g):
    """The drawn lines of a grey drawing (0 = ink). Half dark alone turns a line thinner than a pixel, or one drawn lightly,
    into dashes (417 pieces a picture instead of about 100: V10 to V18 learnt broken lines from that): the crest of fainter
    ink that goes on from a line belongs to it too."""
    dark, s = g < 128, ndimage.gaussian_filter(g.astype(np.float32), 0.7)
    crest = np.zeros_like(dark)
    for dy, dx in ((0, 1), (1, 0), (1, 1), (1, -1)):  # darker than both sides, in some direction
        a, b = np.roll(s, (dy, dx), (0, 1)), np.roll(s, (-dy, -dx), (0, 1)); far = np.maximum(np.roll(s, (3 * dy, 3 * dx), (0, 1)), np.roll(s, (-3 * dy, -3 * dx), (0, 1)))
        crest |= (s <= a) & (s <= b) & (far - s > 18)
    faint = crest & (g < 225)
    lab, n = ndimage.label(dark | faint, np.ones((3, 3)))
    core = np.bincount(lab[dark], minlength=n + 1); core[0] = 0
    return dark | (faint & (core[lab] >= 6))


def main(out, n, files):
    os.makedirs(out, exist_ok=True)
    rng = np.random.default_rng(12345)
    for path in files:
        L = Image.open(path).convert("L")
        g = np.asarray(L)
        stroke = line_pixels(g)
        centre, d = centreline(stroke)
        width = (2 * d).astype(np.float32) * centre
        inputs, fills = [], []
        for _ in range(n):
            im, style, fill = colourize(L, rng)
            inputs.append(np.asarray(im.convert("RGB")))
            fills.append(fill)
        stem = os.path.basename(os.path.dirname(path)) + "_" + os.path.basename(path).replace("-lines.png", "")
        np.savez_compressed(os.path.join(out, f"{stem}-col.npz"), inputs=np.stack(inputs), fills=np.stack(fills),
                            stroke=stroke.astype(np.uint8), centre=centre.astype(np.uint8), width=width)
        print("ok", path, flush=True)


if __name__ == "__main__":
    main(sys.argv[1], int(sys.argv[2]), sys.argv[3:])
