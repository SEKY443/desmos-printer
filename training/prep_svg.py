"""Turn layered SVG drawings (a <g id="fill"> colour picture and a <g id="lines"> line drawing, exactly aligned) into
training samples for train.py --pairs.

For each SVG and each line-width scale k it renders, with headless Chrome (an SVG with a script or an external
reference is refused before rendering; Chrome's own script switch also stops its screenshots):
  colour-<style>  the picture with its lines: black ink, dark (black at 55 % over the colour = a darker version of the
                  colour beside it) or soft (25 %: the painted look, lines barely darker than the colour)
  fill            the picture without lines (the fill target)
  lines           the lines alone (the stroke target)
  centre          the lines at 1 px (the centreline target)
and saves one .npz per (SVG, k) with input variants, fill, stroke, centre and width (2 x distance to the line edge,
on the centreline), the same layout as synth.sample().

usage: python prep_svg.py OUT_DIR file.svg [file.svg ...]   (PREP_TMP: where Chrome may write its temp files)
"""
import os
import re
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET

import numpy as np
from PIL import Image
from scipy import ndimage

CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
NS = "{http://www.w3.org/2000/svg}"
SCALES = (0.8, 1.3, 2.0)
STYLES = {"black": 1.0, "dark": 0.55, "soft": 0.25}


def render(svg_text, size, tmp):
    p = os.path.join(tmp, "v.svg"); png = os.path.join(tmp, "v.png")
    with open(p, "w") as f:
        f.write(svg_text)
    if os.path.exists(png):
        os.remove(png)
    subprocess.run([CHROME, "--headless=new", "--disable-gpu", f"--user-data-dir={tmp}/prof", "--hide-scrollbars", "--virtual-time-budget=5000", f"--window-size={size},{size}", f"--screenshot={png}", "file://" + p],
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=60, check=False)
    return np.asarray(Image.open(png).convert("RGB"))


def variant(root, keep_fill, keep_lines, scale=1.0, opacity=1.0, one_px=False):
    r = ET.fromstring(ET.tostring(root))
    for g in list(r):
        gid = g.get("id")
        if (gid == "fill" and not keep_fill) or (gid == "lines" and not keep_lines):
            r.remove(g)
        elif gid == "lines":
            for el in g.iter():
                w = el.get("stroke-width")
                if w is not None or el is g:
                    el.set("stroke-width", "1" if one_px else f"{float(w or 3) * scale:.2f}")
                if el is not g and el.get("stroke") not in (None, "none"):
                    el.set("stroke", "#000")
            g.set("stroke", "#000")
            g.set("stroke-opacity", f"{opacity}")
    if not keep_fill:
        bg = ET.Element(NS + "rect", {"width": "100%", "height": "100%", "fill": "#fff"})
        r.insert(0, bg)
    return ET.tostring(r, encoding="unicode")


def main(out, files):
    os.makedirs(out, exist_ok=True)
    ET.register_namespace("", NS[1:-1])
    for path in files:
        text = open(path).read()
        if re.search(r"<script|javascript:|<foreignObject|https?://(?!www\.w3\.org)", text, re.I):
            print("skip (script or external reference):", path); continue
        root = ET.fromstring(text)
        size = int(float(root.get("width") or root.get("viewBox").split()[2]))
        ids = [g.get("id") for g in root]
        if "fill" not in ids or "lines" not in ids:
            print("skip (no fill/lines groups):", path); continue
        stem = path.replace("/", "_").strip("_")[-40:].replace(".svg", "")
        with tempfile.TemporaryDirectory(dir=os.environ.get("PREP_TMP")) as tmp:
            fill = render(variant(root, True, False), size, tmp)
            for k in SCALES:
                lines = render(variant(root, False, True, k), size, tmp).mean(2)
                centre = render(variant(root, False, True, k, one_px=True), size, tmp).mean(2) < 160
                stroke = lines < 128
                width = (2 * ndimage.distance_transform_edt(stroke)).astype(np.float32) * centre
                inputs = np.stack([render(variant(root, True, True, k, op), size, tmp) for op in STYLES.values()])
                np.savez_compressed(os.path.join(out, f"{stem}-k{k}.npz"), inputs=inputs, fill=fill, stroke=stroke.astype(np.uint8),
                                    centre=centre.astype(np.uint8), width=width)
            print("ok", path, flush=True)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2:])
