// The parameter c of z² + c, to as many digits as asked for.
//
// For a Julia set c is what the user picked: a pair of float64s, exact as they
// are. For a zoom into the Mandelbrot set it is a point of its boundary that no
// float64 pair hits, a Misiurewicz point, defined by an equation and refined on
// demand.

import type { BigComplex } from "./fixedPoint";
import { fixedFromNumber, fixedToNumber, principalRoot, withBits } from "./fixedPoint";

export interface Parameter {
  // Rounded to float64: all the shaders and the error bounds need.
  readonly x: number;
  readonly y: number;
  // On a grid of exactly 2^-bits.
  at(bits: number): BigComplex;
}

export function float64Parameter(x: number, y: number): Parameter {
  return {
    x,
    y,
    at: (bits) => ({ x: fixedFromNumber(x, bits), y: fixedFromNumber(y, bits), bits }),
  };
}

function rounded(point: BigComplex, bits: number): BigComplex {
  if (point.bits <= bits) {
    return withBits(point, bits);
  }
  const extra = BigInt(point.bits - bits);
  return { x: point.x >> extra, y: point.y >> extra, bits };
}

function multiply(a: BigComplex, b: BigComplex): BigComplex {
  const bits = BigInt(a.bits);
  return {
    x: (a.x * b.x - a.y * b.y) >> bits,
    y: (a.x * b.y + a.y * b.x) >> bits,
    bits: a.bits,
  };
}

function divide(a: BigComplex, b: BigComplex): BigComplex {
  const bits = BigInt(a.bits);
  const norm = b.x * b.x + b.y * b.y;
  return {
    x: ((a.x * b.x + a.y * b.y) << bits) / norm,
    y: ((a.y * b.x - a.x * b.y) << bits) / norm,
    bits: a.bits,
  };
}

// A c for which the critical orbit 0 → c → c² + c → … lands exactly on the fixed
// point α = (1 - sqrt(1 - 4c)) / 2, from the other side: z_m = -α, where z_1 = c.
//
// Such points are branch points of the Mandelbrot set, dense in its boundary, and
// around each of them the set looks more and more like the Julia set of the same
// c, up to one fixed scale and rotation, the deeper the zoom (Tan Lei, Similarity
// between the Mandelbrot set and Julia sets, Comm. Math. Phys. 134, 1990).
export class MisiurewiczPoint implements Parameter {
  public readonly x: number;
  public readonly y: number;
  // Iterations before the critical orbit is at -α.
  public readonly preperiod: number;
  private known: BigComplex;
  private compared: SetSimilarity | undefined;

  // (x, y): an approximation good to about a float64, from findMisiurewicz.
  constructor(x: number, y: number, preperiod: number) {
    this.preperiod = preperiod;
    this.known = { x: fixedFromNumber(x, 64), y: fixedFromNumber(y, 64), bits: 64 };
    this.refine(160);
    this.x = fixedToNumber(this.known.x, this.known.bits);
    this.y = fixedToNumber(this.known.y, this.known.bits);
  }

  public at(bits: number): BigComplex {
    if (this.known.bits < bits + 16) {
      this.refine(bits + 64);
    }
    return rounded(this.known, bits);
  }

  // Newton's method on F(c) = z_m(c) + α(c). Each step doubles the digits; a last
  // one at full length cleans up.
  private refine(bits: number): void {
    // The derivative of z_m is large: that many bits are lost on the way.
    const work = bits + 4 * this.preperiod + 32;
    const one = 1n << BigInt(work);
    let c = rounded(this.known, work);
    const steps = Math.ceil(Math.log2(bits / 40)) + 2;
    for (let step = 0; step < steps; step++) {
      let z = c;
      let dz: BigComplex = { x: one, y: 0n, bits: work };
      for (let i = 1; i < this.preperiod; i++) {
        const product = multiply(z, dz);
        dz = { x: 2n * product.x + one, y: 2n * product.y, bits: work };
        const square = multiply(z, z);
        z = { x: square.x + c.x, y: square.y + c.y, bits: work };
      }
      // α = (1 - r) / 2 and dα/dc = 1 / r, r = sqrt(1 - 4c).
      const r = principalRoot({ x: one - 4n * c.x, y: -4n * c.y, bits: work });
      const slope = divide({ x: one, y: 0n, bits: work }, r);
      const move = divide(
        { x: z.x + ((one - r.x) >> 1n), y: z.y - (r.y >> 1n), bits: work },
        { x: dz.x + slope.x, y: dz.y + slope.y, bits: work },
      );
      c = { x: c.x - move.x, y: c.y - move.y, bits: work };
    }
    this.known = rounded(c, bits);
  }

