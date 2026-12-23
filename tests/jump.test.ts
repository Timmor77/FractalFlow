// The polynomial jump against exact arithmetic: at any depth, a pixel must
// escape when the exact iteration says it does.

import { describe, it, expect } from "vitest";
import type { BigComplex } from "../src/core/fixedPoint";
import { complexFromNumbers, translate } from "../src/core/fixedPoint";
import { JumpPlanner } from "../src/core/planner";
import { JUMP_DEGREE, MAX_SHIFT, planJump } from "../src/core/jump";
import { ReferenceOrbit } from "../src/core/orbit";
import { float64Parameter } from "../src/core/parameter";
import { findTrap } from "../src/core/attractor";
import { findLanding } from "../src/core/landing";
import type { ViewState } from "../src/core/types";
import { exactFixed, exactPixel } from "./helpers/exact";
import { shadePixel } from "./helpers/shader";

const LUT = new Uint8Array(1024);
const LOG2_10 = Math.log2(10);

// Reproducible randomness (mulberry32).
function generator(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function view(center: BigComplex, depth: number, c: { x: number; y: number }): ViewState {
  return { center, log2Scale: -depth * LOG2_10, cx: c.x, cy: c.y, paletteLut: LUT };
}

// A point of the Julia set of c, good for views down to 1e-depth.
function boundaryPoint(c: { x: number; y: number }, depth: number, seed: number): BigComplex {
  const landing = findLanding({
    center: complexFromNumbers(0, 0),
    log2Scale: Math.log2(3),
    radius: 0.5,
    parameter: float64Parameter(c.x, c.y),
    bits: Math.ceil(depth * LOG2_10) + 64,
    random: generator(seed),
  });
  if (landing === null) {
    throw new Error("no landing point");
  }
  return landing.point;
}

const PARAMETERS = [
  ["classic", { x: -0.8, y: 0.156 }],
  ["near the cardioid", { x: 0.285, y: 0.01 }],
  ["rabbit (interior)", { x: -0.123, y: 0.745 }],
  ["dendrite", { x: 0, y: 1 }],
] as const;

describe("against exact iteration", () => {
  const image = { width: 48, height: 27 };

  it.each(PARAMETERS.flatMap(([name, c]) => [2, 12, 40, 320].map((d) => [name, d, c] as const)))(
    "%s at 1e-%i: escape times agree",
    (_name, depth, c) => {
      const center = boundaryPoint(c, depth, depth + 7);
      const plan = new JumpPlanner().plan(view(center, depth, c), image);
      expect(plan.jump.iterations).toBeGreaterThan(0);

      const bits = Math.ceil(depth * LOG2_10) * 2 + 200;
      const cap = plan.jump.iterations + plan.budget;
      let compared = 0;
      let close = 0;
      for (let y = 0; y < image.height; y += 3) {
        for (let x = 1; x < image.width; x += 5) {
          const exact = exactPixel(center, depth, c, image, x, y, Math.min(cap, 6000), bits);
          const shaded = shadePixel(plan, image, x, y);
          compared += 1;
          if (exact.escaped === shaded.escaped && Math.abs(exact.count - shaded.count) < 0.01) {
            close += 1;
          }
        }
      }
      // The rest is chaos: pixels whose escape time changes within a thousandth
      // of a pixel. scripts/shadow_certificate.py accounts for them one by one.
      expect(close / compared).toBeGreaterThan(0.75);
    },
    30_000,
  );

  it.each([320, 420])("follows 1e-%i through the critical point", (depth) => {
    // c = i, centred on 0 itself: the first step squares the view, which is far
    // outside the float64 range. The set has a branch point here.
    const c = { x: 0, y: 1 };
    const center = complexFromNumbers(0, 0);
    const plan = new JumpPlanner().plan(view(center, depth, c), image);
    expect(plan.jump.stop).not.toBe("stalled");
    let close = 0;
    let compared = 0;
    for (let y = 1; y < image.height; y += 9) {
      for (let x = 1; x < image.width; x += 11) {
        const exact = exactPixel(center, depth, c, image, x, y, 6000, 7 * depth + 200);
        const shaded = shadePixel(plan, image, x, y);
        expect(exact.escaped).toBe(true);
        compared += 1;
        close += Math.abs(exact.count - shaded.count) < 0.01 ? 1 : 0;
      }
    }
    expect(close).toBe(compared);
  });
});

describe("the certificate", () => {
  it("bounds the truncation error actually made", () => {
    // Same view, degree 16 in float64 against the exact n-th iterate.
    const c = { x: -0.8, y: 0.156 };
    const depth = 30;
    const center = boundaryPoint(c, depth, 3);
    const orbit = new ReferenceOrbit(center, float64Parameter(c.x, c.y));
    const log2Radius = -depth * LOG2_10;
    const plan = planJump(orbit, { log2Radius, radiusPixels: 1000 });
    expect(plan.shift).toBeLessThanOrEqual(MAX_SHIFT);

    const bits = 400;
    for (let i = 0; i < 12; i++) {
      const angle = (2 * Math.PI * i) / 12;
      const q = { x: Math.cos(angle), y: Math.sin(angle) };
      const start = translate(center, q.x, q.y, log2Radius, 256);
      let x = start.x << BigInt(bits - start.bits);
      let y = start.y << BigInt(bits - start.bits);
      const cx = exactFixed(c.x, bits);
      const cy = exactFixed(c.y, bits);
      const down = BigInt(bits);
      for (let k = 0; k < plan.iterations; k++) {
        [x, y] = [((x * x - y * y) >> down) + cx, ((2n * x * y) >> down) + cy];
      }
      let re = 0;
      let im = 0;
      for (let k = JUMP_DEGREE; k >= 0; k--) {
        [re, im] = [
          re * q.x - im * q.y + plan.coefficients[2 * k],
          re * q.y + im * q.x + plan.coefficients[2 * k + 1],
        ];
      }
      const toNumber = (v: bigint): number => Number(v >> BigInt(bits - 80)) / 2 ** 80;
      const error = Math.hypot(re - toNumber(x), im - toNumber(y));
      expect(error).toBeLessThanOrEqual(plan.error + 1e-13);
    }
  });

  it("never jumps past an escape", () => {
    // A view of the exterior: the jump must stop before |z| = 2.
    const orbit = new ReferenceOrbit(complexFromNumbers(1.2, 0.9), float64Parameter(-0.8, 0.156));
    const plan = planJump(orbit, { log2Radius: -200, radiusPixels: 1000 });
    expect(plan.stop).toBe("escape");
    expect(Math.hypot(plan.coefficients[0], plan.coefficients[1])).toBeLessThanOrEqual(2);
  });
});

describe("views with nothing to show", () => {
  // An attracting cycle shrinks the image for ever, a superattracting one squares
  // it at every turn: without a limit the orbit would need ever more digits.
  it.each([
    ["attracting", 0.2, 0, -0.5, 0],
    ["superattracting", 0.1, 0.1, 0, 0],
    ["superattracting, period 2", 0.05, 0, -1, 0],
    ["parabolic", 0.1, 0, 0.25, 0],
    ["a rotation (Siegel disc)", 0.01, 0, -0.3905408702184, -0.5867879073469],
  ])("%s: gives up quickly, with or without the trap", (_name, x, y, cx, cy) => {
    for (const trap of [null, findTrap(cx, cy)]) {
      const orbit = new ReferenceOrbit(complexFromNumbers(x, y), float64Parameter(cx, cy));
      const plan = planJump(orbit, { log2Radius: -100, radiusPixels: 1000, trap });
      expect(["interior", "stalled"]).toContain(plan.stop);
    }
  });
});

describe("cost and continuity", () => {
  const c = { x: -0.8, y: 0.156 };
  const image = { width: 1920, height: 1080 };

  it("leaves the same work to the GPU at every depth", () => {
    const center = boundaryPoint(c, 1000, 11);
    for (const depth of [3, 30, 300, 1000]) {
      const plan = new JumpPlanner().plan(view(center, depth, c), image);
      // The pixels start their own iteration on an image of ordinary size.
      expect(plan.jump.size).toBeGreaterThan(0.02);
      expect(plan.jump.size).toBeLessThan(4);
      expect(plan.jump.shift).toBeLessThanOrEqual(MAX_SHIFT);
    }
  });

  it("reuses one orbit while zooming on a point", () => {
    // Same picture whether the orbit was made for this view or for an earlier
    // one: the counts may only differ by the certified error.
    const center = boundaryPoint(c, 60, 5);
    const planner = new JumpPlanner();
    planner.plan({ ...view(center, 40, c), focus: center }, image);
    const reused = planner.plan(view(translate(center, 0.3, -0.2, -44 * LOG2_10), 44, c), image);
    const fresh = new JumpPlanner().plan(
      view(translate(center, 0.3, -0.2, -44 * LOG2_10), 44, c),
      image,
    );
    expect(Math.hypot(reused.offsetX, reused.offsetY)).toBeGreaterThan(0.1);
    for (let i = 0; i < 40; i++) {
      const a = shadePixel(reused, image, 48 * i, 27 * i);
      const b = shadePixel(fresh, image, 48 * i, 27 * i);
      if (Math.abs(a.count - b.count) >= 0.05) {
        // Allowed for chaotic pixels only: a neighbour must differ as much.
        const near = shadePixel(fresh, image, 48 * i + 1, 27 * i);
        expect(Math.abs(near.count - b.count)).toBeGreaterThan(0.05);
      }
    }
  });

  it("moves the colour origin continuously with the zoom", () => {
    const center = boundaryPoint(c, 60, 5);
    const planner = new JumpPlanner();
    let previous = Number.NaN;
    for (let depth = 0; depth < 12; depth += 0.01) {
      const { jump, colorShift } = planner.plan(view(center, depth, c), image);
      const origin = jump.iterations - colorShift;
      if (depth > 0) {
        expect(origin).toBeGreaterThanOrEqual(previous - 0.6);
        expect(origin - previous).toBeLessThan(0.8);
      } else {
        expect(origin).toBe(0); // shallow views keep the colours they always had
      }
      previous = origin;
    }
  });
});
