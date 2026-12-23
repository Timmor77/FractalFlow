// The Mandelbrot set at any point: the first polynomial with rebasing, the ladder, the
// core loop and the search for small copies, all of it against exact integers.

import { describe, it, expect } from "vitest";
import { CriticalOrbit, log2Abs } from "../src/core/criticalOrbit";
import type { BigComplex } from "../src/core/fixedPoint";
import {
  complexFromNumbers,
  fixedFromScaled,
  fixedToNumber,
  fixedToScaled,
  offsetInUnits,
  translate,
} from "../src/core/fixedPoint";
import type { Ladder } from "../src/core/ladder";
import { buildLadder, FIRST_RUNG, packRungs, RUNG_DEGREES, RUNG_STEP } from "../src/core/ladder";
import type { Nucleus } from "../src/core/nucleus";
import { findNucleus, lowestPeriod } from "../src/core/nucleus";
import { planParameterJump } from "../src/core/parameterJump";
import { describePlan, JumpPlanner } from "../src/core/planner";
import { descend, nearestCopy, scout } from "../src/core/scout";
import type { ViewState } from "../src/core/types";
import { exactMandelbrotPixel } from "./helpers/exact";
import { shadePixel } from "./helpers/shader";

const LOG2_10 = Math.log2(10);
const IMAGE = { width: 480, height: 270 };
const LUT = new Uint8Array(1024);

function sequence(seed: number): () => number {
  let state = seed;
  return () => (state = (state * 48_271) % 2_147_483_647) / 2_147_483_647;
}

// Copies found one next to the other, the way a dive does, down to a given size.
function chain(x: number, y: number, seed: number, log2Size: number): Nucleus[] {
  const random = sequence(seed);
  const copies: Nucleus[] = [];
  let center = complexFromNumbers(x, y);
  let log2Scale = -4;
  while (copies.length === 0 || -copies.at(-1)!.log2Scale > log2Size) {
    const find = scout({ center, log2Scale, reach: 0.35, share: 1 }, random)!;
    copies.push(find.copy);
    center = find.copy.center;
    log2Scale = -0.85 * find.copy.log2Scale;
  }
  return copies;
}

const COPIES = chain(-0.7746806, -0.1374168, 7, -90 * LOG2_10);

function place(copy: Nucleus, x: number, y: number): BigComplex {
  // C = A D δ: the point C = x + iy of the copy.
  const cos = Math.cos(-copy.angle);
  const sin = Math.sin(-copy.angle);
  return translate(copy.center, x * cos - y * sin, x * sin + y * cos, -copy.log2Scale);
}

const viewOf = (center: BigComplex, log2Scale: number, focus?: BigComplex): ViewState => ({
  center,
  log2Scale,
  focus,
  iterationsBefore: 1n,
  cx: 0,
  cy: 0,
  parameterPlane: true,
  paletteLut: LUT,
});

// Holds a grid of pixels to exact iteration: the bulk to a hundredth of an iteration, or
// a few millionths of the count, and none on the wrong side of the boundary. What is
// further off is the chaotic tail, which no float32 renderer can settle.
function expectExact(view: ViewState, cap: number, step = 75): void {
  const plan = new JumpPlanner().plan(view, IMAGE);
  expect(plan.ladder).not.toBeNull();
  const bits = Math.max(view.center.bits, Math.ceil(-view.log2Scale) + 200);
  const errors: number[] = [];
  const counts: number[] = [];
  let flips = 0;
  for (let y = 13; y < IMAGE.height; y += step) {
    for (let x = 13; x < IMAGE.width; x += step) {
      const exact = exactMandelbrotPixel(view.center, view.log2Scale, IMAGE, x, y, cap, bits);
      const drawn = shadePixel(plan, IMAGE, x, y);
      if (exact.escaped && drawn.escaped) {
        errors.push(Math.abs(exact.count - drawn.count - 1));
        counts.push(exact.count);
      } else if (exact.escaped || (drawn.escaped && drawn.count + 1 < cap)) {
        flips += 1;
      }
    }
  }
  const median = (list: number[]): number => list.sort((a, b) => a - b)[list.length >> 1];
  expect(errors.length).toBeGreaterThan(10);
  expect(flips).toBeLessThanOrEqual(1);
  expect(median(errors)).toBeLessThan(0.02 + 4e-6 * median(counts));
  expect(errors.filter((e) => e > 1).length / errors.length).toBeLessThan(0.4);
}

