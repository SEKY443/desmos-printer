"""Score 4-channel line models on aligned picture / line-drawing pairs (e.g. generated originals coloured by an image
editor, never used for training). The model's stroke map (>= 0.5) is thinned to its ridge; a ridge pixel within TOL
px of the true lines is right (precision), a true line pixel within TOL px of a ridge pixel is found (recall).

usage: [PRE=levels|dcp] python lineeval.py PAIR_DIR model.onnx [model.onnx ...]   (pairs: <id>-colour.png + <id>-lines.png)
"""
import glob
import os
import sys

import numpy as np
import onnxruntime as ort
from PIL import Image
from scipy import ndimage

from classic import classic_line_map
from prep_lines import line_pixels

TOL = 3.0


def ridge(mask):
    d = ndimage.distance_transform_edt(mask)
    return mask & (d >= ndimage.maximum_filter(d, 3) - 0.5) & (d > 0)


def stroke_map(se, rgb):
    H, W = rgb.shape[:2]
    PH, PW = -(-H // 16) * 16, -(-W // 16) * 16
    x = np.ones((1, 4, PH, PW), np.float32)
    x[0, :3, :H, :W] = rgb.transpose(2, 0, 1) / 255
    x[0, 3] = 0
    x[0, 3, :H, :W] = classic_line_map(rgb, r=12) / 255
    return se.run(None, {"image": x})[0][0, 1, :H, :W] > 0


def main(pairs, models):
    items = sorted(p[:-len("-colour.png")] for p in glob.glob(os.path.join(pairs, "*-colour.png")) if os.path.exists(p.replace("-colour", "-lines")))
    opt = ort.SessionOptions(); opt.intra_op_num_threads = 6
    for m in models:
        se = ort.InferenceSession(m, opt, providers=["CPUExecutionProvider"])
        tp_p = n_p = tp_r = n_r = 0
        per = []
        for it in items:
            rgb = np.asarray(Image.open(it + "-colour.png").convert("RGB"))
            truth = ridge(line_pixels(np.asarray(Image.open(it + "-lines.png").convert("L").resize(rgb.shape[1::-1]))))
            pred = ridge(stroke_map(se, rgb))
            dt_truth = ndimage.distance_transform_edt(~truth); dt_pred = ndimage.distance_transform_edt(~pred)
            a, b = (dt_truth[pred] <= TOL).sum(), pred.sum(); c, d = (dt_pred[truth] <= TOL).sum(), truth.sum()
            tp_p += a; n_p += b; tp_r += c; n_r += d
            per.append(f"{os.path.basename(it)} P{100*a/max(1,b):.0f} R{100*c/max(1,d):.0f}")
        P, R = tp_p / max(1, n_p), tp_r / max(1, n_r)
        print(f"{os.path.basename(os.path.dirname(m)) + '/' + os.path.basename(m):32s} precision {100*P:5.1f}  recall {100*R:5.1f}  F1 {200*P*R/max(1e-9,P+R):5.1f}   " + "  ".join(per), flush=True)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2:])
