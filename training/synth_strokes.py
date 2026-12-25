"""Drawn pictures whose every pen stroke is known, for teaching which ink is ONE line: locks of hair that fall from a crown
to their tips and lie over each other, strands inside them, a face, a collar, folds in cloth. A line hidden by a lock in
front of it ends there; one the pen lifted for a moment goes on as the same line. Edges between colours without a line
(shadows, shine) are in the pictures too: they are no strokes.

  picture(rng, size) -> (size x size x 3 uint8, [{"line": id, "pts": n x 2 array in px, "w": width}])
usage: python synth_strokes.py <sheet.png> [seed]     pictures | their strokes, a colour each
"""
import colorsys
import io
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

Z = 2  # drawn at twice the size


def hsv(h, s, v): return np.array([255 * c for c in colorsys.hsv_to_rgb(h % 1, float(np.clip(s, 0, 1)), float(np.clip(v, 0, 1)))], np.float32)


def bez(p, n=90):
    t = np.linspace(0, 1, n)[:, None]; p = np.asarray(p, float); return p[0] * (1 - t) ** 3 + 3 * p[1] * t * (1 - t) ** 2 + 3 * p[2] * t ** 2 * (1 - t) + p[3] * t ** 3


def even(p, step=1.0):
    """The same way with a point every step."""
    s = np.r_[0, np.cumsum(np.hypot(*np.diff(p, axis=0).T))]; n = max(2, int(s[-1] / step) + 1); t = np.linspace(0, s[-1], n); return np.stack([np.interp(t, s, p[:, 0]), np.interp(t, s, p[:, 1])], 1)


class Sheet:
    def __init__(self, rng, size):
        self.r = rng; self.n = size * Z; self.img = np.zeros((self.n, self.n, 3), np.float32); self.lines = []; self.next = 0; u = rng.uniform
        self.ink = hsv(rng.random(), u(0, 0.7), u(0, 0.3)) if rng.random() < 0.8 else hsv(rng.random(), u(0.3, 0.9), u(0.3, 0.6)); self.base = size * np.exp(u(np.log(0.0012), np.log(0.0058))) * Z; self.lift = u(0, 0.5) if rng.random() < 0.5 else 0.0

    def mask(self, poly):
        im = Image.new("L", (self.n, self.n), 0); ImageDraw.Draw(im).polygon([tuple(q) for q in poly], fill=255); return np.asarray(im) > 0

    def fill(self, poly, colour, hides=True, clip=None, alpha=1.0):
        m = self.mask(poly); m = m if clip is None else m & clip
        c = np.asarray(colour, np.float32); self.img[m] = self.img[m] * (1 - alpha) + (c if c.ndim == 1 else c[m]) * alpha
        if hides:  # the strokes under it: only what still shows
            left = []
            for q in self.lines:
                p = q["pts"]; i = np.clip(p.astype(int), 0, self.n - 1); on = ~m[i[:, 1], i[:, 0]]
                left += self.runs(q, on)
            self.lines = left
        return m

    @staticmethod
    def runs(q, on):
        """The visible stretches of a stroke. A short hidden bit does not make two lines of it."""
        if on.all(): return [q]
        e = np.flatnonzero(np.diff(np.r_[0, on.astype(int), 0])).reshape(-1, 2); out = []
        for k, (a, b) in enumerate(e):
            if b - a < 6 * Z: continue
            out.append({**q, "pts": q["pts"][a:b], "part": (q.get("part", 0), a), "gap": a - e[k - 1][1] if k else 1e9})
        ids = q["line"]
        for k, o in enumerate(out):
            if k and o["gap"] > 14 * Z: ids = q["line"] + 0.001 * k + 1e-6 * o["part"][1]
            o["line"] = ids
        return out

    def stroke(self, p, w=1.0, colour=None, taper=(0.15, 0.6), real=True, alpha=1.0, clip=None):
        r = self.r; p = even(np.asarray(p, float)); n = len(p)
        if n < 8 * Z: return
        t = np.linspace(0, 1, n); a, b = (max(1e-3, v * r.uniform(0.3, 1.5)) for v in taper); prof = np.clip(np.minimum(t / a, 1), 0.15, 1) * np.clip(np.minimum((1 - t) / b, 1), 0.12, 1) ** 0.7
        k = np.clip(np.convolve(r.normal(0, 1, n + 60), np.ones(61) / 61, "valid") * 2.0, -0.5, 0.5); wd = np.maximum(0.7, self.base * w * prof * (1 + k)); on = np.ones(n, bool)
        while self.lift and r.random() < self.lift:  # the pen lifted for a moment: still one line
            c = r.integers(0, n); on[c:c + int(r.uniform(2, 11) * Z)] = False
        if clip is not None: i = np.clip(p.astype(int), 0, self.n - 1); on &= clip[i[:, 1], i[:, 0]]
        im = Image.new("L", (self.n, self.n), 0); d = ImageDraw.Draw(im)
        for j in range(0, n - 1, 2):
            if on[j]: q = p[j]; z = wd[j] / 2; e = p[min(n - 1, j + 2)]; d.line([tuple(q), tuple(e)], fill=255, width=max(1, int(round(wd[j])))); d.ellipse([q[0] - z, q[1] - z, q[0] + z, q[1] + z], fill=255)
        m = np.asarray(im, np.float32)[..., None] / 255 * alpha; self.img = self.img * (1 - m) + (self.ink if colour is None else colour) * m
        if real: self.lines += self.runs({"line": self.next, "pts": p, "w": float(np.median(wd))}, on); self.next += 1


