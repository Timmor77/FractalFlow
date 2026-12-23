// Landing points: on the Julia set, inside the view, to any number of digits.

import { describe, it, expect } from "vitest";
import { findLanding } from "../src/core/landing";
import { complexFromNumbers, offsetInUnits, translate } from "../src/core/fixedPoint";
import { planJump } from "../src/core/jump";
import { ReferenceOrbit } from "../src/core/orbit";
import { float64Parameter } from "../src/core/parameter";

const LOG2_10 = Math.log2(10);

function sequence(seed: number): () => number {
  let state = seed;
  return () => (state = (state * 48_271) % 2_147_483_647) / 2_147_483_647;
}

describe("findLanding", () => {
  it.each([
    [-0.8, 0.156],
    [0.285, 0.01],
    [-0.123, 0.745],
    [0, 1],
    [-1, 0],
    [0.4, 0.4],
  ])("finds structure at every depth for c = %d + %di", (cx, cy) => {
    const point = findLanding({
      center: complexFromNumbers(0, 0),
      log2Scale: Math.log2(3),
      radius: 0.4,
      parameter: float64Parameter(cx, cy),
      bits: 1100,
      random: sequence(7),
    })!.point;
    expect(point).not.toBeNull();
    // On the Julia set, and only there, a disc however small ends up large.
    for (const depth of [5, 50, 300]) {
      const orbit = new ReferenceOrbit(point, float64Parameter(cx, cy));
      const plan = planJump(orbit, { log2Radius: -depth * LOG2_10, radiusPixels: 1000 });
      expect(plan.stop).not.toBe("stalled");
      expect(plan.size).toBeGreaterThan(0.01);
    }
  });

  it("lands inside a view that is already deep", () => {
    const c = { parameter: float64Parameter(-0.8, 0.156) };
    const home = { center: complexFromNumbers(0, 0), log2Scale: 1.5, radius: 0.4, ...c };
    const first = findLanding({ ...home, bits: 400, random: sequence(3) })!.point;
    const log2Scale = -60 * LOG2_10;
    const center = translate(first, 0.1, 0.1, log2Scale);
    const second = findLanding({
      center,
      log2Scale,
      radius: 0.4,
      ...c,
      bits: 800,
      random: sequence(4),
    })!.point;
    expect(second).not.toBeNull();
    const offset = offsetInUnits(second, center, log2Scale);
    expect(Math.hypot(offset.x, offset.y)).toBeLessThanOrEqual(0.4);
  });

  it("says so when the view holds no point of the set", () => {
    const outside = {
      log2Scale: -10,
      radius: 0.4,
      parameter: float64Parameter(-0.8, 0.156),
      bits: 200,
    };
    expect(findLanding({ center: complexFromNumbers(1.7, 1.2), ...outside })).toBeNull();
    const inside = { log2Scale: -10, radius: 0.4, parameter: float64Parameter(-0.5, 0), bits: 200 };
    expect(findLanding({ center: complexFromNumbers(-0.3, 0), ...inside })).toBeNull();
  });
});
