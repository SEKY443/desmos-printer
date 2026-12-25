"""Train the stroke/fill decomposition U-Net on synthetic drawings (training/synth.py), export ONNX.

Input: RGB image. Outputs (one tensor, 6 channels, same size as the input):
  0 centre  - logit of "a stroke's centreline is here" (thin heatmap)
  1 stroke  - logit of "a pen stroke covers this pixel" (vs a filled block / background)
  2 width   - stroke width in px (meaningful on the centreline)
  3..5 fill - the picture with every stroke removed, RGB in [0, 1]
With --aux, 4 more (the tracer's guide: which way each line runs, where it really ends, where lines meet):
  6..7 dir  - (cos 2a, sin 2a) of the line's direction a on the centreline, in [-1, 1]
  8 ends    - logit of "a line ends here"
  9 joints  - logit of "lines meet or cross here"

usage: python train.py --out /content/run --steps 20000 [--batch 16] [--resume]
       python train.py --out /content/run --export     (ONNX of the latest checkpoint only)
"""
import argparse
import math
import os
import time

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

import synth


def aux_labels(centre):
    """From a 1 px centreline label (H x W, 0/1): the line direction as (cos 2a, sin 2a) (2 x H x W, valid where
    the returned weight is > 0), and maps of line ends and junctions. Ends and junctions by the crossing number (the
    0-1 changes around a pixel's 8 neighbours: 1 = an end, 3 or more = lines meet); the direction from the structure
    tensor of the slightly blurred centreline (a line's gradient runs across it, so its direction is 90 degrees off)."""
    from scipy import ndimage
    c = (centre > 0).astype(np.uint8)
    p = np.pad(c, 1)
    ring = [p[0:-2, 1:-1], p[0:-2, 2:], p[1:-1, 2:], p[2:, 2:], p[2:, 1:-1], p[2:, 0:-2], p[1:-1, 0:-2], p[0:-2, 0:-2]]
    cn = sum((ring[k].astype(np.int8) - ring[(k + 1) % 8].astype(np.int8) == -1) for k in range(8))
    nb = sum(r for r in ring)
    ends = (c == 1) & ((cn == 1) & (nb <= 2) | (nb == 0))
    joints = (c == 1) & (cn >= 3)
    ends[:3] = ends[-3:] = False; ends[:, :3] = ends[:, -3:] = False  # a line cut by the crop's edge does not end there
    g = ndimage.gaussian_filter(c.astype(np.float32), 1.2)
    gx, gy = ndimage.sobel(g, 1), ndimage.sobel(g, 0)
    jxx, jyy, jxy = (ndimage.gaussian_filter(t, 1.5) for t in (gx * gx, gy * gy, gx * gy))
    a2 = np.arctan2(2 * jxy, jxx - jyy) + np.pi  # 2 x the line's angle: the gradient's, turned 90 degrees
    coh = np.sqrt((jxx - jyy) ** 2 + 4 * jxy ** 2) / (jxx + jyy + 1e-6)
    near = ndimage.binary_dilation(c, iterations=1)
    weight = (near & (coh > 0.5) & ~ndimage.binary_dilation(joints, iterations=2)).astype(np.float32)
    return np.stack([np.cos(a2), np.sin(a2)]).astype(np.float32), weight, ends.astype(np.float32), joints.astype(np.float32)


def region_edges(rg):
    """where one region id meets another (right / lower neighbour)"""
    b = np.zeros(rg.shape, bool)
    b[:, 1:] |= rg[:, 1:] != rg[:, :-1]
    b[1:, :] |= rg[1:, :] != rg[:-1, :]
    return b


