// From a camera view to what a shader needs: which reference point, which
// orbit, which polynomial.
//
// Everything that depends on the depth happens here, on the CPU, and most of it
// is cached. A new orbit is the expensive part (a few milliseconds at 1e-300,
// some tens at 1e-1000), so one orbit serves every view it can: it is computed
// somewhat deeper than asked, around the point the camera is zooming towards,
// and kept while the view stays near that point. What is left per frame is the
// polynomial: well under a millisecond, whatever the depth.

import type { BigComplex } from "./fixedPoint";
import { fixedToNumber, offsetInUnits } from "./fixedPoint";
import type { CopyInView, ImageSize, RenderInfo, ViewState } from "./types";
import type { Trap } from "./attractor";
import { findTrap } from "./attractor";
import { ReferenceOrbit } from "./orbit";
import { float64Parameter } from "./parameter";
import { CriticalOrbit, log2Abs } from "./criticalOrbit";
import type { JumpPlan } from "./jump";
import { MAX_SHIFT, planJump } from "./jump";
import type { Ladder } from "./ladder";
import { buildLadder, packRungs, RUNG_VEC4S } from "./ladder";
import type { Level } from "./level";
import { levelOf, OUTER_BOUND } from "./level";
import { followOutside } from "./outside";
import { MAX_ROUNDING, planParameterJump } from "./parameterJump";
import { VISIBLE_LEVELS } from "./nest";
import type { Pace } from "./pace";
import { curveOf, Records, settledAt, wrapped } from "./pace";
import { ITERATION_BUDGET, LADDER_LOG2_RADIUS } from "./config";

// The ladder of a view of the Mandelbrot set (core/ladder.ts), as the shaders read it.
// Complex numbers and their exponents: value = (x + iy) · 2^e.
export type LadderPlan = {
  // Number of rungs, the first ones of FramePlan.rungs.
  count: number;
  // The q of the rungs is that of the pixel times this.
  scale: number;
  // κ R
  kappa: { x: number; y: number; e: number };
  // The small copy the view is about, if any: u = w · unit, C = c + q · slope.
  core: {
    period: number;
    unit: { x: number; y: number; e: number };
    c: { x: number; y: number };
    slope: { x: number; y: number };
  } | null;
};

// One level out of a small copy (core/level.ts), as the shaders read it.
export type LevelPlan = {
  // u = w · unit
  unit: { x: number; y: number; e: number };
  period: number;
  // The c of the plane outside.
  c: { x: number; y: number };
  // Its rungs, in FramePlan.rungs.
  first: number;
  count: number;
};

// Everything the shaders receive. Plain float64s, all of moderate size.
export type FramePlan = {
  jump: JumpPlan;
  // The pixel at q iterates with c = (cx + i cy) + parameterRadius · q. The radius
  // is 0 for a Julia set.
  cx: number;
  cy: number;
  parameterRadius: number;
  // True for a view of the Mandelbrot set, however small that radius.
  parameterPlane: boolean;
  // Null for a Julia set, and for views of the Mandelbrot set that do without.
  ladder: LadderPlan | null;
  // The way out of the small copies the camera is in, from the inside out.
  levels: LevelPlan[];
  // The rungs of the ladder, then those of the levels, packed. The same array as long as
  // they do not change; null when there are none.
  rungs: Float32Array | null;
  // Iterations that one of the innermost level is worth, outside.
  worth: number;
  // The next copy in, if the view is about one.
  copy: CopyInView | null;
  // log2 of the size of the image of the view when it left the copy the camera is in, if it
  // did so as a dot; null otherwise.
  left: number | null;
  // Iterations of the plane of the camera that one after the jump is worth: 1 / inner. And
  // those that the jump stands for, in the plane where it ends.
  unit: number;
  inner: bigint;
  position: bigint;
  // A pixel at p (offset from the centre of the image, in image heights, y up)
  // enters the polynomial at q = p · (stepX + i stepY) + (offsetX + i offsetY).
  stepX: number;
  stepY: number;
  offsetX: number;
  offsetY: number;
  // Iterations each pixel may still run after the jump.
  budget: number;
  trap: Trap | null;
  // True when four iterations may run between two escape tests: once
  // |z| > 2 >= |c| the orbit never comes back, so testing late loses nothing.
  unrolled: boolean;
  // Colour: palette position = colorPhase + 5.545 log2(colorBase + colorShift + iterations
  // after the jump). See core/pace.ts.
  colorShift: number;
  colorPhase: number;
  colorBase: number;
};

