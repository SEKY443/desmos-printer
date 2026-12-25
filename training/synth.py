"""Synthetic training data for the stroke/fill decomposition model.

Each sample is a small drawing made the way an illustrator works: flat colour blocks (some with a shadow block
inside), then pen strokes on top (curves, straight lines, hatching, partial outlines of blocks), each stroke with a
tapered width. Because we draw it, the answers are exact:
  fill    - the colour layer alone (what the picture looks like with every stroke removed)
  centre  - 1 on each stroke's centreline (1 px)
  width   - the stroke width in px at centreline pixels (0 elsewhere)
  stroke  - 1 where a stroke covers the pixel (strokes, not filled blocks)
The input is the finished drawing, degraded like a web image (resampling, blur, JPEG, noise).

usage: python3 -I synth.py <out dir> <count> [seed]      -> <out>/<i>.npz  (input, fill, centre, width, stroke)
       python3 -I synth.py --sheet <out.png> [seed]        -> a contact sheet of 6 samples for checking by eye
"""
import io
import math
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFilter
from scipy import ndimage

import os

S = int(os.environ.get("SYNTH_S", "256"))  # output (crop) size; the line-art model trains on larger crops for more context
V2 = os.environ.get("SYNTH_V") in ("2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12", "13")  # v2: gradients, light strokes on dark blocks, pointed hair-clump blocks, wider strokes
V3 = os.environ.get("SYNTH_V") in ("3", "4", "5", "6", "7", "8", "9", "10", "11", "12", "13")  # v3 = v2 + screentone / hatching tone blocks (labelled as their flat average colour)
V4 = os.environ.get("SYNTH_V") in ("4", "5", "6", "7", "8", "9", "10", "11", "12", "13")  # v4 = v3 + pen scribble clusters (dense short thin strokes) and soft-edged brush lines
V5 = os.environ.get("SYNTH_V") in ("5", "6", "7", "8", "9", "10", "11", "12", "13")  # v5 = v4 + outlined ribbon strands (two thin parallel lines, paper between, meeting at the tips)
V6 = os.environ.get("SYNTH_V") in ("6", "7", "8", "9", "10", "11", "12", "13")  # v6 = v5 + soft-edged shading/highlight blocks (colour layer, never lines) and bold 6-14 px outlines
V7 = os.environ.get("SYNTH_V") in ("7", "8", "9", "10", "11", "12", "13")  # v7 = v6 + paper grain / watercolour bloom / granulation on the INPUT only (labels stay flat, no lines)
V8 = os.environ.get("SYNTH_V") in ("8", "9", "10", "11", "12", "13")  # v8 = v7 + soft colour bands along hair flow (highlight / shadow / tinted reflections) and soft blush, all colour (fill), never lines
V9 = os.environ.get("SYNTH_V") in ("9", "10", "11", "12", "13")  # v9 = v8 + LINES the model drew as grey fill: dense hair-strand bundles (some pencil-grey), eyelash fans, dense hand hatching; regular line-hatching tone is no longer a fill (dot tone still is)
V10 = os.environ.get("SYNTH_V") in ("10", "11", "12", "13")  # v10 = v9 for the line-art model: log-spread widths 0.7-14 px, colour-trace lines (a darker shade of the colour under them), more colour-only boundaries (fewer outlines, more inner shading blocks); sample() also returns the soft line coverage "alpha"
V11 = os.environ.get("SYNTH_V") in ("11", "12", "13")  # v11 = v10 + anime eyes (dark gradient iris, pupil, white highlights: colour, never line; only the lid and sometimes the iris rim are lines) and watercolour wet edges (a darker soft rim inside a colour area: colour, never line)
V12 = os.environ.get("SYNTH_V") in ("12", "13")  # v12 = v11 + watercolour / dry-brush texture: many short faint soft streaks inside a colour area, one direction, only a little darker than the area: colour, never line (real lines have clearly more contrast)
V13 = os.environ.get("SYNTH_V") == "13"  # v13 = v12 + whole anime heads built by real line-art rules (MediBang / Clip Studio tutorials, 2026-12-07): holding line 1.25-1.6x inner lines, detail lines thinner, iri-nuki tapers, lash band heaviest, lower lid thin, iris/pupil/highlights colour, hair clumps meeting at tips, thinner on the light side
# ink areas (any version, on with SYNTH_INKFILL=1): big areas in the ink colour (black hair, a dark coat) whose outline is
# drawn in the same ink. The outline merges into the area on one side and shows against the lighter colour on the
# other, and it is labelled as a line (the old visibility rule would drop it); blocks of nearly the ink colour get the
# same outline. Without this the model never learns that the edge of a black area is a line
INKFILL = os.environ.get("SYNTH_INKFILL") == "1"
# bold lines (any version, on with SYNTH_BOLD=1): sticker / chibi outlines and graphic frames 6-16 px wide, in the ink or
# in a colour (brown, a saturated yellow ring), labelled as LINES. Added after the ink-area run (2026-12-15): with ink
# areas but no bold lines the model took thick coloured outlines for colour blocks and dropped them (test set: a chibi
# with brown 10 px outlines lost them, a yellow ring frame vanished). A line is long and of even width, an ink area a blob
BOLD = os.environ.get("SYNTH_BOLD") == "1"
# anime eyes (any version, on with SYNTH_EYES=1): eye white, iris (dark top grading lighter), pupil and highlights are
# COLOUR; the upper lid band with its lashes and outer flick, the lower lid, the crease and a closed (winking) lid are
# LINES. The upper lid band is a thick comb-like stroke, often merging into the dark iris top: the model must learn
# that it is line and the round iris under it is not
EYES = os.environ.get("SYNTH_EYES") == "1"
# painted darks (on with SYNTH_SOFTDARK=1): soft-edged dark masses (painted hair, shadows), soft dark strands and bokeh
# discs, all COLOUR. Added 2026-12-15: with ink areas and bold lines the model took the dark hair and shadows of painted
# pictures for thick lines (black blobs). A drawn line has a crisp edge; these fade out over several px
SOFTDARK = os.environ.get("SYNTH_SOFTDARK") == "1"
# striped / patterned backgrounds (on with SYNTH_STRIPES=1): regular soft stripes or dots behind everything, COLOUR
# (both models drew a pastel striped background as rows of lines)
STRIPES = os.environ.get("SYNTH_STRIPES") == "1"
# share of samples drawn as plain SYNTH_V data with every optional extra off (SYNTH_PLAIN=0.5): keeps the old skills when
# fine-tuning a model on the extras
PLAIN = float(os.environ.get("SYNTH_PLAIN", "0"))
# colour-trace lines (any version, on with SYNTH_COLTRACE=1): a line in a darker shade of the colour under it (hair strands
# drawn in deep red on red hair), still a LINE. V3 dropped such strands (test set F37); before only v10+ had them
COLTRACE = os.environ.get("SYNTH_COLTRACE") == "1"
# widest bold line (px, with SYNTH_BOLD): thick black lines up to this are LINES, not ink areas (V3 drew a 12 px black
# harness as two edges)
BOLDMAX = float(os.environ.get("SYNTH_BOLDMAX", "16"))
# thin ink blocks (SYNTH_THININK=24): a block in the ink colour no thicker than this (px, 2 x its widest inscribed radius)
# is a thick LINE (its whole body, centreline and width labelled), not an ink area with only its outline as line. With
# INKFILL every near-ink block was area + outline, so the model drew a 15 px black strap as two edges (C18)
THININK = float(os.environ.get("SYNTH_THININK", "0"))
# BGPAT (0-1): in this share of the samples the paper carries a regular pattern that is never a line: ruled notebook
# lines (with a margin), grid paper, manga screentone dots, or scan-line bands. It is laid over the picture AND its
# fill (the labels stay as they are), so the model learns to leave printed / paper patterns out of the line art (a
# notebook drawing came out covered in its ruled lines, a screentone background as a field of dashes)
BGPAT = float(os.environ.get("SYNTH_BGPAT", "0"))
# pencil shading (SYNTH_PENCIL = share of colour blocks, e.g. 0.3): a block shaded the way a pencil drawing is, with many
# thin, short, light graphite strokes in one direction (sometimes crossed) over a little grain. COLOUR, never line: the
# label keeps the block's average colour. A drawn contour stays darker, longer and on its own (real pencil drawings:
# Q14, Q15, Q16, C15, where the line model drew the shading as lines)
PENCIL = float(os.environ.get("SYNTH_PENCIL", "0"))
# tone-on-tone strands (SYNTH_STRANDS = share of samples, e.g. 0.35): bundles of fine, near-parallel hair strands that meet
# at a tip, in a shade close to the colour under them. LINES. Strokes nearer than 90 (summed over R, G, B) to the colour
# under them are left out everywhere else, so no model had ever seen such strands (V10 missed 4-33 % of the line length
# of one test set of SVG characters, nearly all of it there); here they go down to 36, still plainly visible
STRANDS = float(os.environ.get("SYNTH_STRANDS", "0"))
# lifted lines (SYNTH_LIFT = share of samples, e.g. 0.6): the pen goes light or leaves the paper for a moment and goes on with
# the same line. The label is the whole line. Until V18 a line was either plainly visible or not there at all, so the model
# let go of a line wherever it grew faint: about half of the breaks in hair on real pictures (2026-12-25)
LIFT = float(os.environ.get("SYNTH_LIFT", "0"))
K = 3  # supersampling for anti-aliasing


def palette(rng):
    """Anime-like colours: skins, hair darks, pastels, saturated accents."""
    kind = rng.random()
    if kind < 0.25:
        return tuple(int(v) for v in rng.uniform([230, 200, 180], [255, 235, 220]))  # skin
    if kind < 0.45:
        v = rng.uniform(10, 70)
        return tuple(int(np.clip(v + rng.uniform(-10, 25), 0, 255)) for _ in range(3))  # dark hair / clothes
    if kind < 0.8:
        return tuple(int(v) for v in rng.uniform(150, 250, 3))  # pastel
    return tuple(int(v) for v in rng.uniform(0, 255, 3))  # anything


def shade(c, rng):
    f = rng.uniform(0.6, 0.85)
    return tuple(int(v * f) for v in c)