def fill_edges(fill, step=14, clutter=0.45):
    """Block edges of a synthetic / paired fill: a clear colour step between neighbours. Comparing for equality is
    wrong here: a gradient or grain changes at every pixel, so whole areas came out as edge (V14 and V15 up to step
    5000 learned to paint smooth areas black). Areas still mostly edge after the step (texture) are cleared."""
    from scipy import ndimage
    f = fill.astype(np.int16)
    b = np.zeros(f.shape[:2], bool)
    b[:, 1:] |= np.abs(f[:, 1:] - f[:, :-1]).max(-1) > step
    b[1:, :] |= np.abs(f[1:, :] - f[:-1, :]).max(-1) > step
    b &= ndimage.uniform_filter(b.astype(np.float32), 15) < clutter
    lab, _ = ndimage.label(b, np.ones((3, 3)))  # screentone dots and grain: tiny closed edges, no blocks
    keep = np.bincount(lab.ravel()) >= 24
    keep[0] = False
    return keep[lab]


class Synth(torch.utils.data.IterableDataset):
    """classic (0-1): add the classical line map (classic.py, as the page computes it) as a 4th input channel, hidden
    (all zero) in this share of the samples, so the model learns when to trust it and still works without it"""
    def __init__(self, classic=None, pairs=None, mix=0.0, aux=False, two=False, real=None, real_mix=0.0, danboo=None, danboo_mix=0.0, real_blocks_only=False):
        super().__init__()
        self.classic, self.aux, self.two = classic, aux, two
        self.real_blocks_only = real_blocks_only
        # real: folders of realistic pictures labelled by teachers (borrowed/labels.py + idsregions.py: image, ink,
        # regions, blocks), a real_mix share of the samples
        self.real = sorted(os.path.join(d, f) for d in (real.split(",") if real else []) for f in os.listdir(d) if f.endswith(".npz"))
        self.real_mix = real_mix if self.real else 0.0
        # danboo: DanbooRegion2020 folders (X.image.png + X.region.png, regions drawn by artists; Apache-2.0): they
        # train the blocks output only (no ink labels there), a danboo_mix share of the samples
        self.danboo = []
        for d in (danboo.split(",") if danboo else []):
            # keep.txt (optional, per folder): the pictures whose regions look finished
            keep = set(open(os.path.join(d, "keep.txt")).read().split()) if os.path.exists(os.path.join(d, "keep.txt")) else None
            self.danboo += sorted(os.path.join(d, f[:-10]) for f in os.listdir(d) if f.endswith(".image.png") and (keep is None or f[:-10] in keep))
        self.danboo_mix = danboo_mix if self.danboo else 0.0
        # pairs: a folder of prep_svg.py samples (exactly aligned picture / line drawing pairs); mix: the share of the
        # training samples taken from them instead of synth.py
        # one list per folder: a sample picks a folder first, so a small folder is not drowned by a big one
        self.pairs = [sorted(os.path.join(d, f) for f in os.listdir(d) if f.endswith(".npz") and not f.startswith(".")) for d in (pairs.split(",") if pairs else [])]
        self.pairs = [p for p in self.pairs if p]
        self.mix = mix if self.pairs else 0.0

    def pair(self, rng):
        """One crop of a prepared pair, in synth.sample()'s layout. A line the picture does not show (a soft line on
        dark hair: the picture barely differs from the fill, and the fill has no edge there) is taken out of the
        labels, so the model is not told to find what it cannot see."""
        from PIL import Image
        from scipy import ndimage
        files = self.pairs[rng.integers(len(self.pairs))]
        z = np.load(files[rng.integers(len(files))])
        k = rng.integers(len(z["inputs"]))
        inp = z["inputs"][k]
        fill0 = z["fills"][k] if "fills" in z.files else z["fill"]
        H, W = inp.shape[:2]; S = synth.S
        y, x = rng.integers(0, H - S + 1), rng.integers(0, W - S + 1)
        cut = lambda t: t[y:y + S, x:x + S]
        inp, fill = cut(inp), cut(fill0)
        stroke, centre, width = (cut(z[k]) for k in ("stroke", "centre", "width"))
        if rng.random() < 0.5:
            inp, fill, stroke, centre, width = (t[:, ::-1] for t in (inp, fill, stroke, centre, width))
        lum = lambda a: a.astype(np.float32).mean(-1) / 255
        shows = np.abs(lum(inp) - lum(fill)) > 0.05
        fl = lum(fill); edge = np.hypot(ndimage.sobel(fl, 0), ndimage.sobel(fl, 1)) > 0.3
        seen = ndimage.binary_dilation(shows | edge, iterations=2)
        if synth.LIFT > 0:
            # a short stretch where a line grows faint and comes back is still the line: only what does not come back goes
            eight = np.ones((3, 3), bool); on = centre > 0
            hid, m = ndimage.label(on & ~seen, eight); vis, _ = ndimage.label(on & seen, eight)
            for i, sl in enumerate(ndimage.find_objects(hid), 1):
                sl = tuple(slice(max(0, q.start - 2), q.stop + 2) for q in sl); part = hid[sl] == i
                if part.sum() <= 30 and ndimage.label(ndimage.binary_dilation(part, eight) & (vis[sl] > 0), eight)[1] >= 2:
                    seen[sl] |= ndimage.binary_dilation(part, iterations=3)
        stroke = stroke * seen; centre = centre * seen; width = width * seen
        if synth.LIFT > 0 and rng.random() < synth.LIFT:
            inp = self.lift(inp, fill, centre > 0, width, rng)
        return {"input": np.array(synth.degrade(Image.fromarray(np.ascontiguousarray(inp)), rng), np.uint8),
                "fill": np.ascontiguousarray(fill), "centre": np.ascontiguousarray(centre).astype(np.uint8),
                "width": np.ascontiguousarray(width).astype(np.float32), "stroke": np.ascontiguousarray(stroke).astype(np.uint8)}

    def lift(self, inp, fill, centre, width, rng):
        """The pen goes light for a moment here and there: the picture fades to the colour under the line, the labels stay.
        Only where one line runs alone through the spot (and on both sides of it), so that nothing else fades with it."""
        from scipy import ndimage
        inp = inp.astype(np.float32); ys, xs = np.nonzero(centre); S = synth.S
        if not len(ys):
            return inp.astype(np.uint8)
        yy, xx = np.mgrid[:S, :S]
        for _ in range(int(rng.integers(4, 16))):
            k = rng.integers(len(ys)); y, x, gone = ys[k], xs[k], rng.random() < 0.35
            r = rng.uniform(2, 5) if gone else rng.uniform(3, 12)
            R = int(r + 6); y0, x0 = max(0, y - R), max(0, x - R); win = centre[y0:y + R + 1, x0:x + R + 1]
            if ndimage.label(win, np.ones((3, 3)))[1] != 1 or win.sum() < 1.6 * R or win.sum() > 3.2 * R or width[y, x] > 7:
                continue
            low = 0.0 if gone else rng.uniform(0.12, 0.5)
            keep = low + (1 - low) * np.clip((np.hypot(yy - y, xx - x) - r) / rng.uniform(1, 4), 0, 1)
            inp = fill + (inp - fill) * keep[..., None]
        return np.clip(inp, 0, 255).astype(np.uint8)

    def real_sample(self, rng):
        """A crop of a teacher-labelled realistic picture: ink from MangaLineExtraction, colour blocks from the page's
        own flatting regions. The older heads get matching targets: stroke = the ink, its centreline and width, and
        the fill = each block's mean colour."""
        from PIL import Image
        from scipy import ndimage
        z = np.load(self.real[rng.integers(len(self.real))])
        img, ink, reg = z["image"], z["ink"] > 128, z["regions"]
        H, W = ink.shape; S = synth.S
        y, x = rng.integers(0, H - S + 1), rng.integers(0, W - S + 1)
        img, ink, reg = img[y:y + S, x:x + S], ink[y:y + S, x:x + S], reg[y:y + S, x:x + S]
        if rng.random() < 0.5:
            img, ink, reg = img[:, ::-1], ink[:, ::-1], reg[:, ::-1]
        u, r = np.unique(reg, return_inverse=True); r = r.reshape(reg.shape)
        cnt = np.bincount(r.ravel())
        fill = (np.stack([np.bincount(r.ravel(), weights=img[..., c].ravel().astype(float)) for c in range(3)], 1) / cnt[:, None])[r].astype(np.uint8)
        d = ndimage.distance_transform_edt(ink)
        centre = ink & (d >= ndimage.maximum_filter(d, 3) - 0.5) & (d > 0)
        return {"input": np.array(synth.degrade(Image.fromarray(np.ascontiguousarray(img)), rng), np.uint8),
                "fill": np.ascontiguousarray(fill), "centre": centre.astype(np.uint8), "width": ((2 * d) * centre).astype(np.float32),
                "stroke": ink.astype(np.uint8), "regions": np.ascontiguousarray(r), "blocks_only": self.real_blocks_only}

    def danboo_sample(self, rng):
        """A crop of a DanbooRegion picture: its regions (each a flat random colour in X.region.png) give the block
        edges; nothing else is known (the other outputs are not trained on it: weight 0)."""
        from PIL import Image
        base = self.danboo[rng.integers(len(self.danboo))]
        img = Image.open(base + ".image.png").convert("RGB"); reg = Image.open(base + ".region.png").convert("RGB")
        S = synth.S
        k = rng.uniform(0.5, 1.0) * max(S / min(img.size), 1.0) if min(img.size) * 0.5 >= S else S / min(img.size)
        size = (max(S, int(img.width * k)), max(S, int(img.height * k)))
        img = np.asarray(img.resize(size, Image.BICUBIC)); reg = np.asarray(reg.resize(size, Image.NEAREST)).astype(np.int64)
        H, W = img.shape[:2]; y, x = rng.integers(0, H - S + 1), rng.integers(0, W - S + 1)
        img, reg = img[y:y + S, x:x + S], reg[y:y + S, x:x + S]
        if rng.random() < 0.5:
            img, reg = img[:, ::-1], reg[:, ::-1]
        rg = reg[..., 0] * 65536 + reg[..., 1] * 256 + reg[..., 2]
        z = np.zeros((S, S), np.uint8)
        return {"input": np.array(synth.degrade(Image.fromarray(np.ascontiguousarray(img)), rng), np.uint8),
                "fill": np.ascontiguousarray(img), "centre": z, "width": z.astype(np.float32), "stroke": z,
                "regions": np.ascontiguousarray(rg), "blocks_only": True}

    def __iter__(self):
        info = torch.utils.data.get_worker_info()
        rng = np.random.default_rng((os.getpid() * 7919 + int(time.time() * 1000)) % 2**32 if info is None else info.seed % 2**32)
        while True:
            r0 = rng.random()
            s = (self.danboo_sample(rng) if r0 < self.danboo_mix else self.real_sample(rng) if r0 < self.danboo_mix + self.real_mix
                 else self.pair(rng) if self.mix and r0 < self.danboo_mix + self.real_mix + self.mix else synth.sample(rng))
            x = torch.from_numpy(s["input"]).permute(2, 0, 1).float() / 255
            if self.classic is not None:
                from classic import classic_line_map
                c = classic_line_map(s["input"], r=12) if rng.random() >= self.classic else np.zeros(s["input"].shape[:2], np.uint8)
                x = torch.cat([x, torch.from_numpy(c).float()[None] / 255])
            fill = torch.from_numpy(s["fill"]).permute(2, 0, 1).float() / 255
            out = (x, fill, torch.from_numpy(s["centre"]).float()[None], torch.from_numpy(s["width"])[None], torch.from_numpy(s["stroke"]).float()[None])
            if self.aux:
                d, dw, e, j = aux_labels(s["centre"])
                out += (torch.from_numpy(d), torch.from_numpy(dw)[None], torch.from_numpy(e)[None], torch.from_numpy(j)[None])
            if self.two:
                # two more outputs: ink (the drawn lines) and blocks (where one colour region meets another)
                b = region_edges(s["regions"]) if "regions" in s else fill_edges(s["fill"])
                out += (torch.from_numpy(s["stroke"]).float()[None], torch.from_numpy(b.astype(np.float32))[None],
                        torch.tensor(0.0 if s.get("blocks_only") else 1.0))
            yield out