def lock(s, a, tip, wide, bend, colour, shade, inner, outline=1.0):
    """One lock from a (its root) to tip: two sides that meet in the point, strands and a shadow inside."""
    r = s.r; u = r.uniform; a, tip = np.asarray(a, float), np.asarray(tip, float); d = tip - a; L = np.hypot(*d); nr = np.array([-d[1], d[0]]) / (L + 1e-6); c = a + d * 0.33 + nr * bend * L; e = a + d * 0.72 + nr * bend * L * u(0.3, 1.3)
    root = u(0.05, 0.6); l = bez([a - nr * wide * root, c - nr * wide, e - nr * wide * u(0.5, 1), tip]); g = bez([a + nr * wide * root, c + nr * wide, e + nr * wide * u(0.5, 1), tip]); body = s.fill(np.concatenate([l, g[::-1]]), colour)
    at = lambda f: l * (1 - f) + g * f
    if r.random() < 0.6: f = u(0.15, 0.6); s.fill(np.concatenate([l, at(f)[::-1]]), shade, hides=False, clip=body, alpha=u(0.4, 1))
    for _ in range(r.poisson(inner)):
        f = u(0.1, 0.9); i = sorted(r.integers(0, 90, 2))
        if i[1] - i[0] > 14: s.stroke((at(f) + (at(np.clip(f + r.normal(0, 0.12), 0.05, 0.95)) - at(f)) * np.linspace(0, 1, 90)[:, None])[i[0]:i[1] + 1], u(0.4, 0.9), taper=(0.3, 0.6), colour=None if r.random() < 0.7 else shade * u(0.5, 0.9))
    if outline:
        cut = r.integers(0, 25) if r.random() < 0.4 else 0
        for q in (l, g):
            if r.random() < 0.94: s.stroke(q[cut:], outline * u(0.8, 1.3))
    return body


