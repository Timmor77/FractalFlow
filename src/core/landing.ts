// Finding a point of the Julia set inside a view, to any number of digits.
//
// A dive needs a target with structure at every depth, hence a point of the
// Julia set itself, known to as many digits as the dive is deep. The inverse
// map z = ±sqrt(w - c) provides both: it keeps the Julia set in itself, and it
// CONTRACTS errors, by |2z| at each step. So start from a rough point of the
// Julia set, pull it back along any sequence of signs, and every step adds
// digits. The sequence of signs is the itinerary of the point, that is, the
// scenery of the dive.
//
// To land inside a given view, use the jump: f^n maps the view onto a sizeable
// patch of the plane. Find a preimage of our point in that patch, then pull it
// back n more times along the orbit of the view.

import type { BigComplex } from "./fixedPoint";
import { fixedFromNumber, fixedToNumber, integerSqrt, offsetInUnits, withBits } from "./fixedPoint";
import { findTrap } from "./attractor";
import { planJump } from "./jump";
import { ReferenceOrbit } from "./orbit";

// Bits kept in reserve below the depth asked for.
const RESERVE_BITS = 80;

// The search for a preimage inside the patch stops at this many generations:
// 2^14 points, finer than the smallest patch a jump ends on.
const SEARCH_DEPTH = 14;

type Point = { x: number; y: number };

// The square root of w with a non-negative real part, on the grid of w.
function principalRoot(w: BigComplex): BigComplex {
  const bits = BigInt(w.bits);
  const modulus = integerSqrt(w.x * w.x + w.y * w.y);
  const ax = w.x < 0n ? -w.x : w.x;
  const s = integerSqrt(((modulus + ax) << bits) >> 1n);
  if (s === 0n) {
    return { x: 0n, y: 0n, bits: w.bits };
  }
  const t = (w.y << bits) / (2n * s);
  return w.x >= 0n
    ? { x: s, y: t, bits: w.bits }
    : { x: t < 0n ? -t : t, y: w.y < 0n ? -s : s, bits: w.bits };
}

// A point pulled back step by step, on a grid that follows the precision gained.
class Pullback {
  public point: BigComplex;
  // Bits of `point` that are right. The seed is a float64.
  private accurate = 48;
  private readonly cx: number;
  private readonly cy: number;

  constructor(start: Point, cx: number, cy: number) {
    const bits = 96;
    this.point = { x: fixedFromNumber(start.x, bits), y: fixedFromNumber(start.y, bits), bits };
    this.cx = cx;
    this.cy = cy;
  }

  public get digits(): number {
    return this.accurate;
  }

  public get approximate(): Point {
    const { x, y, bits } = this.point;
    return { x: fixedToNumber(x, bits), y: fixedToNumber(y, bits) };
  }

  // One step back, to the preimage on the side of `towards`.
  public step(towards: Point): void {
    const bits = Math.max(this.point.bits, Math.ceil(this.accurate) + 24);
    const w = withBits(this.point, bits);
    const root = principalRoot({
      x: w.x - fixedFromNumber(this.cx, bits),
      y: w.y - fixedFromNumber(this.cy, bits),
      bits,
    });
    const x = fixedToNumber(root.x, bits);
    const y = fixedToNumber(root.y, bits);
    const flip = x * towards.x + y * towards.y < 0;
    this.point = flip ? { x: -root.x, y: -root.y, bits } : root;
    // An error e on w becomes e / |2z| on z.
    this.accurate += Math.log2(2 * Math.hypot(x, y));
  }
}

// (1 - sqrt(1 - 4c)) / 2, the fixed point the set winds around, when it is
// repelling; otherwise the other one, which always is (or is parabolic).
function repellingFixedPoint(cx: number, cy: number): Point {
  const re = 1 - 4 * cx;
  const im = -4 * cy;
  const modulus = Math.hypot(re, im);
  const rootRe = Math.sqrt(Math.max(0, (modulus + re) / 2));
  const rootIm = Math.sign(im || 1) * Math.sqrt(Math.max(0, (modulus - re) / 2));
  const alpha = { x: (1 - rootRe) / 2, y: -rootIm / 2 };
  return 2 * Math.hypot(alpha.x, alpha.y) > 1.001 ? alpha : { x: (1 + rootRe) / 2, y: rootIm / 2 };
}

