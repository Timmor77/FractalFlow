// Viewport (camera) tests.
//
// The headline property is the zoom-at-cursor invariant: the complex-plane
// point under the cursor must stay fixed through an entire animated zoom, at any
// depth.

import { describe, it, expect } from "vitest";
import { Viewport } from "../src/core/viewport";
import type { BigComplex } from "../src/core/fixedPoint";
import { complexFromNumbers, offsetInUnits, translate } from "../src/core/fixedPoint";
import { DEAD_END_LOG2_SCALE, POP_LOG2_SCALE } from "../src/core/config";
import { depthToNumber } from "../src/core/depth";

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
      return Math.log2(3) - vp.log2Scale;
    });
    expect(pinch / wheel).toBeCloseTo(5, 6);
  });
});

describe("zoom bounds", () => {
  it("does not zoom out past the default view", () => {
    const vp = new Viewport();
    vp.setView(complexFromNumbers(0, 0), 10);
    expect(vp.log2Scale).toBe(2);
    expect(vp.nudgeZoomByFactor(400, 300, makeRect(800, 600), 2)).toBe("blocked");
    expect(vp.nudgeZoomByFactor(400, 300, makeRect(800, 600), 0.5)).toBe("zoom");
  });

  it("ends where there is nothing more to see", () => {
    // Off the Julia set a view is a flat gradient however small: the camera
    // cannot be pushed on, and says so instead of zooming into nothing.
    const vp = new Viewport();
    const rect = makeRect(800, 600);
    vp.setView(complexFromNumbers(1.7, 1.2), DEAD_END_LOG2_SCALE - 500);
    expect(vp.log2Scale).toBe(DEAD_END_LOG2_SCALE);
    expect(vp.nudgeZoomByFactor(400, 300, rect, 0.5)).toBe("blocked");
    expect(vp.nudgeZoomByFactor(400, 300, rect, 2.0)).toBe("zoom");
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

  it("still moves by a pixel at 1e-1000", () => {
    const vp = new Viewport();
    const start = complexFromNumbers(0.3, 0.1);
    vp.setView(start, -1000 * LOG2_10);
    vp.panByPixels(-1, 0, 1000, 1000);
    const moved = offsetInUnits(vp.center, start, -1000 * LOG2_10);
    expect(moved.x).toBeCloseTo(1e-3, 12);
    expect(moved.y).toBe(0);
  });
});

// Reproducible randomness (Park-Miller).
function sequence(seed: number): () => number {
  let state = seed;
  return () => (state = (state * 48_271) % 2_147_483_647) / 2_147_483_647;
}

describe("dive", () => {
  it("goes on for ever, at a constant cost", () => {
    const vp = new Viewport();
    expect(vp.startDive(1.5, sequence(5))).toBe(true);
    // 5000 seconds, in steps as long as the loop allows.
    let longest = 0;
    let digits = 0;
    for (let i = 0; i < 50_000; i++) {
      const start = performance.now();
      expect(vp.advance(100)).toBe(true);
      if (vp.iterationsBefore > 0n) {
        longest = Math.max(longest, performance.now() - start);
        digits = Math.max(digits, vp.center.bits);
      }
    }
    expect(depthToNumber(vp.depth)).toBeCloseTo(5000 - Math.log10(3), 6);
    expect(vp.isDiving).toBe(true);
    // 5000 digits deep, on coordinates of a few hundred.
    expect(vp.log2Scale).toBeGreaterThan(-800);
    expect(digits).toBeLessThan(4200);
    expect(vp.center.bits).toBeLessThan(2000);
    expect(longest).toBeLessThan(500);
  }, 30_000);

  it("does not jump when it starts, and gives way to any input", () => {
    const vp = new Viewport();
    const before = vp.center;
    expect(vp.startDive(1.5, sequence(5))).toBe(true);
    vp.advance(1000 / 60);
    expect(distance(vp.center, before, vp.log2Scale)).toBeLessThan(0.02);
    vp.panByPixels(5, 5, 800, 600);
    expect(vp.isDiving).toBe(false);
  });

  it("refuses to start where there is nothing", () => {
    const vp = new Viewport();
    vp.setView(complexFromNumbers(1.7, 1.2), -10);
    expect(vp.startDive(1.5)).toBe(false);
  });
});

describe("any depth", () => {
  it.each([50n, 1000n, 1_000_000n, 10n ** 100n])("goes straight to 10^-%i", (depth) => {
    const vp = new Viewport();
    expect(vp.goToDepth(depth, 1.5, sequence(3))).toBe(true);
    const { whole, part } = vp.depth;
    expect(whole + BigInt(Math.round(part))).toBe(depth);
    expect(Math.abs(part - Math.round(part))).toBeLessThan(1e-9);
    // And the dive carries on from there.
    expect(vp.startDive(1.5, sequence(4))).toBe(true);
    for (let i = 0; i < 100; i++) vp.advance(100);
    expect(vp.depth.whole - depth).toBeGreaterThanOrEqual(9n);
  });

  it("comes all the way back up from 1e-1300, the way it went down", () => {
    const vp = new Viewport();
    const rect = makeRect(800, 600);
    vp.startDive(1.5, sequence(6));
    while (depthToNumber(vp.depth) < 1300) vp.advance(100);
    vp.stopDive();
    expect(vp.iterationsBefore).toBeGreaterThan(0n);
    while (vp.log2Scale < 2) {
      vp.nudgeZoomByFactor(400, 300, rect, 1e6);
      settleZoom(vp);
    }
    expect(vp.iterationsBefore).toBe(0n);
    expect(depthToNumber(vp.depth)).toBeCloseTo(-Math.log10(4), 6);
    expect(vp.angle).toBeCloseTo(0, 6);
  });

  it("keeps the point under the cursor fixed across a push", () => {
    // The rotation of the coordinates must not show: a drag to the right after a
    // push still moves the picture to the right, by the same amount.
    const vp = new Viewport();
    vp.goToDepth(2000n, 1.5, sequence(3));
    const target = vp.center;
    vp.panByPixels(120, 0, 600, 600);
    const offset = offsetInUnits(vp.center, target, vp.log2Scale);
    expect(Math.hypot(offset.x, offset.y)).toBeCloseTo(0.2, 9);
    expect(Math.cos(Math.atan2(offset.y, offset.x) - vp.angle)).toBeCloseTo(-1, 9);
  });

  it("goes back to the surface when the set changes", () => {
    const vp = new Viewport();
    vp.goToDepth(5000n, 1.5, sequence(3));
    expect(vp.setParameter(0.285, 0.01)).toBe(true);
    expect(depthToNumber(vp.depth)).toBeCloseTo(-Math.log10(3), 9);
  });

  it("starts from a link without knowing the way up", () => {
    const vp = new Viewport();
    const pushed = { gained: { whole: 10n ** 40n, part: 0.25 }, angle: 1, iterations: 5n };
    vp.setView(complexFromNumbers(0.1, 0.1), -100, pushed);
    expect(vp.depth.whole).toBe(10n ** 40n + 30n);
    vp.nudgeZoomByFactor(400, 300, makeRect(800, 600), 1e12);
    settleZoom(vp);
    expect(vp.log2Scale).toBe(POP_LOG2_SCALE);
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