  // How the Mandelbrot set around c compares with the Julia set of c around c.
  public get similarity(): SetSimilarity {
    this.compared ??= compareSets(this.x, this.y, this.preperiod);
    return this.compared;
  }
}

export type SetSimilarity = {
  // κ, the ratio between the two pictures: a point c + δ of the parameter plane
  // behaves like the point c + κδ of the Julia set. Size and angle.
  log2: number;
  angle: number;
  // How fast the likeness sets in: at a view height s the two differ by about
  // s · 2^strain of the view (log2).
  strain: number;
};

// With A_j = (f^j)'(c) and κ_n = Σ_{j<=n} 1/A_j, the orbits of the two pixels have
// moved by g_n = A_n κ_n δ and h_n = A_n κ δ, to first order, and κ_n → κ. To second
// order they part by the difference of their squares,
//
//   Σ_j (g_j² - h_j²) A_n / A_{j+1} = A_n κ δ · δ Σ_j A_j (κ_j² - κ²) / (2 Z_j κ),
//
// a fraction |δ|·Q of the picture. Q is large when some Z_j is close to 0: when c is
// next to a small copy of the Mandelbrot set, which has no counterpart in the Julia
// set. (That c itself differs by δ from pixel to pixel is part of g_n.)
function compareSets(x: number, y: number, preperiod: number): SetSimilarity {
  const alpha = alphaOf(x, y);
  type Step = { size: number; z: number; x: number; y: number };
  const steps: Step[] = [];
  let zx = x;
  let zy = y;
  // 1 / A_j, and κ_j.
  let ax = 1;
  let ay = 0;
  let kx = 1;
  let ky = 0;
  for (let j = 1; ; j++) {
    const inverse = Math.hypot(ax, ay);
    steps.push({ size: 1 / inverse, z: Math.hypot(zx, zy), x: kx, y: ky });
    if (inverse < 1e-18) {
      break;
    }
    const norm = 2 * (zx * zx + zy * zy);
    [ax, ay] = [(ax * zx + ay * zy) / norm, (ay * zx - ax * zy) / norm];
    kx += ax;
    ky += ay;
    if (j < preperiod) {
      [zx, zy] = [zx * zx - zy * zy + x, 2 * zx * zy + y];
    } else {
      // On the fixed point from here on: iterating would only drift off it.
      [zx, zy] = [alpha.x, alpha.y];
    }
  }
  const kappa = Math.hypot(kx, ky);
  let q = 0;
  for (const step of steps) {
    // |κ_j² - κ²| = |κ_j - κ| |κ_j + κ|
    const gap = Math.hypot(step.x - kx, step.y - ky) * Math.hypot(step.x + kx, step.y + ky);
    q += (step.size * gap) / (2 * step.z * kappa);
  }
  return { log2: Math.log2(kappa), angle: Math.atan2(ky, kx), strain: Math.log2(q) };
}

function alphaOf(cx: number, cy: number): { x: number; y: number } {
  const re = 1 - 4 * cx;
  const im = -4 * cy;
  const modulus = Math.hypot(re, im);
  const rx = Math.sqrt(Math.max(0, (modulus + re) / 2));
  const ry = Math.sign(im || 1) * Math.sqrt(Math.max(0, (modulus - re) / 2));
  return { x: (1 - rx) / 2, y: -ry / 2 };
}