def blob(rng, cx, cy, r):
    """A smooth closed shape: radius as a few random Fourier terms."""
    n = 64
    t = np.linspace(0, 2 * np.pi, n, endpoint=False)
    rad = np.ones(n)
    for k in range(2, 6):
        rad += rng.uniform(-0.25, 0.25) / k * np.cos(k * t + rng.uniform(0, 2 * np.pi))
    sx, sy = rng.uniform(0.5, 1.5, 2)
    a = rng.uniform(0, np.pi)
    x, y = r * rad * sx * np.cos(t), r * rad * sy * np.sin(t)
    return np.stack([cx + x * np.cos(a) - y * np.sin(a), cy + x * np.sin(a) + y * np.cos(a)], 1)


def rect(rng, cx, cy, r):
    w, h, a = r * rng.uniform(0.5, 1.6), r * rng.uniform(0.5, 1.6), rng.uniform(0, np.pi) if rng.random() < 0.4 else 0
    p = np.array([[-w, -h], [w, -h], [w, h], [-w, h]])
    R = np.array([[np.cos(a), -np.sin(a)], [np.sin(a), np.cos(a)]])
    return p @ R.T + [cx, cy]


def clump(rng, cx, cy, r):
    """A hair clump: a thick curved shape with a pointed tip (a filled block, never a stroke)."""
    c = bezier(rng, (cx, cy), r * rng.uniform(1.5, 3))
    c = resample(c, 1.0)
    n = len(c)
    t = np.linspace(0, 1, n)
    half = r * rng.uniform(0.15, 0.35) * (1 - t) ** rng.uniform(0.6, 1.5) + 0.3
    d = np.gradient(c, axis=0)
    nrm = np.stack([-d[:, 1], d[:, 0]], 1) / (np.hypot(d[:, 0], d[:, 1])[:, None] + 1e-9)
    return np.concatenate([c + nrm * half[:, None], (c - nrm * half[:, None])[::-1]])


def bezier(rng, p0=None, length=None):
    """A cubic curve, hair-strand like: mostly smooth, sometimes S-shaped."""
    L = length or rng.uniform(20, 160)
    p0 = np.array(p0 if p0 is not None else rng.uniform(0, S, 2))
    a = rng.uniform(0, 2 * np.pi)
    p3 = p0 + L * np.array([np.cos(a), np.sin(a)])
    bend = rng.uniform(-0.5, 0.5, 2) * L
    n = np.array([-np.sin(a), np.cos(a)])
    p1 = p0 + (p3 - p0) / 3 + n * bend[0]
    p2 = p0 + 2 * (p3 - p0) / 3 + n * bend[1]
    t = np.linspace(0, 1, max(8, int(L)))[:, None]
    return (1 - t) ** 3 * p0 + 3 * (1 - t) ** 2 * t * p1 + 3 * (1 - t) * t ** 2 * p2 + t ** 3 * p3


def resample(pts, step=0.5):
    d = np.r_[0, np.cumsum(np.hypot(*np.diff(pts, axis=0).T))]
    if d[-1] < 1:
        return pts
    s = np.arange(0, d[-1], step)
    return np.stack([np.interp(s, d, pts[:, 0]), np.interp(s, d, pts[:, 1])], 1)


def profile(rng, n, w):
    """Pen pressure: tapered ends (most strokes), sometimes even width."""
    t = np.linspace(0, 1, n)
    if rng.random() < 0.25:
        return np.full(n, w)
    a, b = rng.uniform(0.05, 0.45, 2)
    p = np.minimum(1, np.minimum(t / a, (1 - t) / b))
    return w * (0.25 + 0.75 * np.sin(np.pi / 2 * np.clip(p, 0, 1)))


def tone(rng, paper, ink, box, inside):
    """A manga tone texture at render scale over box (x0, y0, x1, y1): dot screen or line hatching.
    Returns (image of the box, the mean colour)."""
    x0, y0, x1, y1 = box
    p = rng.uniform(2.5, 5.5) * K  # period
    cov = rng.uniform(0.12, 0.55)  # ink coverage
    a = rng.uniform(0, np.pi)
    yy, xx = np.mgrid[y0:y1, x0:x1].astype(np.float32)
    u, v = xx * np.cos(a) + yy * np.sin(a), -xx * np.sin(a) + yy * np.cos(a)
    if V9 or rng.random() < 0.6:  # dots (v9: hatching is drawn as real strokes instead, labelled as lines)
        du, dv = (u / p) % 1 - 0.5, (v / p) % 1 - 0.5
        on = (du**2 + dv**2) * p * p < cov * p * p / np.pi
    else:  # parallel hatching (sometimes crossed)
        on = np.abs((u / p) % 1 - 0.5) < cov / 2
        if rng.random() < 0.4:
            on |= np.abs((v / p) % 1 - 0.5) < cov / 2
    cov = on[inside].mean() if inside.any() else on.mean()  # the share of ink inside the block itself
    img = np.where(on[..., None], np.array(ink, np.uint8), np.array(paper, np.uint8)).astype(np.uint8)
    return Image.fromarray(img), tuple(int(pv * (1 - cov) + iv * cov) for pv, iv in zip(paper, ink))


def pencil_shade(rng, paper, box, inside):
    """Pencil shading at render scale over box: light graphite strokes and grain. Returns (image, mean colour)."""
    x0, y0, x1, y1 = box
    W, H = x1 - x0, y1 - y0
    img = Image.new("RGB", (W, H), paper)
    d = ImageDraw.Draw(img)
    g = rng.uniform(35, 130)  # graphite grey
    a0 = rng.uniform(0, np.pi)
    angles = [a0] + ([a0 + rng.uniform(0.6, 1.4) * rng.choice([-1, 1])] if rng.random() < 0.35 else [])
    for a in angles:
        step = rng.uniform(1.0, 3.5) * K  # spacing between strokes
        L = rng.uniform(6, 28) * K  # stroke length
        alpha = rng.uniform(0.25, 0.85)  # how dark a stroke is against the paper (pencil shading can be heavy)
        n = int(W * H / (step * L) * 1.6) + 1
        for _ in range(min(n, 6000)):
            cx, cy = rng.uniform(0, W), rng.uniform(0, H)
            aa = a + rng.normal(0, 0.12)
            l = L * rng.uniform(0.5, 1.2)
            dx, dy = np.cos(aa) * l / 2, np.sin(aa) * l / 2
            k = alpha * rng.uniform(0.6, 1.2)
            col = tuple(int(pv * (1 - k) + g * k) for pv in paper)
            d.line([(cx - dx, cy - dy), (cx + dx, cy + dy)], fill=col, width=max(1, int(rng.uniform(0.5, 1.4) * K)))
    arr = np.asarray(img).astype(np.float32)
    arr *= (1 - rng.uniform(0.02, 0.08) * rng.random((H, W, 1)))  # graphite grain
    arr = np.clip(arr, 0, 255).astype(np.uint8)
    m = arr[inside].mean(0) if inside.any() else arr.reshape(-1, 3).mean(0)
    return Image.fromarray(arr), tuple(int(v) for v in m)


def _taper(w, n=24, iri=None, nuki=None, floor=0.15):
    """Width control points along a stroke (iri-nuki): ramps up over the first iri share, down over the last nuki."""
    t = np.linspace(0, 1, n)
    p = np.ones(n)
    if iri:
        p = np.minimum(p, t / iri)
    if nuki:
        p = np.minimum(p, (1 - t) / nuki)
    return w * (floor + (1 - floor) * np.sin(np.pi / 2 * np.clip(p, 0, 1)))


def _quad(p0, p1, p2, n=40):
    t = np.linspace(0, 1, n)[:, None]
    return (1 - t) ** 2 * p0 + 2 * (1 - t) * t * p1 + t ** 2 * p2


