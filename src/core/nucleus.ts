// The small copies of the Mandelbrot set in a view: where, of what period, how large.
//
// Each copy has a centre, its nucleus: a c whose critical orbit comes back exactly to
// 0 after p iterations. While the image of a disc of values of c stays small it is a
// disc itself, around Z_n and of radius |D_n| R (core/criticalOrbit.ts). The first
// time that it covers 0, the disc holds a nucleus of that period, and no lower one
// ("the box method", R. Munafo). Newton's method then gives its digits, twice as many
// at each step, and the two derivatives its size: around the nucleus the return map
// is w -> A w² + D δ, which is u² + C for u = A w and C = A D δ. So the copy is the
// Mandelbrot set turned by -arg(A D) and |A D| times smaller.

import { CriticalOrbit, log2Abs } from "./criticalOrbit";
import type { BigComplex } from "./fixedPoint";
import { bitLength, offsetInUnits } from "./fixedPoint";

export type Nucleus = {
  period: number;
  // The centre of the copy, to far more digits than its size.
  center: BigComplex;
  // C = A D δ, from the picture to the copy: log2 of the scale, and the angle.
  log2Scale: number;
  angle: number;
};

// The lowest period in the disc of radius 2^log2Radius around `center`; 0 when the
// disc holds no nucleus that can be seen from its centre within `limit` iterations.
export function lowestPeriod(center: BigComplex, log2Radius: number, limit: number): number {
  const orbit = new CriticalOrbit(center, log2Radius - 8);
  while (orbit.length < limit && orbit.advance()) {
    const n = orbit.length - 1;
    const reach = orbit.log2D + log2Radius;
    if (orbit.log2Z(n) <= reach) {
      return n + 1;
    }
    if (reach > 1) {
      break;
    }
  }
  return 0;
}

// The nucleus of period p next to `guess`, no further than 2^log2Reach. Null when
// Newton's method goes elsewhere. It comes with digits enough for a view of the copy
// itself; or, when only its surroundings are of interest, for views down to the height
// (log2) that `smallestView` answers once it is told the size of the copy. The last
// digits are the ones that take time.
export function findNucleus(
  guess: BigComplex,
  log2Reach: number,
  period: number,
  smallestView?: (log2Size: number) => number,
): Nucleus | null {
  let center = guess;
  // log2 of the error: at first, how far the nucleus may be.
  let error = log2Reach;
  // Digits it takes, known as soon as the size of the copy is.
  let target = Infinity;
  for (let step = 0; step < 24; step++) {
    // One step squares the error relative to the disc, at best: so many digits, and no
    // more.
    const bits = Math.ceil(-2 * error + log2Reach) + 96;
    const image = iterate(center, period, bits, Math.ceil(log2Reach - error) + 64);
    if (image === null) {
      return null;
    }
    const { z, d } = image;
    if (d.mx === 0n && d.my === 0n) {
      return null;
    }
    // z / D
    const norm = d.mx * d.mx + d.my * d.my;
    const shift = BigInt(bits);
    const x = ((z.x * d.mx + z.y * d.my) << shift) / norm;
    const y = ((z.y * d.mx - z.x * d.my) << shift) / norm;
    const scale = z.bits + d.e;
    const to = (value: bigint): bigint =>
      scale >= 0 ? value >> BigInt(scale) : value << BigInt(-scale);
    const from = lift(center, bits);
    const moved = { x: from.x - to(x), y: from.y - to(y), bits };
    const { x: mx, y: my } = offsetInUnits(moved, from, error);
    const size = Math.log2(Math.hypot(mx, my)) + error;
    center = moved;
    const away = offsetInUnits(center, guess, log2Reach);
    if (!(Math.hypot(away.x, away.y) <= 2)) {
      return null;
    }
    if (step > 0 && size > error + 6) {
      // The step before was small by accident.
      error = Math.max(size, error);
      target = Infinity;
    }
    if (size > log2Reach - 10) {
      // Not converging yet. A few steps like this one, and it never will.
      if (step >= 4) {
        return null;
      }
      continue;
    }
    // The next error is about the square of this step.
    error = Math.min(error - 8, Math.max(2 * size - log2Reach + 4, -bits + 32));
    if (target === Infinity) {
      const log2Size = -measure(center, period, error).log2Scale;
      target = Math.max(log2Size, smallestView?.(log2Size) ?? -Infinity) - 48;
    }
    if (error <= target) {
      // Newton's method says so; does the orbit?
      const { distance, log2Scale, angle } = measure(center, period, error);
      return distance < target + 8 && log2Scale > 0 ? { period, center, log2Scale, angle } : null;
    }
  }
  return null;
}

