// The Mandelbrot set without a bottom: deep down the camera crosses over to the Julia
// set of the point it is at. Checked against the real thing: every pixel
// iterated from 0 with its own c, in exact integers.

import { describe, it, expect } from "vitest";
import type { BigComplex } from "../src/core/fixedPoint";
import {
  complexFromNumbers,
  fixedToNumber,
  offsetInUnits,
  translate,
} from "../src/core/fixedPoint";
import { depthToNumber } from "../src/core/depth";
import { findLanding } from "../src/core/landing";
import { PlanePoint } from "../src/core/crossing";
import { findMisiurewicz, MisiurewiczPoint } from "../src/core/parameter";
import { JumpPlanner } from "../src/core/planner";
import { nearestCopy, scout } from "../src/core/scout";
import type { ViewState } from "../src/core/types";
import { Viewport } from "../src/core/viewport";
import { exactMandelbrotPixel } from "./helpers/exact";
import { shadePixel } from "./helpers/shader";

const LOG2_10 = Math.log2(10);
const IMAGE = { width: 480, height: 270 };
const LUT = new Uint8Array(1024);

function sequence(seed: number): () => number {
  let state = seed;
  return () => (state = (state * 48_271) % 2_147_483_647) / 2_147_483_647;
}

function viewOf(vp: Viewport): ViewState {
  return {
    center: vp.center,
    log2Scale: vp.log2Scale,
    focus: vp.focus,
    angle: vp.angle,
    iterationsBefore: vp.iterationsBefore,
    cx: vp.parameter.x,
    cy: vp.parameter.y,
    exactC: vp.parameter,
    parameterPlane: vp.inParameterPlane,
    paletteLut: LUT,
  };
}

// Share of the pixels that escape when the exact iteration says so. `center` is
// the centre of the view in the parameter plane, `log2Height` its true height.
function agreement(
  view: ViewState,
  center: BigComplex,
  log2Height: number,
  bits: number,
  cap = 9000,
): number {
  const plan = new JumpPlanner().plan(view, IMAGE);
  const before = Number(view.iterationsBefore ?? 0n);
  let same = 0;
  let total = 0;
  for (let y = 7; y < IMAGE.height; y += 34) {
    for (let x = 7; x < IMAGE.width; x += 34) {
      const exact = exactMandelbrotPixel(center, log2Height, IMAGE, x, y, cap, bits);
      const drawn = shadePixel(plan, IMAGE, x, y);
      total += 1;
      if (exact.escaped === drawn.escaped) {
        same += !exact.escaped || Math.abs(exact.count - drawn.count - before) < 0.01 ? 1 : 0;
      }
    }
  }
  return same / total;
}

describe("Misiurewicz points", () => {
  it("finds one next to a place of the boundary, and none elsewhere", () => {
    const point = findMisiurewicz(-0.7746806, -0.1374168, 0.01)!;
    expect(point).not.toBeNull();
    expect(Math.hypot(point.x + 0.7746806, point.y + 0.1374168)).toBeLessThan(0.01);
    expect(findMisiurewicz(0, 0, 0.05)).toBeNull(); // inside
    expect(findMisiurewicz(1.5, 1, 0.05)).toBeNull(); // outside
  });

  it("knows it to any number of digits", () => {
    const point = findMisiurewicz(-0.1, 0.95, 0.05)!;
    const bits = 2000;
    const c = point.at(bits);
    // The critical orbit must come back to itself: z_{m+1} = z_{m+2} = α.
    let [x, y] = [c.x, c.y];
    const orbit = [];
    const down = BigInt(bits);
    for (let i = 0; i < point.preperiod + 2; i++) {
      orbit.push([x, y]);
      [x, y] = [((x * x - y * y) >> down) + c.x, ((2n * x * y) >> down) + c.y];
    }
    const [a, b] = [orbit[point.preperiod], orbit[point.preperiod + 1]];
    const error = [a[0] - b[0], a[1] - b[1]].map((v) => (v < 0n ? -v : v));
    // Errors grow along the orbit, by a few bits per iteration.
    expect(error[0] + error[1]).toBeLessThan(1n << BigInt(8 * point.preperiod));
    // The same point again from what a link holds.
    const again = new MisiurewiczPoint(point.x, point.y, point.preperiod).at(bits);
    expect(again.x - c.x < 8n && c.x - again.x < 8n).toBe(true);
  });
});