// A reference further from the centre than this many view radii is replaced.
// A point in the corner of the view is at one radius, and must qualify: it is
// where the camera goes when the user zooms there.
const MAX_REFERENCE_DISTANCE = 1.3;

// Keeps rounding from pushing a corner pixel out of the unit disc.
const RADIUS_MARGIN = 1 + 1e-6;

// Size of the image of a view, handed over by the first polynomial, above which its
// pixels do not need the whole ladder (log2).
const FAR_FROM_ZERO = -12;

// Size of the image of a view, when it leaves the small copy the camera is in, below which
// it is followed outside in one piece.
const OUTSIDE_SIZE = 0.1;

// Size of the image of a view, when it escapes, below which it shows one colour.
const FLAT_SIZE = 1e-3;

// A ladder serves views this many factors of two smaller than the one it was made for.
const LADDER_RANGE = 4;

export class JumpPlanner {
  // For a Julia set.
  private orbit: ReferenceOrbit | null = null;
  // log2 of the smallest radius the orbit's precision was scheduled for.
  private deepest = 0;
  private trap: Trap | null = null;
  private trapC: { x: number; y: number } | null = null;

  // For the Mandelbrot set.
  private critical: CriticalOrbit | null = null;
  // Those of its records that have been read.
  private records: Records | null = null;
  private recorded = 0;
  private ladder: { orbit: CriticalOrbit; ladder: Ladder; data: Float32Array } | null = null;

  // The levels all this was computed in, and their rungs behind those of the ladder.
  private levels: readonly Level[] = [];
  private packed: {
    levels: readonly Level[];
    ladder: Float32Array | null;
    all: Float32Array;
  } | null = null;

  private last: { view: ViewState; image: ImageSize; plan: FramePlan } | null = null;

  public plan(view: ViewState, image: ImageSize): FramePlan {
    if (this.last !== null && sameGeometry(this.last.view, view, this.last.image, image)) {
      return this.last.plan;
    }

    const levels = view.levels ?? [];
    if (!sameLevels(levels, this.levels)) {
      // Other coordinates: nothing of what was known holds there.
      this.levels = levels;
      this.orbit = null;
      this.critical = null;
      this.ladder = null;
    }

    // Radius of the view (its half diagonal), in view heights.
    const radius = 0.5 * Math.hypot(image.width / image.height, 1) * RADIUS_MARGIN;
    const plan = this.outside(
      view.parameterPlane
        ? this.planParameter(view, image, radius)
        : this.planDynamical(view, image, radius),
      view,
      radius,
      2 * radius * image.height,
    );
    this.last = { view, image: { ...image }, plan };
    return plan;
  }

  private planDynamical(view: ViewState, image: ImageSize, radius: number): FramePlan {
    const trap = this.trapFor(view.cx, view.cy);
    const orbit = this.orbitFor(view, radius);
    const offset = offsetInUnits(view.center, orbit.start, view.log2Scale);
    const reach = Math.hypot(offset.x, offset.y) + radius;
    const worth = worthOf(view);
    const records = new Records(worth, this.levels.at(-1)?.outer);
    this.records = records;
    const jump = planJump(orbit, {
      log2Radius: Math.log2(reach) + view.log2Scale,
      radiusPixels: reach * image.height,
      trap,
      bound: this.bound,
      records,
    });
    const left = view.levels?.length
      ? Infinity
      : (view.maxIterations ?? Infinity) - jump.iterations;
    return {
      ...placement(view, offset, reach),
      ...colors(view, jump, records.pace(Math.log2(radius) + view.log2Scale), worth),
      jump,
      cx: orbit.parameter.x,
      cy: orbit.parameter.y,
      parameterRadius: 0,
      parameterPlane: false,
      ladder: null,
      copy: null,
      left: null,
      unit: 1,
      inner: 1n,
      position: BigInt(jump.iterations),
      ...this.wayOut(null),
      budget: Math.max(0, Math.min(ITERATION_BUDGET, left)),
      trap,
      unrolled: Math.hypot(view.cx, view.cy) <= 2,
    };
  }