export type LandingRequest = {
  center: BigComplex;
  log2Scale: number;
  // Radius around the centre in which to land, in view heights.
  radius: number;
  cx: number;
  cy: number;
  // Precision of the result: it will be good for views down to 2^-bits.
  bits: number;
  // Uniform on [0, 1). Decides the itinerary.
  random?: () => number;
};

// A point of the Julia set in the disc, or null when none was found there: the
// view lies entirely outside the set, or inside it.
export function findLanding(request: LandingRequest): BigComplex | null {
  const { center, log2Scale, radius, cx, cy, bits, random = Math.random } = request;

  const orbit = new ReferenceOrbit(center, cx, cy);
  const log2Radius = log2Scale + Math.log2(radius);
  const jump = planJump(orbit, { log2Radius, radiusPixels: 1, trap: findTrap(cx, cy) });
  if (jump.stop === "stalled" || jump.stop === "interior") {
    return null;
  }

  // 1. The far future: turns around the fixed point, cut by random excursions.
  // Long turns wind the scenery into spirals, excursions change arms.
  const pivot = repellingFixedPoint(cx, cy);
  const point = new Pullback(pivot, cx, cy);
  while (point.digits < bits + RESERVE_BITS) {
    const turns = 3 + Math.floor(random() * 40);
    for (let i = 0; i < turns; i++) {
      point.step(pivot);
    }
    const excursions = 1 + Math.floor(random() * 4);
    for (let i = 0; i < excursions; i++) {
      const angle = 2 * Math.PI * random();
      point.step({ x: Math.cos(angle), y: Math.sin(angle) });
    }
  }

  // 2. Its preimages, generation by generation, until one falls in the patch.
  const patch = { x: jump.coefficients[0], y: jump.coefficients[1] };
  const slope = Math.hypot(jump.coefficients[2], jump.coefficients[3]);
  const patchRadius = 0.8 * (slope > 0 ? Math.min(slope, jump.size) : jump.size);
  const route = searchPreimage(point.approximate, patch, patchRadius, cx, cy);
  if (route === null) {
    return null;
  }
  for (const towards of route) {
    point.step(towards);
  }

  // 3. Back along the orbit of the view.
  for (let k = jump.iterations - 1; k >= 0; k--) {
    point.step({ x: orbit.x[k], y: orbit.y[k] });
  }

  const offset = offsetInUnits(point.point, center, log2Scale);
  return Math.hypot(offset.x, offset.y) <= radius ? point.point : null;
}

// The successive preimages leading from `start` into the disc, or null.
function searchPreimage(
  start: Point,
  center: Point,
  radius: number,
  cx: number,
  cy: number,
): Point[] | null {
  type Node = Point & { parent: Node | null };
  let generation: Node[] = [{ ...start, parent: null }];
  let best: Node | null = null;
  let bestDistance = radius;
  for (let depth = 0; depth <= SEARCH_DEPTH; depth++) {
    const next: Node[] = [];
    for (const node of generation) {
      const distance = Math.hypot(node.x - center.x, node.y - center.y);
      if (distance < bestDistance) {
        best = node;
        bestDistance = distance;
      }
      const re = node.x - cx;
      const im = node.y - cy;
      const modulus = Math.hypot(re, im);
      const x = Math.sqrt(Math.max(0, (modulus + re) / 2));
      const y = Math.sign(im || 1) * Math.sqrt(Math.max(0, (modulus - re) / 2));
      next.push({ x, y, parent: node }, { x: -x, y: -y, parent: node });
    }
    generation = next;
  }
  if (best === null) {
    return null;
  }
  const route: Point[] = [];
  for (let node: Node = best; node.parent !== null; node = node.parent) {
    route.unshift({ x: node.x, y: node.y });
  }
  return route;
}