describe("the orbit of c0 and its derivatives", () => {
  it("keeps A_n and D_n through a million factors of two", () => {
    const copy = COPIES.at(-1)!;
    const n = copy.period - 1;
    const orbit = new CriticalOrbit(copy.center, -copy.log2Scale - 8);
    const { a, d } = orbit.derivatives(n);
    // D_n from two neighbouring values of c, iterated exactly.
    const bits = 2200;
    const move = Math.floor(-copy.log2Scale) - 40;
    const run = (dx: number): [bigint, bigint] => {
      const by = BigInt(bits - copy.center.bits);
      const cx = (copy.center.x << by) + fixedFromScaled(dx, move, bits);
      const cy = copy.center.y << by;
      let [x, y] = [cx, cy];
      for (let i = 0; i < n; i++) {
        [x, y] = [((x * x - y * y) >> BigInt(bits)) + cx, ((2n * x * y) >> BigInt(bits)) + cy];
      }
      return [x, y];
    };
    const [p, q] = [run(1), run(0)];
    const quotient = [p[0] - q[0], p[1] - q[1]].map((v) => {
      const { mantissa, exponent } = fixedToScaled(v, bits);
      return mantissa * 2 ** (exponent - move - d.e);
    });
    expect(Math.hypot(quotient[0] - d.x, quotient[1] - d.y) / Math.hypot(d.x, d.y)).toBeLessThan(
      1e-9,
    );
    // And the size of the copy is what they say.
    expect(log2Abs(a) + log2Abs(d)).toBeCloseTo(copy.log2Scale, 6);
  });

  it("stops where an attracting cycle catches it", () => {
    const orbit = new CriticalOrbit(complexFromNumbers(-0.1, 0.1), -60);
    while (orbit.advance());
    expect(orbit.attracted).toBe(true);
    expect(orbit.length).toBeLessThan(2000);
  });
});

describe("rungs", () => {
  // z_k of a point of the disc of a rung, in exact integers and by its polynomials.
  function check(orbit: CriticalOrbit, ladder: Ladder, j: number): number {
    const rung = ladder.rungs[j];
    const log2S = FIRST_RUNG - RUNG_STEP * j;
    const R = rung.log2Radius;
    const c0 = orbit.start;
    const bits = Math.max(c0.bits, Math.ceil(-2 * R) + 300);
    const down = BigInt(bits);
    const fixed = (v: number, e: number): bigint => {
      const whole = Math.floor(e);
      return fixedFromScaled(v * 2 ** (e - whole), whole, bits);
    };
    let worst = 0;
    for (const [x, y, qx, qy] of [
      [0.7, 0.1, 0.3, -0.5],
      [-0.2, 0.6, -0.8, 0.1],
      [0.06, -0.05, 0.1, 0.9],
    ]) {
      const { kappa } = ladder;
      const [kx, ky] = [kappa.x * qx - kappa.y * qy, kappa.x * qy + kappa.y * qx];
      const by = BigInt(bits - c0.bits);
      const cx = (c0.x << by) + fixed(qx, R);
      const cy = (c0.y << by) + fixed(qy, R);
      let zx = cx + fixed(x, log2S) - fixed(kx, R + kappa.e);
      let zy = cy + fixed(y, log2S) - fixed(ky, R + kappa.e);
      for (let i = 1; i < rung.iterations; i++) {
        [zx, zy] = [((zx * zx - zy * zy) >> down) + cx, ((2n * zx * zy) >> down) + cy];
      }
      const [gx, gy] = rung.parts
        .map((part, i) => {
          let [re, im] = [0, 0];
          for (let k = RUNG_DEGREES[i]; k >= 0; k--) {
            [re, im] = [re * x - im * y + part[2 * k], re * y + im * x + part[2 * k + 1]];
          }
          return [re, im];
        })
        .reduceRight((sum, p) => [
          p[0] + sum[0] * qx - sum[1] * qy,
          p[1] + sum[0] * qy + sum[1] * qx,
        ]);
      const value = (v: bigint): number => {
        const { mantissa, exponent } = fixedToScaled(v, bits);
        return mantissa * 2 ** (exponent - rung.exponent);
      };
      const slope = Math.hypot(rung.parts[0][2], rung.parts[0][3]);
      const error = Math.hypot(value(zx) - gx, value(zy) - gy);
      worst = Math.max(worst, error / slope);
    }
    return worst;
  }

  it("are where the orbit is, to far below the rounding of the shaders", () => {
    const copy = COPIES.at(-1)!;
    const log2R = -0.6 * copy.log2Scale;
    const orbit = new CriticalOrbit(copy.center, log2R - 8);
    const ladder = buildLadder(orbit, log2R);
    expect(ladder.rungs.length).toBeGreaterThan(30);
    for (let j = 0; j < ladder.rungs.length; j++) {
      expect(check(orbit, ladder, j)).toBeLessThan(2 ** -20);
    }
  });

  it("serve again when the view zooms in", () => {
    const copy = COPIES.at(-1)!;
    const log2R = -0.6 * copy.log2Scale;
    const orbit = new CriticalOrbit(copy.center, log2R - 40);
    const before = buildLadder(orbit, log2R);
    const after = buildLadder(orbit, log2R - 20, before);
    const shared = after.rungs.filter((rung) => before.rungs.includes(rung)).length;
    expect(shared).toBeGreaterThan(before.rungs.length - 12);
    for (let j = 0; j < after.rungs.length; j++) {
      expect(check(orbit, after, j)).toBeLessThan(2 ** -20);
    }
    // Their q is packed in the unit of the new ladder.
    const j = before.rungs.length - 14;
    const packed = packRungs(after);
    const alone = packRungs({ ...after, rungs: [before.rungs[j]], log2Radius: log2R });
    const size = packed.length / after.rungs.length;
    const slopeAt = 4 * (1 + Math.ceil((RUNG_DEGREES[0] + 1) / 2));
    expect(packed[j * size + 4]).toBe(alone[4]);
    expect(packed[j * size + slopeAt]).toBeCloseTo(alone[slopeAt] * 2 ** -20, 40);
  });
});

