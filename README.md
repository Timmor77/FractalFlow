# FractalFlow

[![CI](https://github.com/Timmor77/FractalFlow/actions/workflows/ci.yml/badge.svg)](https://github.com/Timmor77/FractalFlow/actions/workflows/ci.yml)
[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6)
![WebGPU](https://img.shields.io/badge/WebGPU-WGSL-orange)
![CUDA](https://img.shields.io/badge/CUDA-C%2B%2B-76b900)
[![Technical report](https://img.shields.io/badge/Technical_report-PDF-b31b1b.svg)](paper/main.pdf)

A Julia set explorer that zooms, in the browser, down to a view height of
**10⁻¹⁰⁰⁰**, and draws that view as fast as the first one: about 1 ms of GPU time for
a 1080p frame on an Apple M5 Pro, at any depth. The first thousands of iterations of
the whole picture are summed up in one polynomial with a proven error bound, so the
GPU never sees the depth. The same method runs in **WGSL** (WebGPU) and in **GLSL**
(WebGL2), and both are checked pixel by pixel against arbitrary precision.

**[▶ Open the live demo](https://timmor77.github.io/FractalFlow/)**. To reach the
bottom at once, drag the **Depth** slider of the panel to its right end and let go. To
travel there, press **Dive**: ten times deeper every second, about 17 minutes to 10⁻¹⁰⁰⁰.

<p align="center">
  <a href="https://timmor77.github.io/FractalFlow/#x=0x0.488e46951f0c64746f6fb2848af7aeaf8c78c52c49fa0cf6facae19cd80c8400ac4bc2a3cfb8eb51f197202621dcb3a29f528b7f7fcbfffb032133926a0b27d0012ed425f042d992dca08341de062a282d189185ff22d8e926013970df78d476601eb94559ebd32d73b00e57b69b4d86d388097f1daca8e4dea4e4cfa5c66fcd30bd8465a034a6f0c1a56fdc504f30852418ed2c7e3a74150351c763d7be5157ca4176f446633d6375b562be3b8d2c21195f9a370b7cc69400d701e6b8819229eb13faf170b9eebc87c927a886d9fb7ab61c4bb366ea22018009ef5fff770924bd2b678019e9162780d2d34b970ce638130c769202c5b1373c5138552447acd72ab03a2d8155117a5213b311de0e586429425480cb24621127f9fbc1ee7dcf1069c024cf021bc9f31575859ac962ec944e3929c1787a4658fe0aea6968ac903c623bacc30cc72305d8dc34f765ea767cb088b674f2802349bc723f137983d5ad28d94d84a920f8bf452c3812fdadd1f66f550896ef2d4518e96fd3285712607db6b187430d67d4e66e2fa273aee9bc285aa0d2403b2e7887a7e7b589c2efdba9b914aba27c&y=0x0.1c89ea4558c4749d40099030db7687e28375f2452101465f2a648c4a5e0f3e2b3132fdaf3037de701f7e6f8c24f6ecc1372b86d36935f07f793dbfb44b2c27e295f730b1e70033f9dcffb388b8d968bfd12ef6a0a13d8a70319c6d0e0891bab13bc4492da7d3ad87c8a391d33fd7932431338db72da77de69a94402160ed7b57b770526a74003fbb8856604da346629802628d5ec00f1005f5466888ccf8653236a94dfed46f3441db332b409ff74f3ac822c45dbb87c2b29becbb84605741f753a4b82501a32d372f5f74678cd69793c5fc9b3632a50a2a15d9d428e95fe8b39da638fbaffb91741dcd8604482ec86be249ce678574adc4871da35a40b1bc0f5945ba0c2d979924506d2fa96019ee0b096e6fbc2e5406c918b031ae9f0bcaa243a54c6a9456b4c09a93c5436b2e4ce6a3bb4f47f8b8168a7346dc7259dbac88cb78b49db97a9a8ba40497c5aa315d806eb7acf1339b4c0114a47390f774e91e6ea98234494860f08e95c32d331542c647cd3a1e4fd01e8401e65b6ee3e78c44f8f32ca89dc84b81fa1a1852e7f656c7cb336f918c9198574c09aac748e51b488fb405c80dc&s=1.000000000e-1000&cx=-0.8&cy=0.156&p=0"><img src="docs/deep-zoom.png" width="820"
       alt="Spiral of a Julia set at a view height of 1e-1000"></a>
</p>

*A view height of 10⁻¹⁰⁰⁰. Direct iteration would need a thousand digits per pixel;
here the first 14,509 iterations are one polynomial, evaluated in `f32`. The link opens
this exact view: its centre, to a thousand digits, is in the URL.*

## Highlights

- **Depth is free.** The GPU time of a frame is the same at 10⁻¹ and at 10⁻¹⁰⁰⁰. At
  10⁻²⁰, where the previous engine stopped, this one is 18 to 28 times faster on the
  same GPU ([measurements](#what-depth-costs)).
- **A certificate, not an impression.** The polynomial moves no pixel by more than a
  thousandth of a pixel, by a bound computed for each frame. And for 5,099 sampled
  pixels, down to 10⁻¹⁰⁰⁰, exact arithmetic finds a point less than a hundredth of a
  pixel away whose true orbit gives exactly the value drawn ([Correctness](#correctness)).
- **The same depth everywhere.** The WebGL2 fallback used to stop at 10⁻⁴ or 10⁻¹³
  depending on the driver. It now runs the same algorithm, to the same depth.
- **Interior proved, not assumed.** When `c` has an attracting cycle, a pixel that
  falls into it is recognised and stops, instead of running out its iterations.
- **Validated in CI.** Every push compiles both shaders with Chrome's compilers and
  compares sixteen views with arbitrary-precision references.
- **16K export from the browser**: tiles and a streaming PNG encoder, 9 samples per
  pixel, 7 seconds ([Export](#export)).
- **A native CUDA renderer** with the previous method in `f64`, and a
  [technical report](paper/main.pdf) on it, built from frozen and hashed measurements.

How it works, with the proof and the prior art:
**[Zooming for free](docs/depth-free-zoom.md)**.

<p align="center">
  <img src="docs/app.png" width="820"
       alt="The app at a view height of 1e-1000: stats overlay, palettes, Mandelbrot c-picker, depth slider, export size">
</p>

*The app at the bottom. Top left: backend, position, iterations skipped. Bottom right:
palettes, a mini-Mandelbrot map to pick the Julia parameter `c`, the depth slider and
the Dive autopilot, PNG export, shareable link.*

## Gallery

<table>
  <tr>
    <td align="center">
      <a href="https://timmor77.github.io/FractalFlow/#x=0x0.4b6a0ec27a1b720b10eed1fcb5ab267b0dc64e82ab30f36f13dadce5c62005e25f1294a0511a26041380151bf3a0939b6681e2c100c993471685c16869d6cb9888e674b9a7b4286e5634e5a2602ff4e0c3cdc5b221b3b5c8df408b6b2a8e86811e75e6d17cf61a50bb55a83b7f946e2413ae99359967d14b76bc2861888b24ec0ba63ddfdc7bb2c5f0dd02808002c2b09a39f4e82e4bb318a80fb519315af719dba040ae2500af0138fa24c00c7283353b95a5d57642abf9bf7d90d13705d10196192cf86759bcd20c0c1b30863444239cdf969dbcaca0042ddaa9ee78b0e23c8e9f7b72b77f770f28dce3f4caa87c01f47b88add6b91d03b55d9b87825e112b762a900b82e20859da4230efd3348c690e4ac56f5e470f3cf64148a11276b7eda664b46e47c7de2392fe07695d9de6a480f381b6de650f4a0717da5d4eca7d0981d122d73833234ea87861605376eaeb451abc26a6452abfae4e6b540542d42a24e2f10b27edc579527962c81e1b8831663dbba4f5a0155fd64f67c5ec073492478bcd7e0945449649a849e060dd2212aad3a35e6e87e76b2c05371aff60654146d56fcce4&y=0x0.08e3dfe7b3a4844e9ee2d7facc9dd5edd9ae4620e24202a25842c48116194dc16ddb972c6f3da5b3f2d034556144cca6c90353cd2398e0f7b6326fa803e0ac8c398b674f3e81007da665cec0342948a584edc962d20e3e2e23da6499acb775ad8d446fbfd13226ff0c7cc62d30607ac9e86efded1b3d66f5be94bb0abf0a7724674d4870be353c42ed145c0ef0b6b684c5c74096fcfbd13e916da3bd9b4cca2de3be22c6bc730d9ba3e74f2da6e7d19534b08293a3d6ae79f089cfd6fe27d3efcd981c8eb9274c694ac9dd80be1cc6fed04ec6f35a030b6b575e02406527eefd1710c9d4b7b88f354893515c84a9584a9df411b58cee95b0a624811a0674095b84bf92f0f5f310847d764bf8d8505bdef1a8956375b16770c946613f19c9a1438487cbb729b2081130e4b1ec23c370623633657f1ed1cf2274f6aa5ad965bfe3fa22c12db12b845d0a9812e55a9a77e54c0d5307a5bf5d1247a4b18e33ca6803389f0a3cdf6ad019a13a383c00cd8f46d5e986f128df53224b4af1924758fa0a10bce85a7a67c3d04910508acea359c7c8c229efb548eea8d832a019702901b4f3b837f57e&s=1.000000000e-1000&cx=0.285&cy=0.01&p=0"><img src="docs/gallery/spirals-1e-1000.png" width="400"
         alt="Beads of the Julia set for c = 0.285 + 0.01i at a view height of 1e-1000"></a><br>
      <code>c = 0.285 + 0.01i</code>, 10⁻¹⁰⁰⁰
    </td>
    <td align="center">
      <a href="https://timmor77.github.io/FractalFlow/#x=0x0.011a8e12ecb49474e819484138fc24d2140905e23697a2424672e915211c22263b614402c3839f3ca1ee549a612385a22d31c4a1f49eb0e31d0601a0e1ade62e13567563810354b3017e8c77bc4051547e46b3b08f5ffd3dbf5f5cdecbe359a9d39a7ca4a5a5f299ba87a7eb795a1ee77ebf9a0a80cab82546daa1985ee61bee4a8b3fc843389c975e218fa6e43d6bb839f3f9b73c500daa98a39c999e49954a0ae2e98c2029795caf2ef09700b575832e399053586a4fd13e57bcece0ce271630259df1ad0b698c3db99adcaa08f942c1b3aa8c783f44fd94755d5a064cfcd526bc62a9bd73016225b16893e934916c0982760078311988a2790ad65f7bab5cc4a5778b94f221c9d7a94d15fb3ba2a3dfe8f31418c7e738598f0c46577eeb3a0c9a72357d7d121a86b2843e10e8e112a75a22446954a7c664e538441a37b0bf826ac2c46b4c828ba9a0aa076f1d516258ab45b9a7f262c5b1752ac04ddb21e6db433849ed156a1c158721de3ff62b09aeee187adfd2c18606cd59bb668702ecb915e88beff3abaa470925f03c9d2026c8f944b58b949aaa88d320dba66f2f697de42a66a9c&y=0x0.28432b4ad37c455d66f11a6e28132fa1b5c817749c6631a7a844bb8b5459e8ecbfe7fe2fb3112520a2d1428ef629051b49f4414919f2e64106d1dd00e85a487ffbf7fe0fee13d4691256a75d275590b0db0d17e55e46c619647f471ac30159c4a205e937965c72f45aed23beb9ee6a0214a8df2674375263887a1193366fdc463e15fa0a8d2c75d74897ba60869831a1410f69939d1c1cf5880dc19dec9373c9d4797e99d0155c1e0335e55bded2472fec55a9bbb88244d24c4ab285f9c0ccc7f86b400ac98a78f07dc24706245df4513086d5f00050ebc943f46457214e8c6ba52e605027f903f86bd83399b271b784bfc1cbd075d1a8524aeab01b2ddc6d63ab5bbd57ab22c2496bfaf3ef57573b81097b416e3a74abd6c44a39d6f958ea0755fd0be77bc87fae3e9bc2904cccc104d6b2ae9241c7bd9491c5d02879600947b42b87ee96109013e6eec9e74fd8690598a65c0830bbaea3730a3e98c9bdcd6c03a7a5566175e685aa88864cee142a59fc5b01a90ac76fda54a2c3c6c2283262ee5da416da005068301724565cc1ceec93773f874df41a9044e245177177e1446e060d90518&s=1.000000000e-1000&cx=-0.4&cy=0.6&p=4"><img src="docs/gallery/seahorse-1e-1000.png" width="400"
         alt="Rosettes of the Julia set for c = -0.4 + 0.6i at a view height of 1e-1000"></a><br>
      <code>c = -0.4 + 0.6i</code>, 10⁻¹⁰⁰⁰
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

The shader receives no reference orbit and no tiny number, and costs the same at every
depth. The derivation, the proof of the bound and the measurements are in
[Zooming for free](docs/depth-free-zoom.md), with the sources: the ingredients are
known, their combination for Julia sets we have not seen elsewhere.

## Architecture

```
src/
  core/
    fixedPoint.ts       # arbitrary-precision points on BigInt
    orbit.ts            # reference orbit, in as many bits as each step needs
    jump.ts             # the polynomial and its certified error bound
    attractor.ts        # interior trap: a disc no orbit leaves
    planner.ts          # view -> what the shaders receive; caches the orbit
    landing.ts          # finds a point of the Julia set to dive to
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
  deep_reference.py     # ground truth in exact integers, down to 1e-1000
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
| WebGPU  | polynomial jump, then `f32` | `1e-1000` (deepest validated view) | Primary browser renderer |
| WebGL2  | the same | `1e-1000` | Browsers without WebGPU |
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

Sixteen views, from the whole set to `1e-1000`: the six of the technical report, and ten
deeper ones iterated directly in exact integers
([`scripts/deep_reference.py`](scripts/deep_reference.py)), including points where the
method could be expected to break (critical points, a basin boundary, `c` next to the
cardioid). What is compared is the escape time of every pixel, not its colour. A sample:

| Case | View height | Iterations skipped | Interior flips | More than 1 iteration off | Median error |
|---|---|---|---|---|---|
| Off-centre boundary | `3e-1` | 3 | 0.02% | 9.52% | 2×10⁻⁵ |
| Repelling fixed point | `1e-10` | 342 | 0 | 0 | 0 |
| Typical point | `1e-100` | 332 | 0 | 3.39% | 0 |
| By the cardioid | `1e-300` | 994 | 0 | 0.34% | 0 |
| Critical point | `1e-400` | 2 127 | 0 | 0 | 0 |
| Typical point | `1e-1000` | 3 296 | 0 | 4.08% | 0 |
| Repelling fixed point | `1e-1000` | 36 078 | 0 | 7.71% | 0 |

*WebGPU, Apple M5 Pro ([all sixteen](validation/results/apple_m5_pro.csv)). WebGL2 and a
software renderer (SwiftShader) pass the same gate.*

**And the pixels that differ?** They sit where the escape time changes completely within
a thousandth of a pixel, so no `f32` renderer can agree there. Rather than call that
chaos, `npm run gpu:certify` settles it pixel by pixel. It pulls the orbit the GPU
computed back through exact square roots, which gives a point whose *true* orbit ends
where the GPU's did, checks that point by direct iteration in exact integers, and
measures how far it is from the pixel. Over 5,099 random pixels of 1080p frames, all of
them are exact, at a distance of at most **0.0074 pixel**. In a 16K frame, at most 0.053.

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

What does not need a GPU is covered by a [vitest suite](tests/README.md) of 166 tests:
the jump against direct iteration in exact integers, through a transcription of the
shader (down to `1e-420`); its error bound; the interior trap; the camera's
zoom-at-cursor invariant at `1e-900`; the PNG encoder against a decoder written
independently from the specification; the tile layout, the render loop on a fake clock,
shared links, and a guard that the constants written by hand in WGSL, GLSL, CUDA and
Python still agree. The panel and the pointer controls are not covered.

CI runs the linters, the type-checker, the tests and the production build; compiles both
shaders in headless Chrome and validates them on the sixteen views with a software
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
`S` = save PNG (`Esc` cancels).

The bottom-right panel offers colour palettes, a mini-Mandelbrot map to pick the
Julia `c` (drag the marker or type values), a depth slider, PNG export at 4K / 8K / 16K,
and a **shareable link**: the view (centre, zoom, `c`, palette) lives in the URL hash.
**Dive** finds a point of the Julia set in the current view and zooms towards it, one
factor of ten per second, until you touch anything or reach the bottom.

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
which still describes version 1 · timings on more GPUs · the Mandelbrot set, where the
argument needs a second variable. Past changes are in the [changelog](CHANGELOG.md).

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
described in [Zooming for free](docs/depth-free-zoom.md). Citation
metadata is in [`CITATION.cff`](CITATION.cff), which GitHub shows as
"Cite this repository".

## License

[Apache License 2.0](LICENSE): free to use, modify and distribute, including
commercially, with attribution and an explicit patent grant. Copyright 2026
Timofei Amosov. `cuda/stb_image_write.h` keeps its own dual MIT/public-domain
license (nothings/stb).
