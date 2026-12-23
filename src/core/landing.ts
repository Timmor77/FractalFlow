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
import { fixedToNumber, offsetInUnits, principalRoot, withBits } from "./fixedPoint";
import { findTrap } from "./attractor";
import type { Descent, Push } from "./descent";
import { repellingFixedPoint } from "./descent";
import type { Depth } from "./depth";
import { depthFrom } from "./depth";
import { planJump } from "./jump";
import { ReferenceOrbit } from "./orbit";
import type { Parameter } from "./parameter";

// Bits kept in reserve below the depth asked for.
const RESERVE_BITS = 80;

// The search for a preimage inside the patch stops at this many generations:
// 2^14 points, finer than the smallest patch a jump ends on.
const SEARCH_DEPTH = 14;

// Random futures tried before giving up on a view.
const LANDING_ATTEMPTS = 6;

// Radius of the largest patch searched, and how far to go for it.
const LARGEST_PATCH = 0.35;
const MAX_EXTRA_STEPS = 5000;

type Point = { x: number; y: number };

// A point pulled back step by step, on a grid that follows the precision gained.
class Pullback {
  public point: BigComplex;
  // Bits of `point` that are right.
  public digits: number;

  // The map that undoes the steps taken since `mark`: how many, and the size and
  // the angle of its derivative.
  private steps = 0;
  private log2 = 0;
  private angle = 0;
  private marked: BigComplex;

  private readonly parameter: Parameter;

  constructor(start: BigComplex, digits: number, parameter: Parameter) {
    this.point = start;
    this.digits = digits;
    this.marked = start;
    this.parameter = parameter;
  }

  public get approximate(): Point {
    return toPoint(this.point);
  }

  // One step back, to the preimage on the side of `towards`.
  public step(towards: Point): void {
    const bits = Math.max(this.point.bits, Math.ceil(this.digits) + 24);
    const w = withBits(this.point, bits);
    const c = this.parameter.at(bits);
    const root = principalRoot({ x: w.x - c.x, y: w.y - c.y, bits });
    let { x, y } = toPoint(root);
    const flip = x * towards.x + y * towards.y < 0;
    this.point = flip ? { x: -root.x, y: -root.y, bits } : root;
    if (flip) {
      x = -x;
      y = -y;
    }
    // An error e on w becomes e / |2z| on z.
    const gain = Math.log2(2 * Math.hypot(x, y));
    this.digits += gain;
    this.steps += 1;
    this.log2 += gain;
    this.angle = (this.angle + Math.atan2(y, x)) % (2 * Math.PI);
  }

  public mark(): void {
    this.steps = 0;
    this.log2 = 0;
    this.angle = 0;
    this.marked = this.point;
  }

  // From the current point back to the marked one.
  public get push(): Push {
    return {
      before: this.point,
      after: this.marked,
      steps: BigInt(this.steps),
      log2: this.log2,
      angle: this.angle,
    };
  }
}

function toPoint({ x, y, bits }: BigComplex): Point {
  return { x: fixedToNumber(x, bits), y: fixedToNumber(y, bits) };
}

export type LandingRequest = {
  center: BigComplex;
  log2Scale: number;
  // Radius around the centre in which to land, in view heights.
  radius: number;
  parameter: Parameter;
  // Precision of the result: it will be good for views down to 2^-bits.
  bits: number;
  // Uniform on [0, 1). Decides the itinerary.
  random?: () => number;
};

// A point of the Julia set, and the number of its bits that are right.
export type Landing = { point: BigComplex; digits: number };

// A point of the Julia set in the disc, or null when none was found there: the
// view lies entirely outside the set, or inside it.
export function findLanding(request: LandingRequest): Landing | null {
  const { parameter, bits, random = Math.random } = request;
  for (let attempt = 0; attempt < LANDING_ATTEMPTS; attempt++) {
    const point = wander(parameter, bits + RESERVE_BITS, random);
    const outcome = pullIntoView(point, request);
    if (outcome === "landed") {
      return { point: point.point, digits: point.digits };
    }
    if (outcome === "nothing here") {
      return null;
    }
  }
  return null;
}

