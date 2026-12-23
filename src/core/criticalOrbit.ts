// The orbit of a point c of the parameter plane, with its derivatives summed up.
//
// Near a value c0 of the parameter, a pixel starts from z_0 = c0 + s + δ: δ is its
// place in the picture, and s = w² when the orbit has just come back to w, close to
// 0. As long as the image is small it follows the orbit Z_n of c0 linearly,
//
//   z_n = Z_n + A_n s + D_n δ,   A_{n+1} = 2 Z_n A_n,   D_{n+1} = 2 Z_n D_n + 1,
//
// A_0 = D_0 = 1. A deep view spends nearly all of its iterations this way. So A_n and
// D_n are kept here once and for all, every few steps, together with what it takes to
// know until when they are enough: a view of any size finds its way through a million
// iterations by bisection (core/ladder.ts).

import type { BigComplex, Scaled } from "./fixedPoint";
import { fixedToNumber, withBits } from "./fixedPoint";
import { ReferenceOrbit } from "./orbit";
import { log2Record } from "./pace";
import type { Parameter } from "./parameter";

// A complex number with an exponent of its own: (x + iy) · 2^e, |x + iy| near 1.
export type ScaledComplex = { x: number; y: number; e: number };

// Steps between two checkpoints.
export const STRIDE = 16;

// A point of the orbit this close to 0 (log2) is remembered. In between, the image of a
// small disc has no occasion to stop being small.
export const CLOSE = -8;

// Multiplier below which a return is taken for that of an attracting cycle: in the unit
// of the small copy around it, C is then about as small, far inside the cardioid.
const ATTRACTING = 2 ** -30;

// Numbers per checkpoint: A (x, y, e), D (x, y, e), then four logarithms.
const FIELDS = 10;

export function log2Abs(value: ScaledComplex): number {
  return Math.log2(Math.hypot(value.x, value.y)) + value.e;
}

// A point of the parameter plane, as the c of its own orbit.
export function pointParameter(point: BigComplex): Parameter {
  return {
    x: fixedToNumber(point.x, point.bits),
    y: fixedToNumber(point.y, point.bits),
    at(bits) {
      if (point.bits <= bits) {
        return withBits(point, bits);
      }
      const extra = BigInt(point.bits - bits);
      return { x: point.x >> extra, y: point.y >> extra, bits };
    },
  };
}

// Whether some point of an image of radius `size`, `furthest` from 0 at most, may have
// escaped to where its orbit is no longer worth following in one piece. Past 2 it is
// until the image is large enough for a float32 to tell its points apart.
export function mayLeave(furthest: number, size: number, bound: number): boolean {
  return furthest > 2 && (furthest > bound || size > 0.25);
}

// log2(2^a + 2^b)
function log2Sum(a: number, b: number): number {
  const top = Math.max(a, b);
  return Number.isFinite(top) ? top + Math.log2(1 + 2 ** (Math.min(a, b) - top)) : top;
}

export class CriticalOrbit {
  public readonly start: BigComplex;
  public readonly orbit: ReferenceOrbit;

  // log2 of the radius of the smallest view it is precise enough for.
  public readonly deepest: number;

  // Radius of the disc it is followed in. An orbit that leaves the disc of radius 2 does
  // not come back, but inside a small copy it goes on outside, from the exact place where
  // it left. Next to the tip of the set, c = -2, that is so close to 2 that it takes a few
  // iterations more to tell: see mayLeave.
  public readonly bound: number;

  // Set when Z_n has left that disc: the orbit is not followed further,
  // and `length` counts the points up to the last one inside.
  public escaped = false;

  // Set when the orbit has come back so close to 0 that it is caught by an attracting
  // cycle: c0 is inside the set, and there is nothing further along to follow.
  public attracted = false;

  // The points close to 0: index, A_n and D_n there, and log2 of the largest |A_j| and
  // |D_j| on the way from the one before.
  private readonly close: {
    n: number;
    a: ScaledComplex;
    d: ScaledComplex;
    largestA: number;
    largestD: number;
  }[] = [];
  private largestA = 0;
  private largestD = 0;

  private checkpoints = new Float64Array(64 * FIELDS);
  private count = 0;

  // A_n, D_n at the current end n = length - 1.
  private ax = 1;
  private ay = 0;
  private ae = 0;
  private dx = 1;
  private dy = 0;
  private de = 0;
  // log2 of: the largest |A_j / 2Z_j| and |D_j / 2Z_j| so far, and the sums of
  // |A_j|² / |A_{j+1}| and |D_j|² / |A_{j+1}|.
  private worstA = -Infinity;
  private worstD = -Infinity;
  private sumA = -Infinity;
  private sumD = -Infinity;

