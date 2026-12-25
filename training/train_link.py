"""Line identity: do two loose ends belong to one line? A small CNN over the crops of js/lines/join-judge.js (picture, line
map, the two pieces) plus a few numbers. Characters are held out whole; the page's rule is scored on the same pairs.

usage: [DEVICE=cpu] python train_link.py <set prefix> <out folder> [steps]   (goes on from <out folder>/best.pt if there is one)
"""
import json
import os
import sys

import numpy as np
import torch
import torch.nn.functional as F
from torch import nn

N, CH, NUM = 40, 6, 6


class Judge(nn.Module):
    """crops: B x 6 x 40 x 40 in 0..1; nums: B x 6 -> one logit (one line?). About 230k weights."""

    def __init__(self, c=24, drop=0.3, ch=CH):
        super().__init__()
        def block(a, b):
            return nn.Sequential(nn.Conv2d(a, b, 3, padding=1), nn.GroupNorm(4, b), nn.ReLU(), nn.Conv2d(b, b, 3, padding=1), nn.GroupNorm(4, b), nn.ReLU(), nn.MaxPool2d(2))
        self.body = nn.Sequential(block(ch, c), block(c, 2 * c), block(2 * c, 3 * c))  # 5 x 5
        self.head = nn.Sequential(nn.Linear(3 * c * 25 + NUM, 64), nn.ReLU(), nn.Dropout(drop), nn.Linear(64, 1))

    def forward(self, crops, nums):
        return self.head(torch.cat([self.body(crops).flatten(1), nums], 1))[:, 0]


def auc(score, y):
    r = np.empty(len(score)); r[np.argsort(score, kind="stable")] = np.arange(1, len(score) + 1)
    p = y.sum(); return (r[y > 0].sum() - p * (p + 1) / 2) / max(1, p * (len(y) - p))


def main():
    pre, out = sys.argv[1:3]; steps = int(sys.argv[3]) if len(sys.argv) > 3 else 6000
    os.makedirs(out, exist_ok=True)
    m = json.load(open(pre + ".json")); y = np.array(m["label"], np.float32); pic = np.array(m["pic"]); num = np.array(m["num"], np.float32); rule = np.array(m["rule"])
    X = np.memmap(pre + ".crops", np.uint8, "r").reshape(len(y), -1, N, N); ch = X.shape[1]  # 7 planes with the colour-block edges
    assert len(X) == len(y)
    names = sorted(set(m["srcs"])); hf = os.path.join(out, "held.json")  # given: these characters; otherwise every third one, all its versions
    held = set(json.load(open(hf))) & set(names) if os.path.exists(hf) else set(names[::3])
    te = np.array([m["srcs"][p] in held for p in pic]); tr = np.flatnonzero(~te); te = np.flatnonzero(te)
    json.dump(sorted(held), open(hf, "w"))
    print(f"{len(names)} characters, {len(held)} held out; {len(tr)} training pairs, {len(te)} test pairs, {y[te].mean():.2f} one line", flush=True)
    print(f"rule on the test pairs: AUC {auc(-rule[te], y[te]):.4f}", flush=True)
    dev = os.environ.get("DEVICE") or ("mps" if torch.backends.mps.is_available() else "cpu")
    net = Judge(ch=ch).to(dev); print("weights", sum(p.numel() for p in net.parameters()), flush=True)
    opt = torch.optim.AdamW(net.parameters(), 1e-3, weight_decay=1e-2)
    rng = np.random.default_rng(0)

    def test():
        net.eval(); o = []
        with torch.no_grad():
            for i in range(0, len(te), 512):
                j = te[i:i + 512]; o.append(net(torch.from_numpy(X[j].astype(np.float32) / 255).to(dev), torch.from_numpy(num[j]).to(dev)).cpu().numpy())
        net.train(); return np.concatenate(o)

    best, lr = 0, 2e-3
    if os.path.exists(os.path.join(out, "best.pt")):
        net.load_state_dict(torch.load(os.path.join(out, "best.pt"), map_location=dev, weights_only=True)); best = auc(test(), y[te]); lr = 1e-3
        print(f"goes on from best.pt, test AUC {best:.4f}", flush=True)
    sch = torch.optim.lr_scheduler.OneCycleLR(opt, lr, total_steps=steps)
    for st in range(1, steps + 1):
        j = np.sort(rng.choice(tr, 256)); x = torch.from_numpy(X[j].astype(np.float32) / 255).to(dev); q = torch.from_numpy(num[j]).to(dev); t = torch.from_numpy(y[j]).to(dev)
        # the same question seen in a mirror, from the other end, in other colours or without any, a little noisier
        if rng.random() < 0.5: x = x.flip(2)
        if rng.random() < 0.5: x = x.flip((2, 3))[:, [0, 1, 2, 3, 5, 4] + list(range(6, ch))]
        B = len(j); r = lambda *s: torch.rand(*s, device=dev)
        rgb = x[:, :3]
        perm = torch.from_numpy(rng.permutation(3)).to(dev); rgb = rgb[:, perm]
        grey = (r(B, 1, 1, 1) < 0.15).float(); rgb = rgb * (1 - grey) + rgb.mean(1, keepdim=True) * grey
        rgb = ((rgb - 0.5) * (0.7 + 0.6 * r(B, 1, 1, 1)) + 0.5 + 0.2 * (r(B, 3, 1, 1) - 0.5) + 0.04 * torch.randn_like(rgb)).clamp(0, 1)
        x = torch.cat([rgb, x[:, 3:]], 1)
        loss = F.binary_cross_entropy_with_logits(net(x, q), t * 0.96 + 0.02)
        opt.zero_grad(); loss.backward(); opt.step(); sch.step()
        if st % 500 == 0:
            o = test(); a = auc(o, y[te]); print(f"step {st} loss {loss.item():.4f} test AUC {a:.4f} right {((o > 0) == (y[te] > 0)).mean():.4f}", flush=True)
            if a > best:
                best = a; torch.save(net.state_dict(), os.path.join(out, "best.pt"))
    net.load_state_dict(torch.load(os.path.join(out, "best.pt"), map_location=dev, weights_only=True)); net = net.cpu().eval()
    torch.onnx.export(net, (torch.zeros(2, ch, N, N), torch.zeros(2, NUM)), os.path.join(out, "link.onnx"), input_names=["crops", "nums"], output_names=["one"], dynamic_axes={"crops": {0: "n"}, "nums": {0: "n"}, "one": {0: "n"}}, opset_version=17, dynamo=False)
    print(f"best test AUC {best:.4f}; exported {os.path.getsize(os.path.join(out, 'link.onnx')) // 1024} KB", flush=True)


if __name__ == "__main__":
    main()
