# glove-env-ocr

## 3.0.1

### Patch Changes

- Updated dependencies []:
  - glove-working-environment@0.8.1

## 3.0.0

### Patch Changes

- Updated dependencies [[`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810)]:
  - glove-working-environment@0.8.0
  - glove-env-render@3.0.0
  - glove-env-unlock@3.0.0

## 2.0.0

### Patch Changes

- Updated dependencies [[`653c3f5`](https://github.com/porkytheblack/glove/commit/653c3f54c231675da30afe62725d53e2855261a9), [`331ce80`](https://github.com/porkytheblack/glove/commit/331ce80da3eb0a4b313311d6628a87299b209cc4)]:
  - glove-working-environment@0.7.0
  - glove-env-render@2.0.0
  - glove-env-unlock@2.0.0

## 1.1.0

### Minor Changes

- [#167](https://github.com/porkytheblack/glove/pull/167) [`bc184e9`](https://github.com/porkytheblack/glove/commit/bc184e95fb3c5f01978fa4520d825e4e1abc070c) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Add a shared `unlock(input, output, { password })` operation for password-protected
  PDFs, OOXML Word/Excel/PowerPoint documents and AES/ZipCrypto ZIP archives. Each
  file adapter exposes it and can use the resulting unencrypted VFS copy through
  its existing readers, editors, rendering and OCR paths. Preserve source files,
  refuse existing destinations, enforce output limits and suppress password values
  in decryption errors. Expose a host-side binding for passwords that must stay out
  of persisted scripts and run arguments.

### Patch Changes

- Updated dependencies [[`6a2980c`](https://github.com/porkytheblack/glove/commit/6a2980c368b2d6351310444d676c50553e148553), [`bc184e9`](https://github.com/porkytheblack/glove/commit/bc184e95fb3c5f01978fa4520d825e4e1abc070c)]:
  - glove-working-environment@0.6.1
  - glove-env-render@1.1.0
  - glove-env-unlock@1.0.1

## 1.0.0

### Minor Changes

- [#131](https://github.com/porkytheblack/glove/pull/131) [`a363ba1`](https://github.com/porkytheblack/glove/commit/a363ba1f37b392d1e679f2b97e5bcba7eac73913) Thanks [@claude](https://github.com/apps/claude)! - New adapter: `glove-env-ocr` — a scanned PDF or a photo of a document becomes text, offline.

  The environment could get _close_ to a scan and no further. `documents.extractText` reports `kind: "scanned"` and stops, correctly — there is no text layer to read. `env:render` rasterises the pages, correctly — that is what it is for. A vision model can then **look** at the page. But the agent still could not grep it, quote it, check a figure against a spreadsheet, or put a number from it in a report. A user uploading a scanned contract and asking for the total had no path at all.

  `recognize(path, { pages, lang, scale })` returns the text plus **per-page confidence**; `describe(path)` says whether OCR is even needed and which PDF pages already carry a text layer; `languages()` reports what this host can actually run.

  **Offline is the design, not a nice-to-have.** The stock `tesseract.js` setup downloads `<lang>.traineddata` from a CDN on first use — in a sandboxed runtime with no egress that is not a slow path but a broken one, and it breaks at recognise time on a real document rather than at startup. Both halves are ordinary bundled dependencies read off disk: the WASM core from `tesseract.js-core`, and English training data from `@tesseract.js-data/eng` handed to the worker as a local `langPath`, with `cacheMethod: "none"` so nothing is written into the host's working directory either. Measured with `fetch` and `node:http`/`node:https` disabled in the process: worker ready in 369ms, a page read in 159ms, confidence 96, text exact. Another language works if its data package is installed and otherwise fails **naming the package** — it never silently falls back to a download. A host with its own tessdata passes `ocr({ langPath })`.

  **One rasterizer, not two.** PDF pages go through `glove-env-render/raster`, the same pdfjs + canvas path `env:render` uses for `view_image`. The first question anyone asks about an OCR result is whether it matches what they saw, and two rasterizers with independent scale handling make that unanswerable. A test reads one page both ways and requires identical text. The one difference is the pixel cap — 1600px in `env:render` because a vision model charges by pixel, 3000px here because Tesseract wants roughly 300 dpi.

  **OCR text looks exactly like real text until a digit is wrong**, so every way the result can mislead is said out loud in `note`: mean confidence under 65, a page that produced nothing, a page that already had a text layer (OCR of a born-digital page is a downgrade, and the note points back at `documents.extractText`), and pages dropped at the per-call budget. Confidence is Tesseract's own mean word score, reported per page as well as overall.

  Not registered under `handles`: `env:documents` describes a PDF better than this adapter can and `env:images` owns PNGs, so claiming those extensions would steal `describe` dispatch to say something narrower — the same reasoning `env:render` documents.

  Alongside it, `glove-env-render` gains a `./raster` subpath export (`rasterizePdf`, `rasterizeImage`, `officeToPdf`) so the rasterizer can be reused rather than reimplemented. No behaviour change to `env:render` itself.

### Patch Changes

- Updated dependencies [[`5e9c527`](https://github.com/porkytheblack/glove/commit/5e9c5279ed0381ba01c72f4ef15d1fb88ea53cd0), [`fe2fd69`](https://github.com/porkytheblack/glove/commit/fe2fd6907dcaaea277859bb8ed4a06ddea3c459b), [`416d1dd`](https://github.com/porkytheblack/glove/commit/416d1ddb992e6b82119f9eef78c8af7dfe96014e), [`104478e`](https://github.com/porkytheblack/glove/commit/104478eb35b0fc2f43396b2b04afcc181fb81900), [`fa1b473`](https://github.com/porkytheblack/glove/commit/fa1b47358a9f030f0b36061340d870858d5a17bf), [`6d95d17`](https://github.com/porkytheblack/glove/commit/6d95d17078521ccb5e02a72c34f8d4de91c8092b), [`281fd23`](https://github.com/porkytheblack/glove/commit/281fd230eae3a26224b84f17d465b6a3e9f96868), [`f2e13ef`](https://github.com/porkytheblack/glove/commit/f2e13ef7dffa37649b6c4efc2e2ad4d1d3500128), [`4774ff3`](https://github.com/porkytheblack/glove/commit/4774ff3573167e5779e09e0d17238398546caaf5), [`e49bf99`](https://github.com/porkytheblack/glove/commit/e49bf994260336c4f689a709e6c32494f1643df2), [`4099b67`](https://github.com/porkytheblack/glove/commit/4099b671ca1ca9489cb12934859ea5d7c002e24d), [`a363ba1`](https://github.com/porkytheblack/glove/commit/a363ba1f37b392d1e679f2b97e5bcba7eac73913), [`fc3cd2b`](https://github.com/porkytheblack/glove/commit/fc3cd2b83fe5adc7dfbb4ef1d1ddf533d2769988), [`b57dfca`](https://github.com/porkytheblack/glove/commit/b57dfcac6454aceb33684bf6edc0cf7fd4708361), [`c47e4f0`](https://github.com/porkytheblack/glove/commit/c47e4f08d2b5ae30081e7ee393076dc15f44c182), [`f600236`](https://github.com/porkytheblack/glove/commit/f600236010a168040b9eb9b6cb0ff1b8f9c7608a), [`eeffd52`](https://github.com/porkytheblack/glove/commit/eeffd52a74666ca438d20bc2a48a7464c2ced38f), [`331f612`](https://github.com/porkytheblack/glove/commit/331f612ff352590d6716ce0ae0b0774148d865a6), [`37d84f6`](https://github.com/porkytheblack/glove/commit/37d84f6289689e333a3cce4f5d9c8530c8640eb1), [`2d3e974`](https://github.com/porkytheblack/glove/commit/2d3e9741254c00d3561a32118a34d59fd97dfa10), [`bfbb73b`](https://github.com/porkytheblack/glove/commit/bfbb73bf3cc2ae4c9b2f3a714a920cfcb60232bb), [`eeffd52`](https://github.com/porkytheblack/glove/commit/eeffd52a74666ca438d20bc2a48a7464c2ced38f), [`e696111`](https://github.com/porkytheblack/glove/commit/e6961110574c9ff2117fa47d9f1c36ef9e4c85dc), [`53d9c66`](https://github.com/porkytheblack/glove/commit/53d9c66e0e950fe4d69a5e5526125a94428a8b80), [`701f4d9`](https://github.com/porkytheblack/glove/commit/701f4d9a7cd37aef314d0521793bd960cf985fe8), [`568a250`](https://github.com/porkytheblack/glove/commit/568a2506ff1ccd280347ed5d5cc3698748b378f1), [`8fcfea7`](https://github.com/porkytheblack/glove/commit/8fcfea7baececdc85a7b144b55caf2e91ce8049d), [`f003e59`](https://github.com/porkytheblack/glove/commit/f003e591b2d0cae6608358c3e2c6e1a58bbb1e63), [`49f6e3a`](https://github.com/porkytheblack/glove/commit/49f6e3a27cf2122c51c1e32e9951ea12a12b01c3), [`84dc7cd`](https://github.com/porkytheblack/glove/commit/84dc7cdbb24c38b78d10a62d6538582759e99234), [`1d6650a`](https://github.com/porkytheblack/glove/commit/1d6650a61257658f9e2276ce5238e50fd893dd34), [`443e414`](https://github.com/porkytheblack/glove/commit/443e41424b47106228f8a1a8743871f146c484ad), [`d72834d`](https://github.com/porkytheblack/glove/commit/d72834d8819d37b95c16809bf7e0e646073f6948), [`8df9ee3`](https://github.com/porkytheblack/glove/commit/8df9ee3ef41bd2f1b7c1234ef379ef0704d5a765), [`7ed19c3`](https://github.com/porkytheblack/glove/commit/7ed19c3521da4043147e8abb29326e2a2233b61c), [`ae34ca1`](https://github.com/porkytheblack/glove/commit/ae34ca1c56eaa65502afe3c6595d671bbc704860), [`78ffe34`](https://github.com/porkytheblack/glove/commit/78ffe34bd8ccb304239a65f931635053b93d4e50)]:
  - glove-working-environment@0.6.0
  - glove-env-render@1.0.0
