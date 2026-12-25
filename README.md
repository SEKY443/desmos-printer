# Desmos Printer

Turns anime pictures into [Desmos](https://www.desmos.com/calculator) equations, in your browser. Drop a picture, press **Print**,
paste the result into Desmos: every line is a straight line or a parabola, every patch of colour an area between two of them.

**[Try it](https://seky443.github.io/desmos-printer/)** (the first visit loads 50 MB of models)

![My figure drawing, its line drawing in Desmos, and the coloured one, each with its last equations](docs/demo.png)

*Left: a figure drawing of mine. Middle: drawn with Curves, 127 functions in 18 equations. Right: with Brush and Colour, 1,094
functions in 28 equations.*

| Curves | Brush and Colour |
| :---: | :---: |
| ![The figure drawn line by line, the function of each line below it](docs/curves.gif) | ![The figure sketched, inked and coloured, the function of each piece below it](docs/brush.gif) |

*The videos the page makes: the function of each step flashes by below the drawing.*

## How it works

1. **Find the lines.** A neural network (`strokes-v20`) marks where a pen has been. Pictures are enlarged or reduced first, so that
   their lines are as wide as the network knows them.
2. **Make strokes of them.** The ink is followed along its edges. Where lines meet, each one is written as a function there and the
   ones whose direction vectors agree are joined; a second, small network helps to say which loose ends are one line.
3. **Colour.** Flat areas under the lines, as an illustrator lays them, with [VTracer](https://github.com/visioncortex/vtracer) for
   shadows and highlights. Hatch and Tone turn the areas into parallel lines or dots instead.
4. **Write the functions.** Every stroke becomes a few lines and parabolas, every patch strips between two of them. Pieces of one
   colour become one list equation.
5. **Draw them.** The graph screen evaluates the exported equations itself (`js/page/graph.js`). **To Desmos** copies the drawing:
   click an empty line on desmos.com/calculator, paste, and it replaces the graph there.

Two more small networks find the eyes and their upper lids. All four were trained with the scripts in `training/`.

## Keys

| Key | What |
| --- | --- |
| **Open** | Click, drop or paste a PNG, JPG, WebP or SVG. **Crop** and **Full** set the part that is drawn |
| **Import SVG** | Turns an SVG file (up to 8 MB) straight into equations |
| **Curves / Brush** | Lines as thin, even curves, or as brush strokes with their own width |
| **Colour / Hatch / Tone** | Flat colour, hatching, or screentone. Press the lit key again for the lines only |
| **Compare** | How close the drawing is to the picture; circle an area to delete what is in it |
| **To Desmos / Link / Save SVG / Video** | Take the drawing with you |

On the graph: drag to pan, scroll to zoom, click to select, Shift + drag for a box, Delete to remove, Cmd/Ctrl + Z to undo. What
you delete stays away when the same picture is drawn again another way.

<details>
<summary>The switches and dials on the green screen</summary>

| Switch | What |
| --- | --- |
| Fills, Strokes, Text, Grid | What is shown and exported |
| Dark | Only the dark lines |
| Ink | A patch of a line's own colour beside it becomes part of the line |
| Twice | The network reads its own lines again: joins faint lines, adds stray ones |
| Detail | Keeps short lines apart where the picture is full of detail, joins more where it is calm |
| Eye boost | Reads eyes, hair and lace again, enlarged (slower) |
| Eye detail | Keeps the colours of the eyes when the rest is not coloured |

| Dial | What |
| --- | --- |
| Jpeg | How much compression noise is smoothed away first |
| Clean | How many stray lines are tidied away |
| Smooth | How different neighbouring colours may be and still become one |
| Ink, Dark, Hatch | The strength of the switch or key of that name |

</details>

## What did not work

Kept here because it explains why the project looks the way it does.

- **Hand-written rules for recognising things.** A rule for black eyelids was right on the 6 pictures it was tuned on and wrong on
  all 4 new ones. Eyes, eyelids and "is this one line?" are now small trained networks, taught as far as possible with drawings
  whose answers are known exactly.
- **Following the middle of a line** (centreline tracing) drops faint lines and walks over crossings twice. Strokes are now found
  from the edges of the ink, and paired where lines meet by comparing their direction vectors.
- **Bad training answers.** Hair came out in dashes through several versions of the line model. The reason was in the answers it had
  been taught with: thin lines had been saved as dashes, one picture in 1,653 pieces instead of 136.
- **Better in the test, worse on real pictures.** A new model for joining lines scored higher on drawn test pictures and made
  the lines of real ones shorter, so it was dropped.

## Run locally

```sh
npm run serve      # python3 scripts/serve.py 8777 (127.0.0.1 only, no caching)
# open http://127.0.0.1:8777/
npm test           # node --test, no dependencies
```

Made and tested in desktop Chrome. It also runs without WebGPU, but several times slower. Add `?debug` to the URL for test hooks.

## Files

```
index.html, css/          the page: a calculator (device.css layout, calculator.css colours, style.css basics)
js/main.js                starts the page
js/page/                  the page, one file per task
  state.js                  what all parts share: state, status line, which keys work now
  picture.js, crop.js       taking a picture or an SVG in, the crop editor
  draw.js                   Print: options of keys and dials, the request to the worker
  tone-curve.js             the Shading curve
  screen.js, graph.js       the graph screen: draws the exported equations itself
  erased.js                 what was deleted from the picture stays away (the engine: shared/erase.js)
  selection.js, edit-equations.js, readable.js   editing objects and their equations
  check.js, compare.js, edit-svg.js              Compare, deleting an area
  outputs.js, share-link.js, timelapse.js, equation-panel.js, mp4.js, webm.js   To Desmos, link, SVG file, video
  svg-parse.js              untrusted SVG text -> plain tree
js/worker.js              the drawing engine: picture -> lines + colour -> SVG
js/lines/                 finding and tracing the lines
  models.js                 our models in the browser (onnxruntime-web)
  model-input.js            the size the model reads, the classical line map it also gets
  detail.js, eyes.js, zoom.js   where the picture is full of detail; reading those places enlarged
  eye-parts.js              the upper lids of the eyes (a model finds them), drawn solid black in Curves
  edges.js, join.js, join-judge.js, sweeps.js, trace.js   ink -> strokes -> joined -> one-way sweeps -> curves
  vectors.js                Curves: which pieces are one line (direction vectors where lines meet), drawn as long even curves
  black-blocks.js, ribbon.js    big black areas; Brush: every line one stroke of the brush, one shape
js/colour/                flat.js (flat colour, hatching, screentone), eye-colours.js, shapes.js, smooth.js
js/desmos/                svg2desmos.js (SVG -> expressions), desmos-state.js (the State format)
js/shared/                raster.js, strokes.js: helpers used by several of these
vendor/                   VTracer (WebAssembly) and our four models
inject.js                 script for the desmos.com console: the page as a popup that draws into the open graph
training/                 how the models were trained (Python, PyTorch)
tests/                    npm test
```

## Known limits

- Dense or curly hair still comes out in short pieces.
- Paintings, watercolour and busy scenes come out worse than line art with flat colour.
- Gradients become their average colour; patterns, masks, clip paths, filters and embedded images are ignored.
- Desmos label sizes are screen pixels, so text does not scale when you zoom.
- The screen only knows the equation forms svg2desmos writes; a new form must be added to `js/page/graph.js`.
- `Calc` on desmos.com (used by `inject.js`) is not a public API and may change.

## Licence

[MIT](LICENSE). Other people's work in it: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Not affiliated with or endorsed by Desmos. "Desmos" is a trademark of its owner.
