// The endless zoom: pushing the camera forward along the orbit must leave the
// picture unchanged, and the closed formula for a great many turns must agree
// with doing them one by one.

import { describe, it, expect } from "vitest";
import { bigPi, complexLog } from "../src/core/bigLog";
import type { BigComplex } from "../src/core/fixedPoint";
import {
  complexFromNumbers,
  fixedFromDecimal,
  fixedFromNumber,
  fixedToNumber,
  offsetInUnits,
  principalRoot,
  withBits,
} from "../src/core/fixedPoint";
import { depthToNumber, formatPowerOfTen, parseDepth } from "../src/core/depth";
import { Descent, repellingFixedPoint } from "../src/core/descent";
import { findLanding, plunge } from "../src/core/landing";
import { ReferenceOrbit } from "../src/core/orbit";
import { float64Parameter } from "../src/core/parameter";
import { JumpPlanner } from "../src/core/planner";
import type { ViewState } from "../src/core/types";
import { shadePixel } from "./helpers/shader";

const LOG2_10 = Math.log2(10);
const IMAGE = { width: 480, height: 270 };
const SURFACE = { center: complexFromNumbers(0, 0), log2Scale: Math.log2(3), radius: 0.4 };

function sequence(seed: number): () => number {
  let state = seed;
  return () => (state = (state * 48_271) % 2_147_483_647) / 2_147_483_647;
}

// Escape times of a grid of pixels, counted from the true starting points.
function sample(view: ViewState): { count: number; escaped: boolean }[] {
  const plan = new JumpPlanner().plan(view, IMAGE);
  const pixels = [];
  for (let y = 5; y < IMAGE.height; y += 26) {
    for (let x = 5; x < IMAGE.width; x += 26) {
      pixels.push(shadePixel(plan, IMAGE, x, y));
    }
  }
  return pixels;
}

// Share of the pixels whose escape times agree, `shift` iterations apart.
function agreement(a: ViewState, b: ViewState, shift: number): number {
  const p = sample(a);
  const q = sample(b);
  const same = p.filter(
    (pixel, i) =>
      pixel.escaped === q[i].escaped &&
      (!pixel.escaped || Math.abs(pixel.count - q[i].count - shift) < 0.01),
  );
  return same.length / p.length;
}

describe("high-precision logarithms", () => {
  const digits = (value: bigint, bits: number, count: number): string =>
    ((value * 10n ** BigInt(count)) >> BigInt(bits)).toString();

  it("gives π and ln 10 to a hundred digits", () => {
    expect(digits(bigPi(400), 400, 100)).toBe(
      "31415926535897932384626433832795028841971693993751" +
        "058209749445923078164062862089986280348253421170679",
    );
    const ten = { x: 10n << 400n, y: 0n, bits: 400 };
    expect(digits(complexLog(ten, 400).x, 400, 100)).toBe(
      "23025850929940456840179914546843642076011014886287" +
        "729760333279009675726096773524802359972050895982983",
    );
  });

  it("turns products into sums", () => {
    const bits = 3000;
    const a = { x: fixedFromNumber(-0.3, bits), y: fixedFromNumber(0.9, bits), bits };
    const b = { x: fixedFromNumber(1.4, bits), y: fixedFromNumber(0.2, bits), bits };
    const down = BigInt(bits);
    const ab = { x: (a.x * b.x - a.y * b.y) >> down, y: (a.x * b.y + a.y * b.x) >> down, bits };
    const [la, lb, lab] = [a, b, ab].map((z) => complexLog(z, bits));
    for (const error of [la.x + lb.x - lab.x, la.y + lb.y - lab.y]) {
      expect(error < 0n ? -error : error).toBeLessThan(1n << 12n);
    }
  });
});

