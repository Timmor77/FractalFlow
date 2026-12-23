// Where the camera leaves the Mandelbrot set for a Julia set.
//
// A small view of the Mandelbrot set around c0 looks like one of the Julia set of c0
// around c0, up to a fixed scale and rotation κ (Tan Lei, 1990; the derivation is in
// core/parameter.ts). How small it must be depends on how close the orbit of c0 comes
// to 0: next to a small copy of the set, which has no counterpart in the Julia set, the
// two only part ways. `strain` says so.
//
// The point may be a Misiurewicz point, known by an equation (core/parameter.ts), or
// simply the centre of a deep view, known by its digits.

import { CriticalOrbit, log2Abs, pointParameter } from "./criticalOrbit";
import type { BigComplex } from "./fixedPoint";
import type { Parameter, SetSimilarity } from "./parameter";

export interface Crossing extends Parameter {
  readonly similarity: SetSimilarity;
  // Iterations before the critical orbit of a Misiurewicz point is at -α; 0 when the
  // point is only known by its digits.
  readonly preperiod: number;
  // Those digits, in the second case, and the height of the view they were taken from
  // (log2): the camera comes back to the Mandelbrot set there.
  readonly point?: BigComplex;
  readonly log2Scale?: number;
}

// Digits kept past those of the view it is chosen from.
const SPARE_BITS = 128;

export class PlanePoint implements Crossing {
  public readonly preperiod = 0;
  public readonly x: number;
  public readonly y: number;
  public readonly point: BigComplex;
  private readonly parameter: Parameter;
  public readonly log2Scale: number;
  private compared: SetSimilarity | undefined;

  // `log2Scale`: the height of a view around it that the camera could cross from.
  constructor(point: BigComplex, log2Scale: number) {
    const extra = point.bits - (Math.ceil(-log2Scale) + SPARE_BITS);
    const by = BigInt(Math.max(0, extra));
    this.point = { x: point.x >> by, y: point.y >> by, bits: point.bits - Number(by) };
    this.parameter = pointParameter(this.point);
    this.x = this.parameter.x;
    this.y = this.parameter.y;
    this.log2Scale = log2Scale;
  }

  // The same from the digits alone (a shared link).
  public static fromDigits(point: BigComplex): PlanePoint {
    return new PlanePoint(point, SPARE_BITS - point.bits);
  }

  public at(bits: number): BigComplex {
    return this.parameter.at(bits);
  }

  // With A_j the derivative of the j-th iterate and κ_n = Σ_{j<=n} 1/A_j, two pixels at
  // δ part by a fraction |δ| Q of the picture, Q <= Σ_j |A_j| |κ_j - κ| / |Z_j|, summed
  // for as long as the view is small. Replacing κ_j - κ by the sum of the |1/A_i| left
  // turns that into the recursion below.
  public get similarity(): SetSimilarity {
    if (this.compared === undefined) {
      const orbit = new CriticalOrbit(this.point, this.log2Scale);
      let rest = 0;
      let strain = 0;
      let n = 0;
      while (orbit.log2D + this.log2Scale < -6) {
        const z = 2 ** orbit.log2Z(n);
        rest = (rest + 1 / z) / (2 * z);
        strain += rest;
        if (!orbit.advance()) {
          // Outside the set, or well inside: nothing to see down there.
          strain = Infinity;
          break;
        }
        n += 1;
      }
      const { a, d } = orbit.derivatives(n);
      this.compared = {
        log2: log2Abs(d) - log2Abs(a),
        angle: Math.atan2(d.y * a.x - d.x * a.y, d.x * a.x + d.y * a.y),
        strain: Math.log2(strain),
      };
    }
    return this.compared;
  }
}