// Size and orientation, from the derivatives at the nucleus, and log2 of how far from
// it the point still is.
function measure(
  center: BigComplex,
  period: number,
  log2Error: number,
): { log2Scale: number; angle: number; distance: number } {
  const orbit = new CriticalOrbit(center, log2Error);
  const { a, d } = orbit.derivatives(period - 1);
  const reached = orbit.length >= period;
  return {
    distance: reached ? orbit.log2Z(period - 1) - log2Abs(d) : Infinity,
    log2Scale: log2Abs(a) + log2Abs(d),
    angle: Math.atan2(a.x * d.y + a.y * d.x, a.x * d.x - a.y * d.y),
  };
}

function lift(point: BigComplex, bits: number): BigComplex {
  if (point.bits === bits) {
    return point;
  }
  const by = bits - point.bits;
  return by > 0
    ? { x: point.x << BigInt(by), y: point.y << BigInt(by), bits }
    : { x: point.x >> BigInt(-by), y: point.y >> BigInt(-by), bits };
}

// z_p(c) in fixed point, and its derivative as a mantissa of about `digits` bits
// times 2^e. Null when the orbit escapes before that.
function iterate(
  c: BigComplex,
  period: number,
  bits: number,
  digits: number,
): { z: BigComplex; d: { mx: bigint; my: bigint; e: number } } | null {
  const start = lift(c, bits);
  const down = BigInt(bits);
  const drop = BigInt(Math.max(0, bits - digits));
  const kept = bits - Number(drop);
  let { x, y } = start;
  let mx = 1n << BigInt(digits);
  let my = 0n;
  let e = -digits;
  // log2 of the mantissa, kept up to date in float64: measuring a long integer at every
  // step would cost more than multiplying it.
  let length = digits;
  const toUnits = BigInt(Math.max(0, bits - 60));
  const unit = 2 ** Math.min(0, Math.max(0, bits - 60) - bits);
  for (let n = 1; n < period; n++) {
    // D' = 2 z D + 1. A few digits of z are enough, unless they are all zeros.
    const size = Math.hypot(Number(x >> toUnits), Number(y >> toUnits)) * unit;
    if (!(size < 4)) {
      return null;
    }
    const close = size < 2 ** -12;
    const zx = close ? x : x >> drop;
    const zy = close ? y : y >> drop;
    const grid = close ? bits : kept;
    const px = zx * mx - zy * my;
    my = zx * my + zy * mx;
    mx = px;
    e += 1 - grid;
    length = close ? sizeOf(mx, my) : length + Math.log2(size) + grid;
    const excess = Math.floor(length) - digits;
    if (excess > 32) {
      mx >>= BigInt(excess);
      my >>= BigInt(excess);
      e += excess;
      length -= excess;
    }
    if (e <= 0) {
      mx += 1n << BigInt(-e);
      length = Math.max(length, -e) + (length < 2 - e ? 1 : 0);
    }
    const nx = (((x + y) * (x - y)) >> down) + start.x;
    y = ((x * y) >> (down - 1n)) + start.y;
    x = nx;
    if (n % 512 === 0) {
      length = sizeOf(mx, my);
    }
  }
  return { z: { x, y, bits }, d: { mx, my, e } };
}

function sizeOf(x: bigint, y: bigint): number {
  return bitLength((x < 0n ? -x : x) | (y < 0n ? -y : y));
}