def character(rng, big):
    """v13: an anime head built the way line art is drawn (real line-art rules, see docs in the v13 flag): colour
    fills (skin, hair, iris, pupil, highlights, blush: colour, never line) are painted on big; returns the line
    strokes as (points, width control points, lit) with a weight hierarchy: holding line (silhouette) 1.25-1.6x the
    inner lines, detail lines (strands, lower lid, mouth, nose) thinner; strands and folds taper (iri-nuki); the upper
    lash band is the heaviest mark, thickest at the outer corner; lit = the stroke thins on the light side."""
    R = float(np.exp(rng.uniform(np.log(45), np.log(380))))  # head radius: a 1600 px picture's face is 150-500 px, so the crop mostly shows part of a head
    cx, cy = rng.uniform(0.15, 0.85) * S, rng.uniform(0.2, 0.8) * S
    rot = rng.uniform(-0.35, 0.35)
    cr, sr = np.cos(rot), np.sin(rot)
    P = lambda x, y: np.stack([cx + (np.asarray(x) * cr - np.asarray(y) * sr) * R, cy + (np.asarray(x) * sr + np.asarray(y) * cr) * R], -1)
    base = float(np.exp(rng.uniform(np.log(1.2), np.log(5.0)))) * (R / 150) ** 0.5  # inner line width (3-5 px at 1200x1600 is typical)
    outer, detail = base * rng.uniform(1.25, 1.6), base * rng.uniform(0.45, 0.8)
    dr = ImageDraw.Draw(big)
    poly = lambda pts, col: dr.polygon([tuple(q * K) for q in pts], fill=col)
    ell = lambda c, rx, ry, col: dr.ellipse([(c[0] - rx) * K, (c[1] - ry) * K, (c[0] + rx) * K, (c[1] + ry) * K], fill=col)
    out = []
    jaw_w = rng.uniform(0.68, 0.85)
    th = np.linspace(-1.75, 1.75, 60)
    c = np.cos(th)
    face = P(jaw_w * np.sin(th), np.sign(c) * np.abs(c) ** rng.uniform(0.6, 0.9) * rng.uniform(0.95, 1.1))
    top = P(np.cos(np.linspace(0, np.pi, 30)) * -jaw_w * 1.05, -np.sin(np.linspace(0, np.pi, 30)) * 1.05)
    skin = shade(palette(rng), rng) if rng.random() < 0.15 else tuple(int(v) for v in rng.uniform([235, 205, 185], [255, 235, 220]))
    poly(np.concatenate([face, top]), skin)
    if rng.random() < 0.4:  # blush: colour
        for sx in (-1, 1):
            ell(P(sx * 0.42, 0.32), 0.12 * R, 0.05 * R, tuple(int(0.75 * v + 0.25 * w) for v, w in zip(skin, (240, 110, 120))))
    out.append((face, _taper(outer, iri=0.15, nuki=0.15, floor=0.3), True))
    # eyes: the upper lash band is the heaviest mark (thick at the outer corner), lower lid thin and short, iris a tall
    # oval clipped by the lids, solid pupil and 1-2 white highlights (colour)
    ey, ex, ew, eh = rng.uniform(0.0, 0.15), rng.uniform(0.32, 0.42), rng.uniform(0.16, 0.24), rng.uniform(0.14, 0.24)
    iris = shade(palette(rng), rng)
    lash_w = max(base * 1.8, min(0.09 * R, base * rng.uniform(2.2, 4.0)))
    for sx in (-1, 1):
        ec = P(sx * ex, ey)
        ell(ec, ew * R * 0.95, eh * R, (255, 255, 255) if rng.random() < 0.7 else skin)
        ell(ec + np.array([0, 0.03 * R]), ew * R * 0.62, eh * R * 0.95, iris)
        ell(ec + np.array([0, 0.05 * R]), ew * R * 0.3, eh * R * 0.45, tuple(int(v * 0.35) for v in iris))
        for _ in range(rng.integers(1, 3)):
            ell(ec + rng.uniform(-0.4, 0.4, 2) * np.array([ew, eh]) * R, rng.uniform(0.05, 0.12) * R, rng.uniform(0.05, 0.12) * R, (255, 255, 255))
        inner, outr = P(sx * (ex - ew), ey + 0.02), P(sx * (ex + ew * 1.1), ey - 0.01)
        lid = _quad(inner, P(sx * ex, ey - eh * rng.uniform(1.1, 1.5)), outr)
        out.append((lid, lash_w * np.r_[np.linspace(0.2, 1.0, 20), np.linspace(1.0, 0.5, 4)], False))
        for k in range(rng.integers(0, 4)):  # flicked lashes at the outer corner
            b = lid[-1 - 3 * k]
            tip = b + P(sx * rng.uniform(0.04, 0.1), rng.uniform(-0.08, 0.02)) - P(0, 0)
            out.append((_quad(b, (b + tip) / 2 + rng.normal(0, 0.01 * R, 2), tip, 12), _taper(lash_w * 0.6, 12, nuki=0.9), False))
        a0 = rng.uniform(0.35, 0.6)
        lower = _quad(P(sx * (ex - ew * (1 - 2 * a0)), ey + eh * 0.9), P(sx * (ex + ew * 0.5), ey + eh * 1.05), P(sx * (ex + ew * 0.95), ey + eh * 0.4), 20)
        out.append((lower, _taper(detail, 20, iri=0.4, nuki=0.3), False))
        if rng.random() < 0.5:  # iris rim, below the lash band only
            t = np.linspace(0.15 * np.pi, 0.85 * np.pi, 20)
            rim = np.stack([ec[0] + ew * R * 0.62 * np.cos(t), ec[1] + 0.03 * R + eh * R * 0.95 * np.sin(t)], 1)
            out.append((rim, _taper(detail * 0.8, 20, iri=0.2, nuki=0.2), False))
        brow = _quad(P(sx * (ex - ew * 0.8), ey - eh - 0.12), P(sx * ex, ey - eh - 0.2), P(sx * (ex + ew), ey - eh - 0.14), 20)
        out.append((brow, _taper(detail, 20, iri=0.3, nuki=0.6), False))
    # nose: a tiny mark; mouth: a short curve, sometimes an open mouth shape (colour inside)
    n0 = P(rng.uniform(-0.04, 0.04), rng.uniform(0.3, 0.42))
    out.append((np.stack([n0, n0 + P(0.02, 0.03) - P(0, 0)]), np.full(4, detail * 1.2), False))
    my, mw = rng.uniform(0.55, 0.7), rng.uniform(0.06, 0.16)
    mouth = _quad(P(-mw, my), P(0, my + rng.uniform(-0.04, 0.06)), P(mw, my), 16)
    if rng.random() < 0.3:
        poly(np.concatenate([mouth, _quad(P(mw, my), P(0, my + 0.12), P(-mw, my), 16)]), (150, 60, 70))
    out.append((mouth, _taper(detail * 1.1, 16, iri=0.3, nuki=0.3), False))
    # neck and collar: inner weight; fold strokes radiate from anchor points (collar corners)
    for sx in (-1, 1):
        out.append((_quad(P(sx * 0.3, 0.75), P(sx * 0.28, 1.0), P(sx * 0.32, 1.25), 20), _taper(base, 20, iri=0.3), True))
    if rng.random() < 0.7:
        v = [P(-0.6, 1.25), P(0, rng.uniform(1.45, 1.7)), P(0.6, 1.25)]
        out.append((np.concatenate([_quad(v[0], (v[0] + v[1]) / 2, v[1], 15), _quad(v[1], (v[1] + v[2]) / 2, v[2], 15)]), _taper(outer, 30, floor=0.6), True))
        for _ in range(rng.integers(0, 4)):
            a = v[rng.integers(0, 3)]
            out.append((_quad(a, a + P(*rng.uniform(-0.15, 0.15, 2)) - P(0, 0), a + P(rng.uniform(-0.3, 0.3), rng.uniform(0.15, 0.4)) - P(0, 0), 16), _taper(detail, 16, iri=0.1, nuki=0.5), False))
    # hair: clumps (C/S curves) from a parting point, tapering to points; the bangs end in tips above the eyes; the
    # silhouette (holding line) is bold; inner strand lines are fine and taper at both ends
    hair = palette(rng)
    part = P(rng.uniform(-0.3, 0.3), -1.05)
    n_tips = rng.integers(4, 9)
    xs = np.sort(rng.uniform(-0.95, 0.95, n_tips))
    tips = [P(x, ey - eh - rng.uniform(-0.05, 0.25)) for x in xs]
    side = rng.uniform(0.9, 1.6)  # how far down the side hair falls
    lside, rside = P(-jaw_w * 1.12, side), P(jaw_w * 1.12, side)
    crown = P(np.cos(np.linspace(np.pi, 0, 30)) * jaw_w * 1.2, -np.sin(np.linspace(np.pi, 0, 30)) * 1.25 + 0.1)
    sil = np.concatenate([_quad(lside, P(-jaw_w * 1.25, 0.3), crown[0], 15), crown, _quad(crown[-1], P(jaw_w * 1.25, 0.3), rside, 15)])
    edge = [lside, P(-jaw_w * 0.95, 0.2)] + tips + [P(jaw_w * 0.95, 0.2), rside]
    poly(np.concatenate([sil, np.array(edge[::-1])]), hair)
    out.append((sil, _taper(outer, 70, iri=0.08, nuki=0.08, floor=0.2), True))
    roots = [P(x * 0.6, -0.4) for x in np.linspace(-1, 1, n_tips + 1)]
    for i, tip in enumerate(tips):  # each bang clump: two curves from its roots meeting at the tip
        for r0 in (roots[i], roots[i + 1]):
            ctrl = (r0 + tip) / 2 + rng.normal(0, 0.06 * R, 2)
            out.append((_quad(r0, ctrl, tip, 24), _taper(base, 24, iri=0.25, nuki=rng.uniform(0.3, 0.6)), False))
    for _ in range(rng.integers(2, 9)):  # strand lines inside the hair mass
        a = part + rng.uniform(-0.3, 0.3, 2) * R
        b = P(rng.uniform(-1.0, 1.0), rng.uniform(-0.5, 0.0))
        out.append((_quad(a, (a + b) / 2 + rng.normal(0, 0.08 * R, 2), b, 24), _taper(detail, 24, iri=0.4, nuki=0.4), False))
    for sx, sb in ((-1, lside), (1, rside)):  # side locks: clump lines to the side tips
        for _ in range(rng.integers(1, 4)):
            a = P(sx * rng.uniform(0.7, 1.0), rng.uniform(-0.3, 0.3))
            out.append((_quad(a, (a + sb) / 2 + rng.normal(0, 0.05 * R, 2), sb + rng.normal(0, 0.05 * R, 2), 24), _taper(base, 24, iri=0.2, nuki=0.6), False))
    light = rng.uniform(0, 2 * np.pi)
    return out, np.array([np.cos(light), np.sin(light)])


