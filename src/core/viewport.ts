// Viewport = mathematical camera in the complex plane.
// This class knows nothing about the render backends (WebGPU, WebGL2).
//
// The centre is a fixed-point number with as many digits as the zoom needs, and
// the view size a base-2 logarithm: only its magnitude matters, not its digits,
// and 1e-1000 does not fit in a float64.
//
// The zoom has no bottom. Past a certain depth the camera is pushed forward along
// the orbit of its centre, where the same picture is seen from short coordinates
// (core/descent.ts). `center` and `log2Scale` are then the current coordinates;
// `depth` is the true depth, and `angle` what the picture has turned by.
//
// The Mandelbrot set is a picture of the parameter plane, and the camera zooms into it
// as such, anywhere, down to 1e-1050 and further. There its coordinates have grown
// long. But a view that small looks like one of the Julia set of its own centre, the
// more so the deeper (Tan Lei, 1990), unless a small copy of the set is about to fill
// it. So the camera crosses over to that Julia set, and goes on without a bottom. And when
// it is a small copy that fills the view, the camera enters it: from there on it looks at
// the whole set again, in the coordinates of the copy (core/level.ts), and finds other
// copies there.

import type { BigComplex } from "./fixedPoint";
import { complexFromNumbers, fixedToNumber, offsetInUnits, translate } from "./fixedPoint";
import type { Crossing } from "./crossing";
import { PlanePoint } from "./crossing";
import type { Depth } from "./depth";
import { deeper, depthOfLog2, depthToNumber, sumOfDepths } from "./depth";
import type { Push, Similarity } from "./descent";
import { Descent, similarity, wrapAngle } from "./descent";
import type { Level } from "./level";
import { canLeaveFrom } from "./level";
import type { Floor, Shed } from "./nest";
import { Nest } from "./nest";
import type { Landing } from "./landing";
import { findLanding, plunge } from "./landing";
import type { Passage } from "./outside";
import { passOutside } from "./outside";
import { wrapped } from "./pace";
import type { Parameter } from "./parameter";
import { findMisiurewicz, float64Parameter } from "./parameter";
import type { CopyInView } from "./types";
import type { Find, ScoutRequest } from "./scout";
import { descend, scout } from "./scout";
import {
  CROSSING_ERROR_LOG2,
  CROSSING_LOG2_SCALE,
  DEAD_END_LOG2_SCALE,
  DEFAULT_C,
  DIVE_DECADES_PER_SECOND,
  ENTER_LOG2_HEIGHT,
  ENTER_RADIUS,
  FIRST_PUSH_LOG2_SCALE,
  LEAVE_LOG2_HEIGHT,
  LEAVE_RADIUS,
  PLANE_BOTTOM_LOG2_SCALE,
  NEXT_PUSH_LOG2_SCALE,
  POP_LOG2_SCALE,
} from "./config";

export type FractalSet = "julia" | "mandelbrot";

const INITIAL_VIEW = {
  julia: { x: 0, y: 0, log2Scale: Math.log2(3) },
  mandelbrot: { x: -0.65, y: 0, log2Scale: Math.log2(2.6) },
};
const INITIAL_LOG2_SCALE = INITIAL_VIEW.julia.log2Scale;

// A crossing refused because a small copy is near is tried again this much further
// down (log2): it takes the whole orbit of the centre to know.
const CROSSING_RETRY = 400;

// Where to end a visit to a small copy: the height of the view next to the size of the
// copy, whose unit is that of the whole set (log2).
const COPY_FRAMING = 1.7;

// Searches for the next copy of a dive that may fail in a row.
const MAX_MISSES = 5;

// Fastest a visit goes, in factors of ten per second, and how long it may take before
// it goes that fast (s).
const VISIT_DECADES_PER_SECOND = 12;
const VISIT_SECONDS = 12;

// Upper bound: barely above the default view (3.0). Beyond that the fractal
// shrinks until it disappears, so we prevent zooming out too far.
const MAX_LOG2_SCALE = 2; // a view height of 4

// Wheel zoom strength (exponential formula, smooth for mouse and trackpad). A
// trackpad pinch arrives as a wheel event with the control key set and much
// smaller steps.
const WHEEL_ZOOM_STRENGTH = 0.002;
const PINCH_ZOOM_STRENGTH = 0.01;

// The zoom closes the gap to its target exponentially, with this time constant
// (ms). In time rather than in frames: the same gesture feels the same at 60 and
// at 120 Hz.
const ZOOM_EASE_MS = 75;

// Same thing for the drift of the target towards the centre during a dive.
const DIVE_CENTERING_MS = 900;

// Gap, in factors of two, below which the zoom snaps to its target.
const SNAP = 1.5e-4;