describe("pushing the camera forward", () => {
  it.each([
    [-0.8, 0.156, 120],
    [-0.8, 0.156, 300],
    [0.285, 0.01, 200],
    [-0.123, 0.745, 200],
    [0, 1, 250],
  ])("keeps the picture of c = %d + %di at 1e-%i", (cx, cy, depth) => {
    const log2Scale = -depth * LOG2_10;
    const bits = Math.ceil(-log2Scale) + 100;
    const { point, digits } = findLanding({
      ...SURFACE,
      parameter: float64Parameter(cx, cy),
      bits,
      random: sequence(depth),
    })!;
    const paletteLut = new Uint8Array(1024);
    const before: ViewState = { center: point, log2Scale, cx, cy, paletteLut };

    const descent = new Descent(float64Parameter(cx, cy));
    const move = descent.push(point, digits, log2Scale + 2)!;
    expect(move).not.toBeNull();
    const after: ViewState = {
      ...before,
      center: move.map(point, log2Scale),
      log2Scale: log2Scale + move.log2,
      angle: descent.angle,
      iterationsBefore: descent.iterations,
    };
    // Short coordinates, same depth, same picture.
    expect(after.log2Scale).toBeGreaterThan(-240);
    expect(depthToNumber(descent.gained) - after.log2Scale / LOG2_10).toBeCloseTo(depth, 9);
    expect(agreement(before, after, Number(descent.iterations))).toBeGreaterThan(0.93);

    // And back.
    const back = descent.pop()!;
    const home = back.map(after.center, after.log2Scale);
    const { x, y } = offsetInUnits(home, point, log2Scale);
    expect(Math.hypot(x, y)).toBeLessThan(1e-9);
    expect(descent.iterations).toBe(0n);
    expect(depthToNumber(descent.gained)).toBeCloseTo(0, 9);
  });

  it("refuses to push a view with nothing in it", () => {
    const outside = new Descent(float64Parameter(-0.8, 0.156));
    expect(outside.push(complexFromNumbers(1.7, 1.2), 1100, -1000)).toBeNull();
    const inside = new Descent(float64Parameter(-0.5, 0));
    expect(inside.push(complexFromNumbers(-0.3, 0), 1100, -1000)).toBeNull();
  });
});

// The starting point that `turns` turns and a known way in and out lead to, in
// full: exact square roots all the way, thousands of digits.
function exactStart(descent: Descent, target: BigComplex, bits: number): BigComplex {
  const guides: { x: number; y: number }[] = [];
  const { stages } = descent as unknown as {
    stages: ({ before: BigComplex; steps: bigint } | { pivot: BigComplex; count: bigint })[];
  };
  for (const stage of stages) {
    if ("pivot" in stage) {
      const pivot = {
        x: fixedToNumber(stage.pivot.x, stage.pivot.bits),
        y: fixedToNumber(stage.pivot.y, stage.pivot.bits),
      };
      for (let i = 0n; i < stage.count; i++) guides.push(pivot);
    } else {
      const orbit = new ReferenceOrbit(stage.before, descent.parameter);
      for (let i = 0; i < Number(stage.steps); i++) {
        guides.push({ x: orbit.x[i], y: orbit.y[i] });
        orbit.advance(-600);
      }
    }
  }
  let point = withBits(target, bits);
  const c = descent.parameter.at(bits);
  for (const guide of guides.reverse()) {
    const root = principalRoot({ x: point.x - c.x, y: point.y - c.y, bits });
    const side = fixedToNumber(root.x, bits) * guide.x + fixedToNumber(root.y, bits) * guide.y;
    point = side < 0 ? { x: -root.x, y: -root.y, bits } : root;
  }
  return point;
}

