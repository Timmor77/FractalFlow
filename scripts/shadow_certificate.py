"""Is the picture right? An exact answer, pixel by pixel.

Near the Julia set the escape time of a pixel depends on digits far beyond float32,
so comparing a float32 renderer with an exact one always leaves a few percent of
pixels "wrong". The useful question is another one: is the computed value the exact
value of a point close enough to the pixel that nobody could tell them apart?

For z -> z^2 + c it has an exact answer, because the inverse map is explicit and
contracts errors. Take the orbit the GPU computed for a pixel, start from its last
point, and pull it back with exact square roots, always choosing the root on the side
of the GPU's own orbit. After as many steps as the orbit has, this gives a point z*
whose TRUE orbit ends exactly where the GPU's did. Then:

  1. |z* - pixel| is measured, in pixels;
  2. z* is iterated forward, directly, in exact integers, to check that it does
     escape at the GPU's iteration with the smooth count of the picture.

Step 2 trusts nothing of the renderer or of step 1. (Shadowing of numerical orbits:
Hammel, Yorke, Grebogi, J. Complexity 3, 1987.)

Input: the JSON written by scripts/gpu/certify.ts, which calls this script.
"""

from __future__ import annotations

import json
import math
import os
import sys
from concurrent.futures import ProcessPoolExecutor

try:
    from gmpy2 import isqrt
    from gmpy2 import mpz as integer
except ImportError:
    from math import isqrt

    integer = int

JOB: dict = {}


def fixed(value: float, bits: int) -> int:
    numerator, denominator = float(value).as_integer_ratio()
    return integer((numerator << bits) // denominator)


def to_float(value: int, bits: int) -> float:
    return int(value >> (bits - 64)) / 2**64


def principal_root(a: int, b: int, bits: int) -> tuple[int, int]:
    modulus = isqrt(a * a + b * b)
    s = isqrt(((modulus + abs(a)) << bits) >> 1)
    if s == 0:
        return integer(0), integer(0)
    t = (b << bits) // (2 * s)
    return (s, t) if a >= 0 else (abs(t), s if b >= 0 else -s)


def opposite(a: int, b: int, x: int, y: int) -> bool:
    """True when (a, b) and (x, y) point away from each other. Only the leading bits
    matter, but they may be anywhere: next to the critical point both are tiny."""
    p = max(0, max(abs(a), abs(b)).bit_length() - 64)
    q = max(0, max(abs(x), abs(y)).bit_length() - 64)
    return (a >> p) * (x >> q) + (b >> p) * (y >> q) < 0


def start(job: dict) -> None:
    bits = job["bits"]
    ten = integer(10) ** job["depth"]
    JOB.update(job)
    JOB["fixed"] = dict(
        x=integer(int(job["center"][0])) << (bits - job["centerBits"]),
        y=integer(int(job["center"][1])) << (bits - job["centerBits"]),
        scale=job["digit"] * (integer(1) << bits) // ten,
        ten=ten,
        cx=fixed(job["c"][0], bits),
        cy=fixed(job["c"][1], bits),
    )


def certify(pixel: dict) -> tuple[float, bool, float]:
    bits, skipped = JOB["bits"], JOB["skipped"]
    width, height = JOB["width"], JOB["height"]
    f = JOB["fixed"]
    cx, cy, scale = f["cx"], f["cy"], f["scale"]
    px, py = pixel["x"], pixel["y"]
    path = pixel["path"]  # the GPU's iterates, from the end of the jump
    x0 = f["x"] + scale * (2 * px + 1 - width) // (2 * height)
    y0 = f["y"] + scale * (height - 2 * py - 1) // (2 * height)

    # The iterates the polynomial replaced: the GPU never computed them, and only
    # the side of 0 they are on matters. Until the jump lands the pixel's exact
    # orbit stays close to the GPU's, so it says so.
    guide = []
    x, y = x0, y0
    for _ in range(skipped):
        guide.append((x, y))
        x, y = ((x * x - y * y) >> bits) + cx, ((x * y) >> (bits - 1)) + cy
    guide.extend((fixed(re, bits), fixed(im, bits)) for re, im in path)

    # Pull the last point back.
    a, b = guide[-1]
    for gx, gy in reversed(guide[:-1]):
        a, b = principal_root(a - cx, b - cy, bits)
        if opposite(a, b, gx, gy):
            a, b = -a, -b
    # In pixels: multiply by 10^depth first, the difference is about that small.
    dx = to_float((a - x0) * height * f["ten"], bits) / JOB["digit"]
    dy = to_float((b - y0) * height * f["ten"], bits) / JOB["digit"]

    # Forward again, from z*, with nothing but z^2 + c.
    last = len(guide) - 1
    x, y, n = a, b, 0
    four = integer(4) << bits
    while (m := (x * x + y * y) >> bits) <= four and n <= last + 2:
        x, y = ((x * x - y * y) >> bits) + cx, ((x * y) >> (bits - 1)) + cy
        n += 1
    count = n + 1 - math.log2(0.5 * math.log2(to_float(m, bits)))
    return math.hypot(dx, dy), n == last, abs(count - skipped - pixel["count"])


def main() -> int:
    with open(sys.argv[1], encoding="utf-8") as handle:
        job = json.load(handle)
    pixels = job.pop("pixels")
    with ProcessPoolExecutor(os.cpu_count(), initializer=start, initargs=(job,)) as pool:
        results = list(pool.map(certify, pixels, chunksize=4))
    shifts = sorted(shift for shift, _, _ in results)
    print(
        json.dumps(
            dict(
                pixels=len(results),
                exact=sum(1 for _, same, error in results if same and error < 1e-2),
                median=shifts[len(shifts) // 2],
                p99=shifts[int(len(shifts) * 0.99)],
                max=shifts[-1],
            )
        )
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
