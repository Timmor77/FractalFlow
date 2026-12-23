// A zoom without a bottom.
//
// The coordinates of a deep view are long: a thousand digits at 1e-1000. But
// they need not be kept. Let f(z) = z² + c, and look at a view of height s around
// a point z of the Julia set. While its image stays small, f^k acts on the whole
// view as a similarity,
//
//   f^k(z + δ) = f^k(z) + A δ (1 + η),   A = (f^k)'(z),   |η| tiny,
//
// and a point escapes k iterations after its image does. So the view of height s
// around z and the view of height s·|A| around f^k(z), turned by arg A, are the
// same picture; only the iteration counts differ, by k. That is the classical
// self-similarity of Julia sets, and it is a way to move a camera: every now and
// then, push it forward by f^k. Its coordinates become short again, and what has
// been shed is kept as three numbers: the depth gained, the angle, the count.
//
// The camera can go on for ever, at a constant cost and wherever the user steers
// it. Each push is remembered, so zooming out retraces the way.
//
// Next to the fixed point α, where f is a rotation and a stretch by λ = 2α, any
// number of turns is one closed formula. `plunge` uses it to reach any depth that
// can be written down, a googolplex included.
//
// How good is "tiny"? η is at most about Σ S_j / |z_j| over the k steps, S_j the
// radius of the j-th image. The images grow geometrically and the last one is at
// most 2^-REST_BITS: every step is checked to contribute less than 2^-LINEAR_BITS,
// far below the rounding of the shaders. docs/infinite-zoom.md has the details.

import type { BigComplex } from "./fixedPoint";
import {
  fixedFromNumber,
  fixedToNumber,
  offsetInUnits,
  principalRoot,
  translate,
} from "./fixedPoint";
import { complexLog, bigPi } from "./bigLog";
import type { Depth } from "./depth";
import { deeper, depthFrom, SURFACE } from "./depth";
import { ReferenceOrbit } from "./orbit";
import { log2Record, phaseOfSteps, Records, wrapped } from "./pace";
import type { Parameter } from "./parameter";

const LOG10_2 = Math.log10(2);

// Size of the image a push stops at, and the largest ratio of the image to its
// distance from the critical point it accepts on the way (both as -log2).
const REST_BITS = 200;
const LINEAR_BITS = 72;

// A push that gains less than this is not worth remembering: the view is not
// expanding, so it has no detail left to show.
const MIN_GAIN = 64;
const MAX_STEPS = 400_000;

// Turns around the fixed point undone at a time when zooming out, in bits.
const UNWIND_BITS = 128;

export type Push = {
  before: BigComplex;
  after: BigComplex;
  steps: bigint;
  log2: number; // log2 |A|
  angle: number; // arg A
  phase?: number; // palette turns meanwhile (core/pace.ts)
};

type Turns = {
  pivot: BigComplex;
  count: bigint;
};

// Where a map takes the points of the current view.
export type Similarity = {
  log2: number;
  // Image of a point given its position, for a view of height 2^log2Scale.
  map(point: BigComplex, log2Scale: number): BigComplex;
};

export function wrapAngle(angle: number): number {
  return angle - 2 * Math.PI * Math.round(angle / (2 * Math.PI));
}

export function similarity(
  from: BigComplex,
  to: BigComplex,
  log2: number,
  angle: number,
): Similarity {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return {
    log2,
    map(point, log2Scale) {
      const { x, y } = offsetInUnits(point, from, log2Scale);
      return translate(to, x * cos - y * sin, x * sin + y * cos, log2Scale + log2);
    },
  };
}

// A repelling fixed point of z² + c, to `bits` bits: (1 - sqrt(1 - 4c)) / 2, the
// one the set winds around, when it is repelling; otherwise the other one, at the
// tip of the set, which always is.
export function repellingFixedPoint(parameter: Parameter, bits: number): BigComplex {
  const work = bits + 16;
  const one = 1n << BigInt(work);
  const c = parameter.at(work);
  const root = principalRoot({ x: one - 4n * c.x, y: -4n * c.y, bits: work });
  const alpha = { x: (one - root.x) >> 17n, y: -root.y >> 17n, bits };
  const lambda = 2 * Math.hypot(fixedToNumber(alpha.x, bits), fixedToNumber(alpha.y, bits));
  return lambda > 1.001 ? alpha : { x: (one + root.x) >> 17n, y: root.y >> 17n, bits };
}