  private planParameter(view: ViewState, image: ImageSize, radius: number): FramePlan {
    const orbit = this.criticalOrbitFor(view, radius);
    const offset = offsetInUnits(view.center, orbit.start, view.log2Scale);
    const reach = Math.hypot(offset.x, offset.y) + radius;
    const log2Radius = Math.log2(reach) + view.log2Scale;
    const jump = planParameterJump(orbit, {
      log2Radius,
      radiusPixels: reach * image.height,
    });
    const pace = this.paceOf(orbit, view, radius, jump);
    const ladder =
      log2Radius < LADDER_LOG2_RADIUS
        ? this.ladderFor(orbit, log2Radius, jump.exponent > FAR_FROM_ZERO)
        : null;
    // A ladder counts work, not iterations: a rung may be worth a million.
    const left =
      ladder === null && !view.levels?.length
        ? (view.maxIterations ?? Infinity) - jump.iterations
        : Infinity;
    return {
      ...placement(view, offset, reach),
      ...colors(view, jump, pace, worthOf(view)),
      jump,
      cx: orbit.orbit.x[0],
      cy: orbit.orbit.y[0],
      parameterRadius: 2 ** log2Radius,
      parameterPlane: true,
      ladder,
      copy: ladder === null ? null : this.copyIn(view, orbit),
      left: null,
      unit: 1,
      inner: 1n,
      position: BigInt(jump.iterations),
      ...this.wayOut(ladder === null ? null : this.ladder!.data),
      budget: Math.max(0, Math.min(ITERATION_BUDGET, left)),
      trap: null,
      // A c outside that disc escapes at once and for good.
      unrolled: true,
    };
  }

  private copyIn(view: ViewState, orbit: CriticalOrbit): CopyInView | null {
    const { ladder } = this.ladder!;
    const { core } = ladder;
    if (core === null) {
      return null;
    }
    // C at the centre of the view
    const { scale } = core;
    const { x, y } = offsetInUnits(view.center, orbit.start, view.log2Scale);
    const unit = 2 ** (scale.e + view.log2Scale);
    const cx = core.cx + (x * scale.x - y * scale.y) * unit;
    const cy = core.cy + (x * scale.y + y * scale.x) * unit;
    return {
      period: core.period,
      log2Height: log2Abs(scale) + view.log2Scale,
      distance: Math.hypot(cx, cy),
      inside: reachesCopy(cx, cy, log2Abs(scale) + view.log2Scale),
      level: () => levelOf(orbit, ladder),
    };
  }

  private paceOf(orbit: CriticalOrbit, view: ViewState, radius: number, jump: JumpPlan): Pace {
    const log2Radius = Math.log2(radius) + view.log2Scale;
    this.records ??= new Records(worthOf(view), this.levels.at(-1)?.outer);
    // The jump may have stopped a little short of what the colours need to know. (In the
    // middle of the set there is no end to look for.)
    const patience = 4 * jump.iterations + 4096;
    while (
      (orbit.records.at(-1)?.value ?? -Infinity) < settledAt(log2Radius) &&
      orbit.length < patience &&
      orbit.advance()
    ) {
      // extend
    }
    for (; this.recorded < orbit.records.length; this.recorded++) {
      const { n, value } = orbit.records[this.recorded];
      this.records.add(n, value);
    }
    return this.records.pace(log2Radius);
  }