def block(i, o):
    return nn.Sequential(nn.Conv2d(i, o, 3, padding=1), nn.BatchNorm2d(o), nn.ReLU(inplace=True),
                         nn.Conv2d(o, o, 3, padding=1), nn.BatchNorm2d(o), nn.ReLU(inplace=True))


class UNet(nn.Module):
    def __init__(self, ch=(32, 64, 128, 256), in_ch=3, out_ch=6):
        super().__init__()
        self.enc = nn.ModuleList()
        c = in_ch
        for o in ch:
            self.enc.append(block(c, o))
            c = o
        self.mid = block(ch[-1], ch[-1])
        self.up = nn.ModuleList()
        self.dec = nn.ModuleList()
        for o in reversed(ch):
            self.up.append(nn.ConvTranspose2d(c, o, 2, stride=2))
            self.dec.append(block(2 * o, o))
            c = o
        self.head = nn.Conv2d(c, out_ch, 1)

    def forward(self, x):
        skips, h = [], x
        for e in self.enc:
            h = e(h)
            skips.append(h)
            h = F.max_pool2d(h, 2)
        h = self.mid(h)
        for u, d, s in zip(self.up, self.dec, reversed(skips)):
            h = d(torch.cat([u(h), s], 1))
        o = self.head(h)
        # width >= 0; fill = input + a learned correction, kept in [0, 1]
        parts = [o[:, :2], F.softplus(o[:, 2:3]), torch.clamp(x[:, :3] + o[:, 3:6], 0, 1)]
        n = o.shape[1]
        if n in (10, 12):  # --aux: direction in [-1, 1], ends and joints as logits
            parts += [torch.tanh(o[:, 6:8]), o[:, 8:10]]
        if n in (8, 12):  # --two: ink and blocks, logits (last two; taken through tanh before this fix, held to +-1)
            parts += [o[:, n - 2:]]
        return torch.cat(parts, 1)


