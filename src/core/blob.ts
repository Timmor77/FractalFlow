// A small disc of starting points, followed along the orbit of c0 as a polynomial.
//
// The parameter plane needs this twice: for the first iterations of a whole view
// (core/parameterJump.ts) and for the passages close to 0 (core/ladder.ts). Both are
// the image of a disc under z -> z² + c0 + δ, as a Taylor model: three polynomials,
//
//   g = P_0(x) + q P_1(x) + q² P_2(x),   |x| <= 1, |q| <= 1,
//
// and a number t that bounds everything left out, on the whole of both discs. In
// exact arithmetic the bound is a theorem; float64 rounds at 1e-16.
//
// The way along the orbit is made of three moves:
//  - in one go while the image is so small that the map is linear: from the beginning,
//    by bisection, or from one passage of the orbit close to 0 to the next
//    (core/criticalOrbit.ts);
//  - one step at a time once it is not;
//  - back to the start of the orbit when the whole image has come close to 0: from
//    w it goes on from c0 + w² + δ, next to c0 (rebasing, Zhuoran 2021). Around a
//    small copy of period p the orbit is therefore not needed much past p.

import type { CriticalOrbit } from "./criticalOrbit";
import { CLOSE, log2Abs, STRIDE } from "./criticalOrbit";

// Longest orbit followed.
export const MAX_ORBIT = 5_000_000;

// The image is followed linearly while it is this much smaller (log2) than its
// distance to 0. What that neglects is in the bound, and adds up to little more.
const LINEAR_MARGIN = 32;

// Coefficients this much smaller than the image are dropped, into the bound. The cost of
// a step goes with the square of the degree that is left.
const NEGLIGIBLE = 2 ** -44;

// The image starts again from the beginning of the orbit when it is this close to 0,
// provided float64 still tells its points apart from there (log2).
const REBASE_BELOW = -8;
const REBASE_RATIO = -22;

// Steps without the image growing, past which it is taken for an interior one. When it
// goes round a small copy it shrinks and grows with every turn: what must grow is then
// its size next to its distance to 0, from one passage to another. So many turns.
const PATIENCE = 3000;
const PATIENT_TURNS = 1200;

// Points of the disc where the slope of a folded image is looked at: the middle and two
// rings.
const SAMPLES = Float64Array.from({ length: 2 * 19 }, (_, j) => {
  const i = j >> 1;
  const [radius, turn] = i < 1 ? [0, 0] : i < 7 ? [0.35, i / 6] : [0.75, i / 12];
  return radius * (j % 2 === 0 ? Math.cos(2 * Math.PI * turn) : Math.sin(2 * Math.PI * turn));
});

// A polynomial of x with its current degree and Σ |coefficients|.
export type Part = { re: Float64Array; im: Float64Array; degree: number; norm: number };

export type BlobStop =
  | "degree" // the polynomial no longer describes the image
  | "escape" // some point may escape on the next iteration
  | "return" // the whole image is close to 0
  | "interior" // the orbit is attracted: proved interior
  | "stalled"; // the image does not grow

export type Seed = {
  // Of the four polynomials; -1 for none.
  degrees: readonly [number, number, number, number];
  // s, where the disc starts from: c0 + s + δ. In units of 2^exponent.
  parts?: { part: number; k: number; x: number; y: number }[];
  exponent?: number;
  // δ = R q or R x, and log2 R.
  drift: { part: number; k: number };
  log2Radius: number;
};

export type FollowOptions = {
  // Largest truncation, relative to the disc.
  tolerance: number;
  // Truncation and float32 rounding together: below this, further is better.
  enough: number;
  // Ends when the image is this close to 0 and its size at least 2^returnRatio of that
  // distance (log2 both). Never by default.
  returnBelow?: number;
  returnRatio?: number;
  // Iterations are counted as small while the image is below 2^smallBelow, fading out
  // over `smallFade` factors of two.
  smallBelow?: number;
  smallFade?: number;
};

