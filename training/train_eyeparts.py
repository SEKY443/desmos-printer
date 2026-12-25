"""The eye-parts model: one eye enlarged to 512 x 512, which pixel is upper lid (with its lashes), iris, pupil, white, lower
lid. Taught with drawn eyes, whose answers are exact (synth_eyes.py), and
with pieces of pictures that are no eye (no parts at all); real eyes traced by hand are for testing.

usage: [DEVICE=cpu] [INIT=best.pt of train_eyes.py or of this] python train_eyeparts.py <out folder> [steps]
"""
import json
import os
import sys
import time

import numpy as np
import torch
import torch.nn.functional as F
from PIL import Image
from torch import nn

import train_eyes as t
from synth_eyes import PARTS, S, sample

WORK = os.path.expanduser("~/.cache/desmos-printer/work/eyes/")


def scenes(labels=WORK + "labels3.json"):
    """[(picture, eye box)]: real eyes at least 40 px wide, to draw others over."""
    L = json.load(open(labels)); return [(p, b[:4]) for p in sorted(L) for b in (L[p]["eyes"] if isinstance(L[p], dict) else L[p]) if b[2] - b[0] >= 40 and os.path.exists(p)]


def others(labels=WORK + "labels3.json"):
    """[(picture, places looked at and found to be no eye, everything that is or may be an eye, eyes)]"""
    L = json.load(open(labels)); out = []
    for p in sorted(L):
        l = L[p] if isinstance(L[p], dict) else {"eyes": L[p]}
        if os.path.exists(p) and l.get("eyes"): out.append((p, [b[:4] for b in l.get("no") or []], [b[:4] for b in l["eyes"] + (l.get("unsure") or [])], [b[:4] for b in l["eyes"]]))
    return out


