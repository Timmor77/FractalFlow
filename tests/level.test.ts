// Inside the small copies of the Mandelbrot set: the levels, one, two and three deep, held
// to exact iteration of the true point; the camera that goes in and out of them; and the
// chains of copies that lead to any depth.

import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { chainTo, findLinks, levelsOf } from "../src/core/chain";
import { log2Abs } from "../src/core/criticalOrbit";
import { depthToNumber } from "../src/core/depth";
import type { BigComplex } from "../src/core/fixedPoint";
import {
  complexFromNumbers,
  fixedFromDecimal,
  fixedToNumber,
  offsetInUnits,
  translate,
} from "../src/core/fixedPoint";
import type { Level } from "../src/core/level";
import { enter, leave, levelAt } from "../src/core/level";
import { Nest } from "../src/core/nest";
import { turnBetween } from "../src/core/pace";
import { describePlan, JumpPlanner } from "../src/core/planner";
import type { ViewState } from "../src/core/types";
import { parseState, serializeState } from "../src/core/urlState";
import { Viewport } from "../src/core/viewport";
import { exactMandelbrotPixel } from "./helpers/exact";
import { shadePixel } from "./helpers/shader";

const LUT = new Uint8Array(1024);
const IMAGE = { width: 480, height: 270 };

type Named = { re: string; im: string; period: number };
type Case = { id: string; center_re: string; center_im: string; depth: number; levels?: Named[] };
const CASES = (JSON.parse(readFileSync("validation/cases.json", "utf-8")) as Case[]).filter(
  ({ levels }) => levels !== undefined,
);

const point = (re: string, im: string): BigComplex => {
  const bits = Math.ceil(re.length * Math.log2(10)) + 32;
  return { x: fixedFromDecimal(re, bits), y: fixedFromDecimal(im, bits), bits };
};
const angleOf = ({ scale }: Level): number => Math.atan2(scale.y, scale.x);
const LINKS = CASES.at(-1)!.levels!.map(({ re, im, period }) => ({
  center: point(re, im),
  period,
}));
const LEVELS = levelsOf(LINKS);

function sequence(seed: number): () => number {
  let state = seed;
  return () => (state = (state * 48_271) % 2_147_483_647) / 2_147_483_647;
}

const inside = (levels: readonly Level[], center: BigComplex, log2Scale: number): ViewState => ({
  center,
  log2Scale,
  angle: levels.reduce((sum, level) => sum + angleOf(level), 0),
  iterationsBefore: 1n,
  cx: 0,
  cy: 0,
  parameterPlane: true,
  levels,
  paletteLut: LUT,
});

const viewOf = (vp: Viewport): ViewState => ({
  center: vp.center,
  log2Scale: vp.log2Scale,
  focus: vp.focus,
  angle: vp.angle,
  phase: vp.phase,
  levels: vp.levels,
  iterationsBefore: vp.iterationsBefore,
  cx: vp.parameter.x,
  cy: vp.parameter.y,
  exactC: vp.parameter,
  parameterPlane: vp.inParameterPlane,
  paletteLut: LUT,
});