// A view of what surrounds a copy, seen from inside: above this height (log2) the camera
// steps back into the plane outside; below, it follows the image there, once that is a dot
// of this size when it leaves the copy (small enough for the colours to have changed units).
const STEP_OUT_LOG2_HEIGHT = -40;
const OUTSIDE_LOG2_DOT = -34;

// Radius that holds any view, in view heights (log2): screens up to 7:1.
const VIEW_RADIUS_LOG2 = 2;

// A dive looks for more digits of its target when it has fewer than SPARE left
// below the view, and finds MORE of them at a time.
const SPARE_DIGITS = 150;
const MORE_DIGITS = 700;

// Up to this depth a chosen depth is reached in the original coordinates, through
// scenery that changes all the way down. Beyond, by way of the fixed point.
const DIRECT_DEPTH = 1000n;

// Up to this depth a chosen depth of the Mandelbrot set is reached from small copy to
// small copy, in a second or two. Beyond, by crossing over to a Julia set, at once.
const COPIES_DEPTH = 300n;

type Dive = {
  target: Landing;
  // Offset of the view centre from the target, in view heights.
  offsetX: number;
  offsetY: number;
  // Factors of ten per second.
  speed: number;
  // In the parameter plane: the height at which to leave for the next copy (log2),
  // and that copy once it is known. "asked": being looked for.
  leaveAt?: number;
  next?: Find | "asked" | "none";
  // Searches in a row that found nothing, and the period of the copy it heads for.
  misses?: number;
  period?: number;
  // A visit to one copy: ends there.
  visit?: boolean;
  // Goes into that copy, and looks for the next one from inside. Frames it has waited
  // there.
  enters?: boolean;
  waited?: number;
};

// Looks for the next copy of a dive. In a worker, in the application; `done` is then
// called later, and at once otherwise.
export type ScoutService = (request: ScoutRequest, done: (find: Find | null) => void) => void;

// Height below which the Mandelbrot set around c* is drawn as a Julia set (log2).
export function crossingHeight(branch: Crossing): number {
  return Math.min(
    CROSSING_LOG2_SCALE,
    CROSSING_ERROR_LOG2 - branch.similarity.strain,
    // (Rounded away from the view itself, which must qualify.)
    branch.log2Scale === undefined ? Infinity : branch.log2Scale + 1e-6,
  );
}

// The similarity between the two sets around c*, for a view of that height.
function crossingAt(branch: Crossing, log2Scale: number): Push {
  const point = branch.at(Math.max(400, Math.ceil(-log2Scale) + 128));
  const { log2, angle } = branch.similarity;
  return { before: point, after: point, steps: 1n, log2, angle, phase: 0 };
}

export class Viewport {
  public center: BigComplex = complexFromNumbers(0, 0);

  // log2 of the vertical size visible in the complex plane, in the current
  // coordinates. The smaller, the deeper the zoom.
  public log2Scale = INITIAL_LOG2_SCALE;

  // The point the current zoom converges to, if any (see ViewState.focus).
  public focus: BigComplex | undefined;

  public fractal: FractalSet = "julia";

  // Finds the way of a dive into the Mandelbrot set.
  public scoutService: ScoutService = (request, done) => done(scout(request));

  // The c of the Julia set the user picked, and the point where the camera crosses
  // over from the Mandelbrot set, once it is chosen.
  private julia = float64Parameter(DEFAULT_C.x, DEFAULT_C.y);
  private branch: Crossing | null = null;
  // The crossing itself, once it is behind.
  private crossed: Push | null = null;
  // The crossing is not tried above this height (log2).
  private crossBelow = FIRST_PUSH_LOG2_SCALE;

  private descent = new Descent(this.julia);

  // The small copies of the Mandelbrot set the camera is in.
  private nest = new Nest();

  // --- Smooth (inertial) zoom ---
  // The wheel does not change the scale directly: it moves a TARGET, and the
  // scale eases toward it (see advance). The anchor is the plane point under the
  // cursor, kept fixed during the whole motion.
  private targetLog2Scale = INITIAL_LOG2_SCALE;
  private anchorFx = 0; // normalized cursor position (aspect-corrected)
  private anchorFy = 0;

  private dive: Dive | null = null;

  // Set once a push has been refused, so as not to try again every frame.
  private deadEnd = false;

  // The copies the camera has left for a Julia set outside, and how to come back: above
  // that height (log2) it does.
  private readonly trail: {
    above: number;
    level: Level;
    descent: Descent;
    branch: Crossing | null;
    base: BigComplex;
    passage: Passage;
  }[] = [];

  // Where the zoom ends when the view is about what surrounds a copy, and it is too late to
  // leave the copy (log2): see goOutside.
  private bottom = -Infinity;

  // --- The set ---