// Turns around the repelling fixed point, by the thousand or by the googol. Each
// one multiplies the view by λ = 2α.
class Spiral {
  private readonly parameter: Parameter;
  // ln λ, ln 10 and 2π, recomputed when more digits are needed.
  private bits = 0;
  private lnSize = 0n; // ln |λ|
  private lnAngle = 0n; // arg λ
  private ln10 = 1n;
  private turn = 1n;

  constructor(parameter: Parameter) {
    this.parameter = parameter;
  }

  // Digits for a count or a depth of this size, and 96 bits to spare.
  private prepare(size: bigint): void {
    const bits = size.toString(2).length + 96;
    if (bits <= this.bits) {
      return;
    }
    const pivot = repellingFixedPoint(this.parameter, bits);
    const log = complexLog({ x: 2n * pivot.x, y: 2n * pivot.y, bits }, bits);
    this.lnSize = log.x;
    this.lnAngle = log.y;
    this.ln10 = complexLog({ x: 10n << BigInt(bits), y: 0n, bits }, bits).x;
    this.turn = 2n * bigPi(bits);
    this.bits = bits;
  }

  // Decades gained by `count` turns, and the angle, reduced exactly to (-π, π].
  public turns(count: bigint): { decades: Depth; angle: number } {
    this.prepare(count);
    const scaled = ((count * this.lnSize) << BigInt(this.bits)) / this.ln10;
    const whole = scaled >> BigInt(this.bits);
    const part = fixedToNumber(scaled - (whole << BigInt(this.bits)), this.bits);
    const angle = (count * this.lnAngle) % this.turn;
    return { decades: depthFrom(whole, part), angle: wrapAngle(fixedToNumber(angle, this.bits)) };
  }

  // The most turns that gain no more than this many decades.
  public countFor(depth: Depth): bigint {
    this.prepare(depth.whole * 1024n);
    const decades = (depth.whole << BigInt(this.bits)) + fixedFromNumber(depth.part, this.bits);
    return (decades * this.ln10) / (this.lnSize << BigInt(this.bits));
  }
}

export class Descent {
  public readonly parameter: Parameter;

  // What the camera has shed so far: a view of height h in its current
  // coordinates has a true height of h · 10^-gained, is turned by `angle`, and
  // its points escape `iterations` later than they seem to. And its colours have
  // turned by `phase`.
  public gained: Depth = SURFACE;
  public angle = 0;
  public iterations = 0n;
  public phase = 0;

  // Iterations of the true orbit that one of this plane is worth.
  private readonly worth: number;

  private readonly stages: (Push | Turns)[] = [];
  private readonly spiral: Spiral;

  constructor(parameter: Parameter, worth = 1) {
    this.parameter = parameter;
    this.worth = worth;
    this.spiral = new Spiral(parameter);
  }

  // True when there is a way back up from here.
  public get canReturn(): boolean {
    return this.stages.length > 0;
  }

  public get stageCount(): number {
    return this.stages.length;
  }

  // The last push, when it is one (and not turns around the fixed point).
  public get lastPush(): Push | null {
    const stage = this.stages.at(-1);
    return stage !== undefined && "log2" in stage ? stage : null;
  }

  // True once the camera has left the original coordinates.
  public get isUnderway(): boolean {
    return this.iterations > 0n;
  }