  // The levels around the plane of the view, their rungs behind its own.
  // The plan of a view whose image leaves the copy the camera is in as a dot: the same from
  // the plane outside, or from the one outside that.
  private outside(
    inner: FramePlan,
    view: ViewState,
    radius: number,
    radiusPixels: number,
  ): FramePlan {
    if (inner.levels.length === 0 || !isDot(inner.jump)) {
      return inner;
    }
    let plan = inner;
    let k = this.levels.length;
    const log2Radius = Math.log2(radius) + view.log2Scale;
    let records = this.records!.from(inner.jump.iterations);
    while (k > 0 && isDot(plan.jump)) {
      const level = this.levels[--k];
      const { jump, cx, cy, parameterRadius, unit, position, inner: worth } = plan;
      const next = followOutside(
        jump,
        level,
        { x: cx, y: cy, radius: parameterRadius },
        radiusPixels,
        { shift: MAX_SHIFT, rounding: MAX_ROUNDING },
        k > 0,
        { records, log2Radius, unit },
      );
      const { turns, iterations } = next;
      const { point, period } = level;
      plan = {
        ...plan,
        jump: next,
        cx: fixedToNumber(point.x, point.bits),
        cy: fixedToNumber(point.y, point.bits),
        parameterRadius: 0,
        parameterPlane: false,
        ladder: null,
        copy: null,
        trap: null,
        left: plan.left ?? Math.log2(jump.size),
        unit: unit / period,
        position: (position + BigInt(turns)) * BigInt(period) + BigInt(iterations),
        inner: worth * BigInt(period),
      };
      // Counted from the end again, for the digits' sake.
      records = records.from((turns + iterations / period) * unit);
      plan.jump = { ...next, iterations: Number(plan.position) };
    }
    // The colours of the camera's plane, counted in iterations of this one.
    const { unit } = plan;
    const { origin, base, phase } = curveOf(records.pace(log2Radius), worthOf(view));
    return {
      ...plan,
      colorShift: -origin / unit,
      colorPhase: wrapped((view.phase ?? 0) + phase + 5.545 * Math.log2(unit)),
      colorBase: base / unit,
      ...this.wayOut(null, this.levels.slice(0, k)),
    };
  }

  private wayOut(
    ladder: Float32Array | null,
    levels = this.levels,
  ): Pick<FramePlan, "levels" | "rungs" | "worth"> {
    if (levels.length === 0) {
      return { levels: [], rungs: ladder, worth: 1 };
    }
    const around = levels
      .slice(-VISIBLE_LEVELS)
      .reverse()
      .map((level, i, all) => ({ ...level, rungs: level.rungs(i < all.length - 1) }));
    if (
      this.packed === null ||
      !sameLevels(this.packed.levels, levels) ||
      this.packed.ladder !== ladder
    ) {
      const parts = [...(ladder === null ? [] : [ladder]), ...around.map((level) => level.rungs)];
      const all = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
      let at = 0;
      for (const part of parts) {
        all.set(part, at);
        at += part.length;
      }
      this.packed = { levels, ladder, all };
    }
    let first = (ladder?.length ?? 0) / (4 * RUNG_VEC4S);
    const plans = around.map(({ unit, period, point, rungs }) => {
      const count = rungs.length / (4 * RUNG_VEC4S);
      const plan = {
        unit,
        period,
        c: { x: fixedToNumber(point.x, point.bits), y: fixedToNumber(point.y, point.bits) },
        first,
        count,
      };
      first += count;
      return plan;
    });
    const worth = around.reduce((product, { period }) => product * period, 1);
    return { levels: plans, rungs: this.packed.all, worth };
  }

  // How far from 0 the orbits of the plane of the view are followed.
  private get bound(): number {
    return this.levels.length === 0 ? 2 : OUTER_BOUND;
  }

  private trapFor(cx: number, cy: number): Trap | null {
    if (this.trapC === null || this.trapC.x !== cx || this.trapC.y !== cy) {
      this.trap = findTrap(cx, cy);
      this.trapC = { x: cx, y: cy };
    }
    return this.trap;
  }