describe("the first polynomial", () => {
  it("skips tens of thousands of iterations without following the orbit that far", () => {
    const copy = COPIES.at(-1)!;
    const center = place(copy, -0.7746806, -0.1374168);
    const log2Radius = -copy.log2Scale - 20;
    const orbit = new CriticalOrbit(center, log2Radius - 8);
    const jump = planParameterJump(orbit, { log2Radius, radiusPixels: 300 });
    expect(jump.iterations).toBeGreaterThan(10 * copy.period);
    expect(jump.shift).toBeLessThanOrEqual(1e-3);
    expect(orbit.length).toBeLessThan(jump.iterations);
  });
});

describe("small copies of the Mandelbrot set", () => {
  it("are found with all the digits they need", () => {
    for (const { center, period, log2Scale } of COPIES) {
      // The critical orbit comes back to 0, to far below the size of the copy.
      const bits = center.bits + 64;
      const down = BigInt(bits);
      const [cx, cy] = [center.x << 64n, center.y << 64n];
      let [x, y] = [cx, cy];
      for (let i = 1; i < period; i++) {
        [x, y] = [((x * x - y * y) >> down) + cx, ((2n * x * y) >> down) + cy];
      }
      const { d } = new CriticalOrbit(center, -log2Scale - 60).derivatives(period - 1);
      const size = (v: bigint): number => {
        const { mantissa, exponent } = fixedToScaled(v, bits);
        return mantissa === 0 ? -Infinity : Math.log2(Math.abs(mantissa)) + exponent;
      };
      expect(Math.max(size(x), size(y)) - log2Abs(d)).toBeLessThan(-log2Scale - 38);
    }
  });

  it("agree with the known ones", () => {
    // The largest copy on the real axis, of period 3.
    const near = complexFromNumbers(-1.75, 0.001);
    expect(lowestPeriod(near, -6, 100)).toBe(3);
    const copy = findNucleus(near, -6, 3)!;
    expect(fixedToNumber(copy.center.x, copy.center.bits)).toBeCloseTo(-1.754877666246693, 14);
    expect(fixedToNumber(copy.center.y, copy.center.bits)).toBeCloseTo(0, 14);
    expect(2 ** -copy.log2Scale).toBeCloseTo(0.01902, 4);
  });

  it("are not made up", () => {
    // Nothing of period 7 at the centre of the cardioid, and an escaping guess.
    expect(findNucleus(complexFromNumbers(0.1, 0.1), -8, 7)).toBeNull();
    expect(findNucleus(complexFromNumbers(1.5, 1.5), -3, 40)).toBeNull();
    expect(scout({ center: complexFromNumbers(0, 0), log2Scale: -6, reach: 0.4, patience: 60 }))
      .toBeNull(); // prettier-ignore
  });

  it("are the one next to the middle, always the same", () => {
    const request = { center: complexFromNumbers(-1.75, 0.004), log2Scale: -3, reach: 0.4 };
    const find = nearestCopy(request)!;
    expect(find.copy.period).toBe(3);
    expect(nearestCopy(request)!.copy.center).toEqual(find.copy.center);
  });

  it("lead down to any depth", () => {
    const request = { center: complexFromNumbers(-0.65, 0), log2Scale: 1.4, reach: 0.4 };
    const target = -60 * LOG2_10;
    const center = descend({ ...request, target }, sequence(5))!;
    expect(center.bits).toBeGreaterThan(-target);
    const plan = new JumpPlanner().plan(viewOf(center, target), IMAGE);
    expect(plan.jump.iterations).toBeGreaterThan(200);
    expect(plan.jump.stop).not.toBe("stalled");
  });
});

