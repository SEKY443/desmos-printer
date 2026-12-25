"""The page's classical line map (js/lines/model-input.js classicLineMap) in numpy, for training a model that gets it as an
extra input channel. Keep the two in step: tests/model-input.test.js covers the page side.

A pixel is line when it is clearly darker than its neighbourhood (adaptive threshold) or dark ink outright (darker than
the picture's darkest few per cent plus a margin), but dark ink only where it is about as thin as a line: deep inside a
big dark area (black hair) it is colour. Returns uint8 0-255 (h, w)."""
import numpy as np
from scipy import ndimage as nd


def _line_width(mask):
    """Median of 2 x distance-to-background over the mask's ridge (maskLineWidth in js/lines/model-input.js)."""
    if not mask.any():
        return 0.0
    d = nd.distance_transform_edt(mask)
    inner = d[1:-1, 1:-1]
    m = mask[1:-1, 1:-1] & (inner >= 0.5)
    nb = [d[:-2, 1:-1], d[2:, 1:-1], d[1:-1, :-2], d[1:-1, 2:]]
    ge = np.all([inner >= x for x in nb], axis=0)
    gt = np.any([inner > x for x in nb], axis=0) | (inner <= 1)
    v = 2 * inner[m & ge & gt]
    return float(np.sort(v)[len(v) >> 1]) if v.size else 0.0


def classic_line_map(rgb, r=None):
    """rgb: uint8 (h, w, 3). r: the window half-size (default as the page: 12 px per 1600 px of long edge)."""
    h, w = rgb.shape[:2]
    L = (0.299 * rgb[..., 0] + 0.587 * rgb[..., 1] + 0.114 * rgb[..., 2]) / 255.0
    r = r or max(1, round(12 * max(w, h) / 1600))
    # box mean over a (2r+1)^2 window clipped at the border, as the JS integral image
    S = np.pad(L, ((1, 0), (1, 0))).cumsum(0).cumsum(1)
    ys, xs = np.arange(h), np.arange(w)
    y0, y1 = np.maximum(0, ys - r), np.minimum(h, ys + r + 1)
    x0, x1 = np.maximum(0, xs - r), np.minimum(w, xs + r + 1)
    tot = S[y1][:, x1] - S[y0][:, x1] - S[y1][:, x0] + S[y0][:, x0]
    mean = tot / ((y1 - y0)[:, None] * (x1 - x0)[None, :])
    flat = np.sort(L.ravel())
    ink = min(0.42, float(flat[int(0.08 * (flat.size - 1))]) + 0.12)
    ink_mask = L < ink
    depth = nd.distance_transform_edt(ink_mask)
    reach = max(4.0, 0.75 * _line_width(ink_mask))
    absolute = np.where(depth <= reach, (ink - L) / 0.08 + 1, 0)
    v = np.maximum((mean - L - 0.06) / 0.12, absolute)
    return np.round(255 * np.clip(v, 0, 1)).astype(np.uint8)