def no_eye(rng, them):
    """Something else the eye finder may take for an eye (a mouth, a pattern, hair): a real piece of a picture, no parts."""
    while True:
        p, no, eyes, sure = them[rng.integers(len(them))]; im = Image.open(p).convert("RGB")
        for _ in range(12):
            if no and rng.random() < 0.5: b = no[rng.integers(len(no))]; w = (b[2] - b[0]) * np.exp(rng.normal(0, 0.2)); cx, cy = (b[0] + b[2]) / 2, (b[1] + b[3]) / 2
            else:
                b = sure[rng.integers(len(sure))]; w = (b[2] - b[0]) * np.exp(rng.uniform(-0.7, 0.9))
                if rng.random() < 0.5: cx, cy = (b[0] + b[2]) / 2 + rng.normal(0, 1.2) * w, b[3] + rng.uniform(0.7, 2.8) * w  # below the eye: nose, mouth, neck
                else: cx, cy = rng.uniform(0, im.width), rng.uniform(0, im.height)
            h = 0.8 * w  # no eye may be in the square
            if w >= 24 and 0 < cx < im.width and 0 < cy < im.height and all(b[2] < cx - h or b[0] > cx + h or b[3] < cy - h or b[1] > cy + h for b in eyes): break
        else: continue
        th = rng.normal(0, 0.2); k = 1.6 * w / S; co, si = np.cos(th) * k, np.sin(th) * k
        a = np.asarray(im.transform((S, S), Image.AFFINE, (co, -si, cx - (co - si) * S / 2, si, co, cy - (si + co) * S / 2), Image.BICUBIC, fillcolor=(255, 255, 255))).astype(np.float32) / 255
        if rng.random() < 0.5: a = a[:, ::-1]
        r = rng.random(); a = a[..., rng.permutation(3)] if r < 0.12 else np.repeat(a.mean(-1, keepdims=True), 3, -1) if r < 0.3 else a
        a = np.clip((a - 0.5) * rng.uniform(0.75, 1.3) + 0.5 + rng.normal(0, 0.05, 3), 0, 1)
        return np.ascontiguousarray(a, np.float32), np.zeros((len(PARTS), S // 2, S // 2), np.float32)


class EyeParts(t.Eyes):
    """image -> 5 logits at half size (the eye finder's network, with a finer branch)."""

    def __init__(self, c=24):
        super().__init__(c); del self.ue, self.ud, self.ub, self.o
        self.g = nn.Sequential(t.conv(4 * c, 4 * c, 2), t.conv(4 * c, 4 * c), t.conv(4 * c, 4 * c))  # the wide view
        self.pf = t.conv(8 * c, 4 * c); self.pe = t.conv(8 * c, 4 * c); self.pd = t.conv(7 * c, 4 * c); self.pb = t.conv(6 * c, 3 * c); self.pa = nn.Sequential(t.conv(4 * c, 2 * c), t.conv(2 * c, 2 * c)); self.po = nn.Conv2d(2 * c, len(PARTS), 1)

    def forward(self, x):
        up = lambda z: F.interpolate(z, scale_factor=2.0, mode="nearest"); a = self.a(x); b = self.b(a); d = self.d(b); e = self.e(d); f = self.f(e)
        z = self.pf(torch.cat([f, up(self.g(f))], 1)); z = self.pe(torch.cat([e, up(z)], 1)); z = self.pd(torch.cat([d, up(z)], 1)); z = self.pb(torch.cat([b, up(z)], 1)); return self.po(self.pa(torch.cat([a, up(z)], 1)))


class Drawn(torch.utils.data.IterableDataset):
    def __init__(self, seed): self.seed = seed; self.sc = scenes(); self.no = others()

    def __iter__(self):
        i = torch.utils.data.get_worker_info(); rng = np.random.default_rng((self.seed, i.id if i else 0)); torch.set_num_threads(1)
        while True:
            s = None
            if rng.random() < 0.65: p, b = self.sc[rng.integers(len(self.sc))]; s = (Image.open(p).convert("RGB"), b)
            a, y = no_eye(rng, self.no) if rng.random() < 0.25 else sample(rng, s); yield torch.from_numpy(a.transpose(2, 0, 1).copy()), torch.from_numpy(y.copy())


def main():
    out = sys.argv[1]; steps = int(sys.argv[2]) if len(sys.argv) > 2 else 6000; os.makedirs(out, exist_ok=True); dev = os.environ.get("DEVICE") or ("mps" if torch.backends.mps.is_available() else "cuda" if torch.cuda.is_available() else "cpu")
    net = EyeParts().to(dev); mine = net.state_dict()
    if os.environ.get("INIT"): d = torch.load(os.environ["INIT"], map_location=dev, weights_only=True); d = {k: v for k, v in d.items() if k in mine and mine[k].shape == v.shape}; net.load_state_dict(d, strict=False); print("taken over:", len(d), "of", len(mine))
    N = int(os.environ.get("BATCH", 12)); data = iter(torch.utils.data.DataLoader(Drawn(int(os.environ.get("SEED", 1))), batch_size=N, num_workers=int(os.environ.get("WORKERS", 7)), prefetch_factor=3)); rng = np.random.default_rng(99); sc = scenes(); held = [sample(rng, (Image.open(sc[i][0]).convert("RGB"), sc[i][1]) if i % 3 else None) for i in range(60)]; them = others(); wrong = [no_eye(rng, them)[0] for _ in range(80)]  # (kept the same all along)
    print("weights", sum(p.numel() for p in net.parameters()), dev, flush=True); opt = torch.optim.AdamW(net.parameters(), 1e-3, weight_decay=1e-2); sch = torch.optim.lr_scheduler.OneCycleLR(opt, 2e-3, total_steps=steps); cut = 0.0; t0 = time.time(); every = int(os.environ.get("EVERY", 500))
    for st in range(1, steps + 1):
        x, y = (v.to(dev) for v in next(data)); o = net(x); p = torch.sigmoid(o)
        has = (y.sum((2, 3)) > 0).float(); dice = ((1 - (2 * (p * y).sum((2, 3)) + 60) / ((p + y).sum((2, 3)) + 60)) * (0.3 + 0.7 * has)).mean(); loss = F.binary_cross_entropy_with_logits(o, y) * 2 + dice; opt.zero_grad(); loss.backward(); nn.utils.clip_grad_norm_(net.parameters(), 5.0); opt.step(); sch.step(); cut += dice.item()
        if st % every == 0 or st == 50:
            net.eval(); I = np.zeros(5); U = np.zeros(5)
            for a, y in held:
                with torch.no_grad(): p = (net(torch.from_numpy(a.transpose(2, 0, 1).copy())[None].to(dev))[0] > 0).cpu().numpy()
                g = y > 0.5; I += (p & g).sum((1, 2)); U += (p | g).sum((1, 2))
            lids = 0
            for a in wrong:
                with torch.no_grad(): lids += int((net(torch.from_numpy(a.transpose(2, 0, 1).copy())[None].to(dev))[0, 0] > 0).sum() > 100)
            net.train(); print(f"step {st} {time.time() - t0:.0f} s  dice loss {cut / every:.3f}  drawn eyes kept out: " + " ".join(f"{n} {i / max(1, u):.2f}" for n, i, u in zip(PARTS, I, U)) + f"  lids seen in {lids} of {len(wrong)} places without an eye", flush=True); cut = 0.0; torch.save(net.state_dict(), os.path.join(out, "best.pt"))
    net.eval().to("cpu"); torch.onnx.export(net, torch.zeros(1, 3, S, S), os.path.join(out, "eyeparts.onnx"), input_names=["image"], output_names=["parts"], opset_version=17, dynamo=False); print("done", flush=True)


if __name__ == "__main__":
    main()