def anime_eyes(rng, big):
    """Paint one eye or a pair (colour) into `big`; return (big, lines): lines = [(points at 1x, width control points)]."""
    # conventions from artist tutorials (MediBang, Clip Studio TIPS, Anime Art Academy):
    # the upper lid a solid band thickest towards the outer side with a few lashes flicking off it; a couple of short
    # lower lashes at most; iris wider than half the eye white; off-white sclera with a darker band under the upper
    # lid; 1-3 white highlights; a closed eye's lashes point down
    ew = rng.uniform(18, 64)  # eye width, px at 1x
    style = rng.choice(["normal", "normal", "tall", "sleepy"])  # tall: shoujo; sleepy: the lid halfway down the iris
    eh = ew * (rng.uniform(0.9, 1.25) if style == "tall" else rng.uniform(0.3, 0.5) if style == "sleepy" else rng.uniform(0.45, 0.9))
    pair = rng.random() < 0.5
    gap = ew * rng.uniform(1.1, 1.8)
    cx0 = rng.uniform(ew * 0.7, S - ew * 0.7 - (gap if pair else 0))
    cy = rng.uniform(eh, S - eh)
    lw = max(0.8, rng.uniform(1.0, 2.2) * ew / 40)  # the picture's ordinary line width near the eye
    wink_side = rng.integers(0, 2) if pair and rng.random() < 0.25 else -1
    base = np.array(palette(rng), float)
    sclera = tuple(int(v) for v in rng.uniform([222, 222, 228], [250, 250, 252]))  # off-white, never pure
    iris_outline = rng.random() < 0.35  # classic and manga styles outline the iris with a thin line
    arr = np.array(big)
    yy, xx = np.mgrid[0:S * K, 0:S * K] / K
    lines = []
    for e in range(2 if pair else 1):
        side = 1 if e == 0 else -1  # which way the outer corner points (mirrored for the pair)
        cx = cx0 + e * gap
        u = (xx - cx) / (ew / 2)
        top = cy - eh * 0.55 * np.clip(1 - u ** 2, 0, None) ** 0.6 + eh * 0.08 * u * side  # upper lid, outer corner up
        bot = cy + eh * 0.45 * np.clip(1 - u ** 2, 0, None) ** 0.8
        xs = np.linspace(cx - ew / 2, cx + ew / 2, 40)
        us = (xs - cx) / (ew / 2)
        lid = np.stack([xs, cy - eh * 0.55 * np.clip(1 - us ** 2, 0, None) ** 0.6 + eh * 0.08 * us * side], 1)
        if side < 0:
            lid = lid[::-1]  # from the inner corner to the outer corner
        if e == wink_side:
            # a closed eye: one arc (a happy ^ or a calm u), with a few short lashes pointing down
            pol = 1 if rng.random() < 0.5 else -1
            arc = np.stack([xs, cy + pol * eh * 0.18 * np.clip(1 - us ** 2, 0, None)], 1)
            arc = arc if side > 0 else arc[::-1]
            lines.append((arc, [lw * 0.8, lw * 2.4, lw * 2.8, lw * 1.2]))
            for _ in range(rng.integers(2, 5)):
                p = arc[int(rng.uniform(0.55, 0.95) * (len(arc) - 1))]
                d = np.array([side * rng.uniform(0.2, 0.7), 1.0]); d /= np.linalg.norm(d)
                L = ew * rng.uniform(0.06, 0.15)
                lines.append((np.stack([p, p + d * L * 0.5, p + d * L]), [lw * 1.6, lw * 0.3]))
            continue
        white = (np.abs(u) <= 1) & (yy >= top) & (yy <= bot)
        arr[white] = sclera
        # the shadow the upper lid casts on the eye white: a darker band along the top (colour)
        shade_band = white & (yy <= top + eh * rng.uniform(0.12, 0.25))
        arr[shade_band] = (np.array(sclera, float) * rng.uniform(0.7, 0.85)).astype(np.uint8)
        # iris: a tall ellipse, its top hidden under the upper lid; dark at the top, lighter below
        ix, iy = cx + rng.uniform(-0.15, 0.15) * ew, cy + eh * rng.uniform(0.0, 0.15)
        rx = ew * rng.uniform(0.26, 0.40); ry = rx * rng.uniform(1.1, 1.5)  # iris wider than half the eye white
        inside = (((xx - ix) / rx) ** 2 + ((yy - iy) / ry) ** 2 <= 1) & white
        dark = base * rng.uniform(0.15, 0.4)
        t = np.clip((yy - (iy - ry)) / (2 * ry), 0, 1)[..., None]
        grad = (dark * (1 - t) + base * t).astype(np.uint8)
        arr[inside] = grad[inside]
        pr = rx * rng.uniform(0.3, 0.55)
        arr[(((xx - ix) / pr) ** 2 + ((yy - iy) / (pr * ry / rx)) ** 2 <= 1) & white] = (dark * 0.5).astype(np.uint8)
        for _ in range(rng.integers(1, 4)):  # highlights: white, mostly in the upper half
            hx, hy, hr = ix + rng.uniform(-0.6, 0.6) * rx, iy + rng.uniform(-0.6, 0.3) * ry, rng.uniform(0.1, 0.3) * rx
            arr[(((xx - hx) / hr) ** 2 + ((yy - hy) / hr) ** 2 <= 1) & inside] = (255, 255, 255)
        if iris_outline:  # a thin line along the iris's visible edge
            ang = np.linspace(0, 2 * np.pi, 48)
            ring = np.stack([ix + rx * np.cos(ang), iy + ry * np.sin(ang)], 1)
            vis = ring[(ring[:, 1] > np.interp(ring[:, 0], xs, lid[:, 1] if side > 0 else lid[::-1, 1]) + lw)]
            if len(vis) > 6:
                lines.append((vis, [lw * 0.5, lw * 0.8, lw * 0.5]))
        # the upper lid band: thick, tapered at the inner corner, heaviest towards the outer corner. Artists mostly build
        # it from a few overlapping strokes laid along the lid (the user, 2026-12-15: "an eye is a stack of lines"), each
        # covering part of it, slightly apart and slightly turned; their union is the band. Sometimes one solid band
        if rng.random() < 0.7:
            d = np.gradient(lid, axis=0)
            nrm = np.stack([-d[:, 1], d[:, 0]], 1) / (np.hypot(d[:, 0], d[:, 1])[:, None] + 1e-9)
            n = len(lid)
            for _ in range(rng.integers(2, 5)):
                i0 = int(rng.uniform(0, 0.4) * n)
                i1 = max(i0 + 6, int(rng.uniform(0.7, 1.0) * n))
                t = np.linspace(0, 1, i1 - i0)[:, None]
                off = rng.uniform(-1.0, 1.0) * lw + rng.uniform(-0.8, 0.8) * lw * (t - 0.5)  # apart and a little turned
                seg = lid[i0:i1] + nrm[i0:i1] * off
                lines.append((seg, [lw * rng.uniform(0.3, 0.7), lw * rng.uniform(1.0, 2.2), lw * rng.uniform(1.4, 2.8), lw * rng.uniform(0.4, 1.2)]))
        else:
            lines.append((lid, [lw * 0.6, lw * 1.8, lw * rng.uniform(2.2, 3.5), lw * rng.uniform(2.8, 4.5), lw * 1.5]))
        # lashes from the outer half of the lid, pointing out and up; one longer outer flick
        for _ in range(rng.integers(2, 8)):
            k = int(rng.uniform(0.55, 0.97) * (len(lid) - 1))
            p, q = lid[k], lid[min(len(lid) - 1, k + 1)] - lid[max(0, k - 1)]
            nrm = np.array([q[1], -q[0]]); nrm /= np.linalg.norm(nrm) + 1e-9
            if nrm[1] > 0:
                nrm = -nrm  # outwards = up
            d = nrm + np.array([side * rng.uniform(0.2, 0.9), 0])
            d /= np.linalg.norm(d)
            L = ew * rng.uniform(0.08, 0.25)
            lines.append((np.stack([p, p + d * L * 0.5 + rng.normal(0, 0.4, 2), p + d * L]), [lw * rng.uniform(1.5, 2.5), lw * 0.3]))
        o = lid[-1]
        flick = np.array([side * rng.uniform(0.6, 1.0), rng.uniform(-0.2, 0.4)])
        lines.append((np.stack([o - flick * 2, o + flick * ew * 0.12, o + flick * ew * 0.22]), [lw * 2.5, lw * 1.5, lw * 0.3]))
        if rng.random() < 0.3:  # a couple of short lower lashes
            for _ in range(2):
                k = rng.uniform(0.45, 0.9) * side
                p = np.array([cx + k * ew / 2, cy + eh * 0.45 * max(0.0, 1 - k ** 2) ** 0.8])
                d = np.array([side * rng.uniform(0.2, 0.6), 1.0]); d /= np.linalg.norm(d)
                lines.append((np.stack([p, p + d * ew * 0.05, p + d * ew * rng.uniform(0.07, 0.12)]), [lw * 1.0, lw * 0.25]))
        if rng.random() < 0.75:  # the lower lid: short, thin, towards the outer corner
            a0, a1 = sorted(rng.uniform(0.3, 1.0, 2) * side)
            seg = np.linspace(a0, a1, 12)
            low = np.stack([cx + seg * ew / 2, cy + eh * 0.45 * np.clip(1 - seg ** 2, 0, None) ** 0.8], 1)
            lines.append((low, [lw * 0.3, lw * 0.9, lw * 0.3]))
        if rng.random() < 0.4:  # a double-eyelid crease above the lid
            lines.append((lid[5:-8] + np.array([0, -eh * rng.uniform(0.25, 0.45)]), [lw * 0.3, lw * 0.7, lw * 0.3]))
    return Image.fromarray(arr), lines


def lifts(rng, n):
    """How strongly the pen marks along a line of n points 0.5 px apart: 1, with a few dips."""
    o, x = np.ones(n), np.arange(n) * 0.5
    for _ in range(1 + int(n * 0.5 / 70) if rng.random() < 0.7 else 1):
        at, gone = rng.uniform(0.12, 0.88) * n * 0.5, rng.random() < 0.35  # off the paper (short), or only light (longer)
        half, low = (rng.uniform(1.5, 5), 0.0) if gone else (rng.uniform(3, 14), rng.uniform(0.12, 0.5))
        soft = rng.uniform(1, 6)
        o = np.minimum(o, low + (1 - low) * np.clip((np.abs(x - at) - half) / soft, 0, 1))
    return o