describe("the parameter plane", () => {
  it.each([
    [-0.65, 0, Math.log2(2.6), 0.9],
    [-0.7746806, -0.1374168, -6, 0.9],
    [-0.1, 0.95, -4, 0.9],
    // Next to a cusp, where pixels take hundreds to thousands of iterations and
    // float32 forgets where they started: the tail of the distribution.
    [-1.25066, 0.02012, -9, 0.75],
  ])("draws the Mandelbrot set around %d + %di", (x, y, log2Scale, share) => {
    const center = complexFromNumbers(x, y);
    const view: ViewState = {
      center,
      log2Scale,
      iterationsBefore: 1n,
      cx: 0,
      cy: 0,
      parameterPlane: true,
      paletteLut: LUT,
    };
    // A height above 1 is not worth a special case in the exact helper: shift it.
    const exactLog2 = Math.min(log2Scale, 0);
    const shown = { ...view, log2Scale: exactLog2 };
    expect(agreement(shown, center, exactLog2, 500)).toBeGreaterThan(share);
  });
});

describe("crossing over to the Julia set of c*", () => {
  const spots = [
    [-0.7746806, -0.1374168],
    [-0.1, 0.95],
    [-1.55, 0.001],
  ] as const;

  it("says from which height on the two sets are alike", () => {
    // The estimate against the truth: draw the Julia set too early, and see the
    // difference go down with the height the way it says.
    const point = findMisiurewicz(-0.1, 0.95, 0.01)!;
    const { log2, angle, strain } = point.similarity;
    const difference = (log2Height: number): number => {
      const view: ViewState = {
        center: point.at(400),
        log2Scale: log2Height + log2,
        angle,
        iterationsBefore: 1n,
        cx: point.x,
        cy: point.y,
        exactC: point,
        paletteLut: LUT,
      };
      return 1 - agreement(view, point.at(700), log2Height, 700);
    };
    // At 2^-strain they have nothing in common; sixty times deeper most pixels
    // agree; at the crossing all but the chaotic ones do.
    expect(difference(-strain)).toBeGreaterThan(0.7);
    expect(difference(-strain - 6)).toBeLessThan(0.3);
    expect(difference(-strain - 26)).toBeLessThan(0.1);
  });

  it.each(spots.flatMap(([x, y]) => [11, 14, 40, 150].map((d) => [x, y, d] as const)))(
    "shows the Mandelbrot set around (%d, %d) at 1e-%i",
    (x, y, depth) => {
      const point = findMisiurewicz(x, y, 0.01)!;
      const { log2, angle, strain } = point.similarity;
      expect(strain).toBeLessThan(20);
      const log2Height = -depth * LOG2_10;
      const bits = Math.ceil(2 * depth * LOG2_10) + 700;
      const view: ViewState = {
        center: point.at(700),
        log2Scale: log2Height + log2,
        angle,
        iterationsBefore: 1n,
        cx: point.x,
        cy: point.y,
        exactC: point,
        paletteLut: LUT,
      };
      // Around the first point λ is close to 1, and 1e-150 takes ten thousand turns.
      expect(agreement(view, point.at(bits), log2Height, bits, 30_000)).toBeGreaterThan(0.9);
    },
  );

  it("still does when the dive has left c*", () => {
    // Another point z of the Julia set of c*, at 1e-20 from it, seen at 1e-33. The
    // same place of the Mandelbrot set is the c whose critical orbit goes where the
    // orbit of z goes: found by Newton's method, digit by digit.
    const point = findMisiurewicz(-0.7746806, -0.1374168, 0.01)!;
    const { log2, angle } = point.similarity;
    const near = -20 * LOG2_10;
    const z = findLanding({
      center: point.at(400),
      log2Scale: near,
      radius: 0.4,
      parameter: point,
      bits: 400,
      random: sequence(8),
    })!.point;
    expect(offsetInUnits(z, point.at(400), near).x).not.toBeCloseTo(0, 2);

    const log2Height = -33 * LOG2_10;
    const bits = 900;
    const one = 1n << BigInt(bits);
    const down = BigInt(bits);
    const fix = (p: BigComplex): [bigint, bigint] => {
      const by = BigInt(bits - p.bits);
      return [p.x << by, p.y << by];
    };
    // First guess: c* + (z - c*) / κ.
    const offset = offsetInUnits(z, point.at(400), near);
    const turn = (dx: number, dy: number, by: number): [number, number] => [
      dx * Math.cos(by) - dy * Math.sin(by),
      dx * Math.sin(by) + dy * Math.cos(by),
    ];
    const [gx, gy] = turn(offset.x, offset.y, -angle);
    let [cx, cy] = fix(translate(point.at(400), gx, gy, near - log2, 300));
    const star = point.at(bits);
    // Follow both orbits until the view has grown to about a tenth.
    let steps = 0;
    for (let [x, y] = fix(z), size = log2Height + log2; size < -3; steps++) {
      size += Math.log2(2 * Math.hypot(fixedToNumber(x, bits), fixedToNumber(y, bits)));
      [x, y] = [((x * x - y * y) >> down) + star.x, ((2n * x * y) >> down) + star.y];
    }
    let [tx, ty] = fix(z);
    for (let i = 0; i < steps; i++) {
      [tx, ty] = [((tx * tx - ty * ty) >> down) + star.x, ((2n * tx * ty) >> down) + star.y];
    }
    for (let round = 0; round < 12; round++) {
      let [x, y] = [cx, cy];
      let [dx, dy] = [one, 0n];
      for (let i = 0; i < steps; i++) {
        [dx, dy] = [((2n * (x * dx - y * dy)) >> down) + one, (2n * (x * dy + y * dx)) >> down];
        [x, y] = [((x * x - y * y) >> down) + cx, ((2n * x * y) >> down) + cy];
      }
      const [ex, ey] = [x - tx, y - ty];
      const norm = dx * dx + dy * dy;
      cx -= ((ex * dx + ey * dy) << down) / norm;
      cy -= ((ey * dx - ex * dy) << down) / norm;
    }

    const view: ViewState = {
      center: z,
      log2Scale: log2Height + log2,
      angle,
      iterationsBefore: 1n,
      cx: point.x,
      cy: point.y,
      exactC: point,
      paletteLut: LUT,
    };
    expect(agreement(view, { x: cx, y: cy, bits }, log2Height, bits)).toBeGreaterThan(0.9);
  });
});

