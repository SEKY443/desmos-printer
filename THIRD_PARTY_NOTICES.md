# Third-party notices

## VTracer (vendor/vtracer, redistributed)

- `vtracer_wasm_bg.wasm` and `vtracer_wasm.mjs` come from the npm package `@visioncortex/vtracer` 1.0.0
  (https://github.com/visioncortex/vtracer, (c) visioncortex), dual-licensed **MIT OR Apache-2.0**; used here under MIT.
- Package tarball SHA-256 `46cc0be1f88ff6fe3b26598afcd94d3fc0bffc1fda385ec0dbae22e85a9d777d`; the `.wasm` file is
  unchanged. The JS glue was turned into an ES module: its two CommonJS exports and its Node file-system loader
  were replaced by ES exports and a `fetch`-based `init()`; nothing else was changed.

## onnxruntime-web (loaded at runtime, not redistributed here)

- The "Line model" engine (`js/lines/models.js`) loads `onnxruntime-web` 1.31.1 from
  https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/ (Microsoft, MIT License) to run the stroke model.

## Models (vendor/models, made for this project)

- `strokes-v20.onnx` (pen lines), `link-v1.onnx` (which pieces are one line) `eyes-v2.onnx` (where the eyes are) and `eyeparts-v5.onnx` (the parts of an eye) are our
  own, trained with the scripts in `training/` on drawings made by program and on original characters made for this
  project (some with an image model). The eye models also used pictures of the DanbooRegion dataset (Zhang et al., 2020;
  Apache-2.0). The models hold no copies of those pictures.

MIT License text:

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
documentation files (the "Software"), to deal in the Software without restriction, including without limitation
the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of
the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO
THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT,
TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Silkscreen (fonts/, redistributed)

- `fonts/Silkscreen-Regular.ttf` and `fonts/Silkscreen-Bold.ttf`: Silkscreen, Copyright 2001 The Silkscreen Project
  Authors (https://github.com/googlefonts/silkscreen), licensed under the **SIL Open Font License 1.1**; the licence
  text is `fonts/Silkscreen-OFL.txt`. Downloaded unchanged from https://github.com/google/fonts (ofl/silkscreen).
  SHA-256: Regular `c845473330b94c2079ce9af01c51ac8ba2d99c24f4d14c039843bbb8e642ebd8`,
  Bold `768476aa712d4f5c3e18d3bce80f980a8bd3f72b7094d22ec5e768df3acfed61`. Used for the page's LCD-style text.