export type Image = {
  iterations: number;
  // The image, Z_k included, in units of 2^exponent: (x, y) pairs.
  parts: Float64Array[];
  exponent: number;
  stop: BlobStop;
  // Bounds relative to the disc, or to the image when it is folded.
  truncation: number;
  rounding: number;
  folded: boolean;
  // Σ |coefficients| but the constant, and the truncation, in units of 2^exponent.
  size: number;
  error: number;
  smallIterations: number;
  // Times it went back to the beginning of the orbit.
  rebases: number;
};

function emptyParts(degrees: readonly number[]): Part[] {
  return degrees.map((degree) => ({
    re: new Float64Array(degree + 1),
    im: new Float64Array(degree + 1),
    degree: -1,
    norm: 0,
  }));
}

function clear(part: Part): void {
  part.re.fill(0);
  part.im.fill(0);
  part.degree = -1;
  part.norm = 0;
}

// out += factor · a · b, up to the degree out has room for. Returns a bound on the rest.
function addProduct(out: Part, a: Part, b: Part, factor: number): number {
  if (a.degree < 0 || b.degree < 0) {
    return 0;
  }
  const room = out.re.length - 1;
  const top = a.degree + b.degree;
  let above = 0;
  for (let k = 0; k <= top; k++) {
    let re = 0;
    let im = 0;
    for (let i = Math.max(0, k - b.degree); i <= Math.min(a.degree, k); i++) {
      const j = k - i;
      re += a.re[i] * b.re[j] - a.im[i] * b.im[j];
      im += a.re[i] * b.im[j] + a.im[i] * b.re[j];
    }
    if (k > room) {
      above += factor * Math.hypot(re, im);
    } else {
      out.re[k] += factor * re;
      out.im[k] += factor * im;
    }
  }
  out.degree = Math.max(out.degree, Math.min(room, top));
  return above;
}

// out += unit · (P_0 + q P_1 + q² P_2 + q³ P_3)². Returns a bound on the rest.
function square(parts: Part[], out: Part[], unit: number): number {
  const [p0, p1, p2, p3] = parts;
  return (
    addSquare(out[0], p0, unit) +
    addProduct(out[1], p0, p1, 2 * unit) +
    addSquare(out[2], p1, unit) +
    addProduct(out[2], p0, p2, 2 * unit) +
    addProduct(out[3], p0, p3, 2 * unit) +
    addProduct(out[3], p1, p2, 2 * unit) +
    // q⁴ and up
    unit * (2 * p1.norm * p3.norm + (p2.norm + p3.norm) ** 2)
  );
}

// out += factor · a², each unordered pair once.
function addSquare(out: Part, a: Part, factor: number): number {
  const room = out.re.length - 1;
  const { re, im, degree } = a;
  let above = 0;
  for (let k = 0; k <= 2 * degree; k++) {
    let x = 0;
    let y = 0;
    for (let i = Math.max(0, k - degree), j = k - i; i < j; i++, j--) {
      x += re[i] * re[j] - im[i] * im[j];
      y += re[i] * im[j] + im[i] * re[j];
    }
    x *= 2;
    y *= 2;
    if (k % 2 === 0) {
      const h = k / 2;
      x += re[h] * re[h] - im[h] * im[h];
      y += 2 * re[h] * im[h];
    }
    if (k > room) {
      above += factor * Math.hypot(x, y);
    } else {
      out.re[k] += factor * x;
      out.im[k] += factor * y;
    }
  }
  out.degree = Math.max(out.degree, Math.min(room, 2 * degree));
  return above;
}

class Blob {
  public parts: Part[];
  // In units of 2^e.
  public e = 0;
  public t = 0;
  // Σ |coefficients|, without and with the constant.
  public size = 0;
  public reach = 0;
  // Lower bound of |∂g/∂x| over the two discs; not positive when g may fold.
  public steepness = 0;
  private sampled = 0;

  constructor(degrees: readonly number[]) {
    this.parts = emptyParts(degrees);
  }

  // What an error on the image is to be measured against, to be read as a displacement
  // in the disc: the least slope. Where the image is folded in two there is a point of
  // slope 0, and no such thing: the least but one of a few samples then stands for the
  // rest. The size would not do. Around a small copy the edge of the disc is soon thrown
  // a thousand times further than the copy, which is what the picture is about.
  public get scale(): number {
    if (this.steepness > 0) {
      return this.steepness;
    }
    if (this.sampled === 0) {
      this.sampled = this.leastSlope() / 2;
    }
    return this.sampled;
  }