  // Changes the parameter of the Julia set. Deep in one set, the place the camera
  // is at does not exist in another: returns true when that sent it back up.
  public setParameter(cx: number, cy: number): boolean {
    if (cx === this.julia.x && cy === this.julia.y) {
      return false;
    }
    this.julia = float64Parameter(cx, cy);
    if (this.fractal === "mandelbrot") {
      return false;
    }
    const wasUnderway = this.descent.isUnderway;
    this.descent = new Descent(this.julia);
    this.deadEnd = false;
    if (wasUnderway) {
      this.reset();
    }
    return wasUnderway;
  }

  // Switches between the Julia set and the Mandelbrot set, seen in full.
  public setFractal(fractal: FractalSet): void {
    this.fractal = fractal;
    this.reset();
  }

  // True while the camera looks at the parameter plane: the Mandelbrot set, before
  // it crosses over to a Julia set.
  public get inParameterPlane(): boolean {
    return this.fractal === "mandelbrot" && !this.descent.isUnderway;
  }

  // The small copies the camera is in, for the picture and for links.
  public get levels(): readonly Level[] {
    return this.nest.levels;
  }

  public get copies(): Nest {
    return this.nest;
  }

  // The c of the dynamical plane the camera is in.
  public get parameter(): Parameter {
    return this.descent.parameter;
  }

  // The point of the Mandelbrot set the camera has crossed over at, for links.
  public get crossing(): Crossing | null {
    return this.descent.isUnderway ? this.branch : null;
  }

  // --- Where the camera is ---

  // True depth: the height of the view is 10^-depth. Negative above 1.
  public get depth(): Depth {
    return deeper(sumOfDepths(this.nest.gained, this.descent.gained), depthOfLog2(this.log2Scale));
  }

  // Rotation of the picture with respect to the current coordinates.
  public get angle(): number {
    return this.nest.angle + this.descent.angle;
  }

  // Turns of the palette so far (core/pace.ts).
  public get phase(): number {
    return this.nest.phase + this.descent.phase;
  }

  // What the camera has shed by pushes in the plane it is in, for links.
  public get pushed(): { gained: Depth; angle: number; iterations: bigint; phase: number } | null {
    const { gained, angle, iterations, phase, isUnderway } = this.descent;
    return isUnderway ? { gained, angle, iterations, phase } : null;
  }

  // Iterations every point has already been through, in the plane of the camera.
  public get iterationsBefore(): bigint {
    // In the parameter plane a pixel starts from c, the first iterate of 0.
    return this.inParameterPlane ? 1n : this.descent.iterations;
  }

  // True once the coordinates of the camera are no longer the original ones.
  public get isUnderway(): boolean {
    return this.descent.isUnderway || !this.nest.isEmpty;
  }

  // Approximate centre, for display. Of the current coordinates only.
  public getCenterXNumber(): number {
    return fixedToNumber(this.center.x, this.center.bits);
  }

  public getCenterYNumber(): number {
    return fixedToNumber(this.center.y, this.center.bits);
  }

  // --- Moving at once ---

  // Puts the camera back to its initial state.
  public reset(): void {
    const { x, y, log2Scale } = INITIAL_VIEW[this.fractal];
    this.setView(complexFromNumbers(x, y), log2Scale);
  }

  // Moves to a view (a shared link). `pushed` describes a camera that was
  // already on its way down, `crossing` where it left the Mandelbrot set, `copies` the
  // small copies it is in.
  public setView(
    center: BigComplex,
    log2Scale: number,
    pushed?: { gained: Depth; angle: number; iterations: bigint; phase?: number },
    crossing?: Crossing,
    copies?: { floors: readonly Floor[]; shed: Shed; isOpen: boolean },
  ): void {
    this.dive = null;
    this.focus = undefined;
    this.deadEnd = false;
    this.bottom = -Infinity;
    this.trail.length = 0;
    this.nest = new Nest();
    if (copies !== undefined) {
      this.nest.resume(copies.floors, copies.shed, copies.isOpen);
    }
    this.crossBelow = FIRST_PUSH_LOG2_SCALE;
    this.branch = crossing ?? null;
    this.descent = new Descent(crossing ?? this.julia, this.worth);
    if (crossing !== undefined && pushed?.iterations === 1n) {
      // It has only crossed over: the way back is known.
      this.crossed = crossingAt(crossing, log2Scale);
      this.descent.add(this.crossed);
    } else if (pushed !== undefined) {
      this.descent.resume(pushed.gained, pushed.angle, pushed.iterations, pushed.phase);
    }
    this.center = center;
    this.log2Scale = this.clampScale(log2Scale);
    this.targetLog2Scale = this.log2Scale;
    this.settleCoordinates();
  }

  // Whether a depth is reached through the parameter plane, from copy to copy. That may
  // take seconds: see descentRequest.
  public isPlaneDepth(depth: bigint): boolean {
    return this.fractal === "mandelbrot" && depth <= COPIES_DEPTH;
  }

