# Changelog

Notable changes to FractalFlow. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow
[Semantic Versioning](https://semver.org/).

## Unreleased (2.0.0)

A new engine: the cost of a frame no longer depends on the depth, the depth no longer
has a limit, and the Mandelbrot set can be explored anywhere. The methods, their proofs and
their sources are in [docs/depth-free-zoom.md](docs/depth-free-zoom.md),
[docs/infinite-zoom.md](docs/infinite-zoom.md), [docs/anywhere.md](docs/anywhere.md) and
[docs/levels.md](docs/levels.md).

### Added

- **A zoom without a bottom** (`src/core/descent.ts`). When its coordinates grow long the
  camera is pushed forward along its orbit, where the same picture is seen from short
  ones. The dive never ends, at a constant cost, and zooming out retraces the way.
- **Straight to any depth**, up to 10^-(10^1000): around a fixed point any number of turns
  is one formula, evaluated in arbitrary precision. A googolplex takes 10 to 50 ms.
- **The Mandelbrot set, anywhere**, small copies included, by hand down to 1e-1050 and
  further (`src/core/ladder.ts`). Next to a small copy the orbits come back close to 0 again
  and again; each of these passages is now one polynomial, picked by scale, whether it
  takes ten iterations or ten million. Inside a copy the shaders iterate the Mandelbrot set
  itself, one turn of the period at a time.
- **Nearest mini-Mandelbrot** (`M`): finds its period, computes its centre to as many digits
  as it takes, and flies there. **Dives** go from small copy to small copy, looked for in a
  worker.
- **Copies inside copies** (`src/core/level.ts`). When a small copy fills the view the camera
  enters it: the whole set again, in short coordinates, with small copies of its own, and so
  on without a bottom. It goes out through the surroundings of the copy too. Checked against
  exact iteration of the point that has the same address, three copies deep.
- **A mini-Mandelbrot at any depth**: *Go* and the presets now lead to one that fills the
  view, at 10^-1,000,000 or 10^-(10^100) as at 1e-1000. Links hold its address.
- Where no copy is near, the camera crosses over at 1e-1050 to the Julia set that the
  Mandelbrot set resembles there, and goes on without a bottom.
- **Relief** (`L`): the picture lit as a landscape. It travels in links.
- **`.kfr` files**, the locations of Kalles Fraktaler and others, open when dropped on the
  page.
- `npm run gpu:scenes` times such files from a cold start, in 4K.
- **The polynomial jump** (`src/core/jump.ts`). For a Julia set the first iterations of
  a whole view are one polynomial of the pixel's position. The CPU follows its
  coefficients with a proven bound on the truncation (at most 0.001 pixel); the shaders
  evaluate it and finish in plain `f32`. On an Apple M5 Pro a 1080p frame takes 0.6 to
  1.3 ms of GPU time from 1e-1 to 1e-1000; at 1e-20 that is 18 to 28 times less than the
  previous engine.
- **Arbitrary precision** for the camera, the reference orbit and the links, on
  `BigInt`. The orbit uses the bits each step needs, no more.
- **Dive**: an autopilot that finds a point of the set in the view and zooms towards it.
- **Interior trap**: for a `c` with an attracting cycle, interior pixels are proved
  interior and stop there (27 times faster on a view of the rabbit).
- **Supersampling**: 4 then 16 samples per pixel once the view is still, 4 in motion
  when the GPU can afford it, 9 in exported images.
- **Shadowing certificate** (`npm run gpu:certify`): for each sampled pixel, an exact
  point whose true orbit gives the value drawn, and its distance to the pixel.
- Twenty-four validation views, thirteen of them of the Mandelbrot set, down to 1e-10000, with
  references in exact integers (`validation/`, `scripts/deep_reference.py`).
- `npm run browser:validate` runs both shaders in headless Chrome against the references,
  on the GPU or in software. **CI runs it on every push**: until now a typo in a shader
  passed every check.
- `npm run gpu:validate` and `npm run gpu:bench`: the WebGPU engine under Node.

### Changed

- The polynomials of a ladder are made in one walk along the orbit instead of one by one, 4
  to 7 times faster: a copy at 1e-1000 takes 68 ms from nothing to a 4K frame, instead of 160.
- Colours follow the turns of a small copy rather than its iterations: they flashed during a
  zoom inside one. Elsewhere they are about the same (`src/core/pace.ts`).
- The validation looks at whether a pixel shows something found within a pixel of there, and
  at the median of the signed errors, instead of how many iterations it is off: around a
  small copy the counts are in the tens of thousands, and change by dozens from one pixel
  to the next. The raw output keeps the whole count and its fraction apart, which a float32
  cannot hold together.
- **WebGL2 runs the same algorithm to the same depth.** Its double-single arithmetic,
  the start-up probe for it and the 1e-4 / 1e-13 floors are gone.
- Colours are measured from the depth of the view, so deep views keep the contrast of
  shallow ones. Views below 1e-2 are therefore coloured differently from 1.3; the
  shallow ones are unchanged. The smooth count is taken further out, which removes the
  faint contour lines of wide gradients.
- Pixels are no longer painted black for lack of iterations in deep views.
- Links carry the centre as an exact hexadecimal fraction. Older links still open.
- `/?bench` measures frame time against depth, for this engine and the previous one,
  which is kept in `src/bench/baseline/`.
- The zoom animation is timed in milliseconds: it no longer runs twice as fast on a
  120 Hz screen.

### Fixed

- Some views of a copy inside a copy were wrong, the ladder giving up too early on orbits
  that need a whole turn of the inner copy to grow.
- `c = i` centred on the origin at 1e-20 rendered every pixel wrong (`δ²` underflowed).
- An export during which the WebGL2 context was lost saved a picture with black tiles as
  if it had succeeded; with WebGPU the loss was taken for a cancellation.
- A link opened during the intro animation was overwritten by it.
- Editing one field of `c` rounded the other to four decimals.
- The resolution in motion stayed at its minimum after moving from a 120 Hz to a 60 Hz
  screen.
- The controls did not fit, and could not be scrolled, on a phone held sideways.
- Arrow keys and letters typed in the export-size list moved the view.
- Pinching on a trackpad zoomed about five times too slowly.
- `/?validate` ended without a verdict when WebGPU was missing.
- `scripts/validate_release.py --reference-raw` overwrote the raw references instead of
  comparing them, so CI could not notice a corrupted one.

### Changed (visuals)

- **README animation.** `docs/zoom.avif` is now a seamless 12-second, 60 fps
  loop: a spiral at ×1.2·10¹⁴ returns at ×1.3·10¹⁸ along a repelling cycle of
  period 90, so the camera's scale, rotation and colour phase close exactly.
- `scripts/film/` renders the README loop (AVIF, MP4 or GIF) and the 29-second
  4K60 dive to ×3·10²⁰ through the app's own WGSL kernel in headless Chrome,
  with supersampling, a short shutter and the magnification counter.
  `scripts/make_zoom_gif.py` keeps the earlier straight zoom and now writes to
  `artifacts/` by default.

## 1.3.0 — 2026-12-19

### Added

- **Tiled export up to 16K.** The PNG export renders 512-pixel tiles and feeds
  them to a streaming PNG encoder (`src/export/`), so no single draw call is
  long enough to trip a GPU watchdog and the picture is never held whole in
  memory. The size is no longer bounded by the GPU's largest texture: 16K
  (15360×8640) is twice the 8192 limit of a default WebGPU device. A tiled
  export is pixel-identical to a single-draw one on both backends. The panel
  offers 4K / 8K / 16K, shows progress, and the export can be cancelled
  (button or `Esc`).
- **WebGPU validation on raw escape times.** The shader has a second output
  (`fsRaw`) that writes the smooth iteration count to a float target, the
  mpmath references archive theirs (`*_reference.f32`), and `/?validate`
  compares the two with a PASS/FAIL verdict per case. Colours are still
  reported, as a secondary figure.
- `scripts/validate_release.py --reference-raw`: regenerates the references'
  raw escape times with mpmath alone (no CUDA binary), checking each against
  its archived PNG.
- Keyboard navigation: arrows pan, `+` / `-` zoom.
- A visible message when the GPU device is lost or no backend can start,
  instead of a frozen or black page.
- `paper/generate_figures.py --check`: verifies the archived report data
  against its manifest without regenerating anything. Run in CI.
- ESLint (type-aware), Prettier and ruff, enforced in CI; `npm run check` runs
  everything locally.

### Changed

- README visuals. The hero animation (`docs/zoom.avif`, replacing
  `docs/zoom.gif`) now goes from the whole set to ×10¹⁵, past the `float64`
  limit, with a magnification counter. Its target is a typical point of the
  Julia set instead of the β fixed point, which kept half the frame empty. It
  was rendered by the WebGPU backend at 4800×2700 per frame, averaged 3×3 in
  linear light to 1600×900 and shown at half size, so it stays sharp on
  high-density screens. It is an AVIF with every frame a keyframe: Safari
  played the same animation as a WebP at about 1.4 frames per second, and as an
  inter-coded AVIF at about 3; this one plays at 25 in Safari and Chrome. The
  pauses at both ends are frame durations rather than copies of the frame,
  which takes the file from 46.8 to 41.4 MB with the same 220 frames, bit for
  bit; Safari shows nothing until the whole file has arrived, so its wait
  shrinks in proportion. `scripts/make_zoom_gif.py` gains the new camera path, linear-light
  downsampling, `--frames-dir`, `--print-path` and AVIF (via ffmpeg and
  SVT-AV1) and WebP output. The stills are now lossless PNG at two to three
  times their displayed size (the JPEGs' chroma subsampling smeared the fine
  colour detail): the gallery is reframed on each set's spiralling fixed point,
  the deep-zoom figure is the spiral around the α fixed point at `3e-14`, and
  the app screenshot is retaken at 2×.
- The README's benchmark charts are redrawn from the frozen 1.2.0 data in
  `paper/data/benchmark/`. They had been plotted from an earlier run and showed
  a WebGPU peak near 900 GIter/s, against the 1 168 the text and the report
  cite. `scripts/benchmark.py` now draws them at 2× on a transparent
  background, in colours that keep their contrast on GitHub's light and dark
  themes.
- The WGSL iteration reads the reference orbit once per iteration instead of
  twice (the value fetched for the rebasing test is carried to the next
  iteration). Output is bit-identical; frame time dropped by about 10% at the
  deep end of the benchmark schedule on an Apple M5 Pro. The RTX 3060 Ti
  figures in the README and the report are from 1.2.0 and were not re-measured.
- The palette lookup table is sampled at texel centres. It used to be half a
  texel off the analytic gradient of the CUDA and Python renderers (about one
  8-bit level on average).
- The interaction resolution follows the display's refresh interval. On a
  60 Hz display it could previously be lowered but never raised again.
- `main.ts` is split into modules: render loop (`core/frameLoop.ts`), URL state
  (`core/urlState.ts`), export (`export/`), toast and error UI.
- Text files are stored and checked out with LF (`.gitattributes`), and the
  report manifest hashes them that way: it now matches on every clone, not
  only on the Windows machine that produced it.
- `validate_release.py --case` writes `validation_results_partial.csv` instead
  of truncating the frozen matrix.

### Fixed

- The WebGL2 fallback could not start after a WebGPU failure that happened
  once the canvas had been bound to WebGPU.
- A shared link without `c` or palette loaded `c = 0` and the first palette
  instead of keeping the current ones.
- The CUDA renderer reported success when it could not write its PNG or CSV.

## 1.2.0 — 2026-07-30

Escape-time validation of the CUDA backend, the orbit-encoding figure, the 4K
plate, and the technical report at its current evidence. See the
[report](paper/main.pdf).