// The far future of a point: turns around the fixed point, cut by random
// excursions. Long turns wind the scenery into spirals, excursions change arms.
function wander(parameter: Parameter, digits: number, random: () => number): Pullback {
  const fixed = repellingFixedPoint(parameter, 96);
  const pivot = toPoint(fixed);
  const point = new Pullback(fixed, 90, parameter);
  while (point.digits < digits) {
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
  return point;
}

// Pulls a point of the Julia set back into the disc of the request. It may miss:
// the view and the patch it grows into are not quite the same shape.
function pullIntoView(
  point: Pullback,
  request: Omit<LandingRequest, "bits">,
): "landed" | "missed" | "nothing here" {
  const { center, log2Scale, radius, parameter } = request;
  const { x: cx, y: cy } = parameter;
  const orbit = new ReferenceOrbit(center, parameter);
  const log2Radius = log2Scale + Math.log2(radius);
  const jump = planJump(orbit, { log2Radius, radiusPixels: 1, trap: findTrap(cx, cy) });
  if (jump.stop === "stalled" || jump.stop === "interior") {
    return "nothing here";
  }

  // The patch the view has grown into, and further on while it is small: next to a
  // slowly repelling point a small patch is hundreds of iterations away from
  // everything else. Past the jump only its centre and its size are followed, which
  // is enough to tell the branches of the square root apart.
  const slope = Math.hypot(jump.coefficients[2], jump.coefficients[3]);
  let size = slope > 0 ? Math.min(slope, jump.size) : jump.size;
  let n = jump.iterations;
  for (let extra = 0; extra < MAX_EXTRA_STEPS; extra++) {
    const z = Math.hypot(orbit.x[n], orbit.y[n]);
    // Large enough already; or folded by the next step.
    if (size * 2 * z > LARGEST_PATCH || size > z / 2) {
      break;
    }
    if (n + 1 >= orbit.length) {
      orbit.advance(Math.log2(size * 2 * z));
    }
    if (Math.hypot(orbit.x[n + 1], orbit.y[n + 1]) > 1.9) {
      break;
    }
    size *= 2 * z;
    n += 1;
  }

  // Preimages of the point, generation by generation, until one falls in it.
  const patch = { x: orbit.x[n], y: orbit.y[n] };
  const start = point.approximate;
  const pivot = toPoint(repellingFixedPoint(parameter, 96));
  const route =
    searchPreimage(start, patch, 0.8 * size, cx, cy) ??
    searchByTurning(start, pivot, patch, 0.8 * size, cx, cy);
  if (route === null) {
    return "missed";
  }
  for (const towards of route) {
    point.step(towards);
  }

  // Back along the orbit of the view.
  for (let k = n - 1; k >= 0; k--) {
    point.step({ x: orbit.x[k], y: orbit.y[k] });
  }

  const offset = offsetInUnits(point.point, center, log2Scale);
  return Math.hypot(offset.x, offset.y) <= radius ? "landed" : "missed";
}

// --- Any depth at all ---

// The view height the camera ends up with, in its own coordinates: small enough
// for the similarity behind a push to hold (log2).
const ARRIVAL_LOG2_SCALE = -100;

// How close to the fixed point the scenery at the bottom is joined to the turns.
const JOINT_BITS = 160;

// Digits of the target at the bottom: a few hundred factors of ten of dive before
// more have to be found.
const ARRIVAL_DIGITS = 900;

// Takes the camera from a view down to a view height of 10^-depth: into the view
// at a preimage of the fixed point, then as many turns around it as the depth
// takes, all in one formula, then out through random scenery. The result is a
// point of the Julia set in that view, to be put at the centre, with the height of
// the view in the new coordinates; `descent` has been moved along.
//
// Null when the view holds nothing of the set, or when the depth asked for is too
// close for a single turn.
export function plunge(
  descent: Descent,
  request: Omit<LandingRequest, "bits">,
  depth: bigint,
): (Landing & { log2Scale: number }) | null {
  const { parameter, random = Math.random } = request;
  const fixed = repellingFixedPoint(parameter, 1024);
  const pivot = toPoint(fixed);

  // The way in, from the view to the fixed point.
  const entry = new Pullback(fixed, 1000, parameter);
  if (pullIntoView(entry, request) !== "landed") {
    return null;
  }

  // The way out: scenery, with enough turns before it to be next to the fixed
  // point when it starts.
  let exit: Pullback | null = null;
  let target: Landing | null = null;
  for (let attempt = 0; exit === null && attempt < 12; attempt++) {
    const path = wander(parameter, ARRIVAL_DIGITS, random);
    target = { point: path.point, digits: path.digits };
    path.mark();
    exit = turnTowards(path, fixed, pivot) ? path : null;
  }
  if (exit === null || target === null) {
    return null;
  }

  const LOG10_2 = Math.log10(2);
  const fixedCost = (entry.push.log2 + exit.push.log2 - ARRIVAL_LOG2_SCALE) * LOG10_2;
  const left: Depth = depthFrom(depth - descent.gained.whole, -descent.gained.part - fixedCost);
  const turns = left.whole < 0n ? 0n : descent.turnsWithin(left);
  if (turns < 1n) {
    return null;
  }
  descent.add(entry.push);
  descent.addTurns(turns);
  descent.add(exit.push);

  const rest = Number(depth - descent.gained.whole) - descent.gained.part;
  return { ...target, log2Scale: -rest / LOG10_2 };
}

// Pulls a point back around the fixed point until it is next to it. False when it
// goes elsewhere: with c next to the real axis the other fixed point may be on the
// same side of 0, and attract it instead.
function turnTowards(path: Pullback, fixed: BigComplex, pivot: Point): boolean {
  const growth = Math.log2(2 * Math.hypot(pivot.x, pivot.y));
  const enough = 200 + (2 * JOINT_BITS) / growth;
  for (let i = 0; i < enough; i++) {
    const { x, y } = offsetInUnits(path.point, fixed, -JOINT_BITS);
    if (Math.hypot(x, y) < 1) {
      return true;
    }
    path.step(pivot);
  }
  return false;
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

// Generations tried before turning, and turns after them.
const TURNING_DEPTH = 6;
const MAX_TURNS = 3000;

// The same search where preimages are rare: around a fixed point that hardly
// repels, a hundred turns in a row are needed to come close, and no tree goes that
// deep. So take the first few generations, and turn from each.
function searchByTurning(
  start: Point,
  pivot: Point,
  center: Point,
  radius: number,
  cx: number,
  cy: number,
): Point[] | null {
  const back = (from: Point, sign: number): Point => {
    const re = from.x - cx;
    const im = from.y - cy;
    const modulus = Math.hypot(re, im);
    return {
      x: sign * Math.sqrt(Math.max(0, (modulus + re) / 2)),
      y: sign * Math.sign(im || 1) * Math.sqrt(Math.max(0, (modulus - re) / 2)),
    };
  };
  for (let word = 1; word < 2 ** (TURNING_DEPTH + 1); word++) {
    // The bits of `word` after the leading one are the signs to begin with.
    const route: Point[] = [];
    let point = start;
    for (let bit = Math.floor(Math.log2(word)) - 1; bit >= 0; bit--) {
      point = back(point, (word >> bit) & 1 ? 1 : -1);
      route.push(point);
    }
    for (let turn = 0; turn < MAX_TURNS; turn++) {
      if (Math.hypot(point.x - center.x, point.y - center.y) < radius) {
        return route;
      }
      const root = back(point, 1);
      point = root.x * pivot.x + root.y * pivot.y < 0 ? { x: -root.x, y: -root.y } : root;
      route.push(point);
      if (Math.hypot(point.x - pivot.x, point.y - pivot.y) < radius / 8) {
        break; // there already, and it is not where the disc is
      }
    }
  }
  return null;
}
