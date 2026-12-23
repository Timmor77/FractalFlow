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
import { offsetInUnits } from "./fixedPoint";
import type { ImageSize, RenderInfo, ViewState } from "./types";
import type { Trap } from "./attractor";
import { findTrap } from "./attractor";
import { ReferenceOrbit } from "./orbit";
import { float64Parameter } from "./parameter";
import { CriticalOrbit } from "./criticalOrbit";
import type { JumpPlan } from "./jump";
import { planJump } from "./jump";
import type { Ladder } from "./ladder";
import { buildLadder, packRungs } from "./ladder";
import { planParameterJump } from "./parameterJump";
import { ITERATION_BUDGET, LADDER_LOG2_RADIUS } from "./config";

// The ladder of a view of the Mandelbrot set (core/ladder.ts), as the shaders read it.
// Complex numbers and their exponents: value = (x + iy) · 2^e.
export type LadderPlan = {
  // The rungs, packed. The same array as long as they do not change.
  data: Float32Array;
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
  // Colour: palette position = curve(iterations after the jump + colorShift)
  // + colorPhase. See JumpPlan.colorOrigin.
  colorShift: number;
  colorPhase: number;
};

// Turns of the palette per thousand iterations of depth: the slope of the colour
// curve at its origin (5.545 / 400 / ln 2 = 0.02), slightly less since most of the
// picture lies further out. A detail then keeps its colour, more or less, while
// the zoom goes past it. An integer, so that iterations by the googol can be
// reduced to a fraction of a turn exactly.
const PHASE_PER_THOUSAND = 18;

// A reference further from the centre than this many view radii is replaced.
// A point in the corner of the view is at one radius, and must qualify: it is
// where the camera goes when the user zooms there.
const MAX_REFERENCE_DISTANCE = 1.3;

// Keeps rounding from pushing a corner pixel out of the unit disc.
const RADIUS_MARGIN = 1 + 1e-6;

// Size of the image of a view, handed over by the first polynomial, above which its
// pixels do not need the whole ladder (log2).
const FAR_FROM_ZERO = -12;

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
  private ladder: { orbit: CriticalOrbit; ladder: Ladder; data: Float32Array } | null = null;

  private last: { view: ViewState; image: ImageSize; plan: FramePlan } | null = null;

  public plan(view: ViewState, image: ImageSize): FramePlan {
    if (this.last !== null && sameGeometry(this.last.view, view, this.last.image, image)) {
      return this.last.plan;
    }

    // Radius of the view (its half diagonal), in view heights.
    const radius = 0.5 * Math.hypot(image.width / image.height, 1) * RADIUS_MARGIN;
    const plan = view.parameterPlane
      ? this.planParameter(view, image, radius)
      : this.planDynamical(view, image, radius);
    this.last = { view, image: { ...image }, plan };
    return plan;
  }

  private planDynamical(view: ViewState, image: ImageSize, radius: number): FramePlan {
    const trap = this.trapFor(view.cx, view.cy);
    const orbit = this.orbitFor(view, radius);
    const offset = offsetInUnits(view.center, orbit.start, view.log2Scale);
    const reach = Math.hypot(offset.x, offset.y) + radius;
    const jump = planJump(orbit, {
      log2Radius: Math.log2(reach) + view.log2Scale,
      radiusPixels: reach * image.height,
      viewShare: radius / reach,
      trap,
    });
    const left = (view.maxIterations ?? Infinity) - jump.iterations;
    return {
      ...placement(view, offset, reach),
      ...colors(view, jump),
      jump,
      cx: orbit.parameter.x,
      cy: orbit.parameter.y,
      parameterRadius: 0,
      parameterPlane: false,
      ladder: null,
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
      viewShare: radius / reach,
    });
    const ladder =
      log2Radius < LADDER_LOG2_RADIUS
        ? this.ladderFor(orbit, log2Radius, jump.exponent > FAR_FROM_ZERO)
        : null;
    // A ladder counts work, not iterations: a rung may be worth a million.
    const left = ladder === null ? (view.maxIterations ?? Infinity) - jump.iterations : Infinity;
    return {
      ...placement(view, offset, reach),
      ...colors(view, jump),
      jump,
      cx: orbit.orbit.x[0],
      cy: orbit.orbit.y[0],
      parameterRadius: 2 ** log2Radius,
      parameterPlane: true,
      ladder,
      budget: Math.max(0, Math.min(ITERATION_BUDGET, left)),
      trap: null,
      // A c outside that disc escapes at once and for good.
      unrolled: true,
    };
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
    this.critical = new CriticalOrbit(startFor(view, radius), deepestFor(view, radius));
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
    const { ladder, data } = this.ladder;
    // R as a mantissa and a power of two: at great depth it is no float.
    const whole = Math.floor(log2Radius);
    const mantissa = 2 ** (log2Radius - whole);
    const { kappa, core } = ladder;
    return {
      data,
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
export function describePlan({ jump, ladder }: FramePlan): Omit<RenderInfo, "cpuMs"> {
  return {
    jumped: jump.iterations,
    copyPeriod: ladder?.core?.period ?? 0,
    // Its image is about to escape and is still a dot, away from 0.
    flat: jump.stop === "escape" && jump.exponent > -4 && jump.size < FLAT_SIZE,
  };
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

function colors(view: ViewState, jump: JumpPlan) {
  const before = Number((view.iterationsBefore ?? 0n) % 1000n);
  return {
    colorShift: jump.iterations - jump.colorOrigin,
    colorPhase: (((before + jump.colorOrigin) * PHASE_PER_THOUSAND) / 1000) % 1,
  };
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
    a.cx === b.cx &&
    a.cy === b.cy &&
    a.exactC === b.exactC &&
    a.parameterPlane === b.parameterPlane &&
    a.maxIterations === b.maxIterations &&
    samePoint(a.center, b.center)
  );
}