describe("plunging", () => {
  it.each([
    [0, 1, 400n],
    [-0.123, 0.745, 300n],
    [-0.4, 0.6, 120n],
  ])("matches the exact coordinates for c = %d + %di at 1e-%i", (cx, cy, depth) => {
    const descent = new Descent(float64Parameter(cx, cy));
    const arrival = plunge(
      descent,
      { ...SURFACE, parameter: float64Parameter(cx, cy), random: sequence(9) },
      depth,
    )!;
    expect(arrival).not.toBeNull();
    const total = depthToNumber(descent.gained) - arrival.log2Scale / LOG2_10;
    expect(total).toBeCloseTo(Number(depth), 9);

    // The same place, the long way: its coordinates, digit by digit.
    const bits = Math.ceil(Number(depth) * LOG2_10) + 1000;
    const start = exactStart(descent, arrival.point, bits);
    const paletteLut = new Uint8Array(1024);
    const far: ViewState = {
      center: start,
      log2Scale: -Number(depth) * LOG2_10,
      cx,
      cy,
      paletteLut,
    };
    const near: ViewState = {
      ...far,
      center: arrival.point,
      log2Scale: arrival.log2Scale,
      angle: descent.angle,
      iterationsBefore: descent.iterations,
    };
    expect(agreement(far, near, Number(descent.iterations))).toBeGreaterThan(0.93);
  });

  it("reaches a googolplex", () => {
    const descent = new Descent(float64Parameter(-0.8, 0.156));
    const googol = 10n ** 100n;
    const started = performance.now();
    const arrival = plunge(
      descent,
      { ...SURFACE, parameter: float64Parameter(-0.8, 0.156), random: sequence(4) },
      googol,
    )!;
    expect(performance.now() - started).toBeLessThan(2000);
    expect(arrival.log2Scale).toBeLessThan(-72);
    // To the exact power of ten, out of 10^100 of them.
    const depth =
      descent.gained.whole + BigInt(Math.round(descent.gained.part - arrival.log2Scale / LOG2_10));
    expect(depth).toBe(googol);
    expect(descent.iterations.toString().length).toBe(102);
    // A picture, not a gradient.
    const pixels = sample({
      center: arrival.point,
      log2Scale: arrival.log2Scale,
      angle: descent.angle,
      cx: -0.8,
      cy: 0.156,
      paletteLut: new Uint8Array(1024),
    });
    const counts = pixels.map((p) => p.count).sort((a, b) => a - b);
    expect(
      counts[Math.floor(counts.length * 0.9)] - counts[Math.floor(counts.length * 0.1)],
    ).toBeGreaterThan(20);
  });

  it("agrees with itself: one more turn, one more λ", () => {
    // Exact self-similarity, checked where nothing else can be: 10^30 turns away.
    const [cx, cy] = [0, 1];
    const a = new Descent(float64Parameter(cx, cy));
    const b = new Descent(float64Parameter(cx, cy));
    const count = 10n ** 30n;
    a.addTurns(count);
    b.addTurns(count + 1n);
    const alpha = repellingFixedPoint(float64Parameter(cx, cy), 128);
    const [x, y] = [fixedToNumber(alpha.x, 128), fixedToNumber(alpha.y, 128)];
    const decades = Number(b.gained.whole - a.gained.whole) + b.gained.part - a.gained.part;
    expect(decades).toBeCloseTo(Math.log10(2 * Math.hypot(x, y)), 12);
    const turn = b.angle - a.angle - Math.atan2(y, x);
    expect(Math.abs(turn - 2 * Math.PI * Math.round(turn / (2 * Math.PI)))).toBeLessThan(1e-12);
  });
});

describe("depths as text", () => {
  it("reads what people type", () => {
    expect(parseDepth("1000")).toBe(1000n);
    expect(parseDepth("1,000,000")).toBe(1_000_000n);
    expect(parseDepth("5e6")).toBe(5_000_000n);
    expect(parseDepth("10^100")).toBe(10n ** 100n);
    expect(parseDepth(" Googol ")).toBe(10n ** 100n);
    for (const bad of ["", "0", "-3", "abc", "1.5", "10^2000", "1e999999999"]) {
      expect(parseDepth(bad)).toBeNull();
    }
  });

  it("writes them at every size", () => {
    expect(formatPowerOfTen({ whole: 6n, part: 0.5 }, -1)).toBe("3.162e-7");
    expect(formatPowerOfTen({ whole: 999n, part: 0.99999999999 }, -1)).toBe("1.000e-1000");
    expect(formatPowerOfTen({ whole: 12n, part: 0 }, 1)).toBe("1.000e+12");
    expect(formatPowerOfTen({ whole: 1_234_567n, part: 0.2 }, -1)).toBe("10^-1,234,567");
    expect(formatPowerOfTen({ whole: 10n ** 100n, part: 0 }, -1)).toBe("10^-(10^100)");
    expect(formatPowerOfTen({ whole: 10n ** 100n + 42n, part: 0 }, -1)).toBe("10^-(10^100 + 42)");
    expect(formatPowerOfTen({ whole: 3n * 10n ** 40n + 10n ** 30n, part: 0 }, 1)).toBe(
      "10^(3·10^40)",
    );
    expect(fixedFromDecimal("0.5", 1)).toBe(1n);
  });
});