// Starting points tried around the place asked for, and the longest preperiod.
const SEEDS = 60;
export const MAX_PREPERIOD = 1500;

// Points next to a small copy of the set are passed over: the likeness to a Julia
// set comes too late there (SetSimilarity.strain).
const MAX_STRAIN = 20;

// A Misiurewicz point within `radius` of (x, y), the nearest one found, or null:
// the place is inside the set, or outside it. In float64, for radii down to 1e-9.
export function findMisiurewicz(x: number, y: number, radius: number): MisiurewiczPoint | null {
  let best: { x: number; y: number; preperiod: number } | null = null;
  let bestDistance = radius;
  for (let seed = 0; seed < SEEDS; seed++) {
    // A spiral of seeds, densest in the middle.
    const r = radius * (seed / SEEDS);
    const angle = 2.4 * seed;
    const cx = x + r * Math.cos(angle);
    const cy = y + r * Math.sin(angle);
    let zx = cx;
    let zy = cy;
    let dx = 1;
    let dy = 0;
    let tried = 0.13;
    for (let m = 1; m < MAX_PREPERIOD && zx * zx + zy * zy < 16; m++) {
      // Once the disc has grown to ordinary size, some c in it sends the orbit
      // to -α: that is where Newton's method has something to find.
      const size = Math.hypot(dx, dy) * radius;
      if (size > 1e4) {
        break;
      }
      // Neighbouring m lead to the same few points: one try per half octave.
      if (size > 1.5 * tried) {
        tried = size;
        const root = newton(cx, cy, m);
        if (root !== null) {
          const distance = Math.hypot(root.x - x, root.y - y);
          if (distance < bestDistance && compareSets(root.x, root.y, m).strain < MAX_STRAIN) {
            best = { ...root, preperiod: m };
            bestDistance = distance;
          }
        }
      }
      [dx, dy] = [2 * (zx * dx - zy * dy) + 1, 2 * (zx * dy + zy * dx)];
      [zx, zy] = [zx * zx - zy * zy + cx, 2 * zx * zy + cy];
    }
    if (best !== null && bestDistance < r) {
      break;
    }
  }
  return best === null ? null : new MisiurewiczPoint(best.x, best.y, best.preperiod);
}

function newton(x: number, y: number, preperiod: number): { x: number; y: number } | null {
  let cx = x;
  let cy = y;
  for (let step = 0; step < 24; step++) {
    let zx = cx;
    let zy = cy;
    let dx = 1;
    let dy = 0;
    for (let i = 1; i < preperiod; i++) {
      [dx, dy] = [2 * (zx * dx - zy * dy) + 1, 2 * (zx * dy + zy * dx)];
      [zx, zy] = [zx * zx - zy * zy + cx, 2 * zx * zy + cy];
    }
    const alpha = alphaOf(cx, cy);
    // dα/dc = 1 / sqrt(1 - 4c) = 1 / (1 - 2α)
    const rx = 1 - 2 * alpha.x;
    const ry = -2 * alpha.y;
    const rr = rx * rx + ry * ry;
    dx += rx / rr;
    dy -= ry / rr;
    const fx = zx + alpha.x;
    const fy = zy + alpha.y;
    const norm = dx * dx + dy * dy;
    const mx = (fx * dx + fy * dy) / norm;
    const my = (fy * dx - fx * dy) / norm;
    cx -= mx;
    cy -= my;
    if (!Number.isFinite(cx + cy)) {
      return null;
    }
    if (Math.hypot(mx, my) < 1e-15 * (1 + Math.hypot(cx, cy))) {
      // α must repel, clearly: next to the main cardioid the spiral around it
      // would take for ever to open.
      return 2 * Math.hypot(alpha.x, alpha.y) > 1.01 ? { x: cx, y: cy } : null;
    }
  }
  return null;
}