def gauss(t, sigma=0.8):
    k = torch.arange(-2, 3, device=t.device, dtype=t.dtype)
    g = torch.exp(-k**2 / (2 * sigma**2))
    g = g / g.max()
    t = F.conv2d(t, g.view(1, 1, 1, 5), padding=(0, 2))
    t = F.conv2d(t, g.view(1, 1, 5, 1), padding=(2, 0))
    return t.clamp(0, 1)


def losses(out, fill, centre, width, stroke, w=None):
    """w: per-sample weights (a sample without these labels, e.g. DanbooRegion, has 0)"""
    w = torch.ones(out.shape[0], device=out.device) if w is None else w
    wm = lambda l: (l.mean((1, 2, 3)) * w).sum() / w.sum().clamp(min=1)
    ct = gauss(centre)  # a soft centreline target tolerates 1 px of placement error
    lc = wm(F.binary_cross_entropy_with_logits(out[:, :1], ct, pos_weight=torch.tensor(4.0, device=out.device), reduction="none"))
    ls = wm(F.binary_cross_entropy_with_logits(out[:, 1:2], stroke, pos_weight=torch.tensor(2.0, device=out.device), reduction="none"))
    on = (centre > 0) & (w[:, None, None, None] > 0)
    lw = (F.l1_loss(out[:, 2:3][on], width[on]) / 3) if on.any() else out.sum() * 0
    lf = wm(torch.abs(out[:, 3:6] - fill) * (1 + 4 * stroke)) * 4  # the colour under the strokes matters most
    return lc, ls, lw, lf


