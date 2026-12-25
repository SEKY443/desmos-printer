"""Drawn eyes with exact answers, for training the eye-parts model (train_eyeparts.py): every eye is made up from random
shapes and colours in many styles, so which pixel is upper lid (with its lashes), iris, pupil, white or lower lid is known
exactly. What lies in front (hair) hides the parts under it. Most are drawn into real pictures, over the eye that is there.

usage: python synth_eyes.py <sheet.png>     a sheet of examples with their answers
"""
import colorsys
import io
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

PARTS = ("lash", "iris", "pupil", "white", "lid")
S = 512
B = 1024  # drawn at twice the size


def bez(p, n=60):
    t = np.linspace(0, 1, n)[:, None]; p = np.asarray(p, float)
    return p[0] * (1 - t) ** 3 + 3 * p[1] * t * (1 - t) ** 2 + 3 * p[2] * t ** 2 * (1 - t) + p[3] * t ** 3


def hsv(h, s, v): return tuple(int(255 * c) for c in colorsys.hsv_to_rgb(h % 1, float(np.clip(s, 0, 1)), float(np.clip(v, 0, 1))))


class Layer:
    """A drawing with one mask per part: draw(shape, colour, part) paints, and takes the pixels from the parts under it."""

    def __init__(self, img): self.img = img; self.m = {p: np.zeros((B, B), bool) for p in PARTS}

    def mask(self, poly=None, line=None, width=1):
        im = Image.new("L", (B, B), 0); d = ImageDraw.Draw(im)
        if poly is not None: d.polygon([tuple(q) for q in poly], fill=255)
        if line is not None:
            d.line([tuple(q) for q in line], fill=255, width=max(1, int(round(width))), joint="curve")
        return np.asarray(im) > 127

    def paint(self, mask, colour, part=None, alpha=1.0, hides=True, spare=()):
        """colour: (r, g, b) or a B x B x 3 field; spare: parts that count as going on under it"""
        c = np.asarray(colour, np.float32)
        a = self.img[mask]; self.img[mask] = a * (1 - alpha) + (c if c.ndim == 1 else c[mask]) * alpha
        if hides:
            for p in PARTS:
                if p not in spare: self.m[p][mask] = False
        if part: self.m[part][mask] = True


def field(c0, c1, y0, y1, noise=None):
    """A top-to-bottom change from c0 to c1."""
    t = np.clip((np.arange(B) - y0) / max(1, y1 - y0), 0, 1)[:, None, None]
    return np.broadcast_to(np.asarray(c0, np.float32) * (1 - t) + np.asarray(c1, np.float32) * t, (B, B, 3)).copy()


