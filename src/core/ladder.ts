// The Mandelbrot set at any point and any depth, small copies included: the ladder.
//
// A deep view follows the orbit of its centre c0 for thousands of iterations as one
// small blob, and the jump sums them up in one polynomial (core/parameterJump.ts).
// What makes the Mandelbrot set harder than a Julia set comes after that. Next to a
// small copy of the set of period p, z_p comes back so close to 0 that squaring it
// wipes out what float32 knows of it: |z_p| ~ 1e-500 in a view 1e-1000 high. And it
// goes on like that, period after period.
//
// But a pixel that comes back to w, close to 0, does something simple next. It starts
// again from c0 + w² + δ, δ its place in the view: next to c0, where the orbit is
// known, and to first order where the point c0 + w² + κδ would, κ a constant (Tan Lei's
// similarity again, see core/parameter.ts). So, once and for all, for every scale
// r = 2^-8, 2^-12, 2^-16, … down to the size of the view, let
//
//   F_r(x, q) = z_k   for   z_0 = c0 + r·x + (1 - κ) R·q,   |x| <= 1, |q| <= 1,
//
// with k as large as a polynomial of degree 15 in x can describe it, and what is left
// of q, which is tiny, to third order. These are the rungs of the ladder. A pixel at
// w picks the rung of s = w² + κδ, evaluates its polynomial at x = s / r, and is k + 1
// iterations further: at a scale where float32 is enough, or close to 0 again, where
// it takes the next rung. One polynomial for a passage near 0, whether it takes ten
// iterations or ten million.
//
// Known relatives: perturbation with rebasing and bilinear approximation (Zhuoran,
// 2021-22) steps through a tree of linear maps valid to one relative precision; here
// each rung is a polynomial that goes all the way to where the map stops being simple,
// and there is nothing to search. NanoMB2 (knighty) has one bivariate polynomial per
// small copy in a chain.
//
// Deep in a small copy a rung is linear in w² and leads from 0 back to 0: the first
// return map w -> A w² + Z_p + D δ. In the unit 1/A it reads u -> u² + C(δ), the
// Mandelbrot set again (Douady and Hubbard's renormalisation, 1985; Imagina and
// FractalShark iterate it too). The shaders run it at the speed of the original. This
// is `core` below.
//
// Every truncation is bounded as in core/jump.ts, on the whole of both discs.

import type { CriticalOrbit, ScaledComplex } from "./criticalOrbit";
import { log2Abs } from "./criticalOrbit";
import type { BigComplex } from "./fixedPoint";
import { offsetInUnits } from "./fixedPoint";
import type { BlobStop, Image, Waypoint } from "./blob";
import { follow, pointIn } from "./blob";

// Degrees in x of the coefficients of 1, q, q² and q³. Odd, so that they fill vec4s.
export const RUNG_DEGREES = [15, 7, 3, 1] as const;

// Scales of |s|: the first rung serves up to 2^FIRST_RUNG, each next one a range
// 2^RUNG_STEP times smaller. A pixel therefore finds itself between 1/16 and 1 of the
// disc of its rung.
export const FIRST_RUNG = -8;
export const RUNG_STEP = 4;

// Truncation allowed on a rung, relative to the radius of its disc, and the sum of
// truncation and rounding that is good enough: as much as the argument of the rung
// is rounded anyway.
const TOLERANCE = 2 ** -14;
const ENOUGH = 2 ** -20;

// A return close to 0 ends a rung: the next one is where it goes on. How close, and
// how large the image at least is next to its distance to 0 (log2).
const RETURN_BELOW = -4;
const RETURN_RATIO = -1.5;

// While the view is this much smaller than the disc of a rung (log2), its size is left
// out: q would not change the last digit of a float32, nor of many more.
const POINT_LIKE = -60;
const NOTHING = RUNG_DEGREES.slice(1).map((degree) => new Float64Array(2 * (degree + 1)));

// 2^exponent · (P_0(x) + q P_1(x) + q² P_2(x) + q³ P_3(x)), the constant of P_0 being Z_k.
export type Rung = {
  // Iterations from w to the end of the rung: k + 1.
  iterations: number;
  exponent: number;
  // Coefficients of the four polynomials, (x, y) pairs, RUNG_DEGREES[i] + 1 of them.
  parts: Float64Array[];
  stop: BlobStop;
  // Certified truncation, relative to the disc.
  error: number;
  // True when it follows the orbit of c0 from beginning to end.
  direct: boolean;
  // log2 of the radius R it was made for: its q is δ / R.
  log2Radius: number;
};

// A rung, and where the next one may go on from.
type Step = { rung: Rung; waypoint: Waypoint | null };

