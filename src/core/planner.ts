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
import type { ImageSize, ViewState } from "./types";
import type { Trap } from "./attractor";
import { findTrap } from "./attractor";
import { ReferenceOrbit } from "./orbit";
import type { JumpPlan } from "./jump";
import { planJump } from "./jump";
import { ITERATION_BUDGET } from "./config";

// Everything the shaders receive. Plain float64s, all of moderate size.
export type FramePlan = {
  jump: JumpPlan;
  // A pixel at p (offset from the centre of the image, in image heights, y up)
  // enters the polynomial at q = p · perHeight + (offsetX, offsetY).
  perHeight: number;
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

// Turns of the palette per iteration of depth: the slope of the colour curve at
// its origin (5.545 / 400 / ln 2 = 0.02), slightly less since most of the
// picture lies further out. A detail then keeps its colour, more or less, while
// the zoom goes past it.
const PHASE_PER_ITERATION = 0.018;

// A reference further from the centre than this many view radii is replaced.
// A point in the corner of the view is at one radius, and must qualify: it is
// where the camera goes when the user zooms there.
const MAX_REFERENCE_DISTANCE = 1.3;

// Keeps rounding from pushing a corner pixel out of the unit disc.
const RADIUS_MARGIN = 1 + 1e-6;

export class JumpPlanner {
  private orbit: ReferenceOrbit | null = null;
  // log2 of the smallest radius the orbit's precision was scheduled for.
  private deepest = 0;

  private trap: Trap | null = null;
  private trapC: { x: number; y: number } | null = null;

  private last: { view: ViewState; image: ImageSize; plan: FramePlan } | null = null;

  public plan(view: ViewState, image: ImageSize): FramePlan {
    if (this.last !== null && sameGeometry(this.last.view, view, this.last.image, image)) {
      return this.last.plan;
    }

    // Radius of the view (its half diagonal), in view heights.
    const radius = 0.5 * Math.hypot(image.width / image.height, 1) * RADIUS_MARGIN;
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
    const plan: FramePlan = {
      jump,
      perHeight: 1 / reach,
      offsetX: offset.x / reach,
      offsetY: offset.y / reach,
      budget: Math.max(0, Math.min(ITERATION_BUDGET, left)),
      trap,
      unrolled: Math.hypot(view.cx, view.cy) <= 2,
      colorShift: jump.iterations - jump.colorOrigin,
      colorPhase: (jump.colorOrigin * PHASE_PER_ITERATION) % 1,
    };
    this.last = { view, image: { ...image }, plan };
    return plan;
  }

  private trapFor(cx: number, cy: number): Trap | null {
    if (this.trapC === null || this.trapC.x !== cx || this.trapC.y !== cy) {
      this.trap = findTrap(cx, cy);
      this.trapC = { x: cx, y: cy };
    }
    return this.trap;
  }

  private orbitFor(view: ViewState, radius: number): ReferenceOrbit {
    const distance = (point: BigComplex): number => {
      const offset = offsetInUnits(view.center, point, view.log2Scale);
      return Math.hypot(offset.x, offset.y);
    };

    const current = this.orbit;
    if (
      current !== null &&
      current.cx === view.cx &&
      current.cy === view.cy &&
      distance(current.start) <= MAX_REFERENCE_DISTANCE * radius &&
      Math.log2(radius) + view.log2Scale >= this.deepest
    ) {
      return current;
    }

    const focus = view.focus;
    const start = focus && distance(focus) <= MAX_REFERENCE_DISTANCE * radius ? focus : view.center;
    const orbit = new ReferenceOrbit(start, view.cx, view.cy);
    // Schedule the precision for a somewhat deeper view, so that zooming on
    // does not need a new orbit every frame. The plan itself is discarded.
    const ahead = 40 + 0.03 * Math.abs(view.log2Scale);
    this.deepest = Math.log2(radius) + view.log2Scale - ahead;
    planJump(orbit, {
      log2Radius: this.deepest,
      radiusPixels: 1,
      trap: this.trapFor(view.cx, view.cy),
    });
    this.orbit = orbit;
    return orbit;
  }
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
    a.cx === b.cx &&
    a.cy === b.cy &&
    a.maxIterations === b.maxIterations &&
    samePoint(a.center, b.center)
  );
}