  // The least but one of the slopes at SAMPLES.
  private leastSlope(): number {
    const { re, im, degree } = this.parts[0];
    let least = Infinity;
    let second = Infinity;
    for (let i = 0; i < SAMPLES.length; i += 2) {
      const x = SAMPLES[i];
      const y = SAMPLES[i + 1];
      let sx = 0;
      let sy = 0;
      for (let k = degree; k >= 1; k--) {
        const nx = sx * x - sy * y + k * re[k];
        sy = sx * y + sy * x + k * im[k];
        sx = nx;
      }
      const size = sx * sx + sy * sy;
      if (size < least) {
        second = least;
        least = size;
      } else if (size < second) {
        second = size;
      }
    }
    return Math.sqrt(second);
  }

  public measure(): void {
    this.sampled = 0;
    let steepness = 0;
    let reach = 0;
    this.parts.forEach((part, i) => {
      part.norm = 0;
      for (let k = 0; k <= part.degree; k++) {
        const size = Math.hypot(part.re[k], part.im[k]);
        part.norm += size;
        steepness += i === 0 && k === 1 ? size : -k * size;
      }
      reach += part.norm;
    });
    this.steepness = steepness;
    this.reach = reach;
    this.size = reach - Math.hypot(this.parts[0].re[0], this.parts[0].im[0]);
  }

  // Drops the coefficients that no longer matter, into the bound.
  public trim(): void {
    for (const part of this.parts) {
      while (part.degree > 1) {
        const size = Math.hypot(part.re[part.degree], part.im[part.degree]);
        if (size > NEGLIGIBLE * this.size) {
          break;
        }
        this.t += size;
        part.degree -= 1;
      }
    }
  }

  // Back to coefficients of order one, when they have gone far from it.
  public rescale(): void {
    if (!(this.reach > 2 ** 40 || this.reach < 2 ** -40)) {
      return;
    }
    const by = Math.floor(Math.log2(this.reach));
    const factor = 2 ** -by;
    for (const part of this.parts) {
      for (let k = 0; k <= part.degree; k++) {
        part.re[k] *= factor;
        part.im[k] *= factor;
      }
      part.norm *= factor;
    }
    this.size *= factor;
    this.reach *= factor;
    this.steepness *= factor;
    this.sampled *= factor;
    this.t *= factor;
    this.e += by;
  }

  public copy(from: Blob): void {
    from.parts.forEach((part, i) => {
      const to = this.parts[i];
      to.re.set(part.re);
      to.im.set(part.im);
      to.degree = part.degree;
      to.norm = part.norm;
    });
    this.e = from.e;
    this.t = from.t;
    this.size = from.size;
    this.reach = from.reach;
    this.steepness = from.steepness;
    this.sampled = from.sampled;
  }
}

// Z_n in units of 2^exponent.
export function pointIn(orbit: CriticalOrbit, n: number, exponent: number): [number, number] {
  const near = orbit.near(n);
  if (near !== undefined) {
    return [
      near.x.mantissa === 0 ? 0 : near.x.mantissa * 2 ** (near.x.exponent - exponent),
      near.y.mantissa === 0 ? 0 : near.y.mantissa * 2 ** (near.y.exponent - exponent),
    ];
  }
  // In two steps: 2^-exponent may overflow while the product does not.
  const half = Math.trunc(exponent / 2);
  const scale = (value: number): number => value * 2 ** -half * 2 ** (half - exponent);
  return [scale(orbit.orbit.x[n]), scale(orbit.orbit.y[n])];
}

