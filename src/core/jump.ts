// The jump: a whole deep zoom in one polynomial.
//
// For a Julia set c is the same for every pixel, so the n-th iterate of a pixel
// at Z_0 + R·q (R the radius of the view, |q| <= 1) is
//
//   f^n(Z_0 + R·q) = Z_n + g_n(q),   g_{n+1} = 2 Z_n g_n + g_n²,   g_0 = R·q,
//
// a polynomial in q with no constant term and, unlike the Mandelbrot case, no
// term in δc. While the image g_n of the view is small, a dozen coefficients
// describe it to far better than a pixel. So the CPU follows the coefficients
// for as long as they do, and every pixel then starts from w = Z_n + g_n(q), n
// iterations in, at a scale where plain float32 iteration of z² + c has all the
// precision it needs. Depth has left the GPU: no reference orbit, no tiny
// deltas, no extended exponents, and a cost per pixel that is the same at 1e-5
// and at 1e-1000.
//
// "For as long as they do" is a bound, not a guess. g_n is carried as a Taylor
// model, a truncated polynomial P plus a number t with |g_n - P| <= t on the
// whole disc:
//
//   g'  = 2Zg + g²  with  g = P + T,  |T| <= t
//   P'  = 2ZP + (P² up to degree D)
//   t'  = (2|Z| + 2‖P‖ + t) t + ‖P² above degree D‖,   ‖P‖ = Σ|p_k| >= sup|P|.
//
// The jump stops before t could move any pixel by more than MAX_SHIFT of a pixel
// (t over a lower bound of |P'(q)| on the disc, Σ again; see JumpPlan.shift for
// the views where there is none), and before any pixel of the view could have
// escaped. The bound covers truncation, in exact arithmetic;
// float64 rounding of the coefficients adds about n·1e-16 of the view, float32
// rounding in the shader is measured by scripts/gpu/certify.ts.
//
// Series approximation is due to K. I. Martin (2013) for the Mandelbrot set, and
// Cauchy-type truncation bounds appear in the 2018 "Notes on Mandelbrot set".
// docs/depth-free-zoom.md has the derivation, the measurements and the sources.

import type { ReferenceOrbit } from "./orbit";
import type { Trap } from "./attractor";
import type { Scaled } from "./fixedPoint";

// Degree of the polynomial evaluated by the shaders. A higher degree jumps a few
// more iterations and costs as many multiplications: 16 is on the flat part.
export const JUMP_DEGREE = 16;

// Largest displacement of a pixel, in pixels, the truncation may cause.
export const MAX_SHIFT = 1e-3;

// The quadratic term is dropped (into the bound t) while it is this much smaller
// than the linear one: coefficients of degree 2 and up do not exist yet, and a
// step costs one complex multiplication instead of a hundred and fifty.
const LINEAR_BELOW = 2 ** -44;

// The orbit of a boundary point expands. A view whose image has not even doubled in
// this many steps has nothing to show.
const STALL_STEPS = 20_000;

// The one exception is a passage through the critical point, which squares the
// image: a drop of this many factors of two in one step restarts the count.
const CRITICAL_DROP = 8;

// An image this much smaller than the view it came from, in factors of two, is
// falling into an attracting cycle. Following it would take ever more digits. A
// critical passage doubles the exponent once; this leaves room for two.
function lowestSize(log2Radius: number): number {
  return 3 * Math.min(0, log2Radius) - 1000;
}

// An iteration counts towards the colour origin (JumpPlan.colorOrigin) while the
// image of the view is smaller than COLOR_SIZE, fading out over the last
// COLOR_FADE factors of two.
export const COLOR_SIZE = 0.02;
export const COLOR_FADE = 6;

export type JumpStop =
  // Degree JUMP_DEGREE no longer describes the image to MAX_SHIFT pixels.
  | "degree"
  // Some pixel may escape on the next iteration.
  | "escape"
  // The whole view is inside the trap: proved interior.
  | "interior"
  // The image is not growing: interior too, but not proved.
  | "stalled";