def two_losses(out, ink, blocks, w=None):
    """the last two outputs: ink (as drawn, full width; w: per-sample, 0 where ink is unknown) and block edges (soft:
    1 px off is fine; rare, weighted up)"""
    w = torch.ones(out.shape[0], device=out.device) if w is None else w
    li = (F.binary_cross_entropy_with_logits(out[:, -2:-1], ink, pos_weight=torch.tensor(2.0, device=out.device), reduction="none").mean((1, 2, 3)) * w).sum() / w.sum().clamp(min=1)
    lb = F.binary_cross_entropy_with_logits(out[:, -1:], gauss(blocks), pos_weight=torch.tensor(4.0, device=out.device))
    return li, lb


def aux_losses(out, d, dw, ends, joints):
    """--aux heads: direction (L1, on the centreline only), ends and joints (soft targets as for the centreline:
    being 1-2 px off is fine; rare, so weighted up)"""
    ld = (torch.abs(out[:, 6:8] - d) * dw).sum() / dw.sum().clamp(min=1)
    k = torch.tensor(8.0, device=out.device)
    le = F.binary_cross_entropy_with_logits(out[:, 8:9], gauss(ends, 1.0), pos_weight=k)
    lj = F.binary_cross_entropy_with_logits(out[:, 9:10], gauss(joints, 1.0), pos_weight=k)
    return ld, le, lj