  // What to ask core/scout.ts for the way to a view height of 10^-depth.
  public descentRequest(depth: bigint, aspect: number): ScoutRequest & { target: number } {
    if (!this.inParameterPlane || depth <= this.depth.whole + 1n) {
      this.reset();
    }
    return {
      center: this.center,
      log2Scale: this.log2Scale,
      reach: 0.4 * Math.min(1, aspect),
      target: -Number(depth) * Math.log2(10),
    };
  }

  // Goes straight to a view height of 10^-depth, on a point of the set found in
  // the current view, or in the whole set when that would mean going up. False
  // when there is no such point.
  public goToDepth(depth: bigint, aspect: number, random?: () => number): boolean {
    if (this.isPlaneDepth(depth)) {
      const request = this.descentRequest(depth, aspect);
      const place = descend(request, random);
      if (place === null) {
        return false;
      }
      this.arrive(place, request.target);
      return true;
    }
    if (depth <= this.depth.whole + 1n) {
      this.reset();
    }
    if (this.inParameterPlane) {
      // Down to a branch point, and across.
      if (!this.holdNearCenter(aspect, random)) {
        return false;
      }
      this.center = this.focus!;
      this.log2Scale = crossingHeight(this.branch!) - 1;
      this.targetLog2Scale = this.log2Scale;
      this.settleCoordinates();
    }
    if (depth <= DIRECT_DEPTH && !this.descent.isUnderway) {
      const target = this.land(aspect, FIRST_PUSH_LOG2_SCALE - 300, random);
      if (target === null) {
        return false;
      }
      this.setView(target.point, -Number(depth) * Math.log2(10));
      this.focus = this.center;
      return true;
    }
    const request = { ...this.landingRequest(aspect), random };
    const arrival = plunge(this.descent, request, depth);
    if (arrival === null) {
      return false;
    }
    this.dive = null;
    this.deadEnd = false;
    this.center = arrival.point;
    this.focus = arrival.point;
    this.log2Scale = arrival.log2Scale;
    this.targetLog2Scale = arrival.log2Scale;
    return true;
  }

  // Moves into a chain of small copies, from the outside in, the last of which fills a view
  // of that height in its own unit (log2).
  public arriveInside(
    floors: readonly { level: Level; count: bigint }[],
    log2Height: number,
  ): void {
    this.reset();
    for (const { level, count } of floors) {
      this.nest.enter(level, count);
    }
    this.crossBelow = FIRST_PUSH_LOG2_SCALE;
    this.center = complexFromNumbers(0, 0);
    this.focus = this.center;
    this.log2Scale = log2Height;
    this.targetLog2Scale = log2Height;
    this.settleCoordinates();
  }

  // Moves to a place found by descend.
  public arrive(center: BigComplex, log2Scale: number): void {
    this.setView(center, log2Scale);
    this.focus = this.center;
  }

  // Pan from a mouse drag: dragging right = camera moves left; screen y is
  // inverted.
  public panByPixels(deltaX: number, deltaY: number, width: number, height: number): void {
    this.dive = null;
    this.focus = undefined;
    this.deadEnd = false;
    this.bottom = -Infinity;
    this.center = this.moved(
      this.center,
      (-deltaX / width) * (width / height),
      deltaY / height,
      this.log2Scale,
    );
  }

  // --- Zoom ---

  // Updates the zoom TARGET around the cursor from a wheel notch.
  // deltaY < 0 => zoom in, deltaY > 0 => zoom out.
  public nudgeZoom(
    mouseX: number,
    mouseY: number,
    rect: DOMRect,
    deltaY: number,
    pinch = false,
  ): "zoom" | "blocked" {
    const clamped = Math.max(-120, Math.min(120, deltaY));
    const strength = pinch ? PINCH_ZOOM_STRENGTH : WHEEL_ZOOM_STRENGTH;
    return this.nudgeZoomByFactor(mouseX, mouseY, rect, Math.exp(clamped * strength));
  }

  // Updates the zoom TARGET around a screen point (the zoom is then animated by
  // advance). The anchor = plane point under the cursor (or the pinch
  // midpoint), kept fixed. Returns "blocked" if we are already at a bound and
  // pushing further in the same direction (nothing to animate, the image would
  // be identical).
  public nudgeZoomByFactor(
    mouseX: number,
    mouseY: number,
    rect: DOMRect,
    factor: number,
  ): "zoom" | "blocked" {
    this.dive = null;
    this.deadEnd = false;
    if (factor > 1) {
      this.bottom = -Infinity;
    }
    // Anchor point position, centred on 0 and corrected for the aspect ratio.
    const aspect = rect.width / rect.height;
    this.anchorFx = ((mouseX - rect.left) / rect.width - 0.5) * aspect;
    this.anchorFy = 0.5 - (mouseY - rect.top) / rect.height; // screen y goes down
    this.focus = this.moved(this.center, this.anchorFx, this.anchorFy, this.log2Scale);

    const before = this.targetLog2Scale;
    this.targetLog2Scale = this.clampScale(before + Math.log2(factor));
    if (this.targetLog2Scale !== before) {
      return "zoom";
    }
    // Target unchanged: blocked only if the scale already sits on the bound.
    return this.log2Scale === this.targetLog2Scale ? "blocked" : "zoom";
  }