// The first return map of a small copy, u -> u² + C with u = w · unit and
// C = (cx + i cy) + scale · δ.
export type Core = {
  period: number;
  // u = w · (x + iy) · 2^e
  unit: ScaledComplex;
  cx: number;
  cy: number;
  scale: ScaledComplex;
};

export type Ladder = {
  // c0
  start: BigComplex;
  // log2 of the largest radius R of the view they serve.
  log2Radius: number;
  // Whether the lower rungs were left out.
  short: boolean;
  // s = w² + κ δ
  kappa: ScaledComplex;
  rungs: Rung[];
  core: Core | null;
};

// While they follow the orbit of c0, all rungs are one and the same power series in s,
// each cut where it is no longer good enough on its own disc. So one walk along the orbit
// makes them all: a rung goes on from where the one above it stopped, with a disc 16
// times smaller, instead of from the beginning.
function buildRung(
  orbit: CriticalOrbit,
  log2S: number,
  log2R: number,
  kappa: ScaledComplex,
  bound: number,
  above: Waypoint | null,
): Step {
  // s = r x - κ R q, then δ = R q.
  const exponent = Math.floor(log2S);
  const share = 2 ** (kappa.e + log2R - exponent);
  const pointLike = log2Abs(kappa) + log2R - log2S < POINT_LIKE;
  const from = (waypoint: Waypoint | null): Image =>
    follow(
      orbit,
      {
        degrees: pointLike ? [RUNG_DEGREES[0], -1, -1, -1] : RUNG_DEGREES,
        parts: [
          { part: 0, k: 1, x: 2 ** (log2S - exponent), y: 0 },
          ...(pointLike ? [] : [{ part: 1, k: 0, x: -kappa.x * share, y: -kappa.y * share }]),
        ],
        exponent,
        drift: { part: pointLike ? 0 : 1, k: 0 },
        log2Radius: pointLike ? -Infinity : log2R,
      },
      {
        tolerance: TOLERANCE,
        enough: ENOUGH,
        returnBelow: RETURN_BELOW,
        returnRatio: RETURN_RATIO,
        bound,
        from: waypoint === null ? undefined : { waypoint, shrink: 2 ** -RUNG_STEP },
      },
    );
  // (Its size has to be there from the beginning.)
  const alike = above !== null && above.blob.parts[1].re.length > 0 === !pointLike;
  let image = from(alike ? above : null);
  if (alike && image.truncation > ENOUGH) {
    // What does not shrink with the disc has added up.
    const afresh = from(null);
    image = afresh.truncation < image.truncation ? afresh : image;
  }
  return {
    rung: {
      iterations: image.iterations + 1,
      exponent: image.exponent,
      parts: pointLike ? [image.parts[0], ...NOTHING] : image.parts,
      stop: image.stop,
      error: image.truncation,
      direct: image.rebases === 0,
      log2Radius: log2R,
    },
    waypoint: image.waypoint,
  };
}

// κ = D / A, the derivatives along the orbit of c0 itself: as far as the view is still a
// small blob, through every return to 0 but the last, the one that its image covers.
// (In a copy of a copy, the first return is not the one that counts.) Followed as a
// disc of values of s so small that it changes nothing, next to the view itself.
const PROBE = -40;

function ratioFor(orbit: CriticalOrbit, log2R: number): ScaledComplex {
  const exponent = Math.floor(log2R) + PROBE;
  const image = follow(
    orbit,
    {
      degrees: [2, 1, 1, 1],
      parts: [{ part: 0, k: 1, x: 1, y: 0 }],
      exponent,
      drift: { part: 1, k: 0 },
      log2Radius: log2R,
    },
    {
      tolerance: Infinity,
      enough: Infinity,
      returnBelow: RETURN_BELOW,
      returnRatio: RETURN_RATIO,
    },
  );
  const [ax, ay] = image.parts[0].subarray(2, 4);
  const [dx, dy] = image.parts[1];
  const size = ax * ax + ay * ay;
  const share = 2 ** (exponent - log2R);
  return {
    x: ((dx * ax + dy * ay) / size) * share,
    y: ((dy * ax - dx * ay) / size) * share,
    e: 0,
  };
}

// A rung made for one view serves another one if what they do not share is this much
// smaller than its disc (log2).
const REUSE_MARGIN = 30;

// Scale of the last rung of a short ladder (log2).
const SHORT_LADDER = -72;