def export(model, path, fp16=False):
    import copy
    model = copy.deepcopy(model).eval().cpu()  # a copy: training can go on with the original
    x = torch.rand(1, model.enc[0][0].in_channels, 256, 256)
    torch.onnx.export(model, x, path, input_names=["image"], output_names=["maps"], opset_version=17,
                      dynamic_axes={"image": {2: "h", 3: "w"}, "maps": {2: "h", 3: "w"}}, dynamo=False)
    if fp16:
        # weights and activations in float16; the graph keeps float32 input/output so the page code is unchanged
        from onnxruntime.transformers.float16 import convert_float_to_float16
        import onnx
        m = onnx.load(path)
        onnx.save(convert_float_to_float16(m, keep_io_types=True), path)
    print("exported", path, os.path.getsize(path) // 1024, "KB", flush=True)


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    ap.add_argument("--steps", type=int, default=20000)
    ap.add_argument("--batch", type=int, default=16)
    ap.add_argument("--lr", type=float, default=2e-3)
    ap.add_argument("--width", type=int, default=32, help="channels of the first level (32: 5.1M params; 64: ~20M)")
    ap.add_argument("--fp16", action="store_true", help="export the ONNX in half precision (half the file size)")
    ap.add_argument("--resume", action="store_true")
    ap.add_argument("--export", action="store_true")
    ap.add_argument("--classic", type=float, default=None, help="4 input channels: RGB + the classical line map "
                    "(classic.py), hidden in this share of the training samples (e.g. 0.3); the ONNX then takes 4 channels")
    ap.add_argument("--centre-weight", type=float, default=1.0, help="weight of the centreline loss (the line art traced "
                    "from the centreline channel)")
    ap.add_argument("--pairs", help="folders (comma-separated) of prep_svg.py / prep_lines.py samples (aligned picture / line drawing pairs) to mix in")
    ap.add_argument("--pair-mix", type=float, default=0.3, help="share of the training samples taken from --pairs")
    ap.add_argument("--no-export", action="store_true", help="save checkpoints only, no ONNX (a remote run without onnx "
                    "installed; export later with --export)")
    ap.add_argument("--ckpt-every", type=int, default=2000, help="save a checkpoint every this many steps")
    ap.add_argument("--init", help="start from these model weights (a {'model': state_dict} .pt, e.g. an exported model "
                                   "rebuilt by onnx_to_pt.py); ignored when --resume finds a checkpoint")
    ap.add_argument("--aux", action="store_true", help="4 more outputs for the tracer: line direction, line ends, "
                    "junctions (channels 6-9); with --init from a 6-output model the new head rows start at zero")
    ap.add_argument("--two", action="store_true", help="2 more outputs: ink (drawn lines) and blocks (colour region edges)")
    ap.add_argument("--two-weight", type=float, default=1.0, help="weight of the ink and blocks losses")
    ap.add_argument("--real", help="folders (comma-separated) of teacher-labelled realistic pictures (labels/*.npz)")
    ap.add_argument("--real-mix", type=float, default=0.3, help="share of the training samples taken from --real")
    ap.add_argument("--real-blocks-only", action="store_true", help="use only the colour blocks of --real, not its teacher "
                    "ink (MangaLineExtraction scores below V10 on exact drawings and its lines are too wide: V16)")
    ap.add_argument("--danboo", help="DanbooRegion2020 folders (comma-separated: e.g. .../train) for the blocks output")
    ap.add_argument("--danboo-mix", type=float, default=0.2, help="share of the training samples taken from --danboo")
    ap.add_argument("--bn-eval", action="store_true", help="keep BatchNorm in eval mode (its running stats fixed): for "
                    "fine-tuning a rebuilt model whose BatchNorm was folded into the convs on export")
    a = ap.parse_args(argv)
    os.makedirs(a.out, exist_ok=True)
    dev = "cuda" if torch.cuda.is_available() else ("mps" if torch.backends.mps.is_available() else "cpu")
    in_ch = 3 if a.classic is None else 4
    model = UNet(tuple(a.width * m for m in (1, 2, 4, 8)), in_ch, (10 if a.aux else 6) + (2 if a.two else 0)).to(dev)
    opt = torch.optim.AdamW(model.parameters(), lr=a.lr, weight_decay=1e-4)
    ck = f"{a.out}/last.pt"
    step = 0
    if (a.resume or a.export) and os.path.exists(ck):
        st = torch.load(ck, map_location=dev)
        model.load_state_dict(st["model"])
        opt.load_state_dict(st["opt"])
        step = st["step"]
        print("resumed at step", step, flush=True)
    elif a.init:
        sd = torch.load(a.init, map_location=dev)["model"]
        w0 = sd["enc.0.0.weight"]
        if w0.shape[1] < in_ch:  # a 3-channel model gets zero weights for the classic channel: it starts out unchanged
            sd["enc.0.0.weight"] = torch.cat([w0, torch.zeros(w0.shape[0], in_ch - w0.shape[1], *w0.shape[2:], device=w0.device)], 1)
        hw, hb = sd["head.weight"], sd["head.bias"]
        n_out = model.head.weight.shape[0]
        if hw.shape[0] < n_out:  # new --aux rows: zero weights, so the first six outputs start out unchanged
            sd["head.weight"] = torch.cat([hw, torch.zeros(n_out - hw.shape[0], *hw.shape[1:], device=hw.device)])
            extra_b = ([0.0, 0.0, -4.0, -4.0] if a.aux and hw.shape[0] < 10 else []) + ([-3.0, -4.0] if a.two else [])
            sd["head.bias"] = torch.cat([hb, torch.tensor(extra_b, device=hb.device)[: n_out - hb.shape[0]]])
        model.load_state_dict(sd)
        print("initialised from", a.init, flush=True)
    if a.export:
        export(model, f"{a.out}/strokes.onnx", a.fp16)
        return
    print("device", dev, "params", sum(p.numel() for p in model.parameters()), flush=True)
    # the synthetic-data options actually in effect (synth.py reads only SYNTH_* names: a flag written without the
    # prefix, as in V5-V8, is silently ignored), and any unprefixed look-alike, so a typo shows in the log
    on = {k: v for k, v in os.environ.items() if k.startswith("SYNTH_")}
    print("synth", " ".join(f"{k[6:]}={v}" for k, v in sorted(on.items())) or "(defaults only)", flush=True)
    stray = [k for k in os.environ if k in ("PENCIL", "INKFILL", "EYES", "BOLD", "BOLDMAX", "COLTRACE", "THININK", "SOFTDARK", "STRIPES", "PLAIN", "V")]
    if stray:
        print("WARNING: synth flags without the SYNTH_ prefix are ignored:", " ".join(stray), flush=True)
    dl = torch.utils.data.DataLoader(Synth(a.classic, a.pairs, a.pair_mix, a.aux, a.two, a.real, a.real_mix, a.danboo, a.danboo_mix, a.real_blocks_only), batch_size=a.batch, num_workers=max(1, (os.cpu_count() or 2) - 1), pin_memory=dev == "cuda", persistent_workers=True)
    sched = lambda s: a.lr * (min(1, s / 500) * 0.5 * (1 + math.cos(math.pi * min(1, s / a.steps))))
    scaler = torch.amp.GradScaler(enabled=dev == "cuda")
    t0, acc = time.time(), np.zeros(9)
    model.train()
    if a.bn_eval:
        for mod in model.modules():
            if isinstance(mod, nn.BatchNorm2d):
                mod.eval()
    for batch in dl:
        if step >= a.steps:
            break
        x, fill, centre, width, stroke, *extra = (t.to(dev, non_blocking=True) for t in batch)
        for g in opt.param_groups:
            g["lr"] = sched(step)
        with torch.autocast(device_type="cuda", dtype=torch.float16, enabled=dev == "cuda"):
            out = model(x)
        wlab = extra[-1] if a.two else None  # 0 for blocks-only samples
        L = losses(out.float(), fill, centre, width, stroke, wlab)
        loss = a.centre_weight * L[0] + L[1] + L[2] + L[3]
        if a.two:
            LT = two_losses(out.float(), extra[-3], extra[-2], extra[-1])
            extra = extra[:-3]
        if extra:
            LA = aux_losses(out.float(), *extra)
            loss = loss + LA[0] + LA[1] + LA[2]
            L = L + LA
        if a.two:
            loss = loss + a.two_weight * (LT[0] + LT[1])
            L = L + LT
        opt.zero_grad(set_to_none=True)
        scaler.scale(loss).backward()
        scaler.step(opt)
        scaler.update()
        acc[:len(L)] += [l.item() for l in L]
        step += 1
        if step % 200 == 0:
            print(f"step {step} centre {acc[0]/200:.4f} stroke {acc[1]/200:.4f} width {acc[2]/200:.4f} fill {acc[3]/200:.4f} "
                  + (f"dir {acc[4]/200:.4f} ends {acc[5]/200:.4f} joints {acc[6]/200:.4f} " if a.aux else "")
                  + (f"ink {acc[len(L)-2]/200:.4f} blocks {acc[len(L)-1]/200:.4f} " if a.two else "")
                  + f"lr {sched(step):.2e} {200/(time.time()-t0):.1f} it/s", flush=True)
            acc[:] = 0
            t0 = time.time()
        if step % a.ckpt_every == 0 or step == a.steps:
            torch.save({"model": model.state_dict(), "opt": opt.state_dict(), "step": step}, ck + ".tmp")
            os.replace(ck + ".tmp", ck)
            if not a.no_export:
                export(model, f"{a.out}/strokes-{step}.onnx", a.fp16)
    torch.save({"model": model.state_dict(), "opt": opt.state_dict(), "step": step}, ck + ".tmp")
    os.replace(ck + ".tmp", ck)
    if not a.no_export:
        export(model, f"{a.out}/strokes.onnx", a.fp16)


if __name__ == "__main__":
    main()
