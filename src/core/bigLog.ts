// The complex logarithm, to any number of digits.
//
// Turning K times around a fixed point multiplies the view by λ^K. For K with a
// hundred digits, the size and the angle of λ^K are K·ln|λ| and K·arg λ modulo a
// turn, and they only mean something if ln λ is known to more digits than K has.

import type { BigComplex } from "./fixedPoint";
import { principalRoot, withBits } from "./fixedPoint";

function divide(a: BigComplex, b: BigComplex): BigComplex {
  const bits = BigInt(a.bits);
  const norm = b.x * b.x + b.y * b.y;
  return {
    x: ((a.x * b.x + a.y * b.y) << bits) / norm,
    y: ((a.y * b.x - a.x * b.y) << bits) / norm,
    bits: a.bits,
  };
}

function multiply(a: BigComplex, b: BigComplex): BigComplex {
  const bits = BigInt(a.bits);
  return {
    x: (a.x * b.x - a.y * b.y) >> bits,
    y: (a.x * b.y + a.y * b.x) >> bits,
    bits: a.bits,
  };
}

// ln z, principal branch, with `bits` fractional bits right. z must not be tiny.
export function complexLog(z: BigComplex, bits: number): BigComplex {
  // Square roots bring z next to 1, where the series converges fast; each one
  // halves the logarithm, and costs one bit when the result is scaled back.
  const roots = Math.ceil(Math.sqrt(bits)) + 4;
  const work = bits + roots + 32;
  const one = 1n << BigInt(work);
  let r = withBits(z, work);
  if (r.bits > work) {
    const extra = BigInt(r.bits - work);
    r = { x: r.x >> extra, y: r.y >> extra, bits: work };
  }
  for (let i = 0; i < roots; i++) {
    r = principalRoot(r);
  }

  // ln r = 2 artanh u = 2 (u + u³/3 + u⁵/5 + …), u = (r - 1) / (r + 1).
  const u = divide({ x: r.x - one, y: r.y, bits: work }, { x: r.x + one, y: r.y, bits: work });
  const square = multiply(u, u);
  let power = u;
  let x = u.x;
  let y = u.y;
  // An error of one unit rounds to 0 or to -1: stop on both.
  const negligible = (v: bigint): boolean => v >= -1n && v <= 1n;
  for (let k = 3n; !(negligible(power.x) && negligible(power.y)); k += 2n) {
    power = multiply(power, square);
    x += power.x / k;
    y += power.y / k;
  }
  const up = BigInt(roots + 1);
  const down = BigInt(work - bits);
  return { x: (x << up) >> down, y: (y << up) >> down, bits };
}

export function bigPi(bits: number): bigint {
  // ln(-1) = iπ
  return complexLog({ x: -1n << BigInt(bits), y: 0n, bits }, bits).y;
}
