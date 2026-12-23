"""Reference Julia renderer (CPU) — ground truth for validating the GPU backends.

Two DIRECT iteration methods for z = z² + c (no perturbation here: that is the
whole point — the GPU perturbation is validated against an independent
computation):

  --fast    numpy float64, vectorized, fast. Valid at moderate zoom (down to ~1e-13).
  (default) mpmath arbitrary precision. Slow but valid at ANY depth.

Conventions IDENTICAL to the shader (src/bench/baseline/perturbation.wgsl) and to
CUDA (cuda/julia.cu): same pixel→complex-plane mapping, same escape radius,
same smooth colouring. Images can therefore be compared pixel by pixel.

Examples:
  uv run python scripts/reference_julia.py --w 300 --h 300 --iter 400 \
      --scale 3 --re 0 --im 0 --out artifacts/reference.png --compare artifacts/cuda_val.png
  uv run python scripts/reference_julia.py --hp --w 80 --h 80 --scale 1e-8 \
      --re 0.0304 --im -0.564 --iter 1500
"""

from __future__ import annotations

import argparse
import math
import os

import numpy as np
from PIL import Image

# "Ice fractal" gradient, same stops as the browser default palette
# (src/ui/palettes.ts) and the CUDA `palette` (cuda/julia.cu).
ICE_POS = [0.0, 0.16, 0.42, 0.6425, 0.8575, 1.0]
ICE_COL = [(0, 7, 100), (32, 107, 203), (237, 255, 255), (255, 170, 0), (0, 2, 0), (0, 7, 100)]

# Sentinel written to the raw escape-time grids for pixels that never escape.
# Matches the value the CUDA kernel writes with --raw, so a mismatch on this
# value alone is an interior/exterior disagreement.
INTERIOR = -1.0


# Smooth colouring, strictly identical to the GPU backends: log-damped colour
# density (slope at 0 matches a linear 0.02: 5.545 = 0.02 * 400 / ln 2) into
# the Ice fractal gradient, wrapped like the shaders' repeat sampler.
def color(iter_count: int, mag2: float, max_iter: int) -> tuple[int, int, int]:
    if iter_count >= max_iter:
        return (0, 0, 0)  # interior
    nu = math.log2(0.5 * math.log2(mag2))
    si = iter_count + 1.0 - nu
    t = 5.545 * math.log2(1.0 + si / 400.0)
    t -= math.floor(t)
    for k in range(5):
        if t <= ICE_POS[k + 1]:
            f = (t - ICE_POS[k]) / (ICE_POS[k + 1] - ICE_POS[k])
            c0, c1 = ICE_COL[k], ICE_COL[k + 1]
            # int() truncates, matching CUDA's (unsigned char) cast.
            return tuple(max(0, min(255, int(c0[j] + (c1[j] - c0[j]) * f))) for j in range(3))
    return ICE_COL[-1]


# Vectorized direct iteration in float64. Fast, valid at moderate zoom.
# Returns the raw (iteration count, |z|²) grids; colouring is separate so the
# CPU benchmark can time the iteration alone.
def iterate_numpy(cx, cy, scale, jcx, jcy, max_iter, W, H) -> tuple[np.ndarray, np.ndarray]:
    aspect = W / H
    ux, uy = np.meshgrid((np.arange(W) + 0.5) / W, (np.arange(H) + 0.5) / H)
    zx = cx + (ux - 0.5) * aspect * scale
    zy = cy + (0.5 - uy) * scale

    it = np.full((H, W), max_iter, dtype=np.int32)
    mag2 = np.zeros((H, W))
    alive = np.ones((H, W), dtype=bool)

    for i in range(max_iter):
        x2, y2 = zx * zx, zy * zy
        m = x2 + y2
        escaped = alive & (m > 4.0)
        it[escaped] = i
        mag2[escaped] = m[escaped]
        alive &= ~escaped
        nzx = x2 - y2 + jcx
        nzy = 2.0 * zx * zy + jcy
        zx = np.where(alive, nzx, zx)
        zy = np.where(alive, nzy, zy)

    return it, mag2