def eye(rng, img):
    """Draws an eye in the middle of img (B x B x 3 float, 0-255) -> Layer. The eye is about 0.62 B wide."""
    L = Layer(img); u = lambda a, b: rng.uniform(a, b); on = lambda p: rng.random() < p; grey = on(0.15)
    col = (lambda c: tuple([int(0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2])] * 3)) if grey else (lambda c: c)
    W = 0.62 * B; tilt = rng.normal(-0.06, 0.13); cx, cy = B / 2, B * 0.53
    up, low = u(0.16, 0.62) if on(0.8) else u(0.05, 0.16), u(0.05, 0.36)
    peak = u(-0.25, 0.3)
    P = lambda x, y: (cx + W * (x * np.cos(tilt) - y * np.sin(tilt)), cy + W * (x * np.sin(tilt) + y * np.cos(tilt)))
    A = lambda pts: np.array([P(*q) for q in pts])
    top = bez([(-0.5, u(-0.02, 0.1)), (-0.42 + peak * 0.3, -up * u(0.9, 1.35)), (0.3 + peak * 0.5, -up * u(0.9, 1.35)), (0.5, u(-0.06, 0.08))])
    bot = bez([top[-1], (0.36, low * u(0.9, 1.4)), (-0.25, low * u(0.9, 1.4)), top[0]])
    hue = rng.random(); hair_h = rng.random() if on(0.6) else u(0.02, 0.1); closed = on(0.07)
    # ink: mostly black or nearly, often a dark brown, red, purple or blue, now and then a light colour
    k = rng.random()
    ink = (u(0, 30),) * 3 if k < 0.4 else hsv(u(0.93, 1.09), u(0.3, 0.8), u(0.08, 0.4)) if k < 0.65 else hsv(hair_h, u(0.3, 0.8), u(0.1, 0.42)) if k < 0.92 else hsv(rng.random(), u(0.3, 0.8), u(0.45, 0.75))
    ink = col(tuple(int(v) for v in ink)); lwid = u(0.006, 0.022) * W
    white = A(np.concatenate([top, bot]))
    M = L.mask(white)
    # make-up or a blush round the eye
    if on(0.3):
        g = np.asarray(Image.fromarray((L.mask(line=A(top if on(0.6) else bot), width=u(0.1, 0.35) * W) * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(u(4, 50)))).astype(np.float32)[..., None] / 255 * u(0.3, 0.9)
        L.img[:] = L.img * (1 - g) + np.asarray(col(hsv(u(0.92, 1.06) if on(0.8) else rng.random(), u(0.3, 0.8), u(0.6, 1))), np.float32) * g
    if not closed:
        wv = u(0.82, 1.0); wc = col(hsv(rng.random(), u(0, 0.12), wv)); full = on(0.93)
        L.paint(M, wc, "white" if full else None)
        # the iris: round to tall, cut off by the lids; its top darker, with a ring, streaks, a light lower part
        rx = u(0.15, 0.33) * W * min(1.0, (up + low) / 0.42 + 0.25); ry = rx * u(1.0, 1.55); ix, iy = P(u(-0.16, 0.16), (low - up) * 0.5 * u(0.4, 1.0) + u(-0.05, 0.05))
        yy, xx = np.mgrid[0:B, 0:B]; r = np.hypot((xx - ix) / rx, (yy - iy) / ry); I = (r < 1) & M
        s, v = u(0.25, 0.95), u(0.35, 0.95)
        if on(0.2): s, v = u(0, 0.7), u(0.08, 0.35)
        c0, c1 = col(hsv(hue, s, v * u(0.25, 0.9))), col(hsv(hue + rng.normal(0, 0.09), s * u(0.4, 1), min(1, v * u(0.9, 1.5))))
        if on(0.1): c1 = col(hsv(rng.random(), s, v))
        L.paint(I, field(c0, c1, iy - ry, iy + ry) if on(0.75) else np.broadcast_to(np.asarray(c1, np.float32), (B, B, 3)), "iris")
        if on(0.35):
            ang = np.arctan2(yy - iy, xx - ix); st = (np.sin(ang * rng.integers(9, 30) + u(0, 6)) > u(0, 0.8)) & (r > u(0.3, 0.6)) & I
            L.paint(st, col(hsv(hue, s, v * u(0.4, 1.4))), "iris", alpha=u(0.2, 0.7))
        if on(0.35): lo = (np.hypot((xx - ix) / (rx * u(0.5, 0.9)), (yy - iy - ry * u(0.5, 0.9)) / (ry * u(0.3, 0.7))) < 1) & I; L.paint(lo, col(hsv(hue + rng.normal(0, 0.08), s * u(0.2, 0.9), 1)), "iris", alpha=u(0.4, 1))
        if on(0.35): lo = (yy < iy - ry * u(-0.2, 0.5)) & I; L.paint(lo, col(hsv(hue, s, v * u(0.1, 0.5))), "iris", alpha=u(0.5, 1))
        if on(0.75): ring = (r > 1 - u(0.03, 0.16)) & I; L.paint(ring, ink if on(0.5) else col(hsv(hue, s, v * u(0.15, 0.6))), "iris")
        if on(0.8):
            q = u(0.18, 0.55); qx = q * (u(0.25, 0.5) if on(0.12) else 1); pr = np.hypot((xx - ix) / (rx * qx), (yy - iy - ry * u(-0.15, 0.1)) / (ry * q))
            pc = col(hsv(hue, s, v * u(0.05, 0.4))) if on(0.85) else col(hsv(rng.random(), u(0, 0.8), 1))
            L.paint((pr < 1) & I, pc, "pupil")
            if on(0.15): L.paint((pr < u(0.3, 0.6)) & I, col(hsv(rng.random(), u(0, 0.9), 1)), "pupil")
        for _ in range(rng.integers(0, 4)):  # catchlights stay part of what they lie on
            hx, hy, hr = ix + rx * u(-0.6, 0.6), iy + ry * u(-0.75, 0.6), rx * u(0.06, 0.34); h = (np.hypot((xx - hx) / hr, (yy - hy) / (hr * u(0.7, 1.6))) < 1) & I; L.paint(h, (255, 255, 255), hides=False, alpha=u(0.6, 1))
        if on(0.6):  # the lid's shadow
            sh = L.mask(A(np.concatenate([top, top[::-1] + (0, u(0.03, 0.16))]))) & M; L.paint(sh, col(hsv(u(0.6, 1.05), u(0.1, 0.5), u(0.2, 0.7))), hides=False, alpha=u(0.15, 0.55))
        # the lower lid: a line all along, a part of it, or none
        if on(0.85):
            a, b = (0, 59) if on(0.4) else sorted(rng.choice(60, 2, replace=False)); lw = lwid * u(0.4, 1.3)
            if b - a > 8: L.paint(L.mask(line=A(bot[a:b + 1]), width=lw), ink if on(0.6) else col(hsv(u(0.95, 1.08), u(0.3, 0.7), u(0.3, 0.7))), "lid")
            for _ in range(rng.integers(0, 7) if on(0.4) else 0):
                i = rng.integers(3, 56); q = bot[i]; L.paint(L.mask(line=A([q, q + (u(-0.03, 0.05), u(0.02, 0.09))]), width=lw * u(0.4, 1)), ink)
    # the upper lid: one band along the top edge, thin at the inner corner, often a wing at the outer one, with lashes
    line = top if not closed else (bot[::-1] if on(0.6) else top); th = (u(0.012, 0.05) if on(0.35) else u(0.04, 0.17)) * (0.7 if closed else 1)
    x = np.linspace(0, 1, 60); prof = np.clip(np.minimum(x / u(0.05, 0.5), 1), 0.12, 1) * (1 + u(-0.4, 0.8) * x) * np.clip((1.02 - x) / u(0.02, 0.35), 0.1, 1)
    d = np.gradient(line, axis=0); nrm = np.stack([d[:, 1], -d[:, 0]], 1) / (np.hypot(d[:, 0], d[:, 1])[:, None] + 1e-9)
    upper = line + nrm * (th * prof)[:, None]; under = line - nrm * (th * prof * u(0, 0.35))[:, None]
    band = L.mask(A(np.concatenate([upper, under[::-1]])))
    if on(0.6): e = line[-1]; band |= L.mask(A([line[-6] + nrm[-6] * th * 0.9, e + (u(0.03, 0.2), u(-0.16, 0.06)), e - nrm[-1] * 0.01, line[-8]]))
    for _ in range(rng.integers(0, 14) if on(0.75) else 0):
        i = int(np.clip(rng.beta(2.2, 1.1) * 59, 2, 58)); wd = u(0.008, 0.035); le = u(0.03, 0.17); q = upper[i]; o = nrm[i] + (u(-0.2, 1.2) * (1 if x[i] > 0.4 else -0.4), 0); o = o / np.hypot(*o)
        band |= L.mask(A(np.concatenate([bez([q - d[i] / (np.hypot(*d[i]) + 1e-9) * wd, q + o * le * 0.4, q + o * le * 0.8, q + o * le], 12), [q + d[i] / (np.hypot(*d[i]) + 1e-9) * wd]])))
    ic = np.broadcast_to(np.asarray(ink, np.float32), (B, B, 3))
    if on(0.35):  # its colour changes along or across it
        c2 = np.asarray(col(hsv(u(0.9, 1.1) if on(0.6) else hair_h, u(0.3, 0.9), u(0.25, 0.75))), np.float32); f = np.clip((np.arange(B) - (cx + W * u(-0.5, 0.5))) / (W * u(0.1, 0.6)), 0, 1)[None, :, None]; f = f if on(0.5) else 1 - f
        ic = ic * (1 - f) + c2 * f
    L.paint(band, ic, "lash")
    if on(0.45):  # painted roughly: reddish or lighter patches, cracks where the skin shows; it is one lid all the same
        lo = lambda n: np.asarray(Image.fromarray((rng.random((n, int(n * u(0.4, 2)) + 2)) * 255).astype(np.uint8)).resize((B, B), Image.BICUBIC)).astype(np.float32) / 255
        warm = np.asarray(col(hsv(u(0.9, 1.08) if on(0.75) else hair_h, u(0.3, 0.85), u(0.35, 0.9))), np.float32)
        L.paint(band & (lo(rng.integers(8, 40)) > u(0.45, 0.75)), warm, hides=False, alpha=u(0.3, 1))
        if on(0.6): L.paint(band & (lo(rng.integers(14, 60)) > u(0.66, 0.85)), np.asarray(col(hsv(u(0.0, 0.08), u(0.05, 0.4), u(0.8, 1))), np.float32), hides=False, alpha=u(0.4, 1))
        for _ in range(rng.integers(0, 5)):  # loose strokes along it
            a = rng.integers(0, 40); q = line + nrm * (th * u(-0.1, 1.2)); L.paint(L.mask(line=A(q[a:a + rng.integers(8, 20)]), width=lwid * u(0.3, 1.1)), ink if on(0.6) else warm, hides=False)
    if on(0.6):  # the crease above it, not part of the lid
        a, b = rng.integers(0, 25), rng.integers(35, 60); L.paint(L.mask(line=A((line + nrm * (th * prof.max() + u(0.03, 0.14)) * np.array([1, 1]))[a:b]), width=lwid * u(0.3, 1)), ink if on(0.5) else col(hsv(u(0.97, 1.08), u(0.3, 0.7), u(0.3, 0.7))))
    if on(0.45):  # a brow
        y = -up - u(0.22, 0.45); br = bez([(-0.45, y + u(-0.05, 0.1)), (-0.2, y - 0.08), (0.2, y - 0.1), (0.55, y + u(-0.1, 0.1))]); t2 = u(0.008, 0.07) * np.sin(np.pi * np.linspace(0.08, 0.95, 60)) ** 0.6
        L.paint(L.mask(A(np.concatenate([br - np.stack([0 * t2, t2], 1), (br + np.stack([0 * t2, t2], 1))[::-1]]))), ink if on(0.5) else col(hsv(hair_h, u(0.2, 0.8), u(0.1, 0.8))))
    # hair in front: a fringe of locks from above, single strands; dark hair is the hard case (as black as the lid)
    if on(0.6):
        hv = u(0.03, 0.25) if on(0.4) else u(0.3, 1.0); hs = u(0, 0.8); line_c = ink if on(0.6) else col(hsv(hair_h, hs, hv * 0.5))
        for _ in range(rng.integers(1, 8)):
            x0 = u(-0.1, 1.1) * B; w0 = u(0.005, 0.03) * B if on(0.5) else u(0.03, 0.16) * B; x1 = x0 + rng.normal(0, 0.16) * B; y1 = u(0.15, 1.15) * B; bend = rng.normal(0, 0.1) * B
            a = bez([(x0 - w0, -20), (x0 - w0 + bend, y1 * 0.35), (x1 - w0 * 0.6 + bend, y1 * 0.7), (x1, y1)], 40); b = bez([(x0 + w0, -20), (x0 + w0 + bend, y1 * 0.35), (x1 + w0 * 0.6 + bend, y1 * 0.7), (x1, y1)], 40); m = L.mask(np.concatenate([a, b[::-1]]))
            c = np.asarray(col(hsv(hair_h + rng.normal(0, 0.01), hs, hv * u(0.85, 1.1))), np.float32); through = on(0.2)  # the eye drawn through the hair
            thin = ("lash",) if w0 < 0.022 * B else ()  # one stroke, though a strand crosses it
            L.paint(m, field(c, c * u(0.7, 1.2), 0, y1).clip(0, 255) if on(0.5) else c, hides=not through, alpha=u(0.2, 0.5) if through else 1, spare=thin)
            if on(0.7):
                for e in (a, b): L.paint(L.mask(line=e, width=lwid * u(0.2, 0.9)), line_c, hides=not through, spare=thin)
    if on(0.45):  # what else is black near an eye: tips and corners of locks in bold outline, a bit of the next eye, strokes
        bold = u(0.012, 0.045) * W
        for _ in range(rng.integers(1, 4)):
            side = -1 if on(0.5) else 1; tx = B / 2 + side * u(0.3, 0.49) * B; ty = u(0.1, 0.95) * B; wd = u(0.04, 0.2) * B; hh = u(0.2, 0.7) * B; tip = (tx, ty); a = (tx - wd, ty - hh); b = (tx + wd * u(0.2, 1), ty - hh); c = np.asarray(col(hsv(hair_h, u(0, 0.9), u(0.1, 1))), np.float32)
            if on(0.7): L.paint(L.mask([a, tip, b]), c)
            k2 = rng.random()
            if k2 < 0.6: L.paint(L.mask(line=[a, tip, b], width=bold), ink)
            elif k2 < 0.8: L.paint(L.mask(line=bez([(tx - wd, ty), (tx - wd * 0.3, ty + u(-0.05, 0.05) * B), (tx + wd * 0.3, ty + u(-0.05, 0.05) * B), (tx + wd, ty + u(-0.05, 0.05) * B)]), width=bold), ink)
            else: L.paint(L.mask([a, (tx, ty - hh * 0.3), tip, (tx + wd * 0.3, ty - hh * 0.4)]), ink)
    return L


def skin(rng):
    k = rng.random(); return hsv(u := rng.uniform(0.02, 0.1), rng.uniform(0.05, 0.5), rng.uniform(0.6, 1.0)) if k < 0.75 else (255, 255, 255) if k < 0.88 else hsv(rng.random(), rng.uniform(0, 0.5), rng.uniform(0.3, 1))


def sample(rng, scene=None):
    """-> S x S x 3 (0-1), 5 x S/2 x S/2 (0-1). scene: a picture and an eye box in it (PIL image, box): drawn over that eye."""
    if scene is not None:
        im, b = scene; w = b[2] - b[0]; side = 1.6 * w; cx, cy = (b[0] + b[2]) / 2, (b[1] + b[3]) / 2 - 0.05 * w
        a = np.asarray(im.transform((B, B), Image.AFFINE, (side / B, 0, cx - side / 2, 0, side / B, cy - side / 2), Image.BICUBIC, fillcolor=(255, 255, 255))).astype(np.float32)
        # the eye that is there goes under the skin round it (sampled just below it)
        p = a[int(0.74 * B):int(0.86 * B), int(0.3 * B):int(0.7 * B)].reshape(-1, 3); c = np.median(p, 0); g = np.zeros((B, B), np.uint8); yy, xx = np.mgrid[0:B, 0:B]; g[np.hypot((xx - B / 2) / (0.4 * B), (yy - 0.53 * B) / (rng.uniform(0.24, 0.36) * B)) < 1] = 255
        g = np.asarray(Image.fromarray(g).filter(ImageFilter.GaussianBlur(rng.uniform(4, 30)))).astype(np.float32)[..., None] / 255; img = a * (1 - g) + c * g
    else:
        c = np.asarray(skin(rng), np.float32); img = field(c, np.clip(c * rng.uniform(0.85, 1.1), 0, 255), 0, B)
    L = eye(rng, img); half = S // 2
    # moved, turned, larger or smaller, mirrored
    k = np.exp(rng.uniform(-0.28, 0.3)); th = rng.normal(0, 0.16); co, si = np.cos(th) * k, np.sin(th) * k; mx, my = B / 2 + rng.normal(0, 0.05) * B, B / 2 + rng.normal(0, 0.05) * B
    def turn(im, n, how, fill): z = B / n; return im.transform((n, n), Image.AFFINE, (co * z, -si * z, mx - (co - si) * B / 2, si * z, co * z, my - (si + co) * B / 2), how, fillcolor=fill)
    edge = tuple(int(v) for v in np.clip(img[:40].mean((0, 1)), 0, 255))
    a = np.asarray(turn(Image.fromarray(np.clip(L.img, 0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(rng.uniform(0.6, 2.2))), S, Image.BICUBIC, edge)).astype(np.float32) / 255
    y = np.stack([np.asarray(turn(Image.fromarray((L.m[p] * 255).astype(np.uint8)).resize((B // 2, B // 2), Image.BOX).resize((B, B), Image.BILINEAR), half, Image.BILINEAR, 0)).astype(np.float32) / 255 for p in PARTS])
    if rng.random() < 0.5: a = a[:, ::-1]; y = y[:, :, ::-1]
    # other colours, light, paper, sizes and JPEG
    r = rng.random()
    if r < 0.12: a = a[..., rng.permutation(3)]
    elif r < 0.24: a = np.repeat(a.mean(-1, keepdims=True), 3, -1)
    a = np.clip((a - 0.5) * rng.uniform(0.75, 1.25) + 0.5 + rng.uniform(-0.08, 0.08) + rng.normal(0, 0.03, 3), 0, 1) ** rng.uniform(0.75, 1.3)
    if rng.random() < 0.15: d = int(rng.integers(1, 6)); a = np.stack([np.roll(a[..., 0], d, 1), a[..., 1], np.roll(a[..., 2], -d, 1)], -1)  # colour fringes
    if rng.random() < 0.4: g = rng.normal(0, rng.uniform(0.01, 0.09), (S, S, 1 if rng.random() < 0.5 else 3)); a = np.clip(a + (np.asarray(Image.fromarray((np.clip(g[..., 0] * 2 + 0.5, 0, 1) * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(1.2))).astype(np.float32)[..., None] / 255 - 0.5 if rng.random() < 0.4 else g), 0, 1)
    if rng.random() < 0.6: z = int(S * np.exp(rng.uniform(np.log(0.1), np.log(0.8)))); a = np.asarray(Image.fromarray((a * 255).astype(np.uint8)).resize((z, z), Image.BOX).resize((S, S), Image.BICUBIC)).astype(np.float32) / 255
    if rng.random() < 0.4: f = io.BytesIO(); Image.fromarray((a * 255).astype(np.uint8)).save(f, "JPEG", quality=int(rng.uniform(25, 90))); a = np.asarray(Image.open(io.BytesIO(f.getvalue()))).astype(np.float32) / 255
    return np.ascontiguousarray(a, np.float32), np.ascontiguousarray(y, np.float32)


TINT = np.array([[255, 0, 0], [0, 120, 255], [0, 0, 120], [255, 220, 0], [0, 180, 0]], np.float32) / 255  # lash iris pupil white lid


def shown(a, y):
    """The picture with its parts coloured in."""
    o = a * 0.35 + 0.65 * a.mean(-1, keepdims=True) * 0.5 + 0.2
    for i in range(len(PARTS)):
        m = np.asarray(Image.fromarray((y[i] * 255).astype(np.uint8)).resize((S, S))).astype(np.float32)[..., None] / 255 * 0.75; o = o * (1 - m) + TINT[i] * m
    return np.clip(o, 0, 1)


if __name__ == "__main__":
    from train_eyeparts import scenes
    sc = scenes(); rng = np.random.default_rng(int(sys.argv[2]) if len(sys.argv) > 2 else 5); n = 24; sheet = Image.new("RGB", (8 * 256, 6 * 256))
    for i in range(n):
        s = None
        if i % 3: p, b = sc[rng.integers(len(sc))]; s = (Image.open(p).convert("RGB"), b)
        a, y = sample(rng, s)
        for j, q in enumerate((a, shown(a, y))): sheet.paste(Image.fromarray((q * 255).astype(np.uint8)).resize((256, 256)), ((i % 8) * 256, (2 * (i // 8) + j) * 256))
    sheet.save(sys.argv[1])