  constructor(start: BigComplex, deepest: number, bound = 2) {
    this.start = start;
    this.deepest = deepest;
    this.bound = bound;
    this.orbit = new ReferenceOrbit(start, pointParameter(start));
    this.save();
  }

  public get length(): number {
    return this.orbit.length - (this.escaped ? 1 : 0);
  }

  // log2 |D_n| at the end of the orbit.
  public get log2D(): number {
    return Math.log2(Math.hypot(this.dx, this.dy)) + this.de;
  }

  // Z_n with its own exponent when it is very small.
  public near(n: number): { x: Scaled; y: Scaled } | undefined {
    return this.orbit.nearCritical.get(n);
  }

  // log2 |Z_n|
  public log2Z(n: number): number {
    const near = this.near(n);
    if (near === undefined) {
      return Math.log2(Math.hypot(this.orbit.x[n], this.orbit.y[n]));
    }
    const e = Math.max(near.x.exponent, near.y.exponent);
    return (
      Math.log2(
        Math.hypot(
          near.x.mantissa * 2 ** (near.x.exponent - e),
          near.y.mantissa * 2 ** (near.y.exponent - e),
        ),
      ) + e
    );
  }

  // How large the image of a disc of values of δ is next to its distance to 0, wherever
  // that is larger than ever before: see core/pace.ts.
  public readonly records: { n: number; value: number }[] = [];

  // Appends one point. False once the orbit has escaped.
  public advance(): boolean {
    if (this.escaped || this.attracted) {
      return false;
    }
    const n = this.orbit.length - 1;
    const near = this.near(n);
    let zx = this.orbit.x[n];
    let zy = this.orbit.y[n];
    let ze = 0;
    if (near !== undefined) {
      ze = Math.max(near.x.exponent, near.y.exponent) + 64;
      zx = near.x.mantissa * 2 ** (near.x.exponent - ze);
      zy = near.y.mantissa * 2 ** (near.y.exponent - ze);
    }
    const log2Z = Math.log2(2 * Math.hypot(zx, zy)) + ze;
    const log2A = Math.log2(Math.hypot(this.ax, this.ay)) + this.ae;
    const log2D = Math.log2(Math.hypot(this.dx, this.dy)) + this.de;
    this.worstA = Math.max(this.worstA, log2A - log2Z);
    this.worstD = Math.max(this.worstD, log2D - log2Z);
    const record = log2Record(log2D, log2A, log2Z - 1);
    if (record > (this.records.at(-1)?.value ?? -Infinity)) {
      this.records.push({ n, value: record });
    }
    this.sumA = log2Sum(this.sumA, log2A - log2Z);
    this.sumD = log2Sum(this.sumD, 2 * log2D - log2A - log2Z);

    const { ax, ay, dx, dy } = this;
    this.ax = 2 * (zx * ax - zy * ay);
    this.ay = 2 * (zx * ay + zy * ax);
    this.ae += ze;
    const one = 2 ** -(this.de + ze);
    this.dx = 2 * (zx * dx - zy * dy) + (one === Infinity ? 0 : one);
    this.dy = 2 * (zx * dy + zy * dx);
    this.de += ze;
    if (one === Infinity || Math.hypot(this.dx, this.dy) === 0) {
      // D shrank below everything: only the 1 is left.
      this.dx = 1;
      this.dy = 0;
      this.de = 0;
    }
    [this.ax, this.ay, this.ae] = normalized(this.ax, this.ay, this.ae);
    [this.dx, this.dy, this.de] = normalized(this.dx, this.dy, this.de);

    const nextLog2A = Math.log2(Math.hypot(this.ax, this.ay)) + this.ae;
    const nextLog2D = Math.log2(Math.hypot(this.dx, this.dy)) + this.de;
    const size = Math.max(nextLog2A, nextLog2D);
    // A_{n+1} = 2 Z_n A_n is the multiplier of the return from 0 to 0 in n + 1 steps.
    this.attracted = Math.hypot(this.ax, this.ay) * 2 ** this.ae < ATTRACTING;
    this.orbit.advance(Math.min(0, size + this.deepest));
    if (Math.hypot(this.orbit.x[n + 1], this.orbit.y[n + 1]) > this.bound) {
      this.escaped = true;
      return false;
    }
    this.largestA = Math.max(this.largestA, nextLog2A);
    this.largestD = Math.max(this.largestD, nextLog2D);
    const distance = Math.hypot(this.orbit.x[n + 1], this.orbit.y[n + 1]);
    if (distance < 2 ** CLOSE) {
      this.close.push({
        n: n + 1,
        a: { x: this.ax, y: this.ay, e: this.ae },
        d: { x: this.dx, y: this.dy, e: this.de },
        largestA: this.largestA,
        largestD: this.largestD,
      });
      this.largestA = nextLog2A;
      this.largestD = nextLog2D;
    }
    if ((n + 1) % STRIDE === 0) {
      this.save();
    }
    return true;
  }