  // --- Dive ---

  // Starts zooming towards a point of the set in the current view, for as long
  // as nothing stops it. False when the view holds none.
  public startDive(aspect: number, random?: () => number): boolean {
    if (this.inParameterPlane) {
      const find = scout(this.scoutRequest(aspect), random);
      if (find !== null) {
        this.diveTo(find);
      }
      return find !== null;
    }
    // In the original coordinates, all the digits down to the first push are
    // found now, rather than in the middle of the zoom.
    const deepest = this.descent.isUnderway
      ? this.log2Scale - MORE_DIGITS
      : FIRST_PUSH_LOG2_SCALE - 300;
    const target = this.land(aspect, deepest, random);
    if (target === null) {
      return false;
    }
    const { x, y } = this.offsetFrom(target.point);
    this.dive = { target, offsetX: x, offsetY: y, speed: DIVE_DECADES_PER_SECOND };
    this.focus = target.point;
    return true;
  }

  // Starts a dive into the Mandelbrot set by a copy that scout has found.
  public diveTo(find: Find): void {
    this.headFor(find, DIVE_DECADES_PER_SECOND);
    this.goIn(find);
  }

  // Where the coordinates have grown long the dive goes on through the copy, rather than
  // around it.
  private goIn({ copy }: Find): void {
    if (this.isLong && copy.log2Scale + this.log2Scale > 0) {
      this.dive!.leaveAt = COPY_FRAMING - copy.log2Scale;
      this.dive!.enters = true;
    }
  }

  // Flies to a small copy of the Mandelbrot set, and stops where it fills the screen.
  public visit({ copy }: Find): void {
    const decades = (copy.log2Scale + this.log2Scale) * Math.log10(2);
    const speed = Math.max(
      DIVE_DECADES_PER_SECOND,
      Math.min(VISIT_DECADES_PER_SECOND, decades / VISIT_SECONDS),
    );
    this.headFor({ copy, log2Reach: COPY_FRAMING - copy.log2Scale }, speed);
    this.dive!.visit = true;
  }

  // What to ask core/scout.ts for a copy in the current view.
  public scoutRequest(aspect: number): ScoutRequest {
    return {
      center: this.center,
      log2Scale: this.log2Scale,
      reach: 0.4 * Math.min(1, aspect),
      ...(this.isLong ? { share: 1 } : {}),
    };
  }

  // True where the camera would rather enter a copy than go on with long coordinates.
  private get isLong(): boolean {
    return this.log2Scale < this.longBelow;
  }

  // Height below which that is so (log2). Links to the first plane hold every digit.
  private get longBelow(): number {
    return this.nest.isEmpty ? FIRST_PUSH_LOG2_SCALE : NEXT_PUSH_LOG2_SCALE;
  }

  // Iterations of the true orbit that one of this plane is worth, as a float64.
  private get worth(): number {
    return 10 ** depthToNumber(this.nest.worth);
  }

  // Whether the camera should enter the copy that the last picture was about.
  public shouldEnter(copy: CopyInView | null): copy is CopyInView {
    const [low, high] = ENTER_LOG2_HEIGHT;
    return (
      copy !== null &&
      this.inParameterPlane &&
      (this.isLong || this.dive?.enters === true) &&
      copy.log2Height > low &&
      copy.log2Height < high &&
      copy.distance < ENTER_RADIUS &&
      copy.inside
    );
  }

  // Enters a small copy of the set that is in view. The picture stays the same.
  public enter(level: Level): void {
    const move = this.nest.enter(level);
    this.follow(move);
    this.branch = null;
    this.crossBelow = FIRST_PUSH_LOG2_SCALE;
    if (this.dive !== null) {
      const { target, leaveAt } = this.dive;
      this.dive.target = { point: this.focus!, digits: target.digits - move.log2 };
      this.dive.leaveAt = leaveAt === undefined ? undefined : leaveAt + move.log2;
      this.dive.enters = false;
      this.dive.period = undefined;
    }
  }