  // Pushes the camera forward. `base` is a point of the view worth keeping
  // exactly (the target of the zoom), `digits` the number of its bits that mean
  // something, `log2Radius` the log2 of a radius holding the whole view. Returns
  // the similarity to apply to everything else, or null when the view does not
  // grow: nothing there but a smooth gradient, or the critical point itself.
  public push(base: BigComplex, digits: number, log2Radius: number): Similarity | null {
    const orbit = new ReferenceOrbit(base, this.parameter);
    let log2Size = log2Radius;
    let ux = 1;
    let uy = 0;
    let steps = 0;
    const records = new Records(this.worth);
    for (; steps < MAX_STEPS; steps++) {
      const zx = orbit.x[steps];
      const zy = orbit.y[steps];
      const z = Math.hypot(zx, zy);
      const growth = Math.log2(2 * z);
      if (
        z > 2 ||
        log2Size + growth > -REST_BITS ||
        log2Size - Math.log2(z) > -LINEAR_BITS ||
        log2Size < 2 * log2Radius
      ) {
        break;
      }
      const log2A = log2Size - log2Radius;
      records.add(steps, log2Record(log2A, log2A, growth - 1), 1);
      log2Size += growth;
      orbit.advance(-(digits - (log2Size - log2Radius)));
      const x = (ux * zx - uy * zy) / z;
      uy = (ux * zy + uy * zx) / z;
      ux = x;
      // Keep it a unit vector through hundreds of thousands of products.
      const length = Math.hypot(ux, uy);
      ux /= length;
      uy /= length;
    }
    const gain = log2Size - log2Radius;
    if (gain < MIN_GAIN) {
      return null;
    }
    const stage: Push = {
      before: base,
      after: orbit.last,
      steps: BigInt(steps),
      log2: gain,
      angle: Math.atan2(uy, ux),
      phase: records.until(steps).phase,
    };
    this.add(stage);
    return similarity(stage.before, stage.after, stage.log2, stage.angle);
  }

  // Undoes the last push, or a few of the last turns. Null at the surface.
  public pop(): Similarity | null {
    const stage = this.stages.at(-1);
    if (stage === undefined) {
      return null;
    }
    if ("pivot" in stage) {
      return this.unwind(stage);
    }
    this.stages.pop();
    this.iterations -= stage.steps;
    this.gained = deeper(this.gained, -stage.log2 * LOG10_2);
    this.angle = wrapAngle(this.angle - stage.angle);
    this.phase = wrapped(this.phase - this.phaseOf(stage));
    return similarity(stage.after, stage.before, -stage.log2, -stage.angle);
  }

  // A map whose steps are already known: from `before` to `after`.
  public add(stage: Push): void {
    this.stages.push(stage);
    this.iterations += stage.steps;
    this.gained = deeper(this.gained, stage.log2 * LOG10_2);
    this.angle = wrapAngle(this.angle + stage.angle);
    this.phase = wrapped(this.phase + this.phaseOf(stage));
  }

  private phaseOf({ steps, phase }: Push): number {
    return phase ?? phaseOfSteps(steps, this.worth);
  }

  // `count` turns around the fixed point, all at once.
  public addTurns(count: bigint): void {
    if (count <= 0n) {
      return;
    }
    const { decades, angle } = this.spiral.turns(count);
    this.stages.push({ pivot: repellingFixedPoint(this.parameter, 1024), count });
    this.iterations += count;
    this.gained = depthFrom(this.gained.whole + decades.whole, this.gained.part + decades.part);
    this.angle = wrapAngle(this.angle + angle);
    this.phase = wrapped(this.phase + phaseOfSteps(count, this.worth));
  }

  // Restores what a link says of a camera already on its way. The way back is
  // not in the link.
  public resume(gained: Depth, angle: number, iterations: bigint, phase?: number): void {
    this.stages.length = 0;
    this.gained = gained;
    this.angle = angle;
    this.iterations = iterations;
    this.phase = phase ?? phaseOfSteps(iterations, this.worth);
  }

  // The most turns around the fixed point that gain no more than `depth`.
  public turnsWithin(depth: Depth): bigint {
    return this.spiral.countFor(depth);
  }

  private unwind(stage: Turns): Similarity {
    const lambda = Math.log2(
      2 *
        Math.hypot(
          fixedToNumber(stage.pivot.x, stage.pivot.bits),
          fixedToNumber(stage.pivot.y, stage.pivot.bits),
        ),
    );
    const chunk = BigInt(Math.max(1, Math.floor(UNWIND_BITS / lambda)));
    const count = chunk < stage.count ? chunk : stage.count;
    stage.count -= count;
    if (stage.count === 0n) {
      this.stages.pop();
    }
    const { decades, angle } = this.spiral.turns(count);
    this.iterations -= count;
    this.gained = depthFrom(this.gained.whole - decades.whole, this.gained.part - decades.part);
    this.angle = wrapAngle(this.angle - angle);
    this.phase = wrapped(this.phase - phaseOfSteps(count, this.worth));
    const log2 = (Number(decades.whole) + decades.part) / LOG10_2;
    return similarity(stage.pivot, stage.pivot, -log2, -angle);
  }
}