def make(rng):
    big = Image.new("RGB", (S * K, S * K), palette(rng) if rng.random() < 0.4 else tuple(int(v) for v in rng.uniform(225, 255, 3)))
    dr = ImageDraw.Draw(big)
    if STRIPES and rng.random() < 0.3:  # a striped or dotted background (colour), only seen where no block covers it
        bg = np.array(big)[0, 0]
        c2 = tuple(int(np.clip(v * rng.uniform(0.8, 0.95), 0, 255)) for v in bg)
        p, wd, a = rng.uniform(6, 24) * K, rng.uniform(0.25, 0.6), rng.uniform(0, np.pi)
        yy, xx = np.mgrid[0:S * K, 0:S * K]
        u = (np.cos(a) * xx + np.sin(a) * yy) / p
        if rng.random() < 0.75:
            on = (u % 1) < wd
        else:
            v = (-np.sin(a) * xx + np.cos(a) * yy) / p
            on = np.hypot(u % 1 - 0.5, v % 1 - 0.5) < wd * 0.5
        arr = np.array(big); arr[on] = c2
        big = Image.fromarray(arr)
        dr = ImageDraw.Draw(big)
    blocks = []
    ink_blocks = []  # INKFILL: blocks painted in (nearly) the ink colour: their outline is a line
    ink = tuple(int(v) for v in rng.uniform(0, 60, 3)) if rng.random() < 0.7 else palette(rng)
    tones = []  # (mask, texture): drawn on the input only; the label keeps the flat average colour
    for _ in range(rng.integers(2, 10)):
        cx, cy = rng.uniform(-0.1, 1.1, 2) * S
        r = rng.uniform(15, 90)
        u = rng.random()
        if V2 and u < 0.25:
            poly = clump(rng, cx, cy, r)
        else:
            poly = blob(rng, cx, cy, r) if rng.random() < 0.7 else rect(rng, cx, cy, r)
        c = palette(rng)
        if PENCIL and rng.random() < PENCIL:  # pencil shading: colour (its average), never line
            m = Image.new("L", big.size, 0)
            ImageDraw.Draw(m).polygon([tuple(p) for p in poly * K], fill=255)
            box = m.getbbox()
            if box is None:
                continue
            paper = c if rng.random() < 0.3 else tuple(int(v) for v in rng.uniform(225, 255, 3))
            tex, mean = pencil_shade(rng, paper, box, np.array(m.crop(box)) > 127)
            dr.polygon([tuple(p) for p in poly * K], fill=mean)
            tones.append((m.crop(box), tex, box[:2]))
            blocks.append(poly)
            continue
        if V3 and rng.random() < 0.3:
            m = Image.new("L", big.size, 0)
            ImageDraw.Draw(m).polygon([tuple(p) for p in poly * K], fill=255)
            ink = tuple(int(v) for v in rng.uniform(0, 70, 3))
            box = m.getbbox()
            if box is None:
                continue
            tex, mean = tone(rng, c if rng.random() < 0.5 else (255, 255, 255), ink, box, np.array(m.crop(box)) > 127)
            dr.polygon([tuple(p) for p in poly * K], fill=mean)
            tones.append((m.crop(box), tex, box[:2]))
            blocks.append(poly)
            continue
        if V2 and rng.random() < 0.3:  # a gradient fill: belongs to the colour layer, not a line
            m = Image.new("L", big.size, 0)
            ImageDraw.Draw(m).polygon([tuple(p) for p in poly * K], fill=255)
            c2 = palette(rng)
            a = rng.uniform(0, 2 * np.pi)
            yy, xx = np.mgrid[0:S * K, 0:S * K] / (S * K)
            t = np.clip((np.cos(a) * (xx - cx / S) + np.sin(a) * (yy - cy / S)) * S / (2 * r) + 0.5, 0, 1)[..., None]
            g = (np.array(c) * (1 - t) + np.array(c2) * t).astype(np.uint8)
            big.paste(Image.fromarray(g), mask=m)
        else:
            dr.polygon([tuple(p) for p in poly * K], fill=c)
            if INKFILL and sum(abs(a - b) for a, b in zip(c, ink)) < 60:
                ink_blocks.append(poly)  # nearly the ink colour: outlined in ink like an ink area
        blocks.append(poly)
        if rng.random() < (0.6 if V10 else 0.4):  # a shadow block inside, clipped to the block (an edge with no line)
            m = Image.new("L", big.size, 0)
            ImageDraw.Draw(m).polygon([tuple(p) for p in poly * K], fill=255)
            sh = blob(rng, cx + rng.uniform(-0.5, 0.5) * r, cy + rng.uniform(-0.5, 0.5) * r, r * rng.uniform(0.4, 0.8))
            m2 = Image.new("L", big.size, 0)
            ImageDraw.Draw(m2).polygon([tuple(p) for p in sh * K], fill=255)
            sm = Image.fromarray(np.minimum(np.array(m), np.array(m2)))
            if V6 and rng.random() < 0.6:
                # airbrushed shading: the shadow/highlight fades out over a few px (still clipped to its block); it is
                # colour, so it stays in the fill label and nowhere in the stroke labels
                sm = Image.fromarray(np.minimum(np.array(m), np.array(sm.filter(ImageFilter.GaussianBlur(rng.uniform(1.5, 6) * K)))))
                sc = shade(c, rng) if rng.random() < 0.6 else tuple(int(min(255, v * rng.uniform(1.15, 1.4) + 20)) for v in c)
                big.paste(sc, mask=sm)
            else:
                big.paste(shade(c, rng), mask=sm)
    if INKFILL and rng.random() < 0.5:  # 1-2 big ink areas (black hair, a dark coat, a boot)
        for _ in range(rng.integers(1, 3)):
            cx, cy = rng.uniform(0.1, 0.9, 2) * S
            r = rng.uniform(25, 100)
            u = rng.random()
            poly = clump(rng, cx, cy, r) if u < 0.35 else blob(rng, cx, cy, r) if u < 0.75 else rect(rng, cx, cy, r)
            dr.polygon([tuple(p) for p in poly * K], fill=ink)
            blocks.append(poly)
            ink_blocks.append(poly)
    if V8 and blocks:
        # anime hair shading: long tapered soft-edged bands inside a block (highlight, shadow or a tinted reflection),
        # and soft blush ovals. They are colour: they stay in the fill label and are never strokes
        for _ in range(rng.integers(1, 7)):
            poly = blocks[rng.integers(0, len(blocks))]
            m = Image.new("L", big.size, 0)
            ImageDraw.Draw(m).polygon([tuple(p) for p in poly * K], fill=255)
            cx, cy = poly.mean(0) + rng.normal(0, 8, 2)
            under = np.array(big.resize((S, S), Image.NEAREST))[int(np.clip(cy, 0, S - 1)), int(np.clip(cx, 0, S - 1))].astype(float)
            u = rng.random()
            if u < 0.4:
                col = tuple(int(min(255, v * 1.25 + 40)) for v in under)  # highlight
            elif u < 0.75:
                col = tuple(int(v * 0.7) for v in under)  # shadow
            else:
                tint = np.array(palette(rng), float)
                col = tuple(int(0.55 * a + 0.45 * b) for a, b in zip(under, tint))  # tinted reflection (red bow, sky)
            band = Image.new("L", big.size, 0)
            if rng.random() < 0.75:
                c = resample(bezier(rng, (cx, cy), rng.uniform(25, 110)), 1.0)
                if len(c) < 4:
                    continue
                t = np.linspace(0, 1, len(c))
                half = rng.uniform(1.5, 6) * np.sin(np.pi * t) ** rng.uniform(0.5, 1.2) + 0.3
                d = np.gradient(c, axis=0)
                nrm = np.stack([-d[:, 1], d[:, 0]], 1) / (np.hypot(d[:, 0], d[:, 1])[:, None] + 1e-9)
                ring = np.concatenate([c + nrm * half[:, None], (c - nrm * half[:, None])[::-1]])
                ImageDraw.Draw(band).polygon([tuple(p) for p in ring * K], fill=255)
            else:
                r = rng.uniform(4, 14)
                ImageDraw.Draw(band).ellipse([(cx - r * 1.6) * K, (cy - r) * K, (cx + r * 1.6) * K, (cy + r) * K], fill=255)
                col = tuple(int(0.7 * v + 0.3 * w) for v, w in zip(under, (240, 120, 130)))  # blush
            band = band.filter(ImageFilter.GaussianBlur(rng.uniform(1, 4) * K))
            big.paste(col, mask=Image.fromarray(np.minimum(np.array(m), np.array(band))))
    eye_lines = []  # (points, width) strokes that belong to the v11 eyes: added to the line layer below
    if V11:
        # watercolour wet edges: pigment gathers where a wash dries, a darker soft rim just inside the area's edge
        for poly in blocks:
            if rng.random() < 0.35:
                m = Image.new("L", big.size, 0)
                ImageDraw.Draw(m).polygon([tuple(p) for p in poly * K], fill=255)
                inner = m.filter(ImageFilter.MinFilter(2 * int(rng.integers(1, 4)) * K + 1))
                rim = np.clip(np.array(m, np.float32) - np.array(inner, np.float32), 0, 255)
                rim = Image.fromarray(rim.astype(np.uint8)).filter(ImageFilter.GaussianBlur(rng.uniform(0.6, 1.8) * K))
                under = np.array(big.resize((S, S), Image.NEAREST))[int(np.clip(poly[:, 1].mean(), 0, S - 1)), int(np.clip(poly[:, 0].mean(), 0, S - 1))]
                col = tuple(int(v * rng.uniform(0.55, 0.8)) for v in under)
                # blotchy, not even: pigment pools unevenly along a drying edge (a line has an even stroke)
                from scipy.ndimage import gaussian_filter
                blot = gaussian_filter(rng.normal(size=(S * K, S * K)).astype(np.float32), rng.uniform(4, 12) * K)
                blot = np.clip(0.5 + blot / (np.abs(blot).max() + 1e-6), 0, 1)
                a = rng.uniform(0.35, 0.8)
                big.paste(col, mask=Image.fromarray((np.array(rim, np.float32) * a * blot).astype(np.uint8)))
        # anime eyes: an iris filled with a dark-to-light gradient, a darker pupil, white highlights (all colour);
        # the upper lid is a bold line, the iris rim sometimes a thin line
        for _ in range(rng.integers(0, 3)):
            cx, cy = rng.uniform(20, S - 20, 2)
            rx, ry = rng.uniform(6, 16), rng.uniform(8, 20)
            base = np.array(palette(rng), float)
            dark = base * rng.uniform(0.2, 0.45)
            yy, xx = np.mgrid[0:S * K, 0:S * K] / K
            inside = ((xx - cx) / rx) ** 2 + ((yy - cy) / ry) ** 2 <= 1
            t = np.clip((yy - (cy - ry)) / (2 * ry), 0, 1)[..., None]
            grad = (dark * (1 - t) + base * t).astype(np.uint8)
            arr = np.array(big)
            arr[inside] = grad[inside]
            pr, pry = rx * rng.uniform(0.3, 0.55), ry * rng.uniform(0.3, 0.55)
            arr[((xx - cx) / pr) ** 2 + ((yy - cy - ry * 0.1) / pry) ** 2 <= 1] = (dark * 0.5).astype(np.uint8)
            big = Image.fromarray(arr)
            dr = ImageDraw.Draw(big)
            for _ in range(rng.integers(1, 4)):  # highlights
                hx, hy = cx + rng.uniform(-0.6, 0.6) * rx, cy + rng.uniform(-0.7, 0.2) * ry
                hr = rng.uniform(0.12, 0.35) * rx
                dr.ellipse([(hx - hr) * K, (hy - hr) * K, (hx + hr) * K, (hy + hr) * K], fill=(255, 255, 255))
            a = np.linspace(np.pi * 1.1, np.pi * 1.9, 20)
            eye_lines.append((np.stack([cx + rx * 1.4 * np.cos(a), cy + ry * 1.05 * np.sin(a)], 1), rng.uniform(2, 5)))
            if rng.random() < 0.5:
                a = np.linspace(0, 2 * np.pi, 40)
                eye_lines.append((np.stack([cx + rx * np.cos(a), cy + ry * np.sin(a)], 1), rng.uniform(0.6, 1.4)))
    if V12:
        # dry-brush / watercolour streaks inside a colour area: low contrast, soft, many, one direction: not lines
        for poly in blocks:
            if rng.random() < 0.45:
                m = Image.new("L", big.size, 0)
                ImageDraw.Draw(m).polygon([tuple(p) for p in poly * K], fill=255)
                st = Image.new("L", big.size, 0)
                sd = ImageDraw.Draw(st)
                cx0, cy0 = poly.mean(0)
                a0, spread = rng.uniform(0, np.pi), np.ptp(poly, 0).max()
                for _ in range(rng.integers(15, 60)):
                    a = a0 + rng.normal(0, 0.12)
                    q = np.array([cx0, cy0]) + rng.uniform(-0.6, 0.6, 2) * spread
                    L = rng.uniform(6, 40)
                    sd.line([tuple(q * K), tuple((q + L * np.array([np.cos(a), np.sin(a)])) * K)], fill=int(rng.uniform(120, 255)), width=max(1, int(rng.uniform(0.8, 3.5) * K)))
                st = st.filter(ImageFilter.GaussianBlur(rng.uniform(0.6, 1.6) * K))
                under = np.array(big.resize((S, S), Image.NEAREST))[int(np.clip(cy0, 0, S - 1)), int(np.clip(cx0, 0, S - 1))]
                col = tuple(int(v * rng.uniform(0.72, 0.9)) for v in under)
                big.paste(col, mask=Image.fromarray(np.minimum(np.array(m), (np.array(st, np.float32) * rng.uniform(0.4, 0.8)).astype(np.uint8))))
    eye_parts = []
    if EYES and rng.random() < 0.5:
        big, eye_parts = anime_eyes(rng, big)
    char = character(rng, big) if V13 and rng.random() < 0.6 else None
    if SOFTDARK and rng.random() < 0.5:  # painted darks: soft-edged masses, strands and bokeh, all colour
        for _ in range(rng.integers(1, 6)):
            m = Image.new("L", big.size, 0)
            md = ImageDraw.Draw(m)
            u = rng.random()
            cx, cy = rng.uniform(0, 1, 2) * S
            if u < 0.4:  # a dark mass (hair, a shadow)
                r = rng.uniform(15, 70)
                md.polygon([tuple(q) for q in (clump(rng, cx, cy, r) if rng.random() < 0.5 else blob(rng, cx, cy, r)) * K], fill=255)
            elif u < 0.8:  # a soft strand, as wide as a bold line
                pts = resample(bezier(rng, None, rng.uniform(40, 160)), 0.5)
                w = profile(rng, len(pts), rng.uniform(5, 18))
                for (x, y), ww in zip(pts * K, w * K):
                    md.ellipse([x - ww / 2, y - ww / 2, x + ww / 2, y + ww / 2], fill=255)
            else:  # bokeh discs
                for _ in range(rng.integers(3, 15)):
                    x, y, r = rng.uniform(0, S), rng.uniform(0, S), rng.uniform(2, 9)
                    md.ellipse([(x - r) * K, (y - r) * K, (x + r) * K, (y + r) * K], fill=int(rng.uniform(120, 255)))
            m = m.filter(ImageFilter.GaussianBlur(rng.uniform(1.5, 6) * K))
            col = tuple(int(v) for v in rng.uniform(0, 70, 3)) if u < 0.8 or rng.random() < 0.5 else tuple(int(v) for v in rng.uniform(200, 255, 3))
            big.paste(col, mask=m)
    fill = big.resize((S, S), Image.LANCZOS)
    for m, tex, at in tones:
        big.paste(tex, at, mask=m)

    # strokes: list of (points at 1x, widths at 1x, colour)
    strokes = []
    thin = set()  # indices of strokes drawn with a fine pen (v4 scribbles)
    bold = set()  # indices of bold contours (v6)
    ink_edge = set()  # INKFILL: stroke indices of ink-area outlines (always kept, always in the ink colour)
    thin_ink = []  # THININK: ink blocks thin enough to be one thick line; labelled after the strokes (see below)
    if THININK > 0 and ink_blocks:
        keep = []
        for poly in ink_blocks:
            m = Image.new("L", (S, S), 0)
            ImageDraw.Draw(m).polygon([tuple(p) for p in poly], fill=255)
            d = ndimage.distance_transform_edt(np.array(m) > 0)
            (thin_ink if 0 < 2 * d.max() <= THININK else keep).append(poly)
        ink_blocks = keep
    strand = {}  # STRANDS: stroke index -> its shade (a factor on the colour under it)
    if STRANDS > 0 and blocks and rng.random() < STRANDS:
        for _ in range(rng.integers(1, 4)):
            c0 = blocks[rng.integers(len(blocks))].mean(0) + rng.normal(0, 12, 2)
            axis = bezier(rng, c0, rng.uniform(60, 190))
            d = np.gradient(axis, axis=0); nr = np.stack([-d[:, 1], d[:, 0]], 1) / (np.hypot(d[:, 0], d[:, 1])[:, None] + 1e-9)
            u = np.linspace(0, 1, len(axis)); open_ = np.sqrt(np.clip(1 - u, 0, 1)) if rng.random() < 0.7 else np.ones(len(axis))  # to a tip, or parallel
            n, gap, deep = int(rng.integers(3, 10)), rng.uniform(3.5, 11), rng.uniform(0.5, 0.82) if rng.random() < 0.85 else rng.uniform(1.2, 1.5)
            for k in range(n):
                a, b = sorted(rng.uniform(0, 1, 2)) if rng.random() < 0.5 else (0, 1)
                i0, i1 = int(a * (len(axis) - 1)), int(b * (len(axis) - 1)) + 1
                if i1 - i0 < max(4, len(axis) // 5):
                    continue
                strand[len(strokes)] = deep * rng.uniform(0.95, 1.05)
                thin.add(len(strokes))
                strokes.append((axis + nr * ((k - n / 2) * gap + rng.normal(0, 0.8)) * open_[:, None])[i0:i1])
    for poly in ink_blocks:  # the whole outline (now and then most of it), then a few lines drawn on the area
        n = len(poly)
        span = n + 1 if rng.random() < 0.7 else int(rng.integers(n * 2 // 3, n + 1))
        i0 = rng.integers(0, n)
        ink_edge.add(len(strokes))
        strokes.append(np.array([poly[(i0 + k) % n] for k in range(span)]))
        for _ in range(rng.integers(0, 4)):  # folds / strands on it: on a dark area most become light lines (below)
            c0 = poly.mean(0) + rng.normal(0, np.ptp(poly, 0).max() / 5, 2)
            strokes.append(bezier(rng, c0, rng.uniform(10, 50)))
    for poly in blocks:  # partial outlines: an artist often outlines part of a block
        if any(poly is q for q in ink_blocks):
            continue
        if rng.random() < (0.35 if V10 else 0.5):
            n = len(poly)
            i0, span = rng.integers(0, n), rng.integers(n // 4, n + 1)
            pts = np.array([poly[(i0 + k) % n] for k in range(span)])
            if (V6 or BOLD) and rng.random() < 0.35:
                bold.add(len(strokes))  # a chibi / sticker style contour
            strokes.append(pts)
    if BOLD and rng.random() < 0.4:  # a graphic frame (a ring, an arc) or a long bold curve, apart from any block
        for _ in range(rng.integers(1, 3)):
            if rng.random() < 0.5:
                c0, r = rng.uniform(0.2, 0.8, 2) * S, rng.uniform(40, 140)
                a0 = rng.uniform(0, 2 * np.pi)
                t = np.linspace(a0, a0 + rng.uniform(np.pi, 2 * np.pi), 80)
                pts = np.stack([c0[0] + r * np.cos(t), c0[1] + r * np.sin(t)], 1)
            else:
                pts = bezier(rng, None, rng.uniform(60, 200))
            bold.add(len(strokes))
            strokes.append(pts)
    for _ in range(rng.integers(3, 25)):
        u = rng.random()
        if u < 0.55:
            strokes.append(bezier(rng))
        elif u < 0.75:  # straight line
            p0 = rng.uniform(0, S, 2)
            a, L = rng.uniform(0, 2 * np.pi), rng.uniform(15, 150)
            strokes.append(np.stack([p0, p0 + L * np.array([np.cos(a), np.sin(a)])]))
        elif V5 and u < 0.85:  # an outlined hair strand: two thin lines along one curve, apart in the middle, joined at the tips
            c = resample(bezier(rng, None, rng.uniform(40, 160)), 1.0)
            n = len(c)
            if n >= 6:
                t = np.linspace(0, 1, n)
                half = rng.uniform(1.5, 4.5) * np.sin(np.pi * np.clip(t, 0, 1)) ** rng.uniform(0.4, 1.0)
                d = np.gradient(c, axis=0)
                nrm = np.stack([-d[:, 1], d[:, 0]], 1) / (np.hypot(d[:, 0], d[:, 1])[:, None] + 1e-9)
                for sgn in (1, -1):
                    thin.add(len(strokes))
                    strokes.append(c + sgn * nrm * half[:, None])
        elif V4 and u < (0.92 if V5 else 0.85):  # pen scribble: a cluster of short thin strokes, roughly one direction (a pen drawing's texture)
            c0, a0 = rng.uniform(15, S - 15, 2), rng.uniform(0, np.pi)
            for _ in range(rng.integers(8, 30)):
                a = a0 + rng.uniform(-0.5, 0.5)
                q = c0 + rng.normal(0, rng.uniform(4, 14), 2)
                L = rng.uniform(4, 16)
                thin.add(len(strokes))
                strokes.append(np.stack([q, q + L * np.array([np.cos(a), np.sin(a)])]))
        else:  # hatching: a few short parallel strokes
            p0, a = rng.uniform(20, S - 20, 2), rng.uniform(0, np.pi)
            L, gap = rng.uniform(6, 18), rng.uniform(3, 7)
            d, n = np.array([np.cos(a), np.sin(a)]), np.array([-np.sin(a), np.cos(a)])
            for k in range(rng.integers(3, 7)):
                q = p0 + n * gap * k
                strokes.append(np.stack([q, q + d * L]))
    colour_of = {}  # stroke index -> its own colour (v9 pencil-grey strands)
    lash = set()  # stroke indices drawn as eyelashes (v9): thick base, sharp tip
    if V9 and rng.random() < 0.5:  # in half the pictures only: the new kinds must not crowd out what the model knows
        for _ in range(rng.integers(1, 3)):
            u = rng.random()
            if u < 0.45:  # hair-strand bundle: many long thin near-parallel strands along one flow, uneven lengths
                c = resample(bezier(rng, None, rng.uniform(50, 180)), 1.0)
                if len(c) < 10:
                    continue
                d = np.gradient(c, axis=0)
                nrm = np.stack([-d[:, 1], d[:, 0]], 1) / (np.hypot(d[:, 0], d[:, 1])[:, None] + 1e-9)
                k, gap = rng.integers(6, 26), rng.uniform(1.8, 5.0)
                grey = rng.random() < 0.35
                off = 0.0
                for _ in range(k):
                    off += gap * rng.uniform(0.6, 1.4)
                    a = rng.uniform(0, 0.4); b = rng.uniform(a + 0.35, 1.0)
                    i0, i1 = int(a * len(c)), int(b * len(c))
                    if i1 - i0 < 6:
                        continue
                    bend = rng.normal(0, 0.6) * np.sin(np.linspace(0, np.pi, i1 - i0))[:, None]
                    thin.add(len(strokes))
                    if grey:
                        colour_of[len(strokes)] = tuple(int(v) for v in np.full(3, rng.uniform(90, 170)))
                    strokes.append(c[i0:i1] + nrm[i0:i1] * (off + bend))
            elif u < 0.75:  # eyelash fan: an eyelid curve with short tapered lashes fanning out from it
                cx, cy = rng.uniform(25, S - 25, 2)
                rx, ry = rng.uniform(8, 26), rng.uniform(4, 14)
                a0, a1 = sorted(rng.uniform(np.pi * 1.05, np.pi * 1.95, 2))
                t = np.linspace(a0, a1, 24)
                lid = np.stack([cx + rx * np.cos(t), cy + ry * np.sin(t)], 1)
                strokes.append(lid)
                for ang in np.linspace(a0, a1, rng.integers(3, 9)) + rng.normal(0, 0.05):
                    base = np.array([cx + rx * np.cos(ang), cy + ry * np.sin(ang)])
                    out_dir = np.array([np.cos(ang) / rx, np.sin(ang) / ry]); out_dir /= np.linalg.norm(out_dir) + 1e-9
                    L = rng.uniform(3, 12)
                    tip = base + out_dir * L + rng.normal(0, 1.0, 2)
                    lash.add(len(strokes))
                    strokes.append(np.stack([base, (base + tip) / 2 + rng.normal(0, 0.6, 2), tip]))
            else:  # dense hand hatching: many short near-parallel strokes, tightly and unevenly spaced
                p0, a = rng.uniform(20, S - 20, 2), rng.uniform(0, np.pi)
                d, n = np.array([np.cos(a), np.sin(a)]), np.array([-np.sin(a), np.cos(a)])
                L, gap, off = rng.uniform(8, 30), rng.uniform(1.8, 4.5), 0.0
                for _ in range(rng.integers(8, 26)):
                    off += gap * rng.uniform(0.7, 1.3)
                    aa = a + rng.normal(0, 0.06)
                    dd = np.array([np.cos(aa), np.sin(aa)])
                    q = p0 + n * off + d * rng.normal(0, 2)
                    thin.add(len(strokes))
                    strokes.append(np.stack([q, q + dd * L * rng.uniform(0.6, 1.2)]))
    if V10:
        # messy lines, the way a pencil or a loose pen draws: a contour gone over 2-4 times, each pass a little off
        # (all of them ink, so all labelled as line); and dense rough hatching inside an eye-like ellipse
        for _ in range(rng.integers(0, 3)):
            c = resample(bezier(rng, None, rng.uniform(30, 140)), 1.0)
            if len(c) < 6:
                continue
            d = np.gradient(c, axis=0)
            nrm = np.stack([-d[:, 1], d[:, 0]], 1) / (np.hypot(d[:, 0], d[:, 1])[:, None] + 1e-9)
            for _ in range(rng.integers(2, 5)):
                a0, a1 = rng.uniform(0, 0.2), rng.uniform(0.8, 1.0)
                i0, i1 = int(a0 * len(c)), int(a1 * len(c))
                wob = rng.normal(0, 0.8) + np.cumsum(rng.normal(0, 0.15, i1 - i0))
                thin.add(len(strokes))
                strokes.append(c[i0:i1] + nrm[i0:i1] * wob[:, None])
        if rng.random() < 0.4:
            cx, cy = rng.uniform(20, S - 20, 2)
            rx, ry, ang = rng.uniform(6, 20), rng.uniform(4, 14), rng.uniform(0, np.pi)
            for _ in range(rng.integers(10, 35)):  # short rough strokes clipped to the ellipse, a few directions
                t = rng.uniform(0, 2 * np.pi); rr = np.sqrt(rng.uniform(0, 1))
                px, py = cx + rr * rx * np.cos(t), cy + rr * ry * np.sin(t)
                a = ang + rng.choice([0, np.pi / 2, np.pi / 4]) + rng.normal(0, 0.15)
                L = rng.uniform(2, 7)
                thin.add(len(strokes))
                strokes.append(np.stack([[px, py], [px + L * np.cos(a), py + L * np.sin(a)]]))
    wprof, lit = {}, {}  # v13 head strokes: width control points, and whether the stroke thins on the light side
    if char is not None:
        strokes = strokes[: rng.integers(0, max(1, len(strokes) // 4) + 1)]  # a head picture is mostly the head: few random marks
        for pts, wc, l in char[0]:
            wprof[len(strokes)] = wc
            if l:
                lit[len(strokes)] = char[1]
            strokes.append(pts)
    fixed_width = {}
    for pts, wv in eye_lines:
        fixed_width[len(strokes)] = wv
        strokes.append(pts)
    for pts, wc in eye_parts:  # eye lines: their own width profile, always kept, in the ink
        wprof[len(strokes)] = wc
        ink_edge.add(len(strokes))
        strokes.append(pts)
    centre = Image.new("L", (S, S), 0)
    cdr = ImageDraw.Draw(centre)
    width = np.zeros((S, S), np.float32)
    smask = Image.new("L", (S * K, S * K), 0)
    sdr = ImageDraw.Draw(smask)
    fill_np = np.array(fill)  # the block layer, for the visibility check
    out = big.copy()
    odr = ImageDraw.Draw(out)
    lifting = LIFT > 0 and rng.random() < LIFT
    for si, pts in enumerate(strokes):
        pts = resample(np.asarray(pts, float), 0.5)
        if len(pts) < 4:
            continue
        w = profile(rng, len(pts), fixed_width[si] if si in fixed_width else rng.uniform(0.8, 2.0) if si in lash else rng.uniform(0.6, 1.6) if si in thin else rng.uniform(6, BOLDMAX if BOLD else 14) if si in bold else float(np.exp(rng.uniform(np.log(0.7), np.log(14)))) if V10 else rng.uniform(0.8, 8.0 if V2 else 5.0))
        col = colour_of.get(si) or (ink if si in ink_edge or rng.random() < 0.8 else shade(palette(rng), rng))
        if BOLD and si in bold and si not in colour_of:  # bold lines come in ink, a dark colour (brown) or a bright one
            u = rng.random()
            col = ink if u < 0.45 else shade(palette(rng), rng) if u < 0.8 else palette(rng)
        if V11 and si not in colour_of and si not in ink_edge and rng.random() < 0.2:
            col = tuple(int(v) for v in np.full(3, rng.uniform(120, 195)))  # a light grey line is still a line
        if si in wprof:
            w = np.interp(np.linspace(0, 1, len(pts)), np.linspace(0, 1, len(wprof[si])), wprof[si])
            if si in lit:  # light side thinner, shadow side heavier
                d = np.gradient(pts, axis=0)
                nrm = np.stack([-d[:, 1], d[:, 0]], 1) / (np.hypot(d[:, 0], d[:, 1])[:, None] + 1e-9)
                w = w * (1 + 0.35 * np.abs(nrm @ lit[si]) * np.sign(nrm @ lit[si] + 1e-9) * -1)
            w = np.maximum(w, 0.5)
        if si in lash:  # a lash: thick at the lid, sharp at the tip
            w = w.max() * np.linspace(1.0, 0.15, len(pts))
        if V2 and si not in ink_edge:  # on a dark area, an artist uses light strokes (white hair strands on black)
            xi = np.clip(pts[:, 0].astype(int), 0, S - 1)
            yi = np.clip(pts[:, 1].astype(int), 0, S - 1)
            if fill_np[yi, xi].mean() < 80 and rng.random() < 0.7:
                col = tuple(int(v) for v in rng.uniform(200, 255, 3))
        # an artist's stroke is visible: skip strokes that would vanish into the colour under them (their label
        # would teach the model to invent lines)
        xi = np.clip(pts[:, 0].astype(int), 0, S - 1)
        yi = np.clip(pts[:, 1].astype(int), 0, S - 1)
        under = fill_np[yi, xi].astype(float)
        if (V10 or COLTRACE) and si not in colour_of and si not in ink_edge and rng.random() < (0.3 if COLTRACE else 0.2):
            # colour trace (iro-tore): the line is a darker shade of the colour it runs over, still a line
            col = tuple(int(v * rng.uniform(0.35, 0.6)) for v in np.median(under, 0))
        if si in strand:
            col = tuple(int(v) for v in np.clip(np.median(under, 0) * strand[si], 0, 255))
        if si not in ink_edge and np.median(np.abs(under - np.array(col, float)).sum(1)) < (36 if si in strand else 90):
            continue
        # a line at least 25 px long may be lifted; not the closed edge of an ink block, whose body shows where it runs
        mark = lifts(rng, len(pts)) if lifting and len(pts) > 50 and si not in ink_edge and rng.random() < 0.5 else None
        for i, ((x, y), ww) in enumerate(zip(pts * K, w * K)):
            rr = ww / 2
            if mark is None:
                odr.ellipse([x - rr, y - rr, x + rr, y + rr], fill=col)
            elif mark[i] > 0.02:  # lighter and a little thinner
                r2 = rr * (0.6 + 0.4 * mark[i])
                odr.ellipse([x - r2, y - r2, x + r2, y + r2], fill=tuple(int(v) for v in under[i] + (np.array(col, float) - under[i]) * mark[i]))
            sdr.ellipse([x - rr, y - rr, x + rr, y + rr], fill=255)
        cdr.line([tuple(p) for p in pts], fill=255, width=1)
        for (x, y), ww in zip(pts, w):
            xi, yi = int(round(x)), int(round(y))
            if 0 <= xi < S and 0 <= yi < S:
                width[yi, xi] = max(width[yi, xi], ww)
    if V4 and rng.random() < 0.3:  # soft-edged lines (pencil, airbrush): blur the drawing near the strokes only
        soft = out.filter(ImageFilter.GaussianBlur(rng.uniform(0.5, 1.5) * K))
        out = Image.composite(soft, out, smask.filter(ImageFilter.GaussianBlur(2 * K)))
    for poly in thin_ink:  # a thin ink block is a thick line: its body is stroke, its ridge the centreline (width 2 x depth)
        sdr.polygon([tuple(p) for p in poly * K], fill=255)
        m = Image.new("L", (S, S), 0)
        ImageDraw.Draw(m).polygon([tuple(p) for p in poly], fill=255)
        d = ndimage.distance_transform_edt(np.array(m) > 0)
        ridge = (d >= ndimage.maximum_filter(d, 3)) & (d > 1)
        cdr_np = np.array(centre); cdr_np[ridge] = 255; centre = Image.fromarray(cdr_np); cdr = ImageDraw.Draw(centre)
        width = np.where(ridge, 2 * d, width).astype(np.float32)
    clean = out.resize((S, S), Image.LANCZOS)
    alpha = np.array(smask.resize((S, S), Image.BOX), np.float32) / 255  # soft line coverage: thickness, taper, anti-aliasing
    stroke = alpha > 0.5
    centre = np.array(centre) > 0
    if LIFT > 0:
        stroke = stroke | centre  # a line thinner than a pixel came out as dashes
    width = np.where(centre, np.maximum(width, 0.8), 0).astype(np.float32)
    return clean, fill, centre, width, stroke, alpha


def degrade(img, rng):
    """Like an image from the web: resampled, blurred, JPEG-compressed, a little noise."""
    if rng.random() < 0.6:
        f = rng.uniform(0.5, 0.95)
        img = img.resize((int(S * f), int(S * f)), Image.BILINEAR).resize((S, S), Image.BICUBIC)
    if rng.random() < 0.5:
        img = img.filter(ImageFilter.GaussianBlur(rng.uniform(0.3, 1.2)))
    a = np.array(img).astype(np.float32)
    if V7 and rng.random() < 0.6:
        # material texture: the eye reads it as paper / paint, never as pen lines (the labels stay clean)
        from scipy.ndimage import gaussian_filter
        tex = np.zeros((S, S), np.float32)
        if rng.random() < 0.7:  # watercolour blooms: soft low-frequency blotches
            n = gaussian_filter(rng.normal(size=(S, S)).astype(np.float32), rng.uniform(5, 18))
            tex += rng.uniform(0.04, 0.14) * n / (np.abs(n).max() + 1e-6)
        if rng.random() < 0.7:  # paper grain: fine, slightly smoothed noise
            n = gaussian_filter(rng.normal(size=(S, S)).astype(np.float32), rng.uniform(0.6, 1.6))
            tex += rng.uniform(0.02, 0.08) * n / (np.abs(n).max() + 1e-6)
        if rng.random() < 0.3:  # pigment granulation: sparse small dark specks
            sp = gaussian_filter((rng.random((S, S)) < rng.uniform(0.002, 0.01)).astype(np.float32), 0.7)
            tex -= rng.uniform(0.15, 0.4) * sp / (sp.max() + 1e-6)
        a *= (1 + tex)[..., None]
    if rng.random() < 0.5:
        a += rng.normal(0, rng.uniform(1, 5), a.shape)
    img = Image.fromarray(np.clip(a, 0, 255).astype(np.uint8))
    if rng.random() < 0.85:
        b = io.BytesIO()
        img.save(b, "JPEG", quality=int(rng.uniform(25, 95)))
        img = Image.open(b).convert("RGB")
    return img


def paper_pattern(rng, n):
    """An n x n multiplier (0-1 per RGB channel, 1 = no change) with one of the regular paper / print patterns."""
    yy, xx = np.mgrid[0:n, 0:n].astype(np.float32)
    ang = np.deg2rad(rng.uniform(-4, 4))
    v = yy * np.cos(ang) - xx * np.sin(ang)
    u = xx * np.cos(ang) + yy * np.sin(ang)
    kind = rng.choice(["ruled", "grid", "tone", "scan"], p=[0.35, 0.2, 0.3, 0.15])
    col = np.array(rng.choice([[0.55, 0.7, 0.95], [0.6, 0.6, 0.6], [0.75, 0.75, 0.8], [0.95, 0.6, 0.6], [0.4, 0.4, 0.45]]), np.float32)
    k = rng.uniform(0.25, 0.7)  # strength
    if kind in ("ruled", "grid"):
        per = rng.uniform(9, 30) if kind == "ruled" else rng.uniform(7, 18)
        wid = rng.uniform(0.6, 1.8)
        d = np.abs(((v + rng.uniform(0, per)) % per) - per / 2)
        m = np.clip(wid - (per / 2 - d), 0, 1)
        if kind == "grid":
            d2 = np.abs(((u + rng.uniform(0, per)) % per) - per / 2)
            m = np.maximum(m, np.clip(wid - (per / 2 - d2), 0, 1))
        if kind == "ruled" and rng.random() < 0.5:  # a margin line
            x0 = rng.uniform(0.05, 0.3) * n
            m = np.maximum(m, np.clip(1.5 - np.abs(u - x0), 0, 1))
    elif kind == "tone":
        per = rng.uniform(3.5, 8)
        r = per * rng.uniform(0.18, 0.4)
        a = ((u % per) - per / 2) ** 2 + ((v % per) - per / 2) ** 2
        m = np.clip(r + 0.5 - np.sqrt(a), 0, 1)
        col = np.array([0.15, 0.15, 0.15], np.float32)
        if rng.random() < 0.6:  # tone over a region only, as on a manga background or a shadow
            from scipy.ndimage import gaussian_filter
            reg = gaussian_filter(rng.normal(size=(n, n)).astype(np.float32), n / 8) > 0
            m = m * reg
    else:  # scan lines / stripes
        per = rng.uniform(3, 9)
        m = 0.5 + 0.5 * np.cos(2 * np.pi * v / per)
        k = rng.uniform(0.08, 0.25)
    return 1 - k * m[..., None] * (1 - col[None, None, :])


def sample(rng):
    global INKFILL, EYES, BOLD, SOFTDARK, STRIPES
    if PLAIN and rng.random() < PLAIN:  # a plain sample: every optional extra off for this one
        keep = (INKFILL, EYES, BOLD, SOFTDARK, STRIPES)
        INKFILL = EYES = BOLD = SOFTDARK = STRIPES = False
        try:
            clean, fill, centre, width, stroke, alpha = make(rng)
        finally:
            INKFILL, EYES, BOLD, SOFTDARK, STRIPES = keep
    else:
        clean, fill, centre, width, stroke, alpha = make(rng)
    if BGPAT and rng.random() < BGPAT:
        pat = paper_pattern(rng, S)
        clean = Image.fromarray(np.clip(np.asarray(clean, np.float32) * pat, 0, 255).astype(np.uint8))
        fill = Image.fromarray(np.clip(np.asarray(fill, np.float32) * pat, 0, 255).astype(np.uint8))
    return {
        "alpha": (alpha * 255).astype(np.uint8),
        "input": np.array(degrade(clean, rng), np.uint8),
        "fill": np.array(fill, np.uint8),
        "centre": centre.astype(np.uint8),
        "width": width,
        "stroke": stroke.astype(np.uint8),
    }


def sheet(path, seed):
    rng = np.random.default_rng(seed)
    rows = []
    for _ in range(6):
        s = sample(rng)
        cen = np.stack([255 - 255 * s["centre"]] * 3, -1).astype(np.uint8)
        stk = np.stack([255 - 255 * s["stroke"]] * 3, -1).astype(np.uint8)
        wid = np.clip(s["width"] * 40, 0, 255).astype(np.uint8)
        wid = np.stack([255 - wid] * 3, -1)
        rows.append(np.concatenate([s["input"], s["fill"], stk, cen, wid], 1))
    Image.fromarray(np.concatenate(rows, 0)).save(path)


if __name__ == "__main__":
    if sys.argv[1] == "--sheet":
        sheet(sys.argv[2], int(sys.argv[3]) if len(sys.argv) > 3 else 0)
    else:
        import os
        out, n = sys.argv[1], int(sys.argv[2])
        seed = int(sys.argv[3]) if len(sys.argv) > 3 else 0
        os.makedirs(out, exist_ok=True)
        rng = np.random.default_rng(seed)
        for i in range(n):
            np.savez_compressed(f"{out}/{i:06d}.npz", **sample(rng))