describe("what the shaders draw", () => {
  const cases = COPIES.filter(({ period }) => period < 1500).flatMap((copy) => {
    const s = copy.log2Scale;
    const { center, period } = copy;
    return [
      ["the copy itself", period, center, 1.8 - s],
      ["its surroundings", period, center, -0.75 * s],
      ["further out", period, translate(center, 0.4, -0.1, -0.55 * s), -0.55 * s],
      ["its own valley", period, place(copy, -0.7746806, -0.1374168), -7 - s],
    ] as const;
  });

  it.each(cases)("is the Mandelbrot set: %s, period %i", (_name, period, center, log2Scale) => {
    expectExact(viewOf(center, log2Scale), 400 * period);
  });

  it.each([
    [0.3, 0.2],
    [-0.7, 0.4],
  ])("does not depend on where the reference orbit is (%d, %d)", (dx, dy) => {
    const copy = COPIES[2];
    const log2Scale = 1.8 - copy.log2Scale;
    const focus = translate(copy.center, dx, dy, log2Scale);
    expectExact(viewOf(copy.center, log2Scale, focus), 400 * copy.period);
  });

  it("is the Mandelbrot set next to a copy of a copy", () => {
    // The way back to 0 that counts there is not the first one: a small copy inside the
    // small copy has its period many times over.
    const outer = COPIES[1];
    const inner = scout(
      {
        center: place(outer, -0.7746806, -0.1374168),
        log2Scale: -outer.log2Scale - 9,
        reach: 0.4,
        share: 1,
      },
      sequence(12),
    )!.copy;
    expect(inner.period % outer.period).toBe(0);
    expect(inner.period / outer.period).toBeGreaterThan(5);
    const view = viewOf(inner.center, 1.8 - inner.log2Scale);
    expectExact(view, 60 * inner.period);
    // The last rungs lead all the way back.
    const orbit = new CriticalOrbit(inner.center, -inner.log2Scale - 8);
    const ladder = buildLadder(orbit, 1.8 - inner.log2Scale);
    expect(ladder.rungs.at(-1)!.iterations).toBe(inner.period);
  });

  it("says when there is nothing left to see", () => {
    const flat = (view: ViewState): boolean =>
      describePlan(new JumpPlanner().plan(view, IMAGE)).flat;
    // Outside the set, and then next to a copy, in the middle and further out.
    expect(flat(viewOf(complexFromNumbers(0.4, 0.4), -60))).toBe(true);
    for (const copy of COPIES) {
      expect(flat(viewOf(copy.center, 1.8 - copy.log2Scale))).toBe(false);
      expect(flat(viewOf(copy.center, -0.7 * copy.log2Scale))).toBe(false);
    }
  });

  it("knows the inside of a deep copy at once", () => {
    const copy = COPIES.at(-1)!;
    const plan = new JumpPlanner().plan(viewOf(copy.center, 1.8 - copy.log2Scale), IMAGE);
    expect(plan.ladder?.core?.period).toBe(copy.period);
    // The middle of the picture is the middle of its cardioid.
    expect(shadePixel(plan, IMAGE, 240, 135).escaped).toBe(false);
    const offset = offsetInUnits(place(copy, 1, 1), copy.center, -copy.log2Scale);
    expect(Math.hypot(offset.x, offset.y)).toBeCloseTo(Math.SQRT2, 9);
  });
});
