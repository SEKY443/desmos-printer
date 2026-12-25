"""Eye finder: where are the eyes of the drawn characters? A small centre-point detector (heat map of eye centres, and
each eye's width and height) on the whole picture, long side 640 px. Labels: our SVG characters (measured in the
browser) and pictures marked by a vision model, checked by eye. Pinterest pictures are for testing only.

usage: [DEVICE=cpu] [ROT=1] [INIT=best.pt] python train_eyes.py <labels.json> <out folder> [steps]
labels.json: {picture path: [[x0, y0, x1, y1], ...]} or {path: {"eyes": [...], "no": [...], "unsure": [...]}} ("no": looked like
eyes to an earlier version and are not; "unsure": nobody looked, no loss there)
"""
import io
import json
import os
import sys

import numpy as np
import torch
import torch.nn.functional as F
from PIL import Image
from torch import nn

ROT = os.environ.get("ROT") == "1"  # hands point every way: turn the crops fully (eyes: only a little)
R = 4  # one output cell per 4 x 4 px


def conv(a, b, s=1):
    return nn.Sequential(nn.Conv2d(a, b, 3, s, 1, groups=1, bias=False), nn.GroupNorm(4, b), nn.ReLU())


class Eyes(nn.Module):
    """RGB (0-1), sides multiples of 32 -> [eye heat (logit), log width / 32, log height / 32] at a quarter size."""

    def __init__(self, c=24):
        super().__init__()
        self.a = nn.Sequential(conv(3, c, 2), conv(c, c)); self.b = nn.Sequential(conv(c, 2 * c, 2), conv(2 * c, 2 * c))
        self.d = nn.Sequential(conv(2 * c, 3 * c, 2), conv(3 * c, 3 * c)); self.e = nn.Sequential(conv(3 * c, 4 * c, 2), conv(4 * c, 4 * c)); self.f = nn.Sequential(conv(4 * c, 4 * c, 2), conv(4 * c, 4 * c))
        self.ue = conv(8 * c, 4 * c); self.ud = conv(7 * c, 3 * c); self.ub = conv(5 * c, 2 * c); self.o = nn.Conv2d(2 * c, 3, 1)
        with torch.no_grad():
            self.o.bias[:] = torch.tensor([-4.0, 0.0, 0.0])

    def forward(self, x):
        b = self.b(self.a(x)); d = self.d(b); e = self.e(d); f = self.f(e)
        up = lambda z: F.interpolate(z, scale_factor=2.0, mode="nearest")
        return self.o(self.ub(torch.cat([b, up(self.ud(torch.cat([d, up(self.ue(torch.cat([e, up(f)], 1)))], 1)))], 1)))


def crop(img, boxes, rng, S=448, no=(), unsure=()):
    """A random view: scaled so that the eyes are 9 to 130 px wide, turned a little, recoloured, compressed."""
    W, H = img.size
    about = list(boxes) if not no or (boxes and rng.random() < 0.6) else list(no)
    if about and rng.random() < (0.85 if not (no or unsure) else 1.0):
        b = about[rng.integers(len(about))]; k = np.exp(rng.uniform(np.log(9), np.log(130))) / max(6, b[2] - b[0]); k = np.clip(k, 0.2 * S / max(W, H), 5); cx, cy = (b[0] + b[2]) / 2, (b[1] + b[3]) / 2
        ox, oy = cx - rng.uniform(0.1, 0.9) * S / k, cy - rng.uniform(0.1, 0.9) * S / k
    else:
        k = S / max(W, H) * rng.uniform(0.7, 2.5); ox, oy = rng.uniform(-0.1, 1) * max(1, W - S / k), rng.uniform(-0.1, 1) * max(1, H - S / k)
    t = rng.uniform(-np.pi, np.pi) if ROT and rng.random() < 0.6 else rng.normal(0, 0.16); c, s = np.cos(t) / k, np.sin(t) / k; mx, my = ox + S / 2 / k, oy + S / 2 / k
    M = (c, -s, mx - (c - s) * S / 2, s, c, my - (s + c) * S / 2)
    paper = tuple(int(v) for v in rng.integers(0, 256, 3)) if rng.random() < 0.5 else (255, 255, 255)
    im = img.transform((S, S), Image.AFFINE, M, Image.BICUBIC, fillcolor=paper)
    out = []; skip = []
    for b, to in [(b, out) for b in boxes] + [(b, skip) for b in unsure]:
        q = np.array([[b[i], b[j]] for i in (0, 2) for j in (1, 3)], float) - (mx, my); u = np.stack([(q[:, 0] * c + q[:, 1] * s), (-q[:, 0] * s + q[:, 1] * c)], 1) * k * k + S / 2
        lo, hi = u.min(0), u.max(0); m = (lo + hi) / 2
        if (m > 2).all() and (m < S - 2).all():
            f = 1 - 0.7 * abs(np.sin(2 * t)) * 0.5; to.append([*(m - (hi - lo) / 2 * f), *(m + (hi - lo) / 2 * f)])
    a = np.asarray(im).astype(np.float32) / 255
    if rng.random() < 0.5:
        a = a[:, ::-1]; out, skip = ([[S - x1, y0, S - x0, y1] for x0, y0, x1, y1 in v] for v in (out, skip))
    u = rng.random()
    if u < 0.3: a = a[..., rng.permutation(3)]
    elif u < 0.5: a = np.repeat(a.mean(-1, keepdims=True), 3, -1)
    a = np.clip((a - 0.5) * rng.uniform(0.6, 1.4) + 0.5 + rng.uniform(-0.15, 0.15) + rng.normal(0, 0.05, 3), 0, 1) ** rng.uniform(0.7, 1.4)
    if rng.random() < 0.6:
        i = Image.fromarray((a * 255).astype(np.uint8))
        if rng.random() < 0.5: z = rng.uniform(0.35, 0.9); i = i.resize((int(S * z), int(S * z)), Image.BILINEAR).resize((S, S), Image.BICUBIC)
        f = io.BytesIO(); i.save(f, "JPEG", quality=int(rng.uniform(25, 90))); a = np.asarray(Image.open(io.BytesIO(f.getvalue())).convert("RGB")).astype(np.float32) / 255
    return np.ascontiguousarray(a), out, skip