  // The view is about what surrounds the copy the camera is in, says the last picture: its
  // image has left the copy as a dot of size 2^log2Dot. The camera follows it, as soon as
  // the way is a similarity: the picture stays the same. Returns the iterations it took, for the
  // colours; null as long as the camera stays where it is.
  public goOutside(log2Dot: number): { steps: number; period: number } | null {
    const level = this.nest.last;
    if (level === null) {
      return null;
    }
    // Not far into the copy the plane outside itself will do, small copies included.
    if (
      this.inParameterPlane &&
      this.nest.canLeave &&
      this.log2Scale > STEP_OUT_LOG2_HEIGHT &&
      canLeaveFrom(level, this.log2Scale)
    ) {
      this.stopDive();
      this.follow(this.nest.leave()!);
      this.branch = null;
      this.crossBelow = FIRST_PUSH_LOG2_SCALE;
      return null;
    }
    if (log2Dot > OUTSIDE_LOG2_DOT) {
      return null;
    }
    const passage = this.nest.canLeave ? this.passOutside(level) : null;
    if (passage === null) {
      this.stopDive();
      this.bottom = this.log2Scale;
      this.targetLog2Scale = this.log2Scale;
      return null;
    }
    return { steps: passage.steps, period: level.period };
  }

  // Follows the view out of the last copy, into the Julia set of its c in the plane outside.
  private passOutside(level: Level): Passage | null {
    const base = this.focus ?? this.center;
    const parameter = this.inParameterPlane ? null : this.descent.parameter;
    const passage = passOutside(level, base, parameter, this.log2Scale + VIEW_RADIUS_LOG2);
    if (passage === null) {
      return null;
    }
    const { point, steps, log2, angle } = passage;
    const { depth, angle: turned, iterationsBefore } = this;
    const { descent, branch } = this;
    this.stopDive();
    this.follow(similarity(base, point, log2, angle));
    this.nest.leave();
    this.trail.push({ above: this.log2Scale + 4, level, descent, branch, base, passage });
    this.branch = PlanePoint.fromDigits(passage.parameter);
    this.descent = new Descent(this.branch, this.worth);
    this.descent.resume(
      deeper(sumOfDepths(depth, this.nest.gained, -1n), -depthOfLog2(this.log2Scale)),
      wrapAngle(turned + angle - this.nest.angle),
      (iterationsBefore + BigInt(steps)) * BigInt(level.period) + 1n,
      0,
    );
    return passage;
  }

  // Turns the palette, so that a picture from another plane looks like the last one.
  public turnPalette(turns: number): void {
    this.descent.phase = wrapped(this.descent.phase + turns);
  }

  // The way back, when the camera zooms out past where it left a copy.
  private comeBackInside(): void {
    let last = this.trail.at(-1);
    while (last !== undefined && !this.descent.canReturn && this.log2Scale > last.above) {
      const { level, descent, branch, base, passage } = last;
      this.follow(similarity(passage.point, base, -passage.log2, -passage.angle));
      this.nest.enter(level);
      this.descent = descent;
      this.branch = branch;
      this.trail.pop();
      last = this.trail.at(-1);
    }
  }

  // Back out of copies that the view no longer fits in.
  private leaveCopies(): void {
    while (this.nest.canLeave) {
      const x = fixedToNumber(this.center.x, this.center.bits);
      const y = fixedToNumber(this.center.y, this.center.bits);
      if (this.log2Scale < LEAVE_LOG2_HEIGHT && Math.hypot(x, y) < LEAVE_RADIUS) {
        return;
      }
      this.stopDive();
      this.follow(this.nest.leave()!);
      this.branch = null;
      this.crossBelow = FIRST_PUSH_LOG2_SCALE;
    }
  }

  private headFor({ copy, log2Reach }: Find, speed: number): void {
    const target = { point: copy.center, digits: 64 - log2Reach };
    const { x, y } = this.offsetFrom(target.point);
    this.dive = { target, offsetX: x, offsetY: y, speed, leaveAt: log2Reach, period: copy.period };
    this.focus = target.point;
  }

  public stopDive(): void {
    this.dive = null;
    this.targetLog2Scale = this.log2Scale;
  }

  public get isDiving(): boolean {
    return this.dive !== null;
  }

  // --- Animation ---

  // Advances the running animation (zoom or dive) by `elapsedMs`. Returns true
  // while still moving.
  public advance(elapsedMs: number): boolean {
    if (this.dive !== null) {
      return this.advanceDive(this.dive, elapsedMs);
    }
    // In log space, for a uniform perceived speed.
    const gap = this.targetLog2Scale - this.log2Scale;
    if (Math.abs(gap) < SNAP) {
      if (gap !== 0) {
        this.applyScaleAnchored(this.targetLog2Scale);
      }
      return false;
    }
    this.applyScaleAnchored(this.log2Scale + gap * (1 - Math.exp(-elapsedMs / ZOOM_EASE_MS)));
    return true;
  }

  private advanceDive(dive: Dive, elapsedMs: number): boolean {
    const step = (dive.speed * Math.log2(10) * elapsedMs) / 1000;
    // Not past the last digit of the target: the next one may still be on its way.
    const bottom = this.inParameterPlane ? (dive.leaveAt ?? -Infinity) : -Infinity;
    this.log2Scale = Math.max(Math.min(this.log2Scale, bottom), this.log2Scale - step);
    this.targetLog2Scale = this.log2Scale;
    const kept = Math.exp((-elapsedMs * Math.max(1, dive.speed / 3)) / DIVE_CENTERING_MS);
    dive.offsetX *= kept;
    dive.offsetY *= kept;
    this.center = this.moved(dive.target.point, dive.offsetX, dive.offsetY, this.log2Scale);
    this.settleCoordinates();
    if (this.deadEnd || !this.lookFurther(dive)) {
      this.stopDive();
      return false;
    }
    return true;
  }

