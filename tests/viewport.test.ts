// Viewport (camera) tests.
//
// The headline property is the zoom-at-cursor invariant: the complex-plane
// point under the cursor must stay fixed through an entire animated zoom, at any
// depth.

import { describe, it, expect } from "vitest";
import { Viewport } from "../src/core/viewport";
import type { BigComplex } from "../src/core/fixedPoint";
import { complexFromNumbers, offsetInUnits, translate } from "../src/core/fixedPoint";
import { VALIDATED_MIN_LOG2_SCALE } from "../src/core/config";

const LOG2_10 = Math.log2(10);

// Minimal DOMRect stand-in (Viewport only reads left/top/width/height).
function makeRect(width: number, height: number): DOMRect {
  return { left: 0, top: 0, width, height } as DOMRect;
}

// Complex-plane point under a screen pixel, using the same mapping as the
// shaders: centre + (px/w - 0.5) * aspect * scale (x), centre + (0.5 - py/h) * scale (y).
function pointUnderCursor(vp: Viewport, px: number, py: number, w: number, h: number): BigComplex {
  return translate(vp.center, (px / w - 0.5) * (w / h), 0.5 - py / h, vp.log2Scale, 200);
}

// Distance between two points, in units of 2^log2Unit.
function distance(a: BigComplex, b: BigComplex, log2Unit: number): number {
  const offset = offsetInUnits(a, b, log2Unit);
  return Math.hypot(offset.x, offset.y);
}

// Runs the zoom animation to completion (advance returns false when done).
function settleZoom(vp: Viewport, frameMs = 1000 / 60): number {
  let frames = 0;
  while (vp.advance(frameMs) && frames < 1000) {
    frames += 1;
  }
  return frames;
}

describe("zoom-at-cursor invariant", () => {
  it.each([0, 12, 100, 900])("keeps the point under the cursor fixed at 1e-%i", (depth) => {
    const vp = new Viewport();
    const [w, h] = [800, 600];
    const [px, py] = [600, 150]; // off-centre cursor
    vp.setView(complexFromNumbers(-0.3, 0.2), -depth * LOG2_10);

    const before = pointUnderCursor(vp, px, py, w, h);
    expect(vp.nudgeZoomByFactor(px, py, makeRect(w, h), 0.05)).toBe("zoom");
    settleZoom(vp);

    expect(vp.log2Scale).toBeCloseTo(-depth * LOG2_10 + Math.log2(0.05), 9);
    // Fixed to a millionth of a pixel of the final view.
    const drift = distance(pointUnderCursor(vp, px, py, w, h), before, vp.log2Scale);
    expect(drift * h).toBeLessThan(1e-6);
  });

  it("keeps the point fixed while zooming back out", () => {
    const vp = new Viewport();
    const [w, h] = [1024, 768];
    const [px, py] = [100, 700];

    vp.nudgeZoomByFactor(px, py, makeRect(w, h), 0.25);
    settleZoom(vp);
    const before = pointUnderCursor(vp, px, py, w, h);
    vp.nudgeZoomByFactor(px, py, makeRect(w, h), 2.0);
    settleZoom(vp);
    expect(distance(pointUnderCursor(vp, px, py, w, h), before, 0)).toBeLessThan(1e-12);
  });

  it("offers the anchor as the point to keep the orbit around", () => {
    const vp = new Viewport();
    vp.nudgeZoomByFactor(600, 150, makeRect(800, 600), 0.5);
    expect(distance(vp.focus!, pointUnderCursor(vp, 600, 150, 800, 600), 0)).toBeLessThan(1e-12);
    vp.panByPixels(10, 0, 800, 600);
    expect(vp.focus).toBeUndefined();
  });
});

describe("animation speed", () => {
  it("takes the same time at 30, 60 and 120 frames per second", () => {
    const durations = [30, 60, 120].map((fps) => {
      const vp = new Viewport();
      vp.nudgeZoomByFactor(400, 300, makeRect(800, 600), 0.5);
      return settleZoom(vp, 1000 / fps) / fps;
    });
    expect(Math.max(...durations) - Math.min(...durations)).toBeLessThan(0.05);
  });

  it("zooms by the ratio of the fingers on a trackpad pinch", () => {
    const [wheel, pinch] = [false, true].map((isPinch) => {
      const vp = new Viewport();
      vp.nudgeZoom(400, 300, makeRect(800, 600), -20, isPinch);
      settleZoom(vp);
      return vp.getZoomLevel();
    });
    expect(pinch / wheel).toBeCloseTo(5, 6);
  });
});

