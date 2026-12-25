"""Colour a clean line drawing many ways, so one generated line drawing gives many aligned training pairs.
Regions = white areas enclosed by the lines (lines dilated 1 px to close hairline gaps). Each region gets a colour
from a random palette (the background, touching the border, stays light); shading = a darker band on the side away
from a random light direction, plus a soft highlight. Lines are drawn black, in a darker version of the colour beside
them, or soft (painted style: only slightly darker than the colour beside them). The label is the drawing's own line
pixels, so it is exact. Usage: colourize.py LINES.png OUTDIR N [seed]"""
import sys, os
import numpy as np
from PIL import Image, ImageFilter
from scipy import ndimage

def palette(rng):
    base = rng.uniform(0, 1)
    cols = []
    for k in range(6):
        h = (base + rng.choice([0, 0.08, 0.5, 0.6, 0.3]) + rng.normal(0, 0.03)) % 1
        s = rng.uniform(0.15, 0.75); v = rng.uniform(0.35, 0.98)
        cols.append(hsv(h, s, v))
    skin = hsv(rng.uniform(0.04, 0.09), rng.uniform(0.12, 0.3), rng.uniform(0.9, 1.0))
    return [skin] + cols

def hsv(h, s, v):
    i = int(h * 6) % 6; f = h * 6 - int(h * 6); p, q, t = v * (1 - s), v * (1 - f * s), v * (1 - (1 - f) * s)
    return np.array([(v, t, p), (q, v, p), (p, v, t), (p, q, v), (t, p, v), (v, p, q)][i])

def colourize(lines_img, rng):
    g = np.asarray(lines_img.convert("L")).astype(np.float32) / 255
    line = g < 0.5
    walls = ndimage.binary_dilation(line, iterations=1)
    lab, n = ndimage.label(~walls)
    H, W = line.shape
    border = set(np.unique(np.concatenate([lab[0], lab[-1], lab[:, 0], lab[:, -1]]))) - {0}
    pal = palette(rng)
    sizes = ndimage.sum(np.ones_like(lab), lab, index=np.arange(n + 1))
    col = np.zeros((n + 1, 3))
    bg = np.array([1, 1, 1]) * rng.uniform(0.93, 1.0)
    for r in range(1, n + 1):
        if r in border: col[r] = bg
        elif sizes[r] < 60: col[r] = np.ones(3) if rng.random() < 0.6 else pal[rng.integers(len(pal))] * 0.4
        else: col[r] = pal[0] if rng.random() < 0.25 else pal[rng.integers(1, len(pal))]
    img = col[lab]
    # walls (line pixels and the 1 px around them) take the colour of the nearest region
    idx = ndimage.distance_transform_edt(walls, return_distances=False, return_indices=True)
    img = img[idx[0], idx[1]]
    labn = lab[idx[0], idx[1]]
    # shading: a band on the side away from the light, inside each non-background region
    ang = rng.uniform(0, 2 * np.pi); dx, dy = np.cos(ang), np.sin(ang); depth = rng.uniform(6, 22)
    shift = ndimage.shift(labn.astype(np.float32), (dy * depth, dx * depth), order=0, mode="nearest")
    shade = (shift != labn) & ~np.isin(labn, list(border))
    shade = ndimage.binary_opening(shade, iterations=2)
    k = rng.uniform(0.6, 0.85)
    img[shade] *= k
    if rng.random() < 0.5:  # soft highlight
        hl = (ndimage.shift(labn.astype(np.float32), (-dy * depth * 0.6, -dx * depth * 0.6), order=0, mode="nearest") != labn) & ~shade & ~np.isin(labn, list(border))
        img[hl] = img[hl] * 0.6 + 0.4
    # lines
    style = rng.choice(["black", "dark", "soft"], p=[0.45, 0.35, 0.2])
    a = np.clip(1 - g * 2, 0, 1)[..., None] if style != "soft" else np.clip(1 - g * 2, 0, 1)[..., None] * 0.9
    if style == "black": ink = np.zeros(3) + rng.uniform(0, 0.15)
    elif style == "dark": ink = img * rng.uniform(0.2, 0.45)
    else: ink = img * rng.uniform(0.55, 0.72)
    out = img * (1 - a) + ink * a
    if style == "soft" or rng.random() < 0.3:
        out = np.asarray(Image.fromarray((np.clip(out, 0, 1) * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(rng.uniform(0.4, 1.2)))) / 255
    return Image.fromarray((np.clip(out, 0, 1) * 255).astype(np.uint8)), style, (np.clip(img, 0, 1) * 255).astype(np.uint8)

if __name__ == "__main__":
    src, out, N = sys.argv[1], sys.argv[2], int(sys.argv[3])
    rng = np.random.default_rng(int(sys.argv[4]) if len(sys.argv) > 4 else 0)
    os.makedirs(out, exist_ok=True)
    L = Image.open(src)
    stem = os.path.basename(src).replace("-lines.png", "")
    for i in range(N):
        im, style, _ = colourize(L, rng)
        im.save(os.path.join(out, f"{stem}-c{i}-{style}.png"))
    print("ok", stem, N)
