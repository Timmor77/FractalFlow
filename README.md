# FractalFlow

[![CI](https://github.com/Timmor77/FractalFlow/actions/workflows/ci.yml/badge.svg)](https://github.com/Timmor77/FractalFlow/actions/workflows/ci.yml)
[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6)
![WebGPU](https://img.shields.io/badge/WebGPU-WGSL-orange)
![CUDA](https://img.shields.io/badge/CUDA-C%2B%2B-76b900)
[![Technical report](https://img.shields.io/badge/Technical_report-PDF-b31b1b.svg)](paper/main.pdf)

A Mandelbrot and Julia explorer **with no bottom**, in the browser and in real time. Zoom
anywhere, into the mini-Mandelbrots too: a view 1e-117 high is planned in under a
millisecond and drawn in one. Or go straight to a magnification of a **googolplex**,
10^(10^100).

It rests on four ideas, each with its proof and its measurements:

- the first iterations of a whole picture are one polynomial, so the GPU does the same work
  at every depth ([Zooming for free](docs/depth-free-zoom.md));
- a view deep in a fractal is the same picture as a larger view further along its orbit, so
  the camera can move there and keep short coordinates for ever
  ([A zoom without a bottom](docs/infinite-zoom.md));
- next to a small copy of the Mandelbrot set, each passage of an orbit close to 0 is one
  polynomial, whether it takes ten iterations or ten million
  ([The Mandelbrot set, anywhere](docs/anywhere.md));
- a small copy holds the whole set again, so the camera can enter it, and the copies in it,
  and never needs more digits ([Copies inside copies](docs/levels.md)).

**[▶ Open the live demo](https://timmor77.github.io/FractalFlow/)**. Pick a set, then
press **Dive, endlessly** and watch, fly to the **nearest mini-Mandelbrot**, or go
**straight to a depth**: *googol* is one click away.

<p align="center">
  <img src="docs/app.png" width="820"
       alt="The app on a medallion of the Mandelbrot set at 1e-117, lit as a relief: stats overlay, choice of the set, palettes, relief, dive, nearest mini-Mandelbrot, depth field, export">
</p>

*The Mandelbrot set in a view 8.7e-118 high, around a copy of itself of period 6,596 that is
still 29 orders of magnitude smaller. Top left: iterations skipped, place, depth. Bottom
right: the set, palettes, relief, the dive, the nearest copy, a field for any depth, PNG
export, shareable link. For a Julia set, a mini-Mandelbrot map picks the parameter `c`.*

## Highlights

- **Any point, small copies included.** The Mandelbrot set can be explored by hand anywhere,
  to 1e-1050 and further. One key flies to the nearest mini-Mandelbrot, whose centre is
  computed to hundreds of digits on the way.
- **Any depth.** Dive for ever, or type a depth: 1000, a million, 10^100. A mini-Mandelbrot
  is there to fill the view, thousands of copies deep at 10^-1,000,000, and takes about 45 ms
  in 4K. Steering, going back up, sharing and exporting work the same way everywhere.
- **Fast from nothing.** On eighteen public benchmark scenes, in 4K and from a cold start, a
  laptop takes 5 to 70 ms down to 1e1000 and 0.4 s for a copy in a copy of period 951,094.
  Two scenes, copies at 1e3000 and 1e10000 given by their digits, are faster in a native
  program ([measurements and caveats](docs/anywhere.md#time)).
- **Depth is free.** The GPU time of a frame is the same at 10⁻¹ and at 10⁻¹⁰⁰⁰, about
  1 ms at 1080p on an Apple M5 Pro. At 10⁻²⁰, where version 1 stopped, that is 18 to 28
  times faster ([measurements](#what-depth-costs)).
- **Checked against the truth.** 46 views, down to 10⁻¹⁰⁰⁰ for the Mandelbrot set and
  10⁻¹⁰⁰⁰⁰ for a Julia set, are compared pixel by pixel with a direct iteration in exact
  integers, thousands of digits long ([Correctness](#correctness)).
- **A certificate for single pixels.** For 5,099 sampled pixels, exact arithmetic finds a
  point less than a hundredth of a pixel away whose true orbit gives exactly the value
  drawn.
- **The same everywhere.** WebGPU (WGSL) and WebGL2 (GLSL) run the same algorithm to the
  same depth. Every push compiles both with Chrome's compilers and validates them.
- **Relief**: the picture lit as a landscape, live, at no measurable cost.
- **16K export from the browser**: tiles and a streaming PNG encoder, 9 samples per
  pixel, 7 seconds ([Export](#export)).
- **A native CUDA renderer** with the version 1 method in `f64`, and a
  [technical report](paper/main.pdf) on it, built from frozen and hashed measurements.

## Gallery

Around small copies of the Mandelbrot set. Each picture opens the live demo on that exact
view.

<table>
  <tr>
    <td align="center">
      <a href="https://timmor77.github.io/FractalFlow/#x=0x-0.8fdec07ae0045a6270a82d5da1aeebc0cce1bc07a26910d07255895e9a54c9d854fb5fe63392d4d64bd2940248023c76704a1463acee1&y=0x0.a4686287d652192d6925914817a55167301aa9bd0a6b8b94d888b75487915a7092ed6332489459d013324ae42843d9a8b816de7a8946a8&s=8.721429602e-118&m=1&cx=-0.8&cy=0.156&p=0&l=1"><img src="docs/gallery/mandelbrot-medallion-1e-117.png" width="400"
         alt="Medallion of concentric feathered rings, lit as a relief"></a><br>
      <code>1e-117</code>, around a copy of period 6,596
    </td>
    <td align="center">
      <a href="https://timmor77.github.io/FractalFlow/#x=0x-1.c84562e12be0c88e6a5bca75185e802741bd925767e37cb68eaa8c6372cab303bb20b81d7&y=0x-0.03773c517faf7894281d484510a2b32ac209f709dadac0fe2d4c4b466d559816be9f877458&s=8.040756765e-75&m=1&cx=-0.8&cy=0.156&p=2"><img src="docs/gallery/mandelbrot-flake-1e-74.png" width="400"
         alt="Dark six-pointed flake on an ember background"></a><br>
      <code>1e-74</code>, around a copy of period 2,329
    </td>
  </tr>
  <tr>
    <td align="center">
      <a href="https://timmor77.github.io/FractalFlow/#x=0x-1.40a743f2e72dbd775b7281fa1a9bc83b1aed316dae35a24aff5931fde49852c8b72f60fbef97d938cf03edbfad&y=0x0.0a9f6686b813fb397756ec33a460db86a9b821b98587d03215ba76f5732ec75c0dfc9071ae0b869522585a95eb&s=2.136937371e-94&m=1&cx=-0.8&cy=0.156&p=0&l=1"><img src="docs/gallery/mandelbrot-lace-1e-94.png" width="400"
         alt="Lace of spirals around a rosette, lit as a relief"></a><br>
      <code>1e-94</code>, around a copy of period 6,915
    </td>
    <td align="center">
      <a href="https://timmor77.github.io/FractalFlow/#x=0x-0.8fdec07ae0045a6270a82d5da1aeebc0cce1bc07a26910d07255895e9a54c9d854fb5fe63392d4d64bd2940248023c76704a1463acee0f3de28f772069cbd9d21db48&y=0x0.a4686287d652192d6925914817a55167301aa9bd0a6b8b94d888b75487915a7092ed6332489459d013324ae42843d9a8b816de7a8946acfdba4799be893354549086c&s=2.031877824e-146&m=1&cx=-0.8&cy=0.156&p=0"><img src="docs/gallery/mandelbrot-copy-1e-146.png" width="400"
         alt="A small copy of the Mandelbrot set in rings of colour"></a><br>
      <code>1e-146</code>, the first of these copies itself
    </td>
  </tr>
</table>

A googolplex deep, where the position of the view has more digits than there are atoms in
the observable universe. The links are 450 characters long.

<table>
  <tr>
    <td align="center">
      <a href="https://timmor77.github.io/FractalFlow/#x=0x-1.231d7b1def89d1dd16042c62c285c2e993314&y=0x0.97de72919d8f686853875ebf49f62d367af918&s=7.789395188e-31&m=1&k=30&cx=-0.06053375604987595&cy=0.6673445798892044&p=0&d=9999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999969_0.8915037379476161&r=3.013533181415757&n=931837813722739284709496841485286844667597034234906027868247854312585901542723187373510050952187113233"><img src="docs/gallery/mandelbrot-spiral-googolplex.png" width="400"
         alt="A spiral of the Mandelbrot set, magnified a googolplex times"></a><br>
      Mandelbrot set
    </td>
    <td align="center">
      <a href="https://timmor77.github.io/FractalFlow/#x=0x-0.67994642a281017a0e3c80fdb97da5bb2cc36&y=0x-0.64f25e141066d07cf5d2bb8cad5013a36fc1b&s=7.670285260e-31&m=1&k=15&cx=-0.3954579978748396&cy=-0.6708000481505585&p=2&d=9999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999969_0.8848115157668417&r=2.1303541411901588&n=289469191509858358118831684971606931375967587100104736674580692664573995840600300755762128805196560771"><img src="docs/gallery/mandelbrot-stars-googolplex.png" width="400"
         alt="Star-shaped branches of the Mandelbrot set, magnified a googolplex times"></a><br>
      Mandelbrot set
    </td>
  </tr>
  <tr>
    <td align="center">
      <a href="https://timmor77.github.io/FractalFlow/#x=0x0.be460d981046a5d3f090564bf10dda6c226f98&y=0x0.3c85b6ff4ca258cd5b76c01ab82fe830770b4&s=7.759588709e-31&cx=0.285&cy=0.01&p=0&d=9999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999969_0.8898387024512004&r=-1.8358285921973536&n=1181369410408669102544615926002644648639710031152591360677638712735077697926478311438125158961667232287"><img src="docs/gallery/julia-beads-googolplex.png" width="400"
         alt="Beads of a Julia set, magnified a googolplex times"></a><br>
      Julia set, <code>c = 0.285 + 0.01i</code>
    </td>
    <td align="center">
      <a href="https://timmor77.github.io/FractalFlow/#x=0x-1.5af668cd4fc9d9135af7c4a0bb54604ffa35f&y=0x0.61a0849ae0cb41f8f976a60b6104917cc76158&s=7.805664926e-31&cx=-0.4&cy=0.6&p=4&d=9999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999969_0.8924099043921885&r=2.5092067338514443&n=1355957930927556305478620587460222228834071123665164286982155119128960819276492742255197140421949954557"><img src="docs/gallery/julia-rosettes-googolplex.png" width="400"
         alt="Rosettes of a Julia set, magnified a googolplex times"></a><br>
      Julia set, <code>c = -0.4 + 0.6i</code>
    </td>
  </tr>
</table>

<p align="center">
  <img src="docs/zoom.avif" width="800"
       alt="A blue and gold Julia spiral opens into a branching rosette, then another spiral, over ten thousand times deeper">
</p>

*The first frame is already at ×1.2·10¹⁴. Follow one of the gold curls for
12 seconds and the spiral returns at ×1.3·10¹⁸. The counter resets on each
lap. WebGPU renders each frame at its own scale. [How the loop closes](scripts/film/camera.py).*

<p align="center">
  <!-- 1640 px preview of the 3840 px plate, shown at half size; the link opens the original. -->
  <a href="docs/renders/hero-4k.png">
    <img src="docs/renders/hero-preview.png" width="820"
         alt="Julia set at c = 0.285 + 0.01i, magnified 3e11 times around a repelling fixed point">
  </a>
</p>

*`c = 0.285 + 0.01i`, centred on its repelling fixed point at a view height of
`1e-12`, a **3×10¹¹ magnification**. Rendered by the CUDA backend at 7680×4320
with 2 600 iterations and downsampled to 4K; [click for the full-resolution
file](docs/renders/hero-4k.png). Direct `float64` iteration cannot separate
neighbouring pixels at this depth.*

Four values of `c`, each framed on the repelling fixed point around which its set
winds. Each image opens the live demo on that exact view: the centre, zoom, `c` and
palette travel in the URL, which is how the app shares a view.

<table>
  <tr>
    <td align="center">
      <a href="https://timmor77.github.io/FractalFlow/#x=-0.5275031186435346_-3.232802264249084e-18&y=0.07591217835228786_4.701141084336033e-18&s=0.6&cx=-0.8&cy=0.156&p=0"><img src="docs/gallery/classic.png" width="380"
         alt="Julia set for c = -0.8 + 0.156i, around the fixed point where it spirals"></a><br>
      <code>c = -0.8 + 0.156i</code>
    </td>
    <td align="center">
      <a href="https://timmor77.github.io/FractalFlow/#x=0.4735372956181479_-1.63420744652396e-17&y=0.18894516327019673_-5.414053782055223e-18&s=0.25&cx=0.285&cy=0.01&p=0"><img src="docs/gallery/spirals.png" width="380"
         alt="Julia set for c = 0.285 + 0.01i, around the fixed point where it spirals"></a><br>
      <code>c = 0.285 + 0.01i</code>
    </td>
  </tr>
  <tr>
    <td align="center">
      <a href="https://timmor77.github.io/FractalFlow/#x=-0.4929491148691219_-1.6587234810528338e-17&y=0.09512068502367235_-3.955202270985088e-18&s=0.6&cx=-0.7269&cy=0.1889&p=2"><img src="docs/gallery/dendrites.png" width="380"
         alt="Julia set for c = -0.7269 + 0.1889i, around the fixed point where it spirals"></a><br>
      <code>c = -0.7269 + 0.1889i</code>
    </td>
    <td align="center">
      <a href="https://timmor77.github.io/FractalFlow/#x=-0.37595385170901174_1.2867535475977852e-17&y=0.34248379570988946_2.2448871183964795e-17&s=0.6&cx=-0.4&cy=0.6&p=4"><img src="docs/gallery/seahorse.png" width="380"
         alt="Julia set for c = -0.4 + 0.6i, around the fixed point where it spirals"></a><br>
      <code>c = -0.4 + 0.6i</code>
    </td>
  </tr>
</table>

## How it goes that deep

Zooming far into a fractal is a *precision* problem. Below a view height of about
`2e-13`, neighbouring pixels are the same `float64` number, and iterating them says
nothing. The usual answer is **perturbation**: one reference point is iterated in high
precision, and each pixel only tracks its small offset `δ` from it,

```
δ' = 2·Z·δ + δ²
```

which is what version 1 did, for every pixel and every iteration. For a Julia set there
is a shortcut. `c` is the same for the whole picture, so after `n` iterations the offset
of a pixel is a *polynomial* of its position on the screen, the same one for all pixels.
And as long as the view is small, which is nearly the whole way down, that polynomial is
very simple: sixteen coefficients give it to a thousandth of a pixel.

1. **On the CPU, once per frame**: iterate the reference point in arbitrary precision
   (`BigInt`) and follow the coefficients, together with a proven bound on what the
   truncation leaves out. Stop when the bound reaches 0.001 pixel, or when a pixel could
   escape.
2. **On the GPU, for each pixel**: evaluate the polynomial, which replaces the first `n`
   iterations (36,000 of them around a fixed point at 10⁻¹⁰⁰⁰), then iterate `z² + c`
   from there in plain `f32`. The picture has ordinary size by then.

3. **When the coordinates grow long**: push the camera forward. A small view around a
   point and a larger view around its `k`-th iterate are the same picture, up to a
   rotation. The position is short again, the zoom goes on, and around a fixed point any
   number of turns, a googol of them if need be, is one formula.
4. **In the Mandelbrot set** each pixel has its own `c`, and next to a small copy the
   orbits come back so close to 0 that a `float32` forgets where they were. For each scale of
   that distance the CPU prepares one more polynomial, the *rungs of a ladder*; a pixel takes
   one per passage. Deep down, where no copy is near, the set looks like a Julia set (Tan
   Lei, 1990), and the camera crosses over to that one.

The shader receives no reference orbit, and costs about the same at every depth. The
derivations, the proofs and the sources are in [Zooming for free](docs/depth-free-zoom.md),
[A zoom without a bottom](docs/infinite-zoom.md) and
[The Mandelbrot set, anywhere](docs/anywhere.md). Most of the ingredients are known; we have not
seen them put together this way elsewhere.

## Architecture

```
src/
  core/
    fixedPoint.ts       # arbitrary-precision points on BigInt
    orbit.ts            # reference orbit, in as many bits as each step needs
    descent.ts          # the endless zoom: pushes the camera along its orbit
    parameter.ts        # c in any precision; Misiurewicz points of the Mandelbrot set
    depth.ts, bigLog.ts # depths of any size; logarithms in arbitrary precision
    jump.ts             # the polynomial and its certified error bound
    blob.ts             # the same for the Mandelbrot set, in two variables, with rebasing
    criticalOrbit.ts    # orbit of a parameter, with its derivatives summed up
    ladder.ts           # one polynomial per scale for the passages close to 0
    nucleus.ts          # small copies: period, centre to any precision, size
    scout.ts            # the way down from copy to copy; runs in a worker
    crossing.ts         # where the camera leaves the Mandelbrot set for a Julia set
    kfr.ts              # locations saved by other deep-zoom programs
    attractor.ts        # interior trap: a disc no orbit leaves
    planner.ts          # view -> what the shaders receive; caches the orbit
    landing.ts          # finds a point of the set to dive to, at any depth
    viewport.ts         # camera: inertial zoom-at-cursor, pan, dive
    frameLoop.ts        # render on demand: every frame in motion, one sharp frame at rest
    refinement.ts       # then 4 and 16 samples per pixel
    resolutionGovernor.ts  # resolution in motion, paced on the display's frame time
    urlState.ts         # shareable view <-> URL hash
    types.ts            # Renderer interface + ViewState
    config.ts           # shared constants
  backends/
    webgpu/             # WGSL shader; engine without a page, renderer with a canvas
    webgl/              # the same shader in GLSL
  export/               # tiled export: tile layout, streaming PNG encoder, orchestration
  bench/                # /?bench and /?validate; baseline/ is the version 1 engine
  controls/             # wheel / drag / pinch / keyboard → viewport
  ui/                   # palettes, Mandelbrot c-picker, stats overlay, panel, messages
  main.ts               # picks WebGPU, falls back to WebGL2, wires the modules
cuda/
  julia.cu              # native renderer + benchmark (DD host orbit, f64 deltas)
validation/             # deep cases, exact references, measured results
scripts/
  gpu/                  # validation, certificate and benchmark without a page; headless Chrome
  deep_reference.py     # ground truth in exact integers, down to 1e-10000
  shadow_certificate.py # exact point behind each pixel
  reference_julia.py    # mpmath ground-truth renderer + CPU baseline
  validate_release.py   # the report's release matrix: CUDA vs mpmath, with thresholds
  depth_chart.py, benchmark.py  # charts
  film/                 # WebGPU camera, supersampling, counter and movie encoder
paper/                  # technical report: source, frozen data, generated figures
tests/                  # vitest suite
```

A backend implements one small interface (`Renderer` in
[`core/types.ts`](src/core/types.ts)): draw the view on the canvas, and draw one
tile of a larger picture off-screen. Everything numerical happens before it, in
`core/`, and is unit-tested without a GPU.

| Backend | Method | Zoom floor | Role |
|---------|--------|------------|------|
| WebGPU  | pushed camera, polynomial jump, ladder, then `f32` | none (1e-9000 next to a small copy that is never entered) | Primary browser renderer |
| WebGL2  | the same | the same | Browsers without WebGPU |
| CUDA    | perturbation, `f64` deltas, double-double centre | `1e-20`, degrades past `1e-24` | Native renderer, subject of the technical report |

## Export

"Save image" produces a PNG of the current view at 4K, 8K or 16K (longest side), with
9 samples per pixel. Drawing over a billion samples in one draw call is not an option:
it would keep the GPU busy for seconds, long enough for a driver watchdog to reset it on
modest hardware, and a 16K render target does not exist on a device whose largest
texture is 8192. So the export never holds the picture whole:

- the GPU draws **512-pixel tiles** into a small off-screen target. The shader maps
  pixels from the full image size plus the tile's origin; both are small integers, so
  the sum is exact in `f32` and a tile gets bit-for-bit the coordinates of a single
  full-size draw;
- tiles are gathered into a horizontal band, handed to a **streaming PNG encoder**
  ([`src/export/pngEncoder.ts`](src/export/pngEncoder.ts): adaptive row filtering,
  chunking and CRC written here, deflate from the platform's `CompressionStream`),
  and dropped. Peak memory is one band plus the compressed output;
- the interactive loop is paused meanwhile, progress is shown on the button, and the
  export can be cancelled (`Esc`).

Measured on both backends at a view height of `1e-301`: tiles and a single draw of the
same picture are identical, byte for byte. On an Apple M5 Pro a 16K export (15360×8640,
510 tiles, 9 samples per pixel) takes 7.0 s with WebGPU and 11.1 s with WebGL2, for a
108 MB file; the device's default texture limit is 8192.

## What depth costs

<p align="center">
  <img src="docs/depth_cost.png" width="820" alt="GPU time per frame against view height: version 1 rises from 4 to 22 ms and stops at 1e-20, version 2 stays between 0.6 and 1.3 ms down to 1e-1000">
</p>

GPU time of a 1920×1080 frame on an Apple M5 Pro, one sample per pixel. Both engines
draw the same views on the same device in the same run, so the ratio owes nothing to the
machine: ×5 to ×6 at 10⁻¹, where only the simpler loop helps, ×18 to ×28 at 10⁻²⁰, and
beyond that version 1 cannot follow. On the CPU, opening a view takes under 1 ms at
10⁻²⁰, 2 to 5 ms at 10⁻³⁰⁰ and 20 to 60 ms at 10⁻¹⁰⁰⁰; the next frames of a zoom take 1
to 2 ms at worst.

```bash
npm install --no-save webgpu   # Chrome's WebGPU for Node, 130 MB, once
npm run gpu:bench              # or open /?bench in the browser
```

## Browser against CUDA, version 1

The technical report compares the version 1 engine, `f32` perturbation in WebGPU, with
its CUDA twin in `f64`, on an **RTX 3060 Ti**: 13 zoom depths from `3` down to
`3×10⁻¹²`, `maxIter = min(300 + 800k, 4000)`, at 1920×1080.

<p align="center">
  <img src="docs/bench_giter.png" width="820" alt="Iteration throughput vs zoom depth, version 1 WebGPU engine and CUDA on an RTX 3060 Ti">
</p>

The browser out-ran native CUDA by ~16×. Not magic, and not a browser-versus-native
result: consumer Ampere executes fp64 at 1/64 of the fp32 rate. Peak numbers, both at
`scale = 3×10⁻⁶`: **1 168 GIter/s / 292 Mpix/s** (WebGPU, f32) vs **70.8 GIter/s /
17.7 Mpix/s** (CUDA, f64), against **0.023 GIter/s** for vectorized NumPy float64. The
rates charge every pixel the full iteration cap; the machine really issued about 7% of
it. Neither version 2 nor the RTX 3060 Ti has been measured together yet.

<details>
<summary><b>Methodology & how to reproduce</b></summary>

- The browser reports the median of 5 frames after 3 warm-ups per depth, timed with
  `device.queue.onSubmittedWorkDone()` on an off-screen render target (submission
  overhead included). CUDA reports the mean of 3 renders after 1 warm-up, with CUDA
  events around the kernel only. The CPU baseline times the vectorized iteration
  alone (colouring excluded).
- GIter/s counts `pixels × maxIter` and is therefore an *upper bound*: at the peak depth
  the average pixel escapes after 159 of the 4000 permitted iterations. The convention is
  the same for both backends. Measure it with
  `python scripts/reference_julia.py --escape-stats`.
- The reference orbit is excluded from the timed region on both paths.
- One machine, one driver, one browser build: these curves rank two implementations on
  one desktop. The host, driver and CUDA environment is frozen in
  `paper/data/environment.json`.

```bash
# CUDA (writes artifacts/cuda_bench.csv)
cuda/julia.exe --bench --w 1920 --h 1080 --out artifacts/cuda_bench.csv

# Browser, version 1 engine: check out the tag v1.3.0, npm run dev, open /?bench

# CPU baseline (writes artifacts/cpu_bench.csv)
uv run python scripts/reference_julia.py --bench

# Charts, from the frozen data (docs/bench_giter.png, docs/bench_mpix.png)
uv run python scripts/benchmark.py --dir paper/data/benchmark
```

</details>

## Correctness

### The browser against arbitrary precision

46 views: the six of the technical report, and deeper ones down to `1e-10000`, iterated
directly in exact integers ([`scripts/deep_reference.py`](scripts/deep_reference.py)),
including points where the method could be expected to break (critical points, a basin
boundary, `c` next to the cardioid). The deepest are drawn twice, from their own
coordinates and by a pushed camera (\*); small copies are also drawn from inside (‡). What is compared is the escape time of every pixel, not its colour. A sample:

| Case | View height | Iterations skipped | Interior flips | More than 1 iteration off | Median error |
|---|---|---|---|---|---|
| Off-centre boundary | `3e-1` | 3 | 0.02% | 9.52% | 2×10⁻⁵ |
| Repelling fixed point | `1e-10` | 342 | 0 | 0 | 0 |
| Typical point | `1e-100` | 332 | 0 | 3.39% | 0 |
| By the cardioid | `1e-300` | 994 | 0 | 0.34% | 0 |
| Critical point | `1e-400` | 2 127 | 0 | 0 | 0 |
| Typical point | `1e-1000` | 3 296 | 0 | 4.08% | 0 |
| Repelling fixed point | `1e-1000` | 36 078 | 0 | 7.71% | 0 |
| Typical point\* | `1e-10000` | 33 136 | 0 | 3.12% | 0 |
| Mandelbrot set | `1e-100` | 812 | 0 | 0.05% | 0 |
| Mandelbrot set | `1e-1000` | 8 230 | 0 | 0 | 0 |
| Mini-Mandelbrot, period 2,627 | `1e-115` | 7 881 | 0 | 2.13% | 0 |
| Mini-Mandelbrot, period 31,251 | `1e-351` | 125 004 | 0 | 1.39% | 0 |
| A copy in a copy, period 953 × 16 | `1e-56` | 20 966 | 0.04% | 39.2% | 0.28 |

*WebGPU, Apple M5 Pro ([all 37](validation/results/apple_m5_pro.csv)). WebGL2 and a
software renderer (SwiftShader) pass the same gate.*

*In the last row the counts are in the tens of thousands and change by dozens from one pixel
to the next, so one iteration is little. What the gate looks at is whether a pixel shows
something found within a pixel of there: 97.3% do, as many as in the Julia views.*

**And the pixels that differ?** They sit where the escape time changes completely within
a thousandth of a pixel, so no `f32` renderer can agree there. Rather than call that
chaos, `npm run gpu:certify` settles it pixel by pixel. It pulls the orbit the GPU
computed back through exact square roots, which gives a point whose *true* orbit ends
where the GPU's did, checks that point by direct iteration in exact integers, and
measures how far it is from the pixel. Over 5,099 random pixels of 1080p frames, all of
them are exact, at a distance of at most **0.0074 pixel**. In a 16K frame, at most 0.053.

**And at a googolplex?** No pixel can be iterated there. The picture rests on a theorem
with an explicit error bound, on code checked at every depth where a check is possible,
and on a closed formula checked against exact coordinates
([details](docs/infinite-zoom.md#evidence)).

### CUDA against arbitrary precision

The CUDA perturbation renderer is checked pixel-for-pixel against direct
arbitrary-precision iteration (`mpmath`, 50–90 digits) in six frozen 64×64 cases.
Each image is 4096 pixels; the release gate fails on a mean above 3 levels, on more
than 1% of pixels differing by more than 4 levels, or on more than 0.5% of
escaped/not-escaped flips.

| Case | Scale | Mean error | Pixels differing | By >4 levels |
|---|---|---|---|---|
| Overview | `3` | 0.0002 | 2 | 0 |
| Off-centre boundary | `3e-1` | 0.1695 | 24 | 11 |
| Deep zoom | `1e-5` | 0.0002 | 2 | 0 |
| Repelling fixed point | `1e-10` | **0** | **0** | 0 |
| Below binary64 | `1e-16` | **0** | **0** | 0 |
| Deepest validated | `1e-20` | 0.1442 | 20 | 9 |

Colours are compared, but they are not the only thing compared: both renderers also
emit the raw smooth iteration count (`julia.exe --raw`), and the harness checks that
directly, with a tolerance of 0.01 iterations. That separates arithmetic from
palette: the two pixels that differ in the overview case turn out to have *identical*
escape times, so that difference is colour rounding and nothing else.

Two cases match the arbitrary-precision reference *exactly*, including one four orders
of magnitude below what `float64` coordinates can address. The remaining differences
sit on escape-time boundaries where neighbouring pixels differ by hundreds of
iterations, so a one-ulp difference in the delta moves the colour a long way. Past the
frozen matrix, the archived
[depth sweep](paper/data/validation/depth_sweep.csv) shows the pipeline degrading
gracefully: ~3% of pixels wrong at `1e-24`, visibly broken at `1e-28`. (With the sweep's
higher cap of 1 200 iterations, 25 pixels already differ at `1e-16`: the exact match
above is for 700.)

### What validation caught

Two real bugs in version 1. First, the rebasing step must restart with `δ = z − Z₀`, not `δ = z`:
the two are only equal when `Z₀ = 0` (the Mandelbrot case), so the mistake was
invisible at the origin and only showed up in off-centre deep zooms. Second, the CUDA
kernel used to upload the reference orbit in absolute coordinates, which quantised the
rebased delta below ~`1e-13`; the `1e-16` case above scores 3 509 wrong pixels out of
4 096 with that encoding and 0 with the relative one.

### Unit tests and CI

What does not need a GPU is covered by a [vitest suite](tests/README.md) of 301 tests:
the jump against direct iteration in exact integers, through a transcription of the
shader (down to `1e-420`); its error bound; every rung of a ladder and the small copies,
nested ones included; the camera inside copies, and its way in and out; the pushed camera and the Mandelbrot crossing against exact
coordinates; the interior trap; the camera's zoom-at-cursor
invariant at `1e-900`, an endless dive and the way back up; the PNG encoder against a decoder written
independently from the specification; the tile layout, the render loop on a fake clock,
shared links, and a guard that the constants written by hand in WGSL, GLSL, CUDA and
Python still agree. The panel and the pointer controls are not covered.

CI runs the linters, the type-checker, the tests and the production build; compiles both
shaders in headless Chrome and validates them on the 46 views with a software
renderer; and re-derives references from source to compare them with the archived ones.
The CUDA kernel cannot run there.

## Run it: browser

```bash
npm install
npm run dev        # open the printed localhost URL
npm run check      # type-check, lint, format check, tests
```

WebGPU is used when available (Chrome, Edge, recent Firefox/Safari); otherwise it falls
back to WebGL2 automatically, with the same picture. The active backend is shown in the
on-screen stats.

**Controls:** mouse wheel = zoom to cursor · click-drag = pan · touch: one finger =
pan, pinch = zoom · keyboard: arrows = pan, `+` / `-` = zoom · `R` = reset ·
`D` = dive · `M` = nearest mini-Mandelbrot · `L` = relief · `S` = save PNG (`Esc` cancels).
A `.kfr` location dropped on the page opens there.

The bottom-right panel switches between the Mandelbrot set and Julia sets, and offers
colour palettes, a mini-Mandelbrot map to pick the Julia `c` (drag the marker or type
values), PNG export at 4K / 8K / 16K, and a **shareable link**: the view lives in the URL
hash. **Dive, endlessly** finds a point of the set in the current view and zooms towards
it, one factor of ten per second, until you touch anything; in the Mandelbrot set it goes
from small copy to small copy. The **10^−** field takes any depth: `1000`, `1e6`, `10^100`,
up to a thousand digits.

By hand, the Mandelbrot set can be explored anywhere. At `1e-1050` the camera crosses over
to the Julia set it resembles there, which goes on for ever but has no small copies. When a
small copy fills the view it enters the copy instead, and finds the whole set there again:
the dive goes on that way, from copy to copy, one inside the other.

Two more pages, for measurements: `/?bench` (the cost of depth, against version 1) and
`/?validate` (both backends against the references; dev server only, since the
reference data lives in the repository). From the command line:

```bash
npm run browser:validate                 # /?validate in headless Chrome
npm run browser:validate -- --software   # the same without a GPU, as CI does it

npm install --no-save webgpu             # once, for the three below
npm run gpu:validate                     # WebGPU engine against the references
npm run gpu:certify                      # exact point behind each sampled pixel
npm run gpu:bench                        # frame time against depth
npm run gpu:scenes -- <directory>        # cold-start time of .kfr scenes, in 4K
```

## Run it: CUDA (NVIDIA)

Requires the CUDA Toolkit (`nvcc`) and a host C++ compiler (see [cuda/README.md](cuda/README.md)).

```bash
cd cuda
nvcc -O3 julia.cu -o julia

# Render a PNG (full view):
./julia --w 1600 --h 1600 --iter 500 --scale 3 --out ../artifacts/cuda.png

# Deep zoom (centre accepts high-precision decimal strings, parsed to double-double):
./julia --re 0.0304 --im -0.564 --scale 6e-3 --iter 2500 --out ../artifacts/zoom.png

# Benchmark throughput across zoom depths (writes a CSV):
./julia --bench --w 1920 --h 1080 --out ../artifacts/cuda_bench.csv
```

## Run it: Python tooling (`uv`)

Python provides an **independent ground truth** to validate the GPU backends.

```bash
uv sync

# High-precision (mpmath) reference, compared to a CUDA render of the same view:
uv run python scripts/reference_julia.py --hp --w 64 --h 64 \
    --scale 1e-5 --re 0.0304 --im -0.564 --iter 700 \
    --compare artifacts/cuda_deepval.png

# CPU baseline for the benchmark charts:
uv run python scripts/reference_julia.py --bench

# CPU-only self-check (float64 vs mpmath), what CI runs:
uv run python scripts/reference_julia.py --selftest

# Full release matrix (needs the CUDA binary), and the depth sweep behind the floor.
# Adding --case <id> re-runs one case into a separate working file, without
# touching the frozen matrix:
uv run python scripts/validate_release.py
uv run python scripts/validate_release.py --depth-sweep

# Re-derive the references and their raw escape times (mpmath only, no GPU):
uv run python scripts/validate_release.py --reference-raw

# Check the archived report data against its manifest (what CI runs):
uv run python paper/generate_figures.py --check

# Benchmark CSVs -> summary + charts:
uv run python scripts/benchmark.py

# Rebuild the 60 fps README loop or the full 4K dive in a fresh output file.
# Requires npm ci, Chrome with hardware WebGPU (set CHROME for a custom path),
# and FFmpeg with libsvtav1 and libx264. Use .gif for the 50 fps fallback.
uv run python scripts/film/render.py --out artifacts/zoom.avif
uv run python scripts/film/render.py --loop --out artifacts/fractalflow-loop.mp4
uv run python scripts/film/render.py --out artifacts/fractalflow-zoom.mp4
```

## Roadmap

Next: the polynomial jump in the CUDA renderer · a new edition of the technical report,
which still describes version 1 · timings on more GPUs, side by side with other programs ·
faster arithmetic past `1e-1000`, where `BigInt` is the bottleneck. Past changes are in the [changelog](CHANGELOG.md).

## Stack

TypeScript · Vite · WebGPU (WGSL) · WebGL2 (GLSL) · BigInt · CUDA C · Python + `uv`
(NumPy, Pillow, mpmath, Matplotlib) · Vitest · ESLint · Prettier · ruff ·
GitHub Actions.

## Used by

- [DeepGPU Zoomer](https://github.com/byronbuzz/DeepGPU-Zoomer), a Mandelbrot and Julia
  explorer for the browser, adapts the Julia reference encoding and rebasing of
  FractalFlow 1.2 ([notice](https://github.com/byronbuzz/DeepGPU-Zoomer/blob/HEAD/NOTICE.md)).

Building on FractalFlow too? Open an issue and it will be listed here.

## Cite

The reproducible technical report
[*FractalFlow: Portable Deep-Zoom Julia Rendering with Perturbation Theory
across WebGPU and CUDA*](paper/main.pdf) documents the version 1 engine and the CUDA
renderer: numerical method, validation protocol and benchmark limitations. Version 2 is
described in [Zooming for free](docs/depth-free-zoom.md),
[A zoom without a bottom](docs/infinite-zoom.md),
[The Mandelbrot set, anywhere](docs/anywhere.md) and
[Copies inside copies](docs/levels.md). Citation
metadata is in [`CITATION.cff`](CITATION.cff), which GitHub shows as
"Cite this repository".

## License

[Apache License 2.0](LICENSE): free to use, modify and distribute, including
commercially, with attribution and an explicit patent grant. Copyright 2026
Timofei Amosov. `cuda/stb_image_write.h` keeps its own dual MIT/public-domain
license (nothings/stb).