export type JumpPlan = {
  // Iterations replaced by the polynomial.
  iterations: number;
  stop: JumpStop;
  // Z_n then the coefficients of q, q², …: (x, y) pairs, 2·(JUMP_DEGREE + 1), in units
  // of 2^exponent. The exponent is 0 but for views of the Mandelbrot set, which may be
  // back very close to 0 at that point.
  coefficients: Float64Array;
  exponent: number;
  // Certified effect of the truncation, in pixels. When `oneToOne`, no pixel is
  // displaced by more than this. Otherwise f^n could not be shown to be injective
  // on the view (it holds a critical point, or its image is too large for the
  // estimate), "displaced" has no uniform meaning, and this is the error on the
  // image relative to its size, times the size of the view in pixels.
  shift: number;
  oneToOne: boolean;
  // Certified bound on |w - (what the shader's polynomial gives)|.
  error: number;
  // Radius of the image of the view.
  size: number;
  // How many iterations the view spends being small: the depth, counted in
  // iterations. Real-valued and continuous in the zoom, so colours measured from
  // it neither jump nor wash out on the way down. 0 for shallow views.
  colorOrigin: number;
};

export type JumpRequest = {
  // log2 of the radius of the disc around Z_0 that holds every pixel.
  log2Radius: number;
  // The same radius in pixels.
  radiusPixels: number;
  // Radius of the view itself over the radius of the disc (1 when Z_0 is the
  // centre of the view). Only the colour origin depends on it.
  viewShare?: number;
  trap?: Trap | null;
};

function log2Of(value: Scaled): number {
  return value.mantissa === 0 ? -Infinity : Math.log2(Math.abs(value.mantissa)) + value.exponent;
}

// value / 2^log2Unit. Zero has no exponent of its own, and 0 · Infinity is NaN.
function inUnits(value: Scaled, log2Unit: number): number {
  return value.mantissa === 0 ? 0 : value.mantissa * 2 ** (value.exponent - log2Unit);
}

