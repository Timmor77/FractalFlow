// The orbit of one reference point, in as much precision as the zoom needs.
//
// Z_0 is a point of the view, Z_{k+1} = Z_k² + c. It is iterated in fixed point
// and kept as float64, which is all the polynomial jump (jump.ts) reads.
//
// The working precision follows the image. After k steps a view of radius r has
// become a small blob of radius S_k around Z_k, and an error e_k on Z_k is worth
// e_k / S_k of that blob: it is carried by the same derivative as the blob
// itself. So step k needs about log2(1 / S_k) bits, not log2(1 / r): thousands
// at the start of a 1e-1000 view, a few dozen by the end. Near the critical point
// the blob is squared and shrinks, and the precision has to go up again; the
// products are exact before they are shifted back, so that costs nothing.
// (Scheduling the precision this way is known: gcollombet/mandelbrot and
// Fractadyne do it from the derivative at the centre, 2026.)

import type { BigComplex, Scaled } from "./fixedPoint";
import { fixedToNumber, fixedToScaled } from "./fixedPoint";
import type { Parameter } from "./parameter";

// Bits kept below the size of the image. The errors of n steps add up to about
// n · 2^-GUARD_BITS of the view: nothing, even after a million steps.
const GUARD_BITS = 72;

// Precision is only lowered in steps this large: shifting has a cost too.
const SHRINK_STEP = 64;

// Points closer to 0 than this are also kept with their own exponent: a float64
// would underflow, and next to the critical point the exponent is what matters.
export const NEAR_CRITICAL = 2 ** -900;

export class ReferenceOrbit {
  public readonly start: BigComplex;
  public readonly parameter: Parameter;

  // Z_0 … Z_{length-1}, rounded to float64.
  public x = new Float64Array(1024);
  public y = new Float64Array(1024);
  public length = 1;
  public readonly nearCritical = new Map<number, { x: Scaled; y: Scaled }>();

  // The last point, in full precision, with its grid and constants cached.
  private zx: bigint;
  private zy: bigint;
  private bits: number;
  private shiftDown = 0n;
  private fixedCx = 0n;
  private fixedCy = 0n;

  constructor(start: BigComplex, parameter: Parameter) {
    this.start = start;
    this.parameter = parameter;
    this.zx = start.x;
    this.zy = start.y;
    this.bits = start.bits;
    this.setBits(start.bits);
    this.store(0);
  }

  // Appends the next point. `log2Size` is the log2 of the radius of the image
  // this point will serve: it decides how many bits are worth computing.
  public advance(log2Size: number): void {
    const needed = Math.max(64, Math.ceil(-log2Size) + GUARD_BITS);
    if (needed > this.bits) {
      const by = BigInt(needed - this.bits);
      this.zx <<= by;
      this.zy <<= by;
      this.setBits(needed);
    }

    // Re = x² - y² = (x + y)(x - y): one product instead of two.
    const { zx, zy } = this;
    this.zx = (((zx + zy) * (zx - zy)) >> this.shiftDown) + this.fixedCx;
    this.zy = ((zx * zy) >> (this.shiftDown - 1n)) + this.fixedCy;

    if (this.bits - needed >= SHRINK_STEP) {
      const by = BigInt(this.bits - needed);
      this.zx >>= by;
      this.zy >>= by;
      this.setBits(needed);
    }

    if (this.length === this.x.length) {
      this.x = grown(this.x);
      this.y = grown(this.y);
    }
    this.store(this.length);
    this.length += 1;
  }

  // The last point computed, in full.
  public get last(): BigComplex {
    return { x: this.zx, y: this.zy, bits: this.bits };
  }

  private setBits(bits: number): void {
    this.bits = bits;
    this.shiftDown = BigInt(bits);
    const c = this.parameter.at(bits);
    this.fixedCx = c.x;
    this.fixedCy = c.y;
  }

  private store(index: number): void {
    this.x[index] = this.toNumber(this.zx);
    this.y[index] = this.toNumber(this.zy);
    if (Math.abs(this.x[index]) + Math.abs(this.y[index]) < NEAR_CRITICAL) {
      this.nearCritical.set(index, {
        x: fixedToScaled(this.zx, this.bits),
        y: fixedToScaled(this.zy, this.bits),
      });
    }
  }

  // Coordinates are nearly always of order one: 62 fractional bits then hold
  // more than a float64 does. Only a value close to zero needs the slow path.
  private toNumber(value: bigint): number {
    if (this.bits > 62) {
      const head = Number(value >> BigInt(this.bits - 62));
      if (Math.abs(head) >= 2 ** 53) {
        return head * 2 ** -62;
      }
    }
    return fixedToNumber(value, this.bits);
  }
}

function grown(array: Float64Array<ArrayBuffer>): Float64Array<ArrayBuffer> {
  const larger = new Float64Array(array.length * 2);
  larger.set(array);
  return larger;
}