def hair(s, cx, cy, R):
    r = s.r; u = r.uniform; h, sa, v = r.random(), u(0, 0.8), u(0.12, 1); base = hsv(h, sa, v); shade = hsv(h + u(-0.05, 0.05), min(1, sa * 1.3 + 0.08), v * u(0.5, 0.85)); crown = np.array([cx + u(-0.25, 0.25) * R, cy - R * u(0.75, 1.0)]); long = u(1.3, 3.2); curl = u(-0.35, 0.35); inner = u(0, 3.5); line = u(0.7, 1.5) if r.random() < 0.95 else 0
    var = lambda c: np.clip(c * u(0.93, 1.07), 0, 255)
    def falls(n, spread, length, wide, far):
        for t in r.permutation(np.linspace(-1, 1, n)):
            t = t + r.normal(0, 0.05); ang = t * spread; tip = crown + np.array([np.sin(ang) * R * far * u(0.85, 1.2), (0.7 + 0.3 * np.cos(ang)) * R * length * u(0.8, 1.15)]); lock(s, crown + np.array([np.sin(ang) * R * 0.08, 0]) + r.normal(0, 0.02 * R, 2), tip, wide * R * u(0.6, 1.5), -np.sign(t) * u(0.05, 0.34) + curl * 0.3, var(base), var(shade), inner, line)
    s.fill(np.stack([cx + 1.02 * R * np.cos(np.linspace(0, 2 * np.pi, 60)), cy - 0.05 * R + 1.05 * R * np.sin(np.linspace(0, 2 * np.pi, 60))], 1), shade)
    falls(r.integers(9, 20), u(1.0, 1.6), long, u(0.12, 0.26), u(0.95, 1.4)); face(s, cx, cy, R)
    # the cap of hair over the skull, then side locks past the cheeks, then the fringe down to the eyes
    q = np.linspace(-np.pi, 0, 50); s.fill(np.concatenate([np.stack([cx + 1.0 * R * np.cos(q), cy - 0.02 * R + 1.02 * R * np.sin(q)], 1), bez([(cx + R, cy), (cx + 0.6 * R, cy - 0.75 * R), (cx - 0.6 * R, cy - 0.75 * R), (cx - R, cy)])]), base); s.stroke(np.stack([cx + 1.0 * R * np.cos(q), cy - 0.02 * R + 1.02 * R * np.sin(q)], 1), line or 0.8, taper=(0.1, 0.1))
    for k in (-1, 1):
        for _ in range(r.integers(2, 6)): a = crown + np.array([k * u(0.05, 0.4), u(0, 0.12)]) * R; lock(s, a, (cx + k * R * u(0.72, 1.3), cy + R * u(0.3, 1.0) * long * 0.7), R * u(0.06, 0.17), -k * u(0.12, 0.32) + r.normal(0, 0.04), var(base), var(shade), inner, line)
    falls(r.integers(7, 17), u(0.8, 1.25), u(0.8, 1.2), u(0.07, 0.17), u(0.65, 1.0))
    for _ in range(r.integers(0, 4)):  # loose strands across everything
        a = crown + r.normal(0, 0.2 * R, 2); k = r.choice([-1, 1]); s.stroke(bez([a, a + np.array([k * u(0.2, 0.8), u(-0.2, 0.3)]) * R, a + np.array([k * u(0.5, 1.2), u(0.4, 1.2)]) * R, a + np.array([k * u(0.4, 1.4), u(0.8, 2)]) * R]), u(0.4, 0.9), taper=(0.3, 0.7))
    if r.random() < 0.6:  # shine: a jagged light band, mostly without a line
        n = r.integers(8, 20); x = np.linspace(cx - 0.75 * R, cx + 0.75 * R, 2 * n); y = cy - R * u(0.35, 0.6) + 0.25 * R * ((x - cx) / R) ** 2; t = R * u(0.03, 0.09); p = np.concatenate([np.stack([x, y - t * u(0.4, 2.2, 2 * n)], 1), np.stack([x, y + t * u(0.4, 2.2, 2 * n)], 1)[::-1]]); s.fill(p, np.clip(base * 1.5 + 50, 0, 255), hides=False, alpha=u(0.5, 1))