  private orbitFor(view: ViewState, radius: number): ReferenceOrbit {
    const { exactC, cx, cy } = view;
    const current = this.orbit;
    if (
      current !== null &&
      (exactC !== undefined
        ? current.parameter === exactC
        : current.parameter.x === cx && current.parameter.y === cy) &&
      distance(view, current.start) <= MAX_REFERENCE_DISTANCE * radius &&
      Math.log2(radius) + view.log2Scale >= this.deepest
    ) {
      return current;
    }

    const orbit = new ReferenceOrbit(startFor(view, radius), exactC ?? float64Parameter(cx, cy));
    // Schedule the precision for a somewhat deeper view, so that zooming on
    // does not need a new orbit every frame. The plan itself is discarded.
    this.deepest = deepestFor(view, radius);
    planJump(orbit, {
      log2Radius: this.deepest,
      radiusPixels: 1,
      trap: this.trapFor(cx, cy),
    });
    this.orbit = orbit;
    return orbit;
  }

  private criticalOrbitFor(view: ViewState, radius: number): CriticalOrbit {
    const current = this.critical;
    if (
      current !== null &&
      distance(view, current.start) <= MAX_REFERENCE_DISTANCE * radius &&
      Math.log2(radius) + view.log2Scale >= current.deepest
    ) {
      return current;
    }
    this.critical = new CriticalOrbit(startFor(view, radius), deepestFor(view, radius), this.bound);
    this.records = null;
    this.recorded = 0;
    return this.critical;
  }

  private ladderFor(orbit: CriticalOrbit, log2Radius: number, short: boolean): LadderPlan {
    const top = this.ladder?.ladder.log2Radius ?? 0;
    if (
      this.ladder === null ||
      this.ladder.orbit !== orbit ||
      (this.ladder.ladder.short && !short) ||
      log2Radius > top ||
      log2Radius < top - LADDER_RANGE
    ) {
      const ladder = buildLadder(
        orbit,
        Math.ceil(log2Radius / LADDER_RANGE) * LADDER_RANGE,
        this.ladder?.ladder,
        short,
      );
      this.ladder = { orbit, ladder, data: packRungs(ladder) };
    }
    const { ladder } = this.ladder;
    // R as a mantissa and a power of two: at great depth it is no float.
    const whole = Math.floor(log2Radius);
    const mantissa = 2 ** (log2Radius - whole);
    const { kappa, core } = ladder;
    return {
      count: ladder.rungs.length,
      scale: 2 ** (log2Radius - ladder.log2Radius),
      kappa: { x: kappa.x * mantissa, y: kappa.y * mantissa, e: kappa.e + whole },
      core:
        core === null
          ? null
          : {
              period: core.period,
              unit: core.unit,
              c: { x: core.cx, y: core.cy },
              slope: {
                x: core.scale.x * mantissa * 2 ** (core.scale.e + whole),
                y: core.scale.y * mantissa * 2 ** (core.scale.e + whole),
              },
            },
    };
  }
}

// What the overlay and the messages say of a frame.
export function describePlan(plan: FramePlan): Omit<RenderInfo, "cpuMs"> {
  const { jump, copy, levels, left } = plan;
  return {
    jumped: jump.iterations,
    copy,
    left,
    hue: {
      phase: plan.colorPhase,
      base: plan.colorBase,
      shift: plan.colorShift,
      position: plan.position,
      inner: plan.inner,
      middle: left === null ? 0 : escapeOfMiddle(plan),
    },
    // Its image is about to escape and is still a dot, away from 0.
    flat:
      levels.length === 0 && jump.stop === "escape" && jump.exponent > -4 && jump.size < FLAT_SIZE,
  };
}

// Whether the image of a view leaves the disc of radius 2 as a dot.
function isDot({ stop, size }: JumpPlan): boolean {
  return stop === "escape" && size < OUTSIDE_SIZE;
}