describe("the camera in the Mandelbrot set", () => {
  const rect = { left: 0, top: 0, width: 960, height: 540 } as DOMRect;

  // Zooms by a factor around a point of the plane, as a hand would.
  function zoomOn(vp: Viewport, target: BigComplex, factor: number): "zoom" | "blocked" {
    const { x, y } = offsetInUnits(target, vp.center, vp.log2Scale);
    const cos = Math.cos(vp.angle);
    const sin = Math.sin(vp.angle);
    const [sx, sy] = [x * cos + y * sin, y * cos - x * sin];
    const result = vp.nudgeZoomByFactor(480 + sx * 540, 270 - sy * 540, rect, factor);
    while (vp.advance(16));
    return result;
  }

  it("zooms by hand wherever the cursor is, and all the way back", () => {
    // Not a remarkable point: a value of c with digits drawn at random.
    const random = sequence(4);
    let point = complexFromNumbers(-0.7746806, -0.1374168);
    for (let i = 1; i < 8; i++) {
      point = translate(point, random() - 0.5, random() - 0.5, -26 - 50 * i);
    }
    const vp = new Viewport();
    vp.setFractal("mandelbrot");
    while (depthToNumber(vp.depth) < 100) {
      expect(zoomOn(vp, point, 1e-3)).toBe("zoom");
    }
    expect(vp.inParameterPlane).toBe(true);
    const off = offsetInUnits(vp.center, point, vp.log2Scale);
    expect(Math.hypot(off.x, off.y)).toBeLessThan(2);
    while (vp.log2Scale < 1.9) {
      zoomOn(vp, vp.center, 1e6);
    }
    expect(depthToNumber(vp.depth)).toBeCloseTo(-Math.log10(4), 1);
  });

  it("crosses over at 1e-1050 without changing the picture, and back", () => {
    const c = findMisiurewicz(-0.1, 0.95, 0.01)!.at(4200);
    const log2Scale = -3499;
    const vp = new Viewport();
    vp.setFractal("mandelbrot");
    vp.setView(translate(c, 0.1, 0.05, log2Scale), log2Scale);
    expect(vp.inParameterPlane).toBe(true);
    const planner = new JumpPlanner();
    const count = (view: ViewState, x: number, y: number): number => {
      const drawn = shadePixel(planner.plan(view, IMAGE), IMAGE, x, y);
      return drawn.escaped ? drawn.count + Number(view.iterationsBefore) : -1;
    };
    zoomOn(vp, c, 2 ** -1.5);
    expect(vp.inParameterPlane).toBe(false);
    expect(vp.crossing!.preperiod).toBe(0);

    // The same view, drawn from the Mandelbrot set itself.
    const height = -depthToNumber(vp.depth) * LOG2_10;
    const crossing = vp.crossing!;
    // The zoom kept c where it was on the screen, 0.1 and 0.05 heights away.
    const center = translate(c, 0.1, 0.05, height);
    const plane = { ...viewOf(vp), center, log2Scale: height, focus: undefined };
    const inPlane = {
      ...plane,
      angle: 0,
      iterationsBefore: 1n,
      exactC: undefined,
      parameterPlane: true,
    };
    let same = 0;
    let total = 0;
    for (let y = 5; y < IMAGE.height; y += 20) {
      for (let x = 5; x < IMAGE.width; x += 20) {
        const [a, b] = [count(viewOf(vp), x, y), count(inPlane, x, y)];
        same += Math.abs(a - b) < 0.05 ? 1 : 0;
        total += 1;
      }
    }
    expect(same / total).toBeGreaterThan(0.9);

    // Copied as a link and opened, it is the same view.
    const copy = new Viewport();
    copy.fractal = "mandelbrot";
    const pushed = { gained: vp.gained, angle: vp.angle, iterations: vp.iterationsBefore };
    copy.setView(vp.center, vp.log2Scale, pushed, PlanePoint.fromDigits(crossing.point!));
    expect(depthToNumber(copy.depth)).toBeCloseTo(depthToNumber(vp.depth), 6);
    expect(count(viewOf(copy), 100, 50)).toBeCloseTo(count(viewOf(vp), 100, 50), 3);

    // Zooming out, it is soon back in the Mandelbrot set.
    zoomOn(vp, vp.center, 1e45);
    expect(vp.inParameterPlane).toBe(true);
    expect(depthToNumber(vp.depth)).toBeCloseTo(1053.75 - 45, 0);
    const off = offsetInUnits(vp.center, c, vp.log2Scale);
    expect(Math.hypot(off.x, off.y)).toBeLessThan(0.5);
  }, 30_000);

  it("does not cross over into a Julia set next to a small copy", () => {
    const near = new PlanePoint(complexFromNumbers(-1.7548776662466927, 0), -40);
    expect(near.similarity.strain).toBeGreaterThan(20);
    // Nor where there is nothing to see.
    expect(new PlanePoint(complexFromNumbers(0.1, 0.1), -60).similarity.strain).toBe(Infinity);
  });

  it("has a bottom only where no crossing is possible", () => {
    const vp = new Viewport();
    vp.setFractal("mandelbrot");
    vp.setView(complexFromNumbers(-0.1, 0.1), -29_999.5);
    expect(vp.inParameterPlane).toBe(true);
    zoomOn(vp, vp.center, 1e-3);
    expect(zoomOn(vp, vp.center, 1e-3)).toBe("blocked");
  });

  it.each([5n, 11n, 50n, 200n, 301n, 1000n, 1_000_000n, 10n ** 100n])(
    "goes straight to 10^-%i",
    (depth) => {
      const vp = new Viewport();
      vp.setFractal("mandelbrot");
      expect(vp.goToDepth(depth, 1.5, sequence(Number(depth % 97n) + 2))).toBe(true);
      const { whole, part } = vp.depth;
      expect(whole + BigInt(Math.round(part))).toBe(depth);
      expect(Math.abs(part - Math.round(part))).toBeLessThan(1e-8);
      // There is something to see: the pixels do not all escape together.
      const plan = new JumpPlanner().plan(viewOf(vp), IMAGE);
      const counts = [];
      for (let i = 0; i < 40; i++) {
        counts.push(shadePixel(plan, IMAGE, 7 + 11 * i, (37 * i) % 270).count);
      }
      expect(Math.max(...counts) - Math.min(...counts)).toBeGreaterThan(3);
    },
    30_000,
  );

  it("dives from copy to copy", () => {
    const vp = new Viewport();
    vp.setFractal("mandelbrot");
    const random = sequence(21);
    const visited = new Set<number>();
    vp.scoutService = (request, done) => {
      visited.add(request.log2Scale);
      done(scout(request, random));
    };
    expect(vp.startDive(1.5, random)).toBe(true);
    while (depthToNumber(vp.depth) < 80) {
      expect(vp.advance(50)).toBe(true);
    }
    expect(visited.size).toBeGreaterThan(2);
    expect(vp.inParameterPlane).toBe(true);
  }, 30_000);

  it("waits for the next copy when it is slow to come", () => {
    const vp = new Viewport();
    vp.setFractal("mandelbrot");
    const random = sequence(21);
    let answer: () => void = () => undefined;
    vp.scoutService = (request, done) => {
      answer = () => done(scout(request, random));
    };
    expect(vp.startDive(1.5, random)).toBe(true);
    for (let i = 0; i < 2000; i++) {
      expect(vp.advance(50)).toBe(true);
    }
    const held = vp.log2Scale;
    expect(vp.advance(50)).toBe(true);
    expect(vp.log2Scale).toBe(held);
    answer();
    vp.advance(50);
    vp.advance(50);
    expect(vp.log2Scale).toBeLessThan(held);
  }, 30_000);

  it("visits a small copy and stops there", () => {
    const vp = new Viewport();
    vp.setFractal("mandelbrot");
    vp.setView(complexFromNumbers(-1.75, 0.01), -3);
    const find = nearestCopy(vp.scoutRequest(1.5))!;
    vp.visit(find);
    while (vp.advance(16));
    expect(vp.isDiving).toBe(false);
    expect(vp.log2Scale + find.copy.log2Scale).toBeCloseTo(1.7, 6);
    const { x, y } = offsetInUnits(vp.center, find.copy.center, vp.log2Scale);
    expect(Math.hypot(x, y)).toBeLessThan(0.15);
  });
});
