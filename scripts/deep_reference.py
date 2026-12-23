"""Ground truth for the deep views: z = z^2 + c, iterated directly in exact integers.

No reference orbit, no perturbation, no series: every pixel is iterated on its own
from its own coordinates, in fixed point on Python integers. It shares nothing with
the renderer but the definition of a pixel and of the smooth iteration count.

    uv run python scripts/deep_reference.py            # what is missing
    uv run python scripts/deep_reference.py --check    # re-derive all, compare
    uv run python scripts/deep_reference.py --check --id typical_100
    uv run python scripts/deep_reference.py --cases    # rewrite validation/cases.json

The deepest cases take minutes, or well under one with `uv run --with gmpy2 python …`.

Counts are stored as little-endian float32, -1 where the orbit does not escape.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import random
import sys
import time
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np

try:  # several times faster on thousands of bits; same integers, same results
    from gmpy2 import mpz as integer
except ImportError:
    integer = int
from mpmath import mp, mpc, mpf, nstr, sqrt

ROOT = Path(__file__).resolve().parents[1]
CASES = ROOT / "validation" / "cases.json"
REFERENCES = ROOT / "validation" / "references"
INTERIOR = -1.0

# Bits below the pixel grid. An orbit that lingers near the Julia set amplifies
# its rounding errors by the derivative of the map: up to a few hundred bits over
# the iterations it runs once the view has grown to ordinary size.
GUARD_BITS = 640


def fixed(value: float, bits: int) -> int:
    numerator, denominator = float(value).as_integer_ratio()
    return integer((numerator << bits) // denominator)


def fixed_decimal(text: str, bits: int) -> int:
    sign = -1 if text.startswith("-") else 1
    whole, _, fraction = text.lstrip("-").partition(".")
    return integer(sign * ((int(whole + fraction) << bits) // 10 ** len(fraction)))


def working_bits(case: dict) -> int:
    # Through the critical point the view is squared, and needs twice the digits.
    return math.ceil(case["depth"] * math.log2(10)) * case.get("precision", 1) + GUARD_BITS


def render_row(job: tuple[dict, int, int]) -> list[float]:
    case, row, bits = job
    width, height, cap = case["width"], case["height"], case["max_iterations"]
    scale = integer((1 << bits) // 10 ** case["depth"])
    cx, cy = fixed(case["c_re"], bits), fixed(case["c_im"], bits)
    x0 = fixed_decimal(case["center_re"], bits)
    y0 = fixed_decimal(case["center_im"], bits) + scale * (height - 2 * row - 1) // (2 * height)
    four = 4 << bits
    out = []
    for column in range(width):
        x = x0 + scale * (2 * column + 1 - width) // (2 * height)
        y = y0
        count = INTERIOR
        for n in range(cap):
            xx = (x * x) >> bits
            yy = (y * y) >> bits
            if xx + yy > four:
                mag2 = int((xx + yy) >> (bits - 60)) / 2**60
                count = n + 1 - math.log2(0.5 * math.log2(mag2))
                break
            y = ((x * y) >> (bits - 1)) + cy
            x = xx - yy + cx
        out.append(count)
    return out


def render(pool: ProcessPoolExecutor, case: dict, extra_bits: int = 0) -> np.ndarray:
    bits = working_bits(case) + extra_bits
    rows = pool.map(render_row, [(case, row, bits) for row in range(case["height"])])
    return np.array(list(rows), dtype="<f4")


# --- The cases ---------------------------------------------------------------------


def make_cases() -> list[dict]:
    """Centres from the inverse map, which contracts: any number of digits."""
    classic, cardioid = (-0.8, 0.156), (0.285, 0.01)
    rabbit, dendrite = (-0.123, 0.745), (0.0, 1.0)

    def digits_for(depth: int, precision: int) -> int:
        return depth * precision + 40

    def alpha(c, _rng):
        root = sqrt(1 - 4 * mpc(*c))
        return (1 - root) / 2

    def typical(c, rng):
        # Backward orbit of the other fixed point along random signs: a point
        # drawn from the harmonic measure of the Julia set.
        z = (1 + sqrt(1 - 4 * mpc(*c))) / 2
        for _ in range(int(mp.dps * 6)):
            z = sqrt(z - mpc(*c)) * rng.choice((-1, 1))
        return z

    def precritical(c, rng):
        z = mpc(0)
        for _ in range(9):
            z = sqrt(z - mpc(*c)) * rng.choice((-1, 1))
        return z

    def origin(_c, _rng):
        return mpc(0)

    table = [
        ("spiral_50", "Repelling fixed point", alpha, classic, 50, 6000, 64, 1),
        ("typical_100", "Typical boundary point", typical, classic, 100, 4000, 64, 1),
        ("spiral_300", "Repelling fixed point", alpha, classic, 300, 14000, 48, 1),
        ("cardioid_300", "Typical point, c by the cardioid", typical, cardioid, 300, 5000, 64, 1),
        ("typical_1000", "Typical boundary point", typical, classic, 1000, 7000, 64, 1),
        ("spiral_1000", "Repelling fixed point", alpha, classic, 1000, 40000, 32, 1),
        ("rabbit_40", "Boundary of a basin", typical, rabbit, 40, 2000, 64, 1),
        ("dendrite_20", "Critical point, dendrite", origin, dendrite, 20, 2000, 64, 2),
        ("dendrite_60", "Precritical point, dendrite", precritical, dendrite, 60, 2000, 64, 2),
        ("dendrite_400", "Critical point, dendrite", origin, dendrite, 400, 6000, 64, 2),
    ]
    cases = []
    for name, label, place, c, depth, cap, size, precision in table:
        mp.dps = digits_for(depth, precision) + 20
        z = place(c, random.Random(name))
        text = [
            nstr(mpf(part), digits_for(depth, precision), min_fixed=-mp.inf, max_fixed=mp.inf)
            for part in (z.real, z.imag)
        ]
        cases.append(
            dict(
                id=name, label=label, center_re=text[0], center_im=text[1], depth=depth,
                c_re=c[0], c_im=c[1], max_iterations=cap, width=size, height=size,
                precision=precision,
            )
        )  # fmt: skip
    return cases


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--check", action="store_true", help="re-derive and compare")
    parser.add_argument("--cases", action="store_true", help="rewrite the list of cases")
    parser.add_argument("--id", action="append", help="only this case (repeatable)")
    args = parser.parse_args()

    if args.cases:
        CASES.write_text(json.dumps(make_cases(), indent=2) + "\n", encoding="utf-8")
        print(f"wrote {CASES.relative_to(ROOT)}")

    cases = json.loads(CASES.read_text(encoding="utf-8"))
    if args.id:
        cases = [case for case in cases if case["id"] in args.id]
    failed = False
    with ProcessPoolExecutor(os.cpu_count()) as pool:
        for case in cases:
            path = REFERENCES / f"{case['id']}.f32"
            if path.exists() and not args.check:
                continue
            start = time.perf_counter()
            # The check carries more bits than the original: agreement then also
            # says that the original had enough of them.
            counts = render(pool, case, extra_bits=256 if args.check else 0)
            seconds = time.perf_counter() - start
            if args.check:
                archived = np.fromfile(path, dtype="<f4").reshape(counts.shape)
                worst = float(np.abs(archived - counts).max())
                verdict = "ok" if worst == 0.0 else f"DIFFERS by up to {worst:g}"
                failed |= worst != 0.0
            else:
                counts.tofile(path)
                verdict = "written"
            print(f"{case['id']:<14} 1e-{case['depth']:<5} {seconds:6.1f} s  {verdict}", flush=True)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