describe("a level", () => {
  it("is the whole set again: the same map, to far below a float32", () => {
    expect(LEVELS).toHaveLength(3);
    for (const { log2Error, c, period } of LEVELS) {
      expect(log2Error).toBeLessThan(-48);
      expect(Math.hypot(c.x, c.y)).toBeLessThan(1e-6);
      expect(period).toBeGreaterThan(20);
    }
  });

  it("is left where it was entered", () => {
    const [level] = LEVELS;
    const height = 1 - log2Abs(level.scale);
    const place = translate(level.point, 0.3, -0.2, height, 200);
    const back = leave(level, enter(level, place, height), 1);
    const off = offsetInUnits(back, place, height);
    expect(Math.hypot(off.x, off.y)).toBeLessThan(1e-12);
  });

  it("does not exist where the copy is too large for its map to be simple", () => {
    // The copy of period 3 on the real axis, a fiftieth of the set.
    expect(levelAt(complexFromNumbers(-1.754877666246693, 0), 3)).toBeNull();
    // Nor where there is no copy of that period.
    expect(levelAt(LINKS[0].center, LINKS[0].period + 1)).toBeNull();
  });

  // The address is all the camera has. The exact iteration has the point of the plane with
  // that address, all its digits, worked out by scripts/deep_reference.py.
  it("shows the point of the plane that has its address", () => {
    const { center_re, center_im, depth, levels } = CASES[0];
    const inner = levels!.map(({ re, im, period }) => levelAt(point(re, im), period)!);
    const log2Height = -depth * Math.log2(10);
    const view = inside(
      inner,
      complexFromNumbers(0, 0),
      log2Height + inner.reduce((sum, level) => sum + log2Abs(level.scale), 0),
    );
    const plan = new JumpPlanner().plan(view, IMAGE);
    expect(plan.levels).toHaveLength(2);
    const worth = inner[0].period * inner[1].period;
    const center = point(center_re, center_im);
    let close = 0;
    let total = 0;
    for (let y = 20; y < IMAGE.height; y += 46) {
      for (let x = 15; x < IMAGE.width; x += 50) {
        const exact = exactMandelbrotPixel(center, log2Height, IMAGE, x, y, 60_000, 600);
        const drawn = shadePixel(plan, IMAGE, x, y);
        total += 1;
        if (!exact.escaped || !drawn.escaped) {
          expect(drawn.escaped).toBe(exact.escaped);
          close += 1;
        } else {
          close += Math.abs(drawn.count + worth - exact.count) < 0.2 ? 1 : 0;
        }
      }
    }
    expect(close / total).toBeGreaterThan(0.85);
  }, 60_000);
});

describe("the stack of levels", () => {
  it("adds up, and comes back to nothing", () => {
    const nest = new Nest();
    const [a, b] = LEVELS;
    nest.enter(a);
    nest.enter(b, 3n);
    expect(nest.count).toBe(4n);
    expect(nest.levels).toEqual([a, b, b, b]);
    const decades = (log2Abs(a.scale) + 3 * log2Abs(b.scale)) * Math.log10(2);
    expect(depthToNumber(nest.gained)).toBeCloseTo(decades, 8);
    expect(depthToNumber(nest.worth)).toBeCloseTo(Math.log10(a.period * b.period ** 3), 8);
    for (let i = 0; i < 4; i++) {
      expect(nest.leave()).not.toBeNull();
    }
    expect(nest.isEmpty).toBe(true);
    expect(depthToNumber(nest.gained)).toBe(0);
    expect(nest.phase).toBe(0);
    expect(nest.leave()).toBeNull();
  });

  it("holds a googol of copies as easily as one", () => {
    const nest = new Nest();
    nest.enter(LEVELS[1], 10n ** 100n);
    const { phase, angle } = nest;
    expect(nest.levels).toHaveLength(16);
    expect(nest.gained.whole.toString().length).toBeGreaterThan(100);
    nest.enter(LEVELS[1], 12345n);
    for (let i = 0; i < 12345; i++) {
      nest.leave();
    }
    expect(nest.count).toBe(10n ** 100n);
    expect(nest.phase).toBeCloseTo(phase, 6);
    expect(Math.cos(nest.angle - angle)).toBeCloseTo(1, 9);
  });

  it("does not leave what a link has not told", () => {
    const nest = new Nest();
    nest.enter(LEVELS[0]);
    nest.enter(LEVELS[1]);
    const known = new Nest();
    known.resume(nest.floors.slice(-1), nest.shed, true);
    expect(known.canLeave).toBe(false);
    expect(known.leave()).toBeNull();
    expect(depthToNumber(known.gained)).toBeCloseTo(depthToNumber(nest.gained), 9);
  });
});