// The rungs a view of radius 2^log2R around c0 needs. Zooming in changes next to
// nothing to the upper ones, which may come from the ladder before: they were certified
// for a larger view around nearly the same point.
//
// `short` leaves out the lower ones, for a view whose pixels are far from 0 when the
// first polynomial hands them over. They come close to 0 again, but only by chance: one
// in 2^64 would miss those. `bound`: see CriticalOrbit.
export function buildLadder(
  orbit: CriticalOrbit,
  log2R: number,
  before?: Ladder,
  short = false,
  bound = orbit.bound,
): Ladder {
  const kappa = ratioFor(orbit, log2R);
  // How far the two views are from each other, in units of κδ.
  let apart = Infinity;
  if (before !== undefined && before.log2Radius >= log2R) {
    const { x, y } = offsetInUnits(orbit.start, before.start, before.log2Radius);
    const distance = Math.log2(Math.hypot(x, y)) + before.log2Radius;
    const turned = Math.hypot(kappa.x - before.kappa.x, kappa.y - before.kappa.y);
    apart = Math.max(distance + log2Abs(kappa), Math.log2(turned) + before.log2Radius);
  }
  const rungs: Rung[] = [];
  // Where the rung above stopped, on the orbit of c0.
  let waypoint: Waypoint | null = null;
  const smallest = Math.max(log2Abs(kappa) + log2R, short ? SHORT_LADDER : -Infinity);
  const last = Math.max(1, Math.ceil((FIRST_RUNG - smallest) / RUNG_STEP));
  for (let j = 0; j <= last; j++) {
    const log2S = FIRST_RUNG - RUNG_STEP * j;
    const known = log2S > apart + REUSE_MARGIN ? before?.rungs[j] : undefined;
    if (known !== undefined) {
      rungs.push(known);
      continue;
    }
    const step = buildRung(orbit, log2S, log2R, kappa, bound, waypoint);
    rungs.push(step.rung);
    ({ waypoint } = step);
  }
  const core = findCore(orbit, rungs, log2R);
  return { start: orbit.start, log2Radius: log2R, short, kappa, rungs, core };
}

// Largest |u| the first return map is used at, and how far from quadratic it may be
// there (both log2).
const CORE_REACH = 1;
const CORE_ERROR = -23;

// The deepest small copy that the view sees from its own scale.
function findCore(orbit: CriticalOrbit, rungs: Rung[], log2R: number): Core | null {
  let previous = -1;
  for (let j = rungs.length - 1; j >= 0; j--) {
    const { stop, iterations, direct } = rungs[j];
    if (!direct || stop !== "return" || iterations === previous) {
      continue;
    }
    previous = iterations;
    const n = iterations - 1;
    const { a, d, worstA, worstD } = orbit.derivatives(n);
    const log2A = log2Abs(a);
    const reach = 2 * CORE_REACH - 2 * log2A;
    if (Math.max(worstA + reach, worstD + log2R) > CORE_ERROR) {
      continue;
    }
    // C = A Z + A D δ
    const zUnit = Math.floor(-log2A);
    const [zx, zy] = pointIn(orbit, n, zUnit);
    const fa = 2 ** (a.e + zUnit);
    const cx = (a.x * zx - a.y * zy) * fa;
    const cy = (a.x * zy + a.y * zx) * fa;
    const scale = {
      x: a.x * d.x - a.y * d.y,
      y: a.x * d.y + a.y * d.x,
      e: a.e + d.e,
    };
    // Is it in the view, or the view in it?
    if (Math.hypot(cx, cy) - 2 ** (log2Abs(scale) + log2R) < 4) {
      return { period: iterations, unit: a, cx, cy, scale };
    }
  }
  return null;
}

// --- For the shaders ---

// Layout of a rung, in vec4s: iterations (high, low part), exponent, 0; then the
// coefficients of its four polynomials, two per vec4, 0 where one is missing.
export const RUNG_VEC4S = RUNG_DEGREES.reduce<number>((sum, d) => sum + Math.ceil((d + 1) / 2), 1);
export const ITERATION_SPLIT = 4096;

export function packRungs({ rungs, log2Radius }: Ladder): Float32Array {
  const floats = new Float32Array(rungs.length * RUNG_VEC4S * 4);
  rungs.forEach((rung, j) => {
    // q is that of the ladder, not that of the view the rung was made for.
    const share = 2 ** (log2Radius - rung.log2Radius);
    let at = j * RUNG_VEC4S * 4;
    floats[at] = Math.floor(rung.iterations / ITERATION_SPLIT);
    floats[at + 1] = rung.iterations % ITERATION_SPLIT;
    floats[at + 2] = rung.exponent;
    at += 4;
    let scale = 1;
    for (const part of rung.parts) {
      for (let i = 0; i < part.length; i++) {
        floats[at + i] = part[i] * scale;
      }
      scale *= share;
      at += 4 * Math.ceil(part.length / 4);
    }
  });
  return floats;
}