  // Keeps the target of a dive known to more digits than the view shows: finds
  // another point of the set, so close to it that the difference is far below a
  // pixel. False if there is none, which should not happen.
  private lookFurther(dive: Dive): boolean {
    if (this.inParameterPlane) {
      return this.lookForNextCopy(dive);
    }
    if (dive.target.digits + this.log2Scale >= SPARE_DIGITS) {
      return true;
    }
    const further = findLanding({
      center: dive.target.point,
      log2Scale: -(dive.target.digits - 30),
      radius: 0.4,
      parameter: this.descent.parameter,
      bits: Math.ceil(dive.target.digits) + MORE_DIGITS,
    });
    if (further === null) {
      return false;
    }
    dive.target = further;
    this.focus = further.point;
    return true;
  }

  // From copy to copy: the next one is looked for as soon as the last one is known,
  // around where the camera will be when it leaves it. False when the dive is over.
  private lookForNextCopy(dive: Dive): boolean {
    if (dive.leaveAt === undefined) {
      return true;
    }
    if (dive.visit) {
      return this.log2Scale > dive.leaveAt;
    }
    if (dive.enters) {
      // Until the picture has the copy in it. If it cannot be entered after all, the dive
      // goes on around it.
      dive.enters = this.log2Scale > dive.leaveAt || (dive.waited = (dive.waited ?? 0) + 1) < 30;
      return true;
    }
    if (dive.next === undefined) {
      dive.next = "asked";
      this.scoutService(
        {
          center: dive.target.point,
          log2Scale: dive.leaveAt,
          reach: 0.35,
          period: dive.period,
          ...(dive.leaveAt < this.longBelow ? { share: 1 } : {}),
        },
        (find) => {
          dive.next = find ?? "none";
        },
      );
    }
    if (this.log2Scale > dive.leaveAt || dive.next === "asked") {
      return true;
    }
    if (dive.next === "none") {
      dive.misses = (dive.misses ?? 0) + 1;
      dive.next = undefined;
      return dive.misses < MAX_MISSES;
    }
    const { next, speed } = dive;
    this.headFor(next, speed);
    this.goIn(next);
    return true;
  }

  // Applies a new scale while keeping the anchor fixed: the centre moves by
  // anchor * (scale before - scale after), computed in units of the scale before.
  private applyScaleAnchored(log2Scale: number): void {
    const before = this.log2Scale;
    this.log2Scale = this.clampScale(log2Scale);
    const change = 1 - 2 ** (this.log2Scale - before);
    this.center = this.moved(
      this.center,
      this.anchorFx * change,
      this.anchorFy * change,
      before,
      64 + Math.ceil(Math.abs(before - this.log2Scale)),
    );
    this.settleCoordinates();
  }

  // --- Coordinates ---

  // Pushes the camera forward when its coordinates have grown long, and takes it
  // back when it zooms out past where it came in. Neither changes the picture.
  private settleCoordinates(): void {
    this.comeBackInside();
    if (this.inParameterPlane) {
      this.leaveCopies();
      this.branch ??= this.pointToCrossAt();
      if (this.branch === null || this.log2Scale >= crossingHeight(this.branch)) {
        return;
      }
      this.crossOver(this.branch);
    }
    const limit = this.descent.isUnderway ? NEXT_PUSH_LOG2_SCALE : FIRST_PUSH_LOG2_SCALE;
    if (this.log2Scale < limit && !this.deadEnd) {
      const base = this.dive?.target.point ?? this.focus ?? this.center;
      const digits = this.dive?.target.digits ?? 64 - this.log2Scale;
      const move = this.descent.push(base, digits, this.log2Scale + VIEW_RADIUS_LOG2);
      if (move === null) {
        this.deadEnd = true;
      } else {
        this.follow(move);
        if (this.dive !== null) {
          this.dive.target = { point: this.focus!, digits: digits - move.log2 };
        }
      }
    }
    while (this.descent.canReturn && this.log2Scale > this.popLog2Scale) {
      this.dive = null;
      this.follow(this.descent.pop()!);
      if (this.inParameterPlane) {
        // Free again: the next crossing may be somewhere else.
        this.branch = null;
      }
    }
  }