def colorize(it: np.ndarray, mag2: np.ndarray, max_iter: int) -> np.ndarray:
    H, W = it.shape
    img = np.zeros((H, W, 3), dtype=np.uint8)
    for y in range(H):
        for x in range(W):
            img[y, x] = color(int(it[y, x]), float(mag2[y, x]) if it[y, x] < max_iter else 0.0, max_iter)
    return img


def render_numpy(cx, cy, scale, jcx, jcy, max_iter, W, H) -> np.ndarray:
    it, mag2 = iterate_numpy(cx, cy, scale, jcx, jcy, max_iter, W, H)
    return colorize(it, mag2, max_iter)


# CPU baseline for the benchmark charts: times the vectorized float64 iteration
# (colouring excluded) at the first schedule point of the GPU benchmarks
# (scale 3, 300 iterations, 1920×1080). One shallow anchor point is enough to
# show the GPU-vs-CPU gap; deep points would only add wall-clock pain.
def run_cpu_bench(out_path: str) -> None:
    import time

    W, H, max_iter, scale = 1920, 1080, 300, 3.0
    # Same boundary centre and c as the GPU benchmarks (cuda/julia.cu, --bench).
    cx, cy, jcx, jcy = 0.76, 0.24, -0.8, 0.156

    iterate_numpy(cx, cy, scale, jcx, jcy, max_iter, W, H)  # warm-up
    times = []
    for _ in range(3):
        t0 = time.perf_counter()
        iterate_numpy(cx, cy, scale, jcx, jcy, max_iter, W, H)
        times.append(time.perf_counter() - t0)
    seconds = sorted(times)[1]  # median of 3

    pixels = W * H
    giter = pixels * max_iter / seconds / 1e9  # upper bound, same convention as GPU
    mpix = pixels / seconds / 1e6
    print(f"CPU baseline (numpy float64): {seconds * 1e3:.0f} ms, {giter:.3f} GIter/s, {mpix:.2f} Mpix/s")

    os.makedirs(os.path.dirname(out_path) or ".", exist_ok=True)
    # newline="\n": the same bytes on Windows as elsewhere (see .gitattributes).
    with open(out_path, "w", newline="\n") as f:
        f.write("# backend: numpy-f64 (vectorized direct iteration, colouring excluded)\n")
        f.write("scale,maxIter,ms,GIterPerSec,MpixPerSec\n")
        f.write(f"{scale:.6e},{max_iter},{seconds * 1e3:.3f},{giter:.3f},{mpix:.1f}\n")
    print(f"CSV -> {out_path}")