def face(s, cx, cy, R):
    r = s.r; u = r.uniform; skin = hsv(u(0.02, 0.09), u(0.05, 0.45), u(0.7, 1)); w, chin = R * u(0.68, 0.85), cy + R * u(0.95, 1.2); nk = w * u(0.3, 0.45)
    s.fill([(cx - nk, cy), (cx + nk, cy), (cx + nk * 1.1, chin + R), (cx - nk * 1.1, chin + R)], skin * 0.88)
    for k in (-1, 1): s.stroke(bez([(cx + k * nk, chin - 0.15 * R), (cx + k * nk, chin + 0.2 * R), (cx + k * nk * 1.05, chin + 0.5 * R), (cx + k * nk * 1.5, chin + 0.9 * R)]))
    j = np.concatenate([bez([(cx - w, cy - 0.3 * R), (cx - w, cy + 0.55 * R), (cx - 0.35 * w, chin), (cx, chin)]), bez([(cx, chin), (cx + 0.35 * w, chin), (cx + w, cy + 0.55 * R), (cx + w, cy - 0.3 * R)])[1:]]); s.fill(np.concatenate([j, bez([(cx + w, cy - 0.3 * R), (cx + w, cy - 1.05 * R), (cx - w, cy - 1.05 * R), (cx - w, cy - 0.3 * R)])]), skin); s.stroke(j, u(0.8, 1.4), taper=(0.1, 0.1))
    if r.random() < 0.5: s.fill([(cx - w, cy - 0.5 * R), (cx + w, cy - 0.5 * R), (cx + w, cy - 0.1 * R), (cx, cy + u(-0.1, 0.1) * R), (cx - w, cy - 0.05 * R)], skin * 0.82, hides=False, alpha=0.8)
    for k in (-1, 1):
        ex, ey = cx + k * w * 0.48, cy + 0.12 * R; e = R * u(0.16, 0.24); op = e * u(0.3, 0.9); s.fill(np.stack([ex + e * np.cos(np.linspace(0, 6.28, 30)), ey + op * np.sin(np.linspace(0, 6.28, 30))], 1), (250, 250, 250)); q = np.stack([ex + 0.5 * e * np.cos(np.linspace(0, 6.28, 50)), ey + op * 0.95 * np.sin(np.linspace(0, 6.28, 50))], 1); s.fill(q, hsv(r.random(), 0.6, u(0.2, 0.9))); s.stroke(q, 0.8, taper=(0.02, 0.02)); s.stroke(bez([(ex - e * 1.1, ey), (ex - e * 0.6, ey - op * 1.6), (ex + e * 0.6, ey - op * 1.6), (ex + e * 1.1, ey)]), u(1.5, 3), taper=(0.2, 0.2)); s.stroke(bez([(ex - e * 0.7, ey + op * 0.9), (ex - 0.2 * e, ey + op * 1.25), (ex + 0.2 * e, ey + op * 1.25), (ex + e * 0.7, ey + op * 0.9)]), 0.6); b = ey - op - R * u(0.1, 0.25); s.stroke(bez([(ex - e, b + k * 0.04 * R), (ex - 0.3 * e, b - 0.06 * R), (ex + 0.3 * e, b - 0.06 * R), (ex + e, b - k * 0.04 * R)]), u(0.7, 1.8))
    m = cy + 0.66 * R; s.stroke(bez([(cx - 0.18 * R, m), (cx - 0.06 * R, m + u(-0.04, 0.08) * R), (cx + 0.06 * R, m + u(-0.04, 0.08) * R), (cx + 0.18 * R, m)]), 0.8)


def cloth(s, y0):
    r = s.r; u = r.uniform; n = s.n; c = hsv(r.random(), u(0, 0.8), u(0.1, 1)); cx = n * u(0.35, 0.65); top = bez([(cx - n * u(0.4, 0.7), n * 1.05), (cx - n * 0.35, y0 + u(0, 0.15) * n), (cx - n * 0.12, y0), (cx - n * 0.08, y0)]); rig = bez([(cx + n * 0.08, y0), (cx + n * 0.12, y0), (cx + n * 0.35, y0 + u(0, 0.15) * n), (cx + n * u(0.4, 0.7), n * 1.05)]); m = s.fill(np.concatenate([top, rig]), c)
    for q in (top, rig): s.stroke(q, u(0.9, 1.5), taper=(0.05, 0.05))
    for _ in range(r.integers(4, 18)):  # folds: they start at a seam or a bend and run out
        a = np.array([u(0, 1) * n, y0 + u(0, 0.6) * n]); th = u(0, np.pi); L = u(0.05, 0.4) * n; d = np.array([np.cos(th), np.sin(th)]) * L; k = np.array([-d[1], d[0]]) * u(-0.4, 0.4); q = bez([a, a + d * 0.33 + k, a + d * 0.66 + k, a + d])
        if r.random() < 0.5: s.fill(np.concatenate([q, (q + k * u(0.2, 0.8))[::-1]]), c * u(0.6, 0.9), hides=False, clip=m, alpha=0.8)
        s.stroke(q, u(0.5, 1.2), taper=(0.1, 0.9), clip=m)
    if r.random() < 0.5:  # a collar or band: two lines side by side stay two
        w = n * u(0.012, 0.05); q = bez([(cx - n * 0.3, y0 + 0.35 * n), (cx - n * 0.1, y0 + u(0.1, 0.5) * n), (cx + n * 0.1, y0 + u(0.1, 0.5) * n), (cx + n * 0.3, y0 + 0.35 * n)]); s.fill(np.concatenate([q, (q + (0, w))[::-1]]), hsv(r.random(), 0.5, u(0.2, 1))); s.stroke(q, 0.9, taper=(0.05, 0.05)); s.stroke(q + (0, w), 0.9, taper=(0.05, 0.05))