// Takes the image from the n-th point of the orbit to its next passage close to 0, as
// long as it stays linear on the way. Returns the number of steps, 0 when it cannot.
function leap(
  orbit: CriticalOrbit,
  blob: Blob,
  n: number,
  limit: number,
  drift: Seed["drift"],
  log2Radius: number,
): number {
  const log2Reach = Math.log2(blob.reach + blob.t) + blob.e;
  const spread = Math.log2(blob.reach / blob.size);
  // Far too large already? (The bound below needs the derivatives, which take a while.)
  if (!(log2Reach - CLOSE < -LINEAR_MARGIN - spread)) {
    return 0;
  }
  const next = orbit.nextClose(n, limit);
  if (next === null || next.n - n < 2 * STRIDE) {
    return 0;
  }
  const { a, d } = orbit.derivatives(n);
  const log2A = log2Abs(a);
  const largest = Math.max(
    log2Reach + next.largestA - log2A,
    log2Radius + Math.max(next.largestD, log2Abs(d) + next.largestA - log2A),
  );
  if (!(largest + 1 - CLOSE < -LINEAR_MARGIN - spread)) {
    return 0;
  }
  // g -> (A_m / A_n) g + (D_m - (A_m / A_n) D_n) δ
  const size = a.x * a.x + a.y * a.y;
  const fx = (next.a.x * a.x + next.a.y * a.y) / size;
  const fy = (next.a.y * a.x - next.a.x * a.y) / size;
  const fe = next.a.e - a.e;
  const e = Math.floor(log2Reach + Math.log2(Math.hypot(fx, fy)) + fe);
  const scale = 2 ** (blob.e + fe - e);
  for (const part of blob.parts) {
    for (let k = 0; k <= part.degree; k++) {
      const re = part.re[k];
      const im = part.im[k];
      part.re[k] = (re * fx - im * fy) * scale;
      part.im[k] = (re * fy + im * fx) * scale;
    }
  }
  const slot = blob.parts[drift.part];
  const unitD = 2 ** (next.d.e + log2Radius - e);
  const unitF = 2 ** (d.e + fe + log2Radius - e);
  slot.re[drift.k] += next.d.x * unitD - (d.x * fx - d.y * fy) * unitF;
  slot.im[drift.k] += next.d.y * unitD - (d.x * fy + d.y * fx) * unitF;
  slot.degree = Math.max(slot.degree, drift.k);
  blob.e = e;
  blob.t *= Math.hypot(fx, fy) * scale;
  blob.measure();
  // What the linear map leaves out, relative to the image: Σ |g_j| / |2 Z_j|.
  blob.t += blob.reach * (next.n - n) * 2 ** (largest + 1 - CLOSE);
  return next.n - n;
}