describe("a chain of copies", () => {
  const random = sequence(7);
  const links = levelsOf(findLinks(random));

  it.each([400n, 1000n, 650_452n, 10n ** 9n, 10n ** 100n])("fills a view at 10^-%i", (depth) => {
    const { floors, log2Height } = chainTo(links, depth)!;
    expect(log2Height).toBeGreaterThanOrEqual(1.7);
    expect(log2Height).toBeLessThan(4);
    const vp = new Viewport();
    vp.setFractal("mandelbrot");
    vp.arriveInside(floors, log2Height);
    const { whole, part } = vp.depth;
    expect(whole + BigInt(Math.round(part))).toBe(depth);
    expect(Math.abs(part - Math.round(part))).toBeLessThan(1e-6);
    // The copy is there, black in the middle, and something else is around it.
    const plan = new JumpPlanner().plan(viewOf(vp), IMAGE);
    expect(shadePixel(plan, IMAGE, 240, 135).escaped).toBe(false);
    expect(shadePixel(plan, IMAGE, 5, 5).escaped).toBe(true);
  });
});

describe("the camera", () => {
  const rect = { left: 0, top: 0, width: 960, height: 540 } as DOMRect;
  const [outer, second] = LEVELS;

  function settle(vp: Viewport, factor: number): void {
    vp.nudgeZoomByFactor(480, 270, rect, factor);
    while (vp.advance(16));
  }

  // What the application does after each frame.
  function draw(vp: Viewport, planner: JumpPlanner): void {
    const { copy } = planner.plan(viewOf(vp), IMAGE);
    if (vp.shouldEnter(copy)) {
      const level = copy.level();
      if (level !== null) {
        vp.enter(level);
      }
    }
  }

  it("enters the copy that fills the view once its coordinates are long, and leaves it", () => {
    const vp = new Viewport();
    vp.setFractal("mandelbrot");
    vp.arriveInside([{ level: outer, count: 40n }], 1.7);
    const start = depthToNumber(vp.depth);
    const planner = new JumpPlanner();
    // Down to the next copy, which is in the plane of the last one.
    vp.setView(second.point, 2 - log2Abs(second.scale), undefined, undefined, {
      floors: vp.copies.floors,
      shed: vp.copies.shed,
      isOpen: false,
    });
    draw(vp, planner);
    // Not deep enough in this plane for that.
    expect(vp.copies.count).toBe(40n);

    const visit = { center: second.point, period: second.period, angle: angleOf(second) };
    vp.visit({ copy: { ...visit, log2Scale: log2Abs(second.scale) }, log2Reach: 0 });
    (vp as unknown as { dive: { enters: boolean } }).dive.enters = true;
    const before = planner.plan(viewOf(vp), IMAGE);
    const depth = depthToNumber(vp.depth);
    draw(vp, planner);
    expect(vp.copies.count).toBe(41n);
    expect(depthToNumber(vp.depth)).toBeCloseTo(depth, 6);
    expect(vp.center.bits).toBeLessThan(300);
    expect(depth).toBeGreaterThan(start + 25);

    // The picture is the same, colours included.
    const after = planner.plan(viewOf(vp), IMAGE);
    const height = (plan: typeof after, x: number, y: number, worth: number): number => {
      const { count, escaped } = shadePixel(plan, IMAGE, x, y);
      const own = (count - plan.jump.iterations * plan.worth) / worth;
      return escaped
        ? plan.colorPhase + 5.545 * Math.log2(plan.colorBase + own + plan.colorShift)
        : 0;
    };
    for (const [x, y] of [
      [20, 30],
      [450, 200],
      [100, 260],
      [240, 135],
    ]) {
      const a = height(before, x, y, before.worth);
      const b = height(after, x, y, after.worth);
      expect(Math.abs(a - b - Math.round(a - b))).toBeLessThan(0.02);
    }

    // And back out.
    vp.stopDive();
    settle(vp, 16);
    settle(vp, 16);
    expect(vp.copies.count).toBe(40n);
    const off = offsetInUnits(vp.center, second.point, vp.log2Scale);
    expect(Math.hypot(off.x, off.y)).toBeLessThan(3);
  }, 60_000);

  it("follows what surrounds a copy out of it, and comes back", () => {
    const vp = new Viewport();
    vp.setFractal("mandelbrot");
    vp.arriveInside([{ level: LEVELS[1], count: 40n }], 1.7);
    const levels = vp.copies.count;
    const planner = new JumpPlanner();
    const place = translate(complexFromNumbers(0, 0), 0.4, -1.5, 0);
    const shed = { floors: vp.copies.floors, shed: vp.copies.shed, isOpen: false };
    const tones = (): number[] => {
      const plan = planner.plan(viewOf(vp), IMAGE);
      return [20, 130, 240, 350, 460].map((x) => {
        // (From the end of the jump: there are too many digits to all of them.)
        const rest = { ...plan, jump: { ...plan.jump, iterations: 0 } };
        const { count } = shadePixel(rest, IMAGE, x, 135);
        const after = count / plan.levels.reduce((worth, { period }) => worth * period, 1);
        return plan.colorPhase + 5.545 * Math.log2(plan.colorBase + plan.colorShift + after);
      });
    };

    // Not far in, the camera steps back into the plane outside.
    vp.setView(place, -12, undefined, undefined, shed);
    const near = describePlan(planner.plan(viewOf(vp), IMAGE));
    expect(near.left).toBeLessThan(-3);
    expect(vp.goOutside(near.left!)).toBeNull();
    expect(vp.copies.count).toBe(levels - 1n);
    expect(vp.inParameterPlane).toBe(true);

    // Further down it follows the image, into the Julia set of its c in that plane.
    vp.setView(place, -44, undefined, undefined, shed);
    const before = describePlan(planner.plan(viewOf(vp), IMAGE));
    const depth = depthToNumber(vp.depth);
    const colours = tones();
    const passage = vp.goOutside(before.left!)!;
    expect(passage.period).toBe(LEVELS[1].period);
    expect(vp.copies.count).toBe(levels - 1n);
    expect(vp.inParameterPlane).toBe(false);
    expect(depthToNumber(vp.depth)).toBeCloseTo(depth, 5);
    vp.turnPalette(
      turnBetween(before.hue, describePlan(planner.plan(viewOf(vp), IMAGE)).hue, passage),
    );
    tones().forEach((tone, i) => {
      const apart = tone - colours[i];
      expect(Math.abs(apart - Math.round(apart))).toBeLessThan(0.05);
    });

    // Zooming out, it is back in the copy.
    settle(vp, 64);
    expect(vp.copies.count).toBe(levels);
    expect(vp.inParameterPlane).toBe(true);
    const off = offsetInUnits(vp.center, place, vp.log2Scale);
    expect(Math.hypot(off.x, off.y)).toBeLessThan(1);
  }, 60_000);

  it("is where a link says", () => {
    const vp = new Viewport();
    vp.setFractal("mandelbrot");
    vp.arriveInside(
      [
        { level: LEVELS[0], count: 5n },
        { level: LEVELS[1], count: 10n ** 30n },
      ],
      2.5,
    );
    const state = {
      center: vp.center,
      log2Scale: vp.log2Scale,
      cx: 0,
      cy: 0,
      palette: 2,
      mandelbrot: true,
      copies: {
        floors: vp.copies.floors.map(({ level, count }) => ({ ...level, count })),
        shed: vp.copies.shed,
        isOpen: vp.copies.isOpen,
      },
    };
    const link = serializeState(state);
    const { copies } = parseState(link, 6)!;
    const known = copies!.floors.map(({ point: place, period, count }) => ({
      level: levelAt(place, period)!,
      count,
    }));
    const copy = new Viewport();
    copy.fractal = "mandelbrot";
    copy.setView(vp.center, vp.log2Scale, undefined, undefined, { ...copies!, floors: known });
    expect(copy.depth.whole).toBe(vp.depth.whole);
    expect(copy.copies.count).toBe(vp.copies.count);
    const [a, b] = [vp, copy].map((camera) => new JumpPlanner().plan(viewOf(camera), IMAGE));
    expect(shadePixel(b, IMAGE, 30, 40).count).toBeCloseTo(shadePixel(a, IMAGE, 30, 40).count, 1);
    expect(b.colorPhase).toBeCloseTo(a.colorPhase, 3);

    // A link that names no copy, or a wrong one, is not a view.
    expect(parseState(link.replace(/&v=[^&]*/, "&v=1_2"), 6)).toBeNull();
    expect(parseState(link.replace(/&vd=[^&]*/, ""), 6)).toBeNull();
    expect(fixedToNumber(vp.center.x, vp.center.bits)).toBe(0);
  });
});
