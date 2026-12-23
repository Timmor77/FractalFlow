// Viewport = mathematical camera in the complex plane.
// This class knows nothing about the render backends (WebGPU, WebGL2).
//
// The centre is a fixed-point number whose precision grows with the zoom, so
// there is always room to move by a fraction of a pixel. The view size is kept
// as a base-2 logarithm: only its magnitude matters, not its digits, and
// 1e-1000 does not fit in a float64.

import type { BigComplex } from "./fixedPoint";
import { complexFromNumbers, fixedToNumber, offsetInUnits, translate } from "./fixedPoint";
import { DIVE_DECADES_PER_SECOND, VALIDATED_MIN_LOG2_SCALE } from "./config";

const INITIAL_LOG2_SCALE = Math.log2(3);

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

type Dive = {
  target: BigComplex;
  // Offset of the view centre from the target, in view heights.
  offsetX: number;
  offsetY: number;
};

export class Viewport {
  public center: BigComplex = complexFromNumbers(0, 0);

  // log2 of the vertical size visible in the complex plane. The smaller, the
  // deeper the zoom.
  public log2Scale = INITIAL_LOG2_SCALE;

  // The point the current zoom converges to, if any (see ViewState.focus).
  public focus: BigComplex | undefined;

  // --- Smooth (inertial) zoom ---
  // The wheel does not change the scale directly: it moves a TARGET, and the
  // scale eases toward it (see advance). The anchor is the plane point under the
  // cursor, kept fixed during the whole motion.
  private targetLog2Scale = INITIAL_LOG2_SCALE;
  private anchorFx = 0; // normalized cursor position (aspect-corrected)
  private anchorFy = 0;

  private dive: Dive | null = null;

  // Puts the camera back to its initial state.
  public reset(): void {
    this.setView(complexFromNumbers(0, 0), INITIAL_LOG2_SCALE);
  }

  // Moves to a view at once (a shared link, a chosen depth).
  public setView(center: BigComplex, log2Scale: number, focus?: BigComplex): void {
    this.dive = null;
    this.center = center;
    this.log2Scale = clampScale(log2Scale);
    this.targetLog2Scale = this.log2Scale;
    this.focus = focus;
  }

  // Zoom level: 0 at start, +1 per 2x zoom factor.
  public getZoomLevel(): number {
    return Math.max(0, INITIAL_LOG2_SCALE - this.log2Scale);
  }

  // True at the zoom floor. Beyond that, zooming changes nothing: no point
  // re-rendering.
  public isAtMaxDepth(): boolean {
    return this.log2Scale <= VALIDATED_MIN_LOG2_SCALE;
  }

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
    // Anchor point position, centred on 0 and corrected for the aspect ratio.
    const aspect = rect.width / rect.height;
    this.anchorFx = ((mouseX - rect.left) / rect.width - 0.5) * aspect;
    this.anchorFy = 0.5 - (mouseY - rect.top) / rect.height; // screen y goes down
    this.focus = translate(this.center, this.anchorFx, this.anchorFy, this.log2Scale);

    const before = this.targetLog2Scale;
    this.targetLog2Scale = clampScale(before + Math.log2(factor));
    if (this.targetLog2Scale !== before) {
      return "zoom";
    }
    // Target unchanged: blocked only if the scale already sits on the bound.
    return this.log2Scale === this.targetLog2Scale ? "blocked" : "zoom";
  }

  // Starts zooming towards a point, for as long as nothing stops it.
  public startDive(target: BigComplex): void {
    const offset = offsetInUnits(this.center, target, this.log2Scale);
    this.dive = { target, offsetX: offset.x, offsetY: offset.y };
    this.focus = target;
  }

  public stopDive(): void {
    this.dive = null;
    this.targetLog2Scale = this.log2Scale;
  }

  public get isDiving(): boolean {
    return this.dive !== null;
  }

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
    const speed = DIVE_DECADES_PER_SECOND * Math.log2(10);
    this.log2Scale = clampScale(this.log2Scale - (speed * elapsedMs) / 1000);
    this.targetLog2Scale = this.log2Scale;
    const kept = Math.exp(-elapsedMs / DIVE_CENTERING_MS);
    dive.offsetX *= kept;
    dive.offsetY *= kept;
    this.center = translate(dive.target, dive.offsetX, dive.offsetY, this.log2Scale);
    if (this.isAtMaxDepth()) {
      this.dive = null;
      return false;
    }
    return true;
  }

  // Applies a new scale while keeping the anchor fixed: the centre moves by
  // anchor * (scale before - scale after), computed in units of the scale before.
  private applyScaleAnchored(log2Scale: number): void {
    const before = this.log2Scale;
    this.log2Scale = clampScale(log2Scale);
    const change = 1 - 2 ** (this.log2Scale - before);
    this.center = translate(
      this.center,
      this.anchorFx * change,
      this.anchorFy * change,
      before,
      64 + Math.ceil(Math.abs(before - this.log2Scale)),
    );
  }

  // Pan from a mouse drag: dragging right = camera moves left; screen y is
  // inverted.
  public panByPixels(deltaX: number, deltaY: number, width: number, height: number): void {
    this.dive = null;
    this.focus = undefined;
    this.center = translate(
      this.center,
      (-deltaX / width) * (width / height),
      deltaY / height,
      this.log2Scale,
    );
  }

  // Approximate centre, for display.
  public getCenterXNumber(): number {
    return fixedToNumber(this.center.x, this.center.bits);
  }

  public getCenterYNumber(): number {
    return fixedToNumber(this.center.y, this.center.bits);
  }
}

function clampScale(log2Scale: number): number {
  return Math.max(VALIDATED_MIN_LOG2_SCALE, Math.min(MAX_LOG2_SCALE, log2Scale));
}