export function planJump(orbit: ReferenceOrbit, request: JumpRequest): JumpPlan {
  const D = JUMP_DEGREE;
  const { radiusPixels, viewShare = 1, trap = null } = request;

  // g(q) = 2^E · Σ c_k q^k, |g - …| <= 2^E · t. E carries the depth; the
  // coefficients themselves stay near one.
  let E = Math.floor(request.log2Radius);
  let re = new Float64Array(D + 1);
  let im = new Float64Array(D + 1);
  let nextRe = new Float64Array(D + 1);
  let nextIm = new Float64Array(D + 1);
  re[1] = 2 ** (request.log2Radius - E);
  let norm = re[1]; // ‖P‖ / 2^E
  let t = 0;
  let shift = 0;
  let oneToOne = true;
  let linear = true; // degree 1 only, so far

  let n = 0;
  let stop: JumpStop;
  let stallAt = STALL_STEPS;
  let stallSize = request.log2Radius;
  const lowest = lowestSize(request.log2Radius);

  let log2Size = Math.log2(norm) + E;
  const log2ColorSize = Math.log2(COLOR_SIZE / viewShare);
  let colorOrigin = 0;

  for (;;) {
    let zx = orbit.x[n];
    let zy = orbit.y[n];
    if (trap !== null) {
      const distance = Math.hypot(zx - trap.x, zy - trap.y);
      if (distance + (norm + t) * 2 ** E < trap.radius) {
        stop = "interior";
        break;
      }
    }

    // 2^E underflows to 0 at great depth, where g² is negligible, unless Z is
    // just as small: on a critical point both terms are computed in units of the
    // larger one.
    let nextE = E;
    const near = orbit.nearCritical.get(n);
    if (near !== undefined) {
      const common = Math.ceil(Math.max(E, log2Of(near.x), log2Of(near.y)));
      zx = inUnits(near.x, common);
      zy = inUnits(near.y, common);
      nextE = E + common;
    }
    const unit = 2 ** (2 * E - nextE);
    const z = Math.hypot(zx, zy);

    // One step of the Taylor model, into next*.
    if (linear && unit * norm > LINEAR_BELOW * 2 * z) {
      linear = false;
    }
    let nextNorm = 0;
    let nextT: number;
    let slope: number; // lower bound of |P'(q)| on the disc
    if (linear) {
      nextRe[1] = 2 * (zx * re[1] - zy * im[1]);
      nextIm[1] = 2 * (zx * im[1] + zy * re[1]);
      nextNorm = Math.hypot(nextRe[1], nextIm[1]);
      nextT = (2 * z + 2 * unit * norm + unit * t) * t + unit * norm * norm;
      slope = nextNorm;
    } else {
      let above = 0;
      slope = 0;
      for (let k = 1; k <= 2 * D; k++) {
        // Coefficient k of P², each unordered pair once.
        let sumRe = 0;
        let sumIm = 0;
        for (let i = Math.max(1, k - D), j = k - i; i < j; i++, j--) {
          sumRe += re[i] * re[j] - im[i] * im[j];
          sumIm += re[i] * im[j] + im[i] * re[j];
        }
        sumRe *= 2;
        sumIm *= 2;
        if (k % 2 === 0) {
          const h = k / 2;
          sumRe += re[h] * re[h] - im[h] * im[h];
          sumIm += 2 * re[h] * im[h];
        }
        if (k > D) {
          above += Math.hypot(sumRe, sumIm);
          continue;
        }
        nextRe[k] = 2 * (zx * re[k] - zy * im[k]) + unit * sumRe;
        nextIm[k] = 2 * (zx * im[k] + zy * re[k]) + unit * sumIm;
        const size = Math.hypot(nextRe[k], nextIm[k]);
        nextNorm += size;
        slope += k === 1 ? size : -k * size;
      }
      nextT = (2 * z + 2 * unit * norm + unit * t) * t + unit * above;
    }

    // Would the truncation still be invisible? In pixels when the map is
    // one-to-one on the view; as a share of the image when it folds it.
    const nextShift = (nextT / (slope > 0 ? slope : nextNorm)) * radiusPixels;
    if (nextShift > MAX_SHIFT) {
      stop = "degree";
      break;
    }

    // Could a pixel escape on the way?
    const nextLog2Size = Math.log2(nextNorm + nextT) + nextE;
    if (n + 1 >= orbit.length) {
      orbit.advance(nextLog2Size);
    }
    if (Math.hypot(orbit.x[n + 1], orbit.y[n + 1]) + (nextNorm + nextT) * 2 ** nextE > 2) {
      stop = "escape";
      break;
    }

    // The step stands.
    [re, nextRe] = [nextRe, re];
    [im, nextIm] = [nextIm, im];
    norm = nextNorm;
    t = nextT;
    E = nextE;
    shift = nextShift;
    oneToOne = slope > 0;
    n += 1;
    colorOrigin += Math.min(1, Math.max(0, (log2ColorSize - log2Size) / COLOR_FADE));
    const dropped = log2Size - nextLog2Size;
    log2Size = nextLog2Size;

    if (norm > 2 ** 40 || norm < 2 ** -40) {
      const by = Math.floor(Math.log2(norm));
      const factor = 2 ** -by;
      for (let k = 1; k <= D; k++) {
        re[k] *= factor;
        im[k] *= factor;
      }
      norm *= factor;
      t *= factor;
      E += by;
    }

    if (log2Size > stallSize + 1 || dropped > CRITICAL_DROP) {
      stallSize = log2Size;
      stallAt = n + STALL_STEPS;
    }
    // Written so that a NaN stops the loop too.
    if (n >= stallAt || !(log2Size > lowest)) {
      stop = "stalled";
      break;
    }
  }

  const unit = 2 ** E;
  const coefficients = new Float64Array(2 * (D + 1));
  coefficients[0] = orbit.x[n];
  coefficients[1] = orbit.y[n];
  for (let k = 1; k <= D; k++) {
    coefficients[2 * k] = re[k] * unit;
    coefficients[2 * k + 1] = im[k] * unit;
  }
  return {
    iterations: n,
    stop,
    coefficients,
    exponent: 0,
    shift,
    oneToOne,
    error: t * unit,
    size: norm * unit,
    colorOrigin,
  };
}