  // Deep enough for long coordinates to be a burden: the point the camera is heading
  // for, if the set looks like a Julia set around it. Null as long as it does not.
  private pointToCrossAt(): Crossing | null {
    // (A dive in the parameter plane has a copy ahead of it.)
    if (this.log2Scale >= this.crossBelow || this.dive !== null) {
      return null;
    }
    const point = new PlanePoint(this.focus ?? this.center, this.log2Scale);
    if (this.log2Scale < crossingHeight(point)) {
      return point;
    }
    this.crossBelow = this.log2Scale - CROSSING_RETRY;
    return null;
  }

  // From the Mandelbrot set to the Julia set of c*. A point c* + δ of the first
  // behaves, after one more iteration, like the point c* + κδ of the second.
  private crossOver(branch: Crossing): void {
    const push = crossingAt(branch, this.log2Scale);
    this.crossed = push;
    this.descent = new Descent(branch, this.worth);
    this.descent.add(push);
    this.follow(similarity(push.before, push.after, push.log2, push.angle));
  }

  // How far out the zoom goes in a plane that was entered from another: up to where it goes
  // back there, or as far as the coordinates hold when nobody knows the way.
  private get wayUp(): number {
    const last = this.trail.at(-1);
    return last === undefined ? this.popLog2Scale : last.above + 1;
  }

  // The scale above which the last push is undone. The crossing has its own: the
  // height of the view in the parameter plane is what it depends on.
  private get popLog2Scale(): number {
    const { lastPush } = this.descent;
    return this.branch !== null && lastPush !== null && lastPush === this.crossed
      ? crossingHeight(this.branch) + 4 + lastPush.log2
      : POP_LOG2_SCALE;
  }

  // Looks for a Misiurewicz point around a place of the screen, and focuses on it.
  private holdOn(fx: number, fy: number, radius: number): boolean {
    const place = this.moved(this.center, fx, fy, this.log2Scale);
    const found = findMisiurewicz(
      fixedToNumber(place.x, place.bits),
      fixedToNumber(place.y, place.bits),
      radius * 2 ** this.log2Scale,
    );
    if (found === null) {
      return false;
    }
    this.branch = found;
    this.focus = found.at(400);
    return true;
  }

  // The same around random places of the view: the set has many branches, and it should
  // not always be the same one.
  private holdNearCenter(aspect: number, random: () => number = Math.random): boolean {
    const reach = 0.35 * Math.min(1, aspect);
    for (let attempt = 0; attempt < 60; attempt++) {
      const r = reach * Math.sqrt(random());
      const angle = 2 * Math.PI * random();
      if (this.holdOn(r * Math.cos(angle), r * Math.sin(angle), 0.1 * reach)) {
        return true;
      }
    }
    return false;
  }

  // Moves everything the camera knows through a similarity.
  private follow(move: Similarity): void {
    this.center = move.map(this.center, this.log2Scale);
    if (this.dive !== null) {
      this.focus = move.map(this.dive.target.point, this.log2Scale);
    } else if (this.focus !== undefined) {
      this.focus = move.map(this.focus, this.log2Scale);
    }
    this.log2Scale += move.log2;
    this.targetLog2Scale += move.log2;
  }

  private clampScale(log2Scale: number): number {
    // A link opened below the surface does not say what is above it.
    const top =
      this.descent.isUnderway && !this.descent.canReturn
        ? this.wayUp
        : this.nest.canLeave
          ? LEAVE_LOG2_HEIGHT + 1
          : MAX_LOG2_SCALE;
    const bottom = this.inParameterPlane ? PLANE_BOTTOM_LOG2_SCALE : DEAD_END_LOG2_SCALE;
    return Math.max(bottom, Math.min(top, Math.max(this.bottom, log2Scale)));
  }

  // The point (dx, dy) screen heights away from another one, on a view of height
  // 2^log2Scale.
  private moved(
    point: BigComplex,
    dx: number,
    dy: number,
    log2Scale: number,
    guardBits?: number,
  ): BigComplex {
    const cos = Math.cos(this.angle);
    const sin = Math.sin(this.angle);
    return translate(point, dx * cos - dy * sin, dx * sin + dy * cos, log2Scale, guardBits);
  }

  // Offset of the centre from a point, in screen heights.
  private offsetFrom(point: BigComplex): { x: number; y: number } {
    const { x, y } = offsetInUnits(this.center, point, this.log2Scale);
    const cos = Math.cos(this.angle);
    const sin = Math.sin(this.angle);
    return { x: x * cos + y * sin, y: y * cos - x * sin };
  }

  private landingRequest(aspect: number) {
    return {
      center: this.center,
      log2Scale: this.log2Scale,
      // Inside the view on every screen shape, and away from its edges.
      radius: 0.4 * Math.min(1, aspect),
      parameter: this.descent.parameter,
    };
  }

  private land(aspect: number, deepestLog2Scale: number, random?: () => number): Landing | null {
    const bits = Math.ceil(-Math.min(deepestLog2Scale, this.log2Scale - MORE_DIGITS));
    return findLanding({ ...this.landingRequest(aspect), bits, random });
  }
}