describe("zoom bounds", () => {
  it("clamps setView into the validated range", () => {
    const vp = new Viewport();
    vp.setView(complexFromNumbers(0, 0), -5000);
    expect(vp.log2Scale).toBe(VALIDATED_MIN_LOG2_SCALE);
    expect(vp.isAtMaxDepth()).toBe(true);
    vp.setView(complexFromNumbers(0, 0), 10);
    expect(vp.log2Scale).toBe(2);
  });

  it("reports 'blocked' only when pinned at a bound", () => {
    const vp = new Viewport();
    const rect = makeRect(800, 600);
    vp.setView(complexFromNumbers(0, 0), VALIDATED_MIN_LOG2_SCALE);
    expect(vp.nudgeZoomByFactor(400, 300, rect, 0.5)).toBe("blocked"); // pushing deeper
    expect(vp.nudgeZoomByFactor(400, 300, rect, 2.0)).toBe("zoom"); // backing off works
  });

  it("never reports a negative zoom level", () => {
    const vp = new Viewport();
    expect(vp.getZoomLevel()).toBe(0);
    vp.setView(complexFromNumbers(0, 0), 2); // zoomed OUT past the default
    expect(vp.getZoomLevel()).toBe(0);
    vp.setView(complexFromNumbers(0, 0), Math.log2(1.5));
    expect(vp.getZoomLevel()).toBeCloseTo(1, 12); // one 2x factor
  });
});

describe("pan", () => {
  it("moves the centre by exactly the dragged complex distance", () => {
    const vp = new Viewport();
    const [w, h] = [800, 600];

    // Dragging a full canvas width to the right moves the camera left by
    // scale * aspect; screen y is inverted.
    vp.panByPixels(w, 0, w, h);
    expect(vp.getCenterXNumber()).toBeCloseTo(-3.0 * (w / h), 12);
    expect(vp.getCenterYNumber()).toBe(0);

    vp.panByPixels(0, h, w, h);
    expect(vp.getCenterYNumber()).toBeCloseTo(3.0, 12);
  });

  it("still moves by a pixel at the zoom floor", () => {
    const vp = new Viewport();
    const start = complexFromNumbers(0.3, 0.1);
    vp.setView(start, VALIDATED_MIN_LOG2_SCALE);
    vp.panByPixels(-1, 0, 1000, 1000);
    const moved = offsetInUnits(vp.center, start, VALIDATED_MIN_LOG2_SCALE);
    expect(moved.x).toBeCloseTo(1e-3, 12);
    expect(moved.y).toBe(0);
  });
});

describe("dive", () => {
  it("brings the target to the centre and stops at the floor", () => {
    const vp = new Viewport();
    const target = complexFromNumbers(0.4, -0.3, 4000);
    vp.startDive(target);
    expect(vp.isDiving).toBe(true);
    let seconds = 0;
    while (vp.advance(1000 / 60) && seconds < 2000) {
      seconds += 1 / 60;
    }
    // One factor of ten per second, from 3 down to 1e-1000.
    expect(seconds).toBeGreaterThan(995);
    expect(seconds).toBeLessThan(1005);
    expect(vp.isAtMaxDepth()).toBe(true);
    expect(vp.isDiving).toBe(false);
    expect(distance(vp.center, target, vp.log2Scale)).toBeLessThan(1e-6);
  });

  it("does not jump when it starts, and gives way to any input", () => {
    const vp = new Viewport();
    vp.setView(complexFromNumbers(0.1, 0.1), -20);
    const before = vp.center;
    vp.startDive(translate(before, 0.3, 0.2, -20));
    vp.advance(1000 / 60);
    expect(distance(vp.center, before, -20)).toBeLessThan(0.02);
    vp.panByPixels(5, 5, 800, 600);
    expect(vp.isDiving).toBe(false);
  });
});

describe("state restore and reset", () => {
  it("reset() restores the initial view, including the zoom target", () => {
    const vp = new Viewport();
    vp.nudgeZoomByFactor(100, 100, makeRect(800, 600), 0.1);
    settleZoom(vp);
    vp.panByPixels(50, 80, 800, 600);

    vp.reset();
    expect(vp.getCenterXNumber()).toBe(0);
    expect(vp.getCenterYNumber()).toBe(0);
    expect(2 ** vp.log2Scale).toBeCloseTo(3, 12);
    // The zoom target was reset too: nothing left to animate.
    expect(vp.advance(16)).toBe(false);
    expect(2 ** vp.log2Scale).toBeCloseTo(3, 12);
  });
});