  // The last checkpoint up to which a disc of values of s of radius 2^log2S, and one
  // of values of δ of radius 2^log2R, stay smaller than 2^-margin times their distance
  // to 0. Extends the orbit as needed, up to `limit` points.
  public linearUntil(log2S: number, log2R: number, margin: number, limit: number): number {
    const linear = (i: number): boolean =>
      Math.max(this.checkpoints[i * FIELDS + 6] + log2S, this.checkpoints[i * FIELDS + 7] + log2R) <
      -margin;
    while (linear(this.count - 1) && this.length < limit && this.advance()) {
      // until the last checkpoint is past the end of the linear part
    }
    let low = 0;
    let high = this.count - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (linear(middle)) {
        low = middle;
      } else {
        high = middle - 1;
      }
    }
    return low * STRIDE;
  }

  // The first point after n that is close to 0, looked for up to `limit`; null if there
  // is none.
  public nextClose(n: number, limit: number): (typeof this.close)[number] | null {
    while (
      (this.close.length === 0 || this.close[this.close.length - 1].n <= n) &&
      this.length <= limit &&
      this.advance()
    ) {
      // extend
    }
    let low = 0;
    let high = this.close.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.close[middle].n > n) {
        high = middle;
      } else {
        low = middle + 1;
      }
    }
    return this.close[low] ?? null;
  }

  // A_n, D_n and the two sums at a checkpoint.
  public at(n: number): { a: ScaledComplex; d: ScaledComplex; sumA: number; sumD: number } {
    const p = this.checkpoints.subarray((n / STRIDE) * FIELDS, (n / STRIDE + 1) * FIELDS);
    return {
      a: { x: p[0], y: p[1], e: p[2] },
      d: { x: p[3], y: p[4], e: p[5] },
      sumA: p[8],
      sumD: p[9],
    };
  }

  // A_n and D_n at any index, stepping from the checkpoint before it, and log2 of the
  // largest |A_j / 2Z_j| and |D_j / 2Z_j| for j < n.
  public derivatives(n: number): {
    a: ScaledComplex;
    d: ScaledComplex;
    worstA: number;
    worstD: number;
  } {
    while (this.length <= n && this.advance()) {
      // extend
    }
    const from = Math.floor(n / STRIDE) * STRIDE;
    const { a, d } = this.at(from);
    let worstA = this.checkpoints[(from / STRIDE) * FIELDS + 6];
    let worstD = this.checkpoints[(from / STRIDE) * FIELDS + 7];
    for (let j = from; j < n; j++) {
      const log2Z = this.log2Z(j) + 1;
      worstA = Math.max(worstA, log2Abs(a) - log2Z);
      worstD = Math.max(worstD, log2Abs(d) - log2Z);
      const near = this.near(j);
      let zx = this.orbit.x[j];
      let zy = this.orbit.y[j];
      let ze = 0;
      if (near !== undefined) {
        ze = Math.max(near.x.exponent, near.y.exponent) + 64;
        zx = near.x.mantissa * 2 ** (near.x.exponent - ze);
        zy = near.y.mantissa * 2 ** (near.y.exponent - ze);
      }
      [a.x, a.y, a.e] = normalized(2 * (zx * a.x - zy * a.y), 2 * (zx * a.y + zy * a.x), a.e + ze);
      const one = 2 ** -(d.e + ze);
      [d.x, d.y, d.e] =
        one === Infinity
          ? [1, 0, 0]
          : normalized(2 * (zx * d.x - zy * d.y) + one, 2 * (zx * d.y + zy * d.x), d.e + ze);
    }
    return { a, d, worstA, worstD };
  }

  private save(): void {
    if ((this.count + 1) * FIELDS > this.checkpoints.length) {
      const larger = new Float64Array(this.checkpoints.length * 2);
      larger.set(this.checkpoints);
      this.checkpoints = larger;
    }
    this.checkpoints.set(
      [
        this.ax,
        this.ay,
        this.ae,
        this.dx,
        this.dy,
        this.de,
        this.worstA,
        this.worstD,
        this.sumA,
        this.sumD,
      ],
      this.count * FIELDS,
    );
    this.count += 1;
  }
}

function normalized(x: number, y: number, e: number): [number, number, number] {
  const size = Math.max(Math.abs(x), Math.abs(y));
  if (size > 2 ** 40 || (size < 2 ** -40 && size > 0)) {
    const by = Math.floor(Math.log2(size));
    const factor = 2 ** -by;
    return [x * factor, y * factor, e + by];
  }
  return [x, y, e];
}