def target(boxes, S):
    n = S // R; heat = np.zeros((n, n), np.float32); size = np.zeros((2, n, n), np.float32); on = np.zeros((n, n), np.float32); yy, xx = np.mgrid[0:n, 0:n]
    for x0, y0, x1, y1 in boxes:
        cx, cy, bw, bh = (x0 + x1) / 2 / R - 0.5, (y0 + y1) / 2 / R - 0.5, max(3, x1 - x0), max(3, y1 - y0)
        heat = np.maximum(heat, np.exp(-((xx - cx) ** 2 / (2 * max(0.7, bw / R / 7) ** 2) + (yy - cy) ** 2 / (2 * max(0.7, bh / R / 6) ** 2))))
        i, j = int(np.clip(round(cx), 0, n - 1)), int(np.clip(round(cy), 0, n - 1)); heat[j, i] = 1
        m = (np.abs(xx - cx) <= max(1, bw / R / 5)) & (np.abs(yy - cy) <= max(1, bh / R / 5)); size[0][m] = np.log(bw / 32); size[1][m] = np.log(bh / 32); on[m] = 1
    return heat, size, on


def find(net, img, dev, side=640, thr=0.35):
    """[[x0, y0, x1, y1, score], ...] in the picture's own pixels."""
    k = side / max(img.size); w, h = max(32, round(img.width * k)), max(32, round(img.height * k)); W, H = -(-w // 32) * 32, -(-h // 32) * 32
    a = np.ones((H, W, 3), np.float32); a[:h, :w] = np.asarray(img.resize((w, h), Image.BICUBIC)).astype(np.float32) / 255
    with torch.no_grad(): o = net(torch.from_numpy(a.transpose(2, 0, 1))[None].to(dev))[0]
    p = torch.sigmoid(o[0]); top = (p == F.max_pool2d(p[None, None], 5, 1, 2)[0, 0]) & (p > thr); out = []
    for y, x in top.nonzero().tolist():
        bw, bh = (32 * torch.exp(o[1:, y, x].clamp(-3, 3))).tolist(); cx, cy = (x + 0.5) * R, (y + 0.5) * R; out.append([(cx - bw / 2) / k, (cy - bh / 2) / k, (cx + bw / 2) / k, (cy + bh / 2) / k, float(p[y, x])])
    keep = []
    for b in sorted(out, key=lambda b: -b[4]):
        if all(min(b[2], q[2]) - max(b[0], q[0]) < 0.35 * min(b[2] - b[0], q[2] - q[0]) or min(b[3], q[3]) - max(b[1], q[1]) < 0.35 * min(b[3] - b[1], q[3] - q[1]) for q in keep): keep.append(b)
    return keep


def score(net, items, dev):
    tp = fp = fn = 0
    for img, boxes in items:
        got = find(net, img, dev); left = list(boxes)
        for g in got:
            cx, cy = (g[0] + g[2]) / 2, (g[1] + g[3]) / 2; hit = [b for b in left if b[0] <= cx <= b[2] and b[1] <= cy <= b[3] and 0.5 < (g[2] - g[0]) / max(1, b[2] - b[0]) < 2]
            if hit: left.remove(hit[0]); tp += 1
            else: fp += 1
        fn += len(left)
    return tp, fp, fn


def main():
    lab, out = sys.argv[1:3]; steps = int(sys.argv[3]) if len(sys.argv) > 3 else 5000; os.makedirs(out, exist_ok=True)
    L = json.load(open(lab)); names = sorted(p for p in L if isinstance(L[p], list)); items = [(Image.open(p).convert("RGB"), [b[:4] for b in L[p]]) for p in names]
    more = [(p, L[p]) for p in sorted(L) if isinstance(L[p], dict)]; keep = more[::8]; more = [x for i, x in enumerate(more) if i % 8]  # opened as needed (large set)
    test = items[::6]; train = [x for i, x in enumerate(items) if i % 6]; print(len(train), "training pictures,", len(test), "held out", flush=True)
    dev = os.environ.get("DEVICE") or ("mps" if torch.backends.mps.is_available() else "cpu"); net = Eyes().to(dev)
    if os.environ.get("INIT"): net.load_state_dict(torch.load(os.environ["INIT"], map_location=dev, weights_only=True))
    print("weights", sum(p.numel() for p in net.parameters()), flush=True)
    opt = torch.optim.AdamW(net.parameters(), 1e-3, weight_decay=1e-2); sch = torch.optim.lr_scheduler.OneCycleLR(opt, 2e-3, total_steps=steps); rng = np.random.default_rng(0); S = 448; best = -1
    for st in range(1, steps + 1):
        X, H, Z, O, K = [], [], [], [], []
        for _ in range(12):
            
            if more and rng.random() < 0.6:
                p, l = more[rng.integers(len(more))]; a, b, u = crop(Image.open(p).convert("RGB"), l["eyes"], rng, S, l["no"], l["unsure"])
            else:
                img, b = train[rng.integers(len(train))]; a, b, u = crop(img, b, rng, S)
            h, z, o = target(b, S); m = np.ones_like(h); [m.__setitem__((slice(max(0, int(y0 / R) - 1), int(y1 / R) + 2), slice(max(0, int(x0 / R) - 1), int(x1 / R) + 2)), 0) for x0, y0, x1, y1 in u]; m[h > 0.05] = 1; K.append(m); X.append(a.transpose(2, 0, 1)); H.append(h); Z.append(z); O.append(o)
        x, h, z, o, m = (torch.from_numpy(np.stack(v).astype(np.float32)).to(dev) for v in (X, H, Z, O, K)); y = net(x); p = torch.sigmoid(y[:, 0]).clamp(1e-4, 1 - 1e-4)
        pos = h > 0.99; heat = -(torch.log(p) * (1 - p) ** 2 * pos + torch.log(1 - p) * p ** 2 * (1 - h) ** 4 * m * ~pos).sum() / pos.sum().clamp(min=1)
        size = ((y[:, 1:] - z).abs().sum(1) * o).sum() / o.sum().clamp(min=1); loss = heat + 0.5 * size
        opt.zero_grad(); loss.backward(); nn.utils.clip_grad_norm_(net.parameters(), 5.0); opt.step(); sch.step()
        if st % 500 == 0:
            net.eval(); tp, fp, fn = score(net, test, dev); net.train(); 
            hit = miss = bad = clean = 0  # the kept dataset pictures: checked eyes found, checked non-eyes taken for eyes
            for p, l in keep:
                got = [b for sd in (640, 1024) for b in find(net, Image.open(p).convert("RGB"), dev, sd)]; on = lambda b: any(b[0] < (g[0] + g[2]) / 2 < b[2] and b[1] < (g[1] + g[3]) / 2 < b[3] for g in got)
                for b in l["eyes"]: hit, miss = (hit + 1, miss) if on(b) else (hit, miss + 1)
                for b in l["no"]: bad, clean = (bad + 1, clean) if on(b) else (bad, clean + 1)
            net.train(); f1 = 2 * (tp + hit) / max(1, 2 * (tp + hit) + fp + bad + fn + miss); print(f"step {st} heat {heat.item():.3f} size {size.item():.3f}  held out: found {tp} of {tp + fn}, wrong {fp}" + (f"; dataset: eyes {hit} of {hit + miss}, non-eyes taken {bad} of {bad + clean}" if keep else ""), flush=True)
            if f1 >= best: best = f1; torch.save(net.state_dict(), os.path.join(out, "best.pt"))
    net.load_state_dict(torch.load(os.path.join(out, "best.pt"), map_location=dev, weights_only=True)); net = net.cpu().eval()
    torch.onnx.export(net, torch.zeros(1, 3, 640, 480), os.path.join(out, "eyes.onnx"), input_names=["image"], output_names=["eyes"], dynamic_axes={"image": {2: "h", 3: "w"}, "eyes": {2: "h", 3: "w"}}, opset_version=17, dynamo=False)
    print(f"best F1 {best:.3f}; exported {os.path.getsize(os.path.join(out, 'eyes.onnx')) // 1024} KB", flush=True)


if __name__ == "__main__":
    main()
