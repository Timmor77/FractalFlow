"""Ground truth for the deep views: z = z^2 + c, iterated directly in exact integers.

No reference orbit, no perturbation, no series: every pixel is iterated on its own
from its own coordinates, in fixed point on Python integers. It shares nothing with
the renderer but the definition of a pixel and of the smooth iteration count. For the
views of the Mandelbrot set each pixel iterates from 0 with its own c.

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

# Python refuses to read integers longer than 4300 digits unless told otherwise.
sys.set_int_max_str_digits(50_000)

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
    mandelbrot = case.get("set") == "mandelbrot"
    cx, cy = fixed(case["c_re"], bits), fixed(case["c_im"], bits)
    x0 = fixed_decimal(case["center_re"], bits)
    y0 = fixed_decimal(case["center_im"], bits) + scale * (height - 2 * row - 1) // (2 * height)
    four = 4 << bits
    out = []
    for column in range(width):
        x = x0 + scale * (2 * column + 1 - width) // (2 * height)
        y = y0
        if mandelbrot:
            cx, cy = x, y
            x = y = integer(0)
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
        ("typical_10000", "Typical boundary point", typical, classic, 10000, 45000, 24, 1),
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

    # The Mandelbrot set around Misiurewicz points, where its critical orbit lands on
    # the fixed point alpha from the other side after `preperiod` iterations. The
    # approximations come from src/core/parameter.ts; Newton's method does the rest.
    for name, near, preperiod, depth, cap, size in [
        ("mandelbrot_0", None, 0, 0, 4000, 64),
        ("mandelbrot_10", (-0.7746808130282358, -0.13741680715479157), 27, 10, 4000, 64),
        ("mandelbrot_100", (-0.10010920601566618, 0.9500892377298067), 30, 100, 6000, 64),
        ("mandelbrot_1000", (-0.10010920601566618, 0.9500892377298067), 30, 1000, 20000, 32),
    ]:
        mp.dps = digits_for(depth, 1) + 80
        c = misiurewicz(mpc(*near), preperiod) if near else mpc(-0.75, 0.1)
        text = [
            nstr(mpf(part), digits_for(depth, 1), min_fixed=-mp.inf, max_fixed=mp.inf)
            for part in (c.real, c.imag)
        ]
        cases.append(
            dict(
                id=name, label="Mandelbrot set", set="mandelbrot", preperiod=preperiod,
                center_re=text[0], center_im=text[1], depth=depth,
                c_re=near[0] if near else 0.0, c_im=near[1] if near else 0.0,
                max_iterations=cap, width=size, height=size, precision=1,
            )
        )  # fmt: skip

    # Small copies of the Mandelbrot set, around which no Julia set will do. The digits
    # given single out a nucleus, a c whose critical orbit is back at 0 after `period`
    # iterations, found by src/core/scout.ts; Newton's method gives the others. A seat is a
    # place of the copy, in its own coordinates.
    # fmt: off
    copies = [
        ("copy_29", 197, 29, 8000, 64, None,
         "-1.760142487682725482372609",
         "0.020294374799207965363497"),
        ("copy_55", 2314, 55, 92000, 64, None,
         "-0.7762248409557230798701275992302233568053",
         "-0.1290209756716254291822559648339907985908"),
        ("copy_115", 2627, 115, 105000, 48, None,
         "-0.10127556619193235710337060831024372611962087943127636188505960356698706896493",
         "0.92967206172362410586899358101746972880713194710745871422335358872908185412348"),
        ("copy_351", 31251, 351, 620000, 24, None,
         "-1.76014248768272548237260962193852514644843511106098204314489516736056697325913"
         "42921493426247419671509090079110242667745406521752576392622914308409089497392456"
         "3524189871358936575318687464648403822183812658385826561518920529914",
         "0.020294374799207965363497214873954994825184544251985610210825314154574443921495"
         "71296999917930082314449426522093462840046268743781337351419627345554695617873468"
         "922938215858918005010554405386666851953199650073970610126946999674"),
        ("around_50", 972, 50, 20000, 64, None,
         "-0.10127556619193235710337060831024372611962087943",
         "0.92967206172362410586899358101746972880713194710"),
        ("valley_33", 578, 33, 60000, 64, (-0.7746806, -0.1374168),
         "-0.776224840955723079870127",
         "-0.129020975671625429182255"),
        # A copy inside a copy, 953 x 16: a scene of the benchmark kit of Fractadyne
        # (github.com/WindySnowOwl/fractadyne, bench-kit/ladder, Apache-2.0).
        ("nested_56", 15248, 56, 457440, 48, None,
         "-0.028041054305504546698407770028983979272040987650834519580142592778",
         "0.694892753899652385892994339498967288037376748673775568096867526931"),
    ]
    # fmt: on
    for name, period, depth, cap, size, seat, near_re, near_im in copies:
        mp.dps = 2 * depth + 80
        c, scale = nucleus(mpc(near_re, near_im), period)
        if seat:
            c += mpc(*seat) / scale
        text = [
            nstr(mpf(part), digits_for(depth, 1), min_fixed=-mp.inf, max_fixed=mp.inf)
            for part in (c.real, c.imag)
        ]
        cases.append(
            dict(
                id=name, label="Small copy of the Mandelbrot set", set="mandelbrot", preperiod=0,
                period=period, center_re=text[0], center_im=text[1], depth=depth, c_re=0.0, c_im=0.0,
                max_iterations=cap, width=size, height=size, precision=1,
            )
        )  # fmt: skip

    # Copies inside copies, from the outside in, each given by a nucleus of the whole set:
    # the address the camera goes by once it has entered them (core/level.ts). Here the
    # point of the plane that has this address is worked out to its last digit.
    # fmt: off
    links = {
        "i": (46, "0.000000000000000014572649179063098439189961989574898595309476",
                  "0.999999999999999982328464999755139010200626876627276267777754"),
        "needle": (30, "-1.999999999999999987159224160119705045936241293447525359582286", "0"),
    }
    # fmt: on
    for name, address, depth, cap, size in [
        ("inside_70", ("i", "needle"), 67, 40000, 64),
        ("inside_101", ("i", "needle", "i"), 101, 1600000, 40),
    ]:
        mp.dps = 2 * depth + 120
        levels = [(mpc(re, im), period) for period, re, im in (links[key] for key in address)]
        c, _scale, period = nested(levels)
        text = [
            nstr(mpf(part), digits_for(depth, 1), min_fixed=-mp.inf, max_fixed=mp.inf)
            for part in (c.real, c.imag)
        ]
        cases.append(
            dict(
                id=name, label="Copies inside copies", set="mandelbrot", preperiod=0, period=period,
                center_re=text[0], center_im=text[1], depth=depth, c_re=0.0, c_im=0.0,
                max_iterations=cap, width=size, height=size, precision=1,
                levels=[dict(re=links[key][1], im=links[key][2], period=links[key][0])
                        for key in address],
            )
        )  # fmt: skip
    return cases


def nested(levels):
    """The nucleus whose address is this list of copies, the scale of its copy and its period.

    In the copy (c_k, p_k) the return to 0 is u -> u^2 + C in the unit u = a z, almost. So
    the point sought has a z_(m p) = u_m, u_m being the orbit of the point C of the plane
    inside. The larger its derivative next to u_m, the more digits that gives; a little at a
    time, for Newton's method not to lose its way."""
    target, period = levels[-1]
    target, _ = nucleus(target, period)
    for near, p in reversed(levels[:-1]):
        center, scale = nucleus(near, p)
        a = mpc(1)
        z = center
        for _ in range(p - 1):
            a, z = 2 * z * a, z * z + center
        c = center + target / scale
        u, du, known = target, mpc(1), mpf(1)
        for m in range(1, period + 1):
            if m == period or abs(du) > known * abs(u) * 2**16:
                known = abs(du / u) if m < period else known
                for _ in range(4):
                    z, dz = c, mpc(1)
                    for _ in range(m * p - 1):
                        dz, z = 2 * z * dz + 1, z * z + c
                    c -= (z - u / a) / dz
            u, du = u * u + target, 2 * u * du + 1
        target, period = c, period * p
    c, scale = nucleus(target, period)
    return c, scale, period


def misiurewicz(c, preperiod: int):
    """The root of z_m(c) + alpha(c) next to c, z_1 = c, z_{k+1} = z_k^2 + c."""
    while True:
        z, dz = c, mpc(1)
        for _ in range(preperiod - 1):
            z, dz = z * z + c, 2 * z * dz + 1
        root = sqrt(1 - 4 * c)
        step = (z + (1 - root) / 2) / (dz + 1 / root)
        c -= step
        if abs(step) < mpf(10) ** (-mp.dps * 3 // 5):
            return c


def nucleus(c, period: int):
    """The root of z_p next to c, and the scale of the copy around it: the point c + d of
    the plane is the point scale * d of the copy."""
    while True:
        z, dz, a = c, mpc(1), mpc(1)
        for _ in range(period - 1):
            a, dz, z = 2 * z * a, 2 * z * dz + 1, z * z + c
        if abs(z) > 1:
            raise ValueError(f"not enough digits to single out a nucleus of period {period}")
        step = z / dz
        c -= step
        if abs(step) < mpf(10) ** (-mp.dps * 3 // 5):
            return c, a * dz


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
