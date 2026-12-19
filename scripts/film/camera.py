"""Camera for the README loop and the continuous 4K dive.

All magnifications use view height 3 as 1x. The Julia parameter is converted
from binary64 to mp, just as it enters the app's double-double recurrence.
"""

from __future__ import annotations

import math
from math import exp, log, sin, tau

from mpmath import mp

mp.dps = 50
C = (-0.8, 0.156)
DEPTH = log(3e20)
DURATION = 29
FPS = 60


def split(x):
    hi = float(x)
    return [hi, float(x - hi)]


# The dive follows an itinerary of inverse branches, then lands on a
# preimage of the repelling fixed point. Each 0 uses the negative square
# root, each 1 the principal root. Changing signs chooses different arms.
def landing():
    c = mp.mpc(*C)
    z = mp.mpf("0.5") - mp.sqrt(mp.mpf("0.25") - c)
    itinerary = [
        (7, "101"),
        (45, "1"),
        (62, "1"),
        (59, "101"),
        (36, "1"),
        (51, "1101"),
        (61, "1"),
        (39, "101"),
    ]
    for run, branches in reversed(itinerary):
        for bit in reversed("0" * run + branches):
            z = (1 if bit == "1" else -1) * mp.sqrt(z - c)
    return z


DESTINATION = landing()

# Offsets in units of view height at selected log magnifications. Broad
# Gaussian envelopes give continuous velocity when following a side branch.
KEYS = [
    (3.5, -0.32, -0.04),
    (8.1, 0.035, 0.27),
    (15.2, 0.14, -0.20),
    (21.2, 0.18, 0.015),
    (25.5, 0.31, -0.04),
    (30.65, 0.03, -0.225),
    (32.8, -0.25, -0.15),
    (39, -0.16, -0.18),
    (43.5, -0.12, 0.09),
]


def dive(t: float) -> dict:
    # Integrate the entrance and landing velocity ramps. The end frame
    # remains still for the last 0.6 seconds.
    start, stop, duration = 1.35, 2.45, DURATION - 0.6
    distance = duration - (start + stop) / 2
    if t < start:
        elapsed = t * t / (2 * start)
    elif t < duration - stop:
        elapsed = t - start / 2
    else:
        elapsed = distance - max(0, duration - t) ** 2 / (2 * stop)
    depth = DEPTH * elapsed / distance
    depth -= 0.19 * (sin(depth * tau / DEPTH * 8) - 0.5 * sin(depth * tau / DEPTH * 3))
    scale = 1e-20 if t >= duration else 3 * exp(-depth)
    offset = sum(complex(x, y) * exp(-0.5 * ((depth - key) / 0.85) ** 2) for key, x, y in KEYS)
    # Pin the start and the very deep destination exactly.
    edge = min(1.0, depth / 2, max(0, DEPTH - depth) / 2)
    aim = DESTINATION * (1 - mp.exp(-1.6 * depth)) + scale * offset * (edge**2 * (3 - 2 * edge))
    return dict(
        c=C,
        x=split(aim.real),
        y=split(aim.imag),
        scale=scale,
        angle=0,
        limit=min(3000, 600 + int(depth * 45)),
        phase=-0.145 * exp(-0.5 * ((depth - DEPTH) / 2.4) ** 2),
        offset=0,
        exposure=0.0018 * min(1, t / start, max(0, duration - t) / stop),
    )


# A repelling cycle found by iterating the same inverse word. At tiny
# scales, reducing the gate by |multiplier| while undoing its argument
# gives the same view 90 iterations later.
def cycle():
    center = mp.mpc(
        "-0.52923582420866828746318937892217216729952813", "0.075730729156097164812002792518925287105933727"
    )
    z, multiplier = center, 1
    for _ in range(90):
        multiplier *= 2 * z
        z = z * z + mp.mpc(*C)
    assert abs(z - center) < mp.mpf("1e-36")
    return center, float(mp.log(abs(multiplier))), float(mp.arg(multiplier)) + tau


CENTER, SPAN, ROLL = cycle()
LOOP_SECONDS = 12


def loop(u: float) -> dict:
    """One lap uses 0 <= u < 1. u = 1 is the unencoded seam check."""
    f = 0.267 + u - 0.155 * sin(tau * u) / tau
    scale = 3e-13 * exp(-SPAN * f)
    angle = -ROLL * f
    # Pan across the filigree between the two spiral centres. Coordinates
    # rotate with the camera, so the offset itself closes at the loop point.
    shift = 0j
    for at, dx, dy, width in [
        (0.571, -0.218, -0.045, 0.052),
        (0.664, 0.01, -0.156, 0.057),
        (0.82, 0.248, -0.025, 0.060),
    ]:
        dist = sin(math.pi * (f - at)) / math.pi
        shift += complex(dx, dy) * exp(-0.5 * (dist / width) ** 2)
    aim = CENTER + scale * complex(math.cos(angle), math.sin(angle)) * shift
    exposure = (0.25 / (LOOP_SECONDS * FPS)) * (1 - 0.155 * math.cos(tau * u))
    return dict(
        c=C,
        x=split(aim.real),
        y=split(aim.imag),
        scale=scale,
        angle=angle,
        limit=2300,
        offset=90 * f,
        phase=f - 0.14,
        exposure=-SPAN * exposure,
        spin=-ROLL * exposure,
    )