// Whether a view of height 2^log2Height around C, in the unit of a small copy, holds some
// of it: whether its image grows to a tenth before its orbit leaves the disc of radius 2.
function reachesCopy(cx: number, cy: number, log2Height: number): boolean {
  let [x, y] = [cx, cy];
  let [dx, dy] = [1, 0];
  for (let n = 0; n < 4000; n++) {
    if (Math.log2(Math.hypot(dx, dy)) + log2Height > -3.3) {
      return true;
    }
    if (x * x + y * y > 4) {
      return false;
    }
    [dx, dy] = [2 * (x * dx - y * dy) + 1, 2 * (x * dy + y * dx)];
    [x, y] = [x * x - y * y + cx, 2 * x * y + cy];
  }
  return true;
}

// Iterations after the jump before the middle of a view escapes from the plane where the
// jump ends; a few when it takes its time.
function escapeOfMiddle({ jump, offsetX, offsetY, cx, cy }: FramePlan): number {
  const { coefficients, exponent } = jump;
  let [x, y] = [0, 0];
  for (let k = coefficients.length - 2; k >= 0; k -= 2) {
    [x, y] = [
      x * offsetX - y * offsetY + coefficients[k],
      x * offsetY + y * offsetX + coefficients[k + 1],
    ];
  }
  [x, y] = [x * 2 ** exponent, y * 2 ** exponent];
  for (let n = 0; n < ITERATION_BUDGET; n++) {
    if (x * x + y * y > 4) {
      return n;
    }
    [x, y] = [x * x - y * y + cx, 2 * x * y + cy];
  }
  return 10;
}

// Distance of a point from the centre of the view, in view heights.
function distance(view: ViewState, point: BigComplex): number {
  const offset = offsetInUnits(view.center, point, view.log2Scale);
  return Math.hypot(offset.x, offset.y);
}

// Where a new reference orbit starts: where the camera is heading, if it says so.
function startFor(view: ViewState, radius: number): BigComplex {
  const { focus, center } = view;
  return focus && distance(view, focus) <= MAX_REFERENCE_DISTANCE * radius ? focus : center;
}

function deepestFor(view: ViewState, radius: number): number {
  return Math.log2(radius) + view.log2Scale - (40 + 0.03 * Math.abs(view.log2Scale));
}

// Iterations of the true orbit that one of the plane of the view is worth. (Infinity will
// do past 1e308.)
function worthOf({ levels = [] }: ViewState): number {
  return levels.reduce((product, { period }) => product * period, 1);
}

// Where the pixels are in the disc of the polynomial.
function placement(view: ViewState, offset: { x: number; y: number }, reach: number) {
  const angle = view.angle ?? 0;
  return {
    stepX: Math.cos(angle) / reach,
    stepY: Math.sin(angle) / reach,
    offsetX: offset.x / reach,
    offsetY: offset.y / reach,
  };
}

function colors(view: ViewState, jump: JumpPlan, pace: Pace, worth: number) {
  const { origin, base, phase } = curveOf(pace, worth);
  return {
    colorShift: jump.iterations - origin,
    colorPhase: wrapped((view.phase ?? 0) + phase),
    colorBase: base,
  };
}

function sameLevels(a: readonly Level[], b: readonly Level[]): boolean {
  return a.length === b.length && a.every((level, i) => level === b[i]);
}

function samePoint(a: BigComplex | undefined, b: BigComplex | undefined): boolean {
  if (a === b) {
    return true;
  }
  return a !== undefined && b !== undefined && a.bits === b.bits && a.x === b.x && a.y === b.y;
}

// Same picture, up to its colours. The focus is only a hint: it is left out.
function sameGeometry(a: ViewState, b: ViewState, p: ImageSize, q: ImageSize): boolean {
  return (
    p.width === q.width &&
    p.height === q.height &&
    a.log2Scale === b.log2Scale &&
    a.angle === b.angle &&
    a.iterationsBefore === b.iterationsBefore &&
    a.phase === b.phase &&
    a.cx === b.cx &&
    a.cy === b.cy &&
    a.exactC === b.exactC &&
    a.parameterPlane === b.parameterPlane &&
    a.maxIterations === b.maxIterations &&
    sameLevels(a.levels ?? [], b.levels ?? []) &&
    samePoint(a.center, b.center)
  );
}