def picture(rng, size=768):
    s = Sheet(rng, size); u = rng.uniform; n = s.n; bg = hsv(rng.random(), u(0, 0.3), u(0.8, 1)) if rng.random() < 0.7 else np.array([255.0] * 3); s.img[:] = bg
    for _ in range(rng.integers(0, 5) if rng.random() < 0.4 else 0): p = rng.uniform(0, n, (3, 2)); s.fill(p, hsv(rng.random(), u(0, 0.6), u(0.4, 1)))
    R = n * u(0.2, 0.42); cx, cy = n * u(0.3, 0.7), n * u(0.3, 0.6); cloth(s, min(0.9 * n, cy + R * u(1.1, 1.5))); hair(s, cx, cy, R)
    # locks again, large, wherever: a view into hair, long lines side by side
    if rng.random() < 0.35:
        c = hsv(rng.random(), u(0, 0.8), u(0.15, 1)); a0 = rng.uniform(0, n, 2); th = u(0, 6.28); d = np.array([np.cos(th), np.sin(th)]) * n * u(0.5, 1.0); nr = np.array([-d[1], d[0]]) / np.hypot(*d); b = u(-0.25, 0.25); w = n * u(0.02, 0.06)
        for k in rng.permutation(rng.integers(5, 14)): lock(s, a0 + nr * w * 1.3 * k + rng.normal(0, 0.01 * n, 2), a0 + d * u(0.8, 1.1) + nr * w * 0.9 * k + rng.normal(0, 0.03 * n, 2), w * u(0.7, 1.4), b + rng.normal(0, 0.03), np.clip(c * u(0.92, 1.08), 0, 255), c * 0.75, u(0.5, 4))
    if rng.random() < 0.15: s.img = np.repeat(s.img.mean(-1, keepdims=True), 3, -1)  # black and white
    im = Image.fromarray(np.clip(s.img, 0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(u(0.4, 1.3))).resize((size, size), Image.BOX)
    if rng.random() < 0.4: z = int(size * u(0.5, 0.95)); im = im.resize((z, z), Image.BILINEAR).resize((size, size), Image.BICUBIC)
    if rng.random() < 0.5: f = io.BytesIO(); im.save(f, "JPEG", quality=int(u(40, 92))); im = Image.open(io.BytesIO(f.getvalue())).convert("RGB")
    out = []
    for q in s.lines:
        p = q["pts"] / Z; on = ((p >= 0) & (p < size)).all(1)
        for k, o in enumerate(Sheet.runs({"line": q["line"], "pts": p, "w": q["w"] / Z}, on)):
            if len(o["pts"]) > 8: out.append({"line": o["line"], "pts": o["pts"][::2], "w": o["w"]})
    ids = {v: i for i, v in enumerate(sorted({o["line"] for o in out}))}
    return np.asarray(im), [{**o, "line": ids[o["line"]]} for o in out]


if __name__ == "__main__":
    rng = np.random.default_rng(int(sys.argv[2]) if len(sys.argv) > 2 else 1); sheet = Image.new("RGB", (4 * 512, 3 * 512), "white")
    for i in range(6):
        a, L = picture(rng); sheet.paste(Image.fromarray(a).resize((512, 512)), ((i % 2) * 1024, (i // 2) * 512)); im = Image.new("RGB", (1024, 1024), "white"); d = ImageDraw.Draw(im); col = np.random.default_rng(3).random(5000)
        for o in L: d.line([tuple(q * 1024 / 768) for q in o["pts"]], fill=tuple(int(v * 0.85) for v in hsv(col[o["line"]], 0.95, 1)), width=3)
        sheet.paste(im.resize((512, 512)), ((i % 2) * 1024 + 512, (i // 2) * 512))
    sheet.save(sys.argv[1])
