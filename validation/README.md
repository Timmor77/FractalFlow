# Validation of the deep views

Everything here can be regenerated from the repository. The views of the technical
report (down to 1e-20) live in [`paper/data/validation`](../paper/data/validation);
this directory adds twenty-four deeper ones, down to 1e-10000, thirteen of them of the
Mandelbrot set, nine of those next to small copies of it.

| File | Content | Made by |
|---|---|---|
| `cases.json` | the views: centre (up to 10,040 digits), depth, `c`, iteration cap | `scripts/deep_reference.py --cases` |
| `references/*.f32` | smooth iteration count of every pixel, iterated directly in exact integers; little-endian float32, -1 for interior | `scripts/deep_reference.py` |
| `spiral.json` | centre of the benchmark's spiral scene | copied from the case `spiral_1000` |
| `results/*.csv` | what one machine measured: validation, certificate, benchmark | `npm run gpu:*` |

## The three questions

**Is the shader right?** `npm run browser:validate` opens `/?validate` in Chrome and
compares the escape time of every pixel of 46 views with the references, for WebGPU,
then WebGL2 with WebGPU. The deepest ones are drawn twice, from their own coordinates and
(\*) by a camera pushed along the orbit, as the endless zoom does. Those of the Mandelbrot
set around a branch point are drawn as such and (†) as the Julia set the camera would cross
over to. Those of small copies are drawn once more from inside (‡); `inside_70` and
`inside_101` from nothing but the list of the copies they are in, while the reference has the
point with that address ([the note](../docs/levels.md)). Add `-- --software` to run it without a GPU.

A view passes when three numbers are small: the share of pixels on the wrong side of the
boundary; the share of *misplaced* ones, whose value is nowhere to be found in the reference
within a pixel of there; and the *bias*, the median of the signed errors, which anything
systematic would move ([`compare.ts`](../src/bench/compare.ts)).

`npm run gpu:validate` does the WebGPU part without a browser, through
[Dawn](https://dawn.googlesource.com/dawn). The `gpu:*` scripts need it once:
`npm install --no-save webgpu` (130 MB, hence not a dependency of the project).

**What about the pixels that differ?** Next to the Julia set the escape time
changes completely within a thousandth of a pixel, so a few percent of the pixels
never agree. `npm run gpu:certify` settles them one by one: for each sampled pixel
it computes, with exact inverse branches, a point whose *true* orbit gives the value
in the picture, then checks that point by direct iteration in exact integers, and
reports how far it is from the centre of the pixel.

**What does depth cost?** `npm run gpu:scenes -- <directory>` times `.kfr` scenes from
nothing, in 4K ([results](../docs/anywhere.md#time)). `npm run gpu:bench` times the same views at increasing
depth with this engine and with the version 1 engine, on the same GPU.

## References

```bash
uv run python scripts/deep_reference.py --check                  # re-derive all of them
uv run python scripts/deep_reference.py --check --id typical_100 # or one
```

The check carries 256 more bits than the archived run, so agreement also says that
the archived run had enough. The 1e-1000 cases take minutes with Python's own
integers, and under a minute with `uv run --with gmpy2 python …`.