export function follow(orbit: CriticalOrbit, seed: Seed, options: FollowOptions): Image {
  const { degrees, drift, log2Radius } = seed;
  const { tolerance, enough, returnBelow = -Infinity, returnRatio = 0 } = options;
  const { smallBelow = -Infinity, smallFade = 1 } = options;

  // Where the image starts from, next to c0 + δ.
  let start = new Blob(degrees);
  start.e = seed.exponent ?? 0;
  for (const { part, k, x, y } of seed.parts ?? []) {
    start.parts[part].re[k] += x;
    start.parts[part].im[k] += y;
    start.parts[part].degree = Math.max(start.parts[part].degree, k);
  }
  start.measure();

  let now = new Blob(degrees);
  let next = new Blob(degrees);

  let iterations = 0;
  let smallIterations = 0;

  // When it is given up, unless it has grown by then.
  let stallAt = PATIENCE;
  let stallSize = -Infinity;
  // The longest way between two passages close to 0, the largest size next to the
  // distance to 0 at one of them, and how many there have been since.
  let turn = 0;
  let lastClose = 0;
  let closest = -Infinity;
  let turns = 0;

  // The best place to stop so far, with Z_n included in the constant.
  const kept = new Blob(degrees);
  let best: {
    cost: number;
    iterations: number;
    smallIterations: number;
    truncation: number;
    rounding: number;
    rebases: number;
  } | null = null;
  let rebases = 0;
  let stop: BlobStop | "rebase";

  // Another passage close to 0, with the image that large next to its distance (log2).
  const passed = (ratio: number): void => {
    turn = Math.max(turn, iterations - lastClose);
    lastClose = iterations;
    stallSize = -Infinity;
    stallAt = iterations + PATIENCE + 2 * turn;
    if (ratio > closest + 1) {
      closest = ratio;
      turns = 0;
    } else {
      turns += 1;
    }
  };

  for (;;) {
    // --- Along the orbit in one go, while everything is linear ---
    const log2S =
      start.reach + start.t > 0 ? Math.log2(start.reach + start.t) + start.e : -Infinity;
    // The part common to all points may be much larger than what tells them apart, and
    // it is the latter that errors are measured against.
    const spread = start.reach > start.size ? Math.log2(start.reach / start.size) : 0;
    const margin = LINEAR_MARGIN + (Number.isFinite(spread) ? spread : 0);
    let n = orbit.linearUntil(log2S, log2Radius, margin, MAX_ORBIT);
    const { a, d, sumA, sumD } = orbit.at(n);
    const log2A = log2Abs(a);
    now.e = Math.floor(Math.max(log2A + log2S, log2Abs(d) + log2Radius));
    const fa = 2 ** (a.e + start.e - now.e);
    const fd = 2 ** (d.e + log2Radius - now.e);
    start.parts.forEach((from, i) => {
      const to = now.parts[i];
      clear(to);
      for (let k = 0; k <= from.degree; k++) {
        to.re[k] = (a.x * from.re[k] - a.y * from.im[k]) * fa;
        to.im[k] = (a.x * from.im[k] + a.y * from.re[k]) * fa;
      }
      to.degree = from.degree;
    });
    const drifting = now.parts[drift.part];
    drifting.re[drift.k] += d.x * fd;
    drifting.im[drift.k] += d.y * fd;
    drifting.degree = Math.max(drifting.degree, drift.k);
    // Σ |g_j|² |A_n / A_{j+1}|, with |g_j| <= |A_j| S + |D_j| R, (a + b)² <= 2a² + 2b².
    now.t = start.t > 0 ? Math.hypot(a.x, a.y) * start.t * fa : 0;
    if (n > 0) {
      now.t += 2 * 2 ** (sumD + 2 * log2Radius + log2A - now.e);
      if (log2S > -Infinity) {
        now.t += 2 * 2 ** (sumA + 2 * log2S + log2A - now.e);
      }
    }
    now.measure();
    iterations += n;
    smallIterations += n;

    // --- One step at a time ---
    for (;;) {
      // Z = (zx + i zy) · 2^ze
      let zx = orbit.orbit.x[n];
      let zy = orbit.orbit.y[n];
      let ze = 0;
      let nextE = now.e;
      const near = orbit.near(n);
      if (near !== undefined) {
        ze = Math.max(near.x.exponent, near.y.exponent) + 60;
        zx = near.x.mantissa * 2 ** (near.x.exponent - ze);
        zy = near.y.mantissa * 2 ** (near.y.exponent - ze);
        nextE = Math.max(now.e + Math.max(now.e, ze), Math.floor(log2Radius));
      }

      // How far from 0 the image reaches, and how large it is next to that.
      const [px, py] = pointIn(orbit, n, now.e);
      const p0 = now.parts[0];
      const log2Z = Math.log2(Math.hypot(px, py)) + now.e;
      const center = Math.hypot(px + p0.re[0], py + p0.im[0]);
      const away = center + now.size + now.t;
      const log2Away = Math.log2(away) + now.e;
      const log2Size = Math.log2(now.size + now.t) + now.e;

      const truncation = now.t / now.scale;
      const rounding = (away * 2 ** -23) / now.scale;
      const cost = Math.max(enough, truncation + rounding);
      if (best === null || cost <= best.cost) {
        best = { cost, iterations, smallIterations, truncation, rounding, rebases };
        kept.copy(now);
        kept.parts[0].re[0] += px;
        kept.parts[0].im[0] += py;
        kept.parts[0].degree = Math.max(0, kept.parts[0].degree);
      }

      const ratio = log2Size - log2Away;
      if (iterations > 0 && log2Away < returnBelow && ratio > returnRatio) {
        stop = "return";
        break;
      }
      // Also when it has drifted from the orbit by more than its distance to 0: the
      // two have nothing to do with each other any more.
      const drifted = away < Math.hypot(p0.re[0], p0.im[0]);
      if (n > 0 && (drifted || (log2Away < REBASE_BELOW && ratio > REBASE_RATIO))) {
        p0.re[0] += px;
        p0.im[0] += py;
        p0.degree = Math.max(0, p0.degree);
        now.measure();
        passed(ratio);
        stop = turns > PATIENT_TURNS ? "stalled" : "rebase";
        break;
      }

      if (log2Z < CLOSE) {
        passed(ratio);
      } else if (turn > 2 * STRIDE) {
        // On to the next passage, if it is one more of a series.
        const steps = leap(orbit, now, n, n + 2 * turn, drift, log2Radius);
        if (steps > 0) {
          n += steps;
          iterations += steps;
          smallIterations += steps;
          continue;
        }
      }

      // g' = 2 Z g + g² + δ, in units of 2^nextE.
      const linear = 2 ** (1 + ze + now.e - nextE);
      const unit = 2 ** (2 * now.e - nextE);
      now.parts.forEach(({ re, im, degree }, i) => {
        const to = next.parts[i];
        clear(to);
        for (let k = 0; k <= degree; k++) {
          to.re[k] = linear * (zx * re[k] - zy * im[k]);
          to.im[k] = linear * (zx * im[k] + zy * re[k]);
        }
        to.degree = degree;
      });
      const lost = square(now.parts, next.parts, unit);
      const slot = next.parts[drift.part];
      slot.re[drift.k] += 2 ** (log2Radius - nextE);
      slot.degree = Math.max(slot.degree, drift.k);
      // |2 (Z + g)|, from the distance of the image to 0 rather than from |Z| + |g|: the
      // two can be close to opposite. (Written so as not to overflow at great depth.)
      const steep =
        now.e < -500
          ? linear * Math.hypot(zx, zy) + 2 * unit * now.reach
          : 2 * unit * (center + now.size);
      next.t = (steep + unit * now.t) * now.t + lost;
      next.e = nextE;
      next.measure();
      next.trim();

      if (!(next.t <= tolerance * next.scale)) {
        stop = "degree";
        break;
      }
      if (n + 1 >= orbit.length && (orbit.length >= MAX_ORBIT || !orbit.advance())) {
        stop = orbit.escaped ? "escape" : orbit.attracted ? "interior" : "stalled";
        break;
      }
      const [nx, ny] = pointIn(orbit, n + 1, 0);
      const wide = 2 ** nextE;
      const furthest =
        Math.hypot(nx + next.parts[0].re[0] * wide, ny + next.parts[0].im[0] * wide) +
        (next.size + next.t) * wide;
      if (furthest > 2) {
        stop = "escape";
        break;
      }

      [now, next] = [next, now];
      now.rescale();
      n += 1;
      iterations += 1;
      smallIterations += Math.min(1, Math.max(0, (smallBelow - log2Size) / smallFade));

      const grown = Math.log2(now.size) + now.e;
      if (grown > stallSize + 1) {
        stallSize = grown;
        stallAt = iterations + PATIENCE + 2 * turn;
      }
      if (iterations >= stallAt || turns > PATIENT_TURNS) {
        stop = "stalled";
        break;
      }
    }
    if (stop !== "rebase") {
      break;
    }

    // --- Close to 0: from w to w², next to the beginning of the orbit ---
    for (const part of next.parts) {
      clear(part);
    }
    next.t = (2 * now.reach + now.t) * now.t + square(now.parts, next.parts, 1);
    next.e = 2 * now.e;
    next.measure();
    next.trim();
    if (!(next.t <= tolerance * next.scale)) {
      stop = "degree";
      break;
    }
    next.rescale();
    [start, next] = [next, start];
    iterations += 1;
    smallIterations += 1;
    rebases += 1;
  }

  // Everything in one unit, of the size of the largest part.
  const { truncation, rounding } = best;
  kept.measure();
  const exponent = Math.ceil(Math.log2(kept.reach)) + kept.e;
  const factor = 2 ** (kept.e - exponent);
  return {
    iterations: best.iterations,
    parts: kept.parts.map(({ re, im, degree }) => {
      const out = new Float64Array(2 * re.length);
      for (let k = 0; k <= degree; k++) {
        out[2 * k] = re[k] * factor;
        out[2 * k + 1] = im[k] * factor;
      }
      return out;
    }),
    exponent,
    stop,
    truncation,
    rounding,
    folded: !(kept.steepness > 0),
    size: kept.size * factor,
    error: kept.t * factor,
    smallIterations: best.smallIterations,
    rebases: best.rebases,
  };
}