# How much of the iteration cap is actually used? The GIter/s convention used by
# every backend charges W*H*maxIter iterations per frame, but pixels stop at
# escape. This measures the real escape times of the benchmark views by direct
# float64 iteration (valid at these depths) and reports two averages:
#   - mean iterations per pixel: the useful work;
#   - mean over 32-pixel groups of the group maximum: what the hardware really
#     issues, since a SIMT group runs as long as its slowest lane. Two plausible
#     group shapes are reported (16x2 = a warp of a 16x16 CUDA block, 8x4 = a
#     typical fragment-shader quad group); the answer barely depends on which.
def run_escape_stats(out_path: str) -> None:
    W, H = 1920, 1080
    cx, cy, jcx, jcy = 0.76, 0.24, -0.8, 0.156  # same view as the GPU benchmarks
    points = [(0, 3.0, 300), (6, 3e-6, 4000), (12, 3e-12, 4000)]

    os.makedirs(os.path.dirname(out_path) or ".", exist_ok=True)
    # newline="\n": the same bytes on Windows as elsewhere (see .gitattributes).
    with open(out_path, "w", newline="\n") as f:
        f.write("# direct float64 escape times for the benchmark view, 1920x1080\n")
        f.write("k,scale,maxIter,meanIter,meanIterFrac,group16x2Frac,group8x4Frac\n")
        for k, scale, max_iter in points:
            it, _ = iterate_numpy(cx, cy, scale, jcx, jcy, max_iter, W, H)
            g16 = it.reshape(H // 2, 2, W // 16, 16).max(axis=(1, 3)).mean()
            g8 = it.reshape(H // 4, 4, W // 8, 8).max(axis=(1, 3)).mean()
            mean = it.mean()
            print(f"k={k:2d} scale={scale:.0e} cap={max_iter}: mean={mean:.1f} "
                  f"({mean / max_iter:.1%} of cap), group16x2={g16 / max_iter:.1%}, "
                  f"group8x4={g8 / max_iter:.1%}")
            f.write(f"{k},{scale:.6e},{max_iter},{mean:.2f},{mean / max_iter:.5f},"
                    f"{g16 / max_iter:.5f},{g8 / max_iter:.5f}\n")
    print(f"CSV -> {out_path}")


# Direct iteration in arbitrary precision (mpmath). Slow but valid in deep zoom.
def render_mpmath(cx_str, cy_str, scale, jcx, jcy, max_iter, W, H, dps, *, with_raw=False):
    from mpmath import mp, mpf

    mp.dps = dps
    # The measured renderers receive scale and c as IEEE binary64 values.
    # mpf(float) preserves those exact binary inputs; mpf(str(float)) would
    # instead validate a nearby ideal decimal (for example exact -0.8), which
    # can diverge dramatically from the renderer after many iterations near a
    # repelling point. The centre remains a decimal string because both the
    # browser and CUDA interfaces accept an extended-precision centre.
    def centre_value(value):
        if isinstance(value, tuple):
            return mpf(value[0]) + mpf(value[1])
        return mpf(value)

    cx, cy, sc = centre_value(cx_str), centre_value(cy_str), mpf(scale)
    jcx_m, jcy_m = mpf(jcx), mpf(jcy)
    aspect = mpf(W) / mpf(H)

    # Pixel starting points: full double-double centre plus the exact screen
    # offset. This is what the candidate renderers effectively iterate — their
    # reference orbit is stored relative to the DD centre, so the centre is
    # never rounded into the pixel coordinate — and it stays meaningful below
    # the binary64 floor, where a rounded centre would collapse whole rows of
    # pixels onto the same start.
    # `raw` carries the smooth iteration count before any colouring, with
    # INTERIOR for pixels that never escape. Comparing that instead of RGB is
    # what separates an arithmetic difference from a palette difference.
    img = np.zeros((H, W, 3), dtype=np.uint8)
    raw = np.zeros((H, W), dtype=np.float32)
    for y in range(H):
        uy = (mpf(y) + mpf("0.5")) / mpf(H)
        for x in range(W):
            ux = (mpf(x) + mpf("0.5")) / mpf(W)
            zx = cx + (ux - mpf("0.5")) * aspect * sc
            zy = cy + (mpf("0.5") - uy) * sc
            it, mag2 = max_iter, 0.0
            for i in range(max_iter):
                x2, y2 = zx * zx, zy * zy
                m = x2 + y2
                if m > 4:
                    it, mag2 = i, float(m)
                    break
                zx, zy = x2 - y2 + jcx_m, 2 * zx * zy + jcy_m
            img[y, x] = color(it, mag2, max_iter)
            raw[y, x] = (
                INTERIOR if it >= max_iter
                else it + 1.0 - math.log2(0.5 * math.log2(mag2))
            )
    return (img, raw) if with_raw else img


# CI-friendly self-check: the two CPU paths (vectorized float64 and arbitrary
# precision) must agree on a shallow view. They share only the colouring
# function, so a mismatch means the pixel mapping, the escape test or the
# palette drifted — the same code the GPU backends are validated against. No GPU
# and no CUDA toolkit required, which is what makes it runnable in CI.
def run_selftest() -> int:
    W = H = 32
    cx, cy, scale, jcx, jcy, max_iter = 0.76, 0.24, 0.3, -0.8, 0.156, 300
    fast = render_numpy(cx, cy, scale, jcx, jcy, max_iter, W, H)
    exact = render_mpmath(cx, cy, scale, jcx, jcy, max_iter, W, H, 40)
    diff = np.abs(fast.astype(np.int32) - exact.astype(np.int32))
    worse_than_four = int((diff.max(axis=2) > 4).sum())
    print(f"self-check {W}x{H}: mean={diff.mean():.4f}/255, max={diff.max()}/255, "
          f"pixels worse than 4 levels: {worse_than_four}/{W * H}")
    # float64 and mpmath disagree only where the escape time is chaotic; a
    # systematic break moves far more than a couple of boundary pixels.
    if diff.mean() >= 1.0 or worse_than_four > 4:
        print("ERROR: the float64 and arbitrary-precision paths disagree")
        return 1
    return 0


def main() -> None:
    p = argparse.ArgumentParser(description="Reference Julia renderer (CPU)")
    p.add_argument("--w", type=int, default=300)
    p.add_argument("--h", type=int, default=300)
    p.add_argument("--iter", type=int, default=400)
    p.add_argument("--scale", type=float, default=3.0)
    p.add_argument("--re", default="0.0", help="real centre (string, high precision allowed)")
    p.add_argument("--im", default="0.0", help="imaginary centre")
    p.add_argument("--cre", type=float, default=-0.8, help="real part of c")
    p.add_argument("--cim", type=float, default=0.156, help="imaginary part of c")
    p.add_argument("--fast", action="store_true", help="numpy float64 instead of mpmath")
    p.add_argument("--hp", action="store_true", help="mpmath (default if neither --fast nor --hp)")
    p.add_argument("--dps", type=int, default=40, help="mpmath precision digits")
    p.add_argument("--out", default="artifacts/reference.png")
    p.add_argument("--compare", default=None, help="GPU PNG to compare against (same view)")
    p.add_argument("--bench", action="store_true",
                   help="time the numpy iteration (CPU baseline) and write artifacts/cpu_bench.csv")
    p.add_argument("--escape-stats", action="store_true",
                   help="measure how much of the iteration cap the benchmark views really use "
                        "and write paper/data/benchmark/escape_stats.csv (several minutes)")
    p.add_argument("--selftest", action="store_true",
                   help="check the float64 and mpmath paths against each other (CI, no GPU)")
    args = p.parse_args()

    if args.selftest:
        raise SystemExit(run_selftest())

    if args.bench:
        run_cpu_bench("artifacts/cpu_bench.csv")
        return

    if args.escape_stats:
        run_escape_stats("paper/data/benchmark/escape_stats.csv")
        return

    use_numpy = args.fast and not args.hp
    if use_numpy:
        img = render_numpy(
            float(args.re), float(args.im), args.scale, args.cre, args.cim, args.iter, args.w, args.h
        )
        method = "numpy float64"
    else:
        img = render_mpmath(
            args.re, args.im, args.scale, args.cre, args.cim, args.iter, args.w, args.h, args.dps
        )
        method = f"mpmath dps={args.dps}"

    os.makedirs(os.path.dirname(args.out) or ".", exist_ok=True)
    Image.fromarray(img, "RGB").save(args.out)
    print(f"Reference {args.w}x{args.h} ({method}), scale={args.scale:.3e} -> {args.out}")

    if args.compare and os.path.exists(args.compare):
        gpu = np.asarray(Image.open(args.compare).convert("RGB"))
        if gpu.shape != img.shape:
            print(f"  cannot compare: sizes {gpu.shape} vs {img.shape}")
            return
        diff = np.abs(gpu.astype(np.int32) - img.astype(np.int32))
        mean_diff = diff.mean()
        # Fraction of near-identical pixels (diff <= 4 on every channel).
        close = (diff.max(axis=2) <= 4).mean() * 100.0
        print(f"  vs {args.compare}: mean diff={mean_diff:.3f}/255, matching pixels={close:.2f}%")
        print("  " + ("PASS" if mean_diff < 3.0 else "NOTABLE MISMATCH (check edges/colouring)"))


if __name__ == "__main__":
    main()
