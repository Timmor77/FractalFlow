# Tests

Unit tests for everything that runs without a GPU, with
[Vitest](https://vitest.dev/) (`npm test`):

- **`jump.test.ts`** — the polynomial jump against exact arithmetic: a
  JavaScript transcription of the shader (one `Math.fround` per operation) and a
  direct BigInt iteration must give the same escape times, from 1e-2 to 1e-420,
  for four kinds of Julia set, including through the critical point. Also: the
  certified error bound holds, the jump never passes an escape, it gives up on
  views with nothing to show, and colours move continuously with the zoom.
- **`descent.test.ts`** — the endless zoom: a pushed camera draws the same picture,
  and the closed formula for thousands of turns leads where exact coordinates do.
  High-precision logarithms, depths as text, and a googolplex.
- **`ladder.test.ts`** — the Mandelbrot set at any point: every rung of a ladder against
  exact integers; copies of the set found one next to the other, their centres checked by
  iterating them; the shader, transcribed, on each copy, its surroundings, its valleys and a
  copy inside it, pixel by pixel against exact iteration.
- **`level.test.ts`** — inside the small copies: a place given by the list of the copies it is
  in against exact iteration of the point with that address; the camera going in, out and
  sideways with the picture unchanged, colours included; a googol of copies one inside the
  other; links to them.
- **`pace.test.ts`** — the colours of a zoom: continuous through the returns of a small copy,
  and the same from inside it.
- **`mandelbrot.test.ts`** — the camera there: zooming by hand anywhere, dives from copy to
  copy, visits, any depth at once. The crossing over to a Julia set at 1e-1050, drawn from
  both sides and compared. Misiurewicz points to any number of digits.
- **`compare.test.ts`** — the verdict of the validation: rejects a count off by one at any
  number of iterations, or a picture shifted by two pixels, and accepts rounding.
- **`kfr.test.ts`** — locations of other programs, read to the last digit or refused.
- **`fixedPoint.test.ts`** — arbitrary-precision numbers: exact conversions,
  square roots, and sizes far outside the float64 range.
- **`attractor.test.ts`** — the interior trap: the right period, no trap where
  there is no attracting cycle, and no orbit ever leaves it.
- **`landing.test.ts`** — dive targets are on the Julia set to every digit asked
  for, inside the view, and refused where there is nothing to find.
- **`refinement.test.ts`** — supersampling at rest: only while the view is
  still, and only what the GPU can afford.
- **`viewport.test.ts`** — camera invariants, chiefly *zoom-at-cursor*: the
  complex-plane point under the cursor stays fixed through a full animated
  zoom, at 1e-900 as at 1. Plus time-based easing, exact panning, 5000 decades of
  dive at a constant cost, any depth at once, and the way back up.
- **`doubleDouble.test.ts`**, **`referenceOrbit.test.ts`** — the arithmetic and
  the reference orbit of the version 1 engine, kept as the benchmark's baseline.
- **`pngEncoder.test.ts`** — the streaming PNG encoder, checked by a decoder
  written here from the specification and sharing no code with it: chunk CRCs
  recomputed bit by bit, the zlib stream inflated by the platform, every row
  un-filtered. Bands of uneven height, buffer reuse, filter choice, misuse.
- **`export.test.ts`** — the tile layout covers every pixel exactly once at
  every size up to 16K, and `exportPng` puts each tile at its place: a fake
  renderer encodes pixel coordinates in the colours, so a misplaced, flipped
  or truncated tile shows up in the decoded image. Progress and cancellation.
- **`frameLoop.test.ts`** — the render loop on a fake clock: reduced
  resolution in motion, exactly one sharp frame at rest, nothing while paused.
- **`urlState.test.ts`** — shared links: a deep-zoom view survives the URL
  round trip bit for bit, and malformed or partial hashes are rejected instead
  of becoming a plausible wrong view.
- **`palettes.test.ts`** — the 256-texel palette table, sampled the way the GPU
  samples it, tracks the analytic gradient used by CUDA and Python.
- **`resolutionGovernor.test.ts`** — the interaction resolution drops when
  frames are late and recovers on a 60 Hz display as well as a fast one.
- **`sharedConstants.test.ts`** — the constants written by hand in WGSL, GLSL,
  CUDA and Python still agree.

`helpers/exact.ts` (ground truth), `helpers/shader.ts` and `helpers/ladderShader.ts` (the
shader on the CPU) serve the numerical tests.

GPU output itself is validated separately against arbitrary precision: CUDA by
`scripts/validate_release.py`, WebGPU and WebGL2 by `npm run browser:validate`,
the WebGPU engine alone by `npm run gpu:validate` — see
[`validation/`](../validation/README.md).

Generated images and measurements belong in `artifacts/`, not in this folder.
