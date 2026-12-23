// Cross-language drift guard.
//
// The same handful of numbers is written out by hand in four places: the WGSL
// shader, the GLSL shader, the CUDA kernel and the Python reference renderer. That duplication is deliberate — the reference must not import the
// implementation it validates — but nothing stops one copy from being edited
// alone, and the symptom (a whole-image colour shift) only shows up in a slow
// mpmath comparison.
//
// These tests read the four source files and assert the constants still agree.

import { describe, it, expect } from "vitest";
import { PALETTES, DEFAULT_PALETTE } from "../src/ui/palettes";
import wgsl from "../src/backends/webgpu/julia.wgsl?raw";
import glsl from "../src/backends/webgl/julia.frag.glsl?raw";
import cuda from "../cuda/julia.cu?raw";
import python from "../scripts/reference_julia.py?raw";
import perturbation from "../src/bench/baseline/perturbation.wgsl?raw";
import { INTERIOR } from "../src/bench/compare";
import { JUMP_DEGREE } from "../src/core/jump";
import {
  FIRST_RUNG,
  ITERATION_SPLIT,
  RUNG_DEGREES,
  RUNG_STEP,
  RUNG_VEC4S,
} from "../src/core/ladder";
import { curveOf, Records } from "../src/core/pace";

const SOURCES = { wgsl, glsl, cuda, python };

describe("shared rendering constants", () => {
  it("uses the same escape radius squared everywhere", () => {
    expect(SOURCES.wgsl).toContain("> 4.0");
    expect(SOURCES.glsl).toContain("> 4.0");
    expect(SOURCES.cuda).toContain("> 4.0");
    expect(SOURCES.python).toContain("> 4");
  });

  it("uses the same log-damped colour density everywhere", () => {
    // t = 5.545 * log2(1 + smoothIter / 400), up to a constant that the phase makes up for.
    expect(SOURCES.wgsl).toContain("5.545 * log2(u.colorBase + height) + u.colorPhase");
    expect(SOURCES.glsl).toContain("5.545 * log2(u_colorBase + height) + u_colorPhase");
    const { origin, base, phase } = curveOf(new Records().pace(0), 1);
    expect([origin, base]).toEqual([0, 400]);
    expect(phase).toBeCloseTo(-5.545 * Math.log2(400), 9);
    expect(SOURCES.cuda).toContain("5.545f * log2f(1.0f + si / 400.0f)");
    expect(SOURCES.python).toContain("5.545 * math.log2(1.0 + si / 400.0)");
  });

  it("uses the same smooth iteration count everywhere", () => {
    // smoothIter = iter + 1 - log2(log2(|z|))
    expect(SOURCES.wgsl).toContain("log2(0.5 * log2(mag2))");
    expect(SOURCES.glsl).toContain("log2(0.5 * log2(mag2))");
    expect(SOURCES.cuda).toContain("log2f(0.5f * log2f((float)mag2))");
    expect(SOURCES.python).toContain("math.log2(0.5 * math.log2(mag2))");
  });

  it("keeps the CUDA palette stops in step with the browser default", () => {
    const stops = PALETTES[DEFAULT_PALETTE].stops;
    const positions = stops.map((stop) => stop.pos);
    expect(positions).toEqual([0, 0.16, 0.42, 0.6425, 0.8575, 1.0]);
    // The CUDA kernel and the Python reference hard-code the same table.
    expect(SOURCES.cuda).toContain("{0.0f, 0.16f, 0.42f, 0.6425f, 0.8575f, 1.0f}");
    expect(SOURCES.python).toContain("[0.0, 0.16, 0.42, 0.6425, 0.8575, 1.0]");
    for (const stop of stops) {
      const [r, g, b] = stop.color;
      expect(SOURCES.python).toContain(`(${r}, ${g}, ${b})`);
    }
  });

  it("marks interior pixels with the same sentinel in every raw output", () => {
    // The raw escape-time grids are compared across implementations: a pixel
    // that never escapes must carry the same value in all of them.
    expect(SOURCES.wgsl).toContain("select(vec4f(-1.0, 0.0, 0.0, 1.0), count, pixel.escaped)");
    expect(SOURCES.cuda).toContain("#define INTERIOR_SENTINEL (-1.0f)");
    expect(SOURCES.python).toContain("INTERIOR = -1.0");
    expect(INTERIOR).toBe(-1);
  });

  it("derives colour and raw output from one shared iteration in WGSL", () => {
    // If fs and fsRaw each had their own loop, validating one would say
    // nothing about the other.
    expect(SOURCES.wgsl.match(/fn iterate\(/g)?.length).toBe(1);
    expect(SOURCES.wgsl.match(/= iterate\(/g)?.length).toBe(2);
  });

  it("evaluates a polynomial of the same degree everywhere", () => {
    expect(SOURCES.wgsl).toContain(`const JUMP_DEGREE = ${JUMP_DEGREE};`);
    expect(SOURCES.wgsl).toContain(`array<vec4f, ${Math.ceil((JUMP_DEGREE + 1) / 2)}>`);
    expect(SOURCES.glsl).toContain(`const int JUMP_DEGREE = ${JUMP_DEGREE};`);
  });

  it("iterates with the same expressions in WGSL and GLSL", () => {
    // The two shaders are meant to be the same program: same steps, same tests,
    // in the same order.
    const steps = (source: string): string[] =>
      source.match(/[zv][1-4]? = [^;]*squarePlusC[^;]*;|dot\(z4, z4\) > 4\.0|trapped\(z[1-4]\)/g) ??
      [];
    expect(steps(SOURCES.wgsl).length).toBe(23);
    // (GLSL has no arrays of structures with bindings of their own.)
    const named = steps(SOURCES.glsl).map((step) => step.replace("u_levelC[k]", "level.c"));
    expect(named).toEqual(steps(SOURCES.wgsl));
  });

  it("reads the ladder the way it is packed", () => {
    for (const [source, integer, float] of [
      [SOURCES.wgsl, "const", "const"],
      [SOURCES.glsl, "const int", "const float"],
    ]) {
      expect(source).toContain(`${integer} FIRST_RUNG = ${FIRST_RUNG};`);
      expect(source).toContain(`${integer} RUNG_STEP = ${RUNG_STEP};`);
      expect(source).toContain(`${float} NEAR2 = ${2 ** FIRST_RUNG};`);
    }
    // The first rung is for |w|² < NEAR2, and a rung is found by two shifts.
    expect(RUNG_STEP).toBe(4);
    expect(SOURCES.wgsl).toContain(`const RUNG_VEC4S = ${RUNG_VEC4S}u;`);
    expect(SOURCES.wgsl).toContain(`const ITERATION_SPLIT = ${ITERATION_SPLIT}.0;`);
    expect(SOURCES.glsl).toContain(`const int ITERATION_SPLIT = ${ITERATION_SPLIT};`);
    let first = 1;
    for (const degree of RUNG_DEGREES) {
      expect(SOURCES.wgsl).toContain(`rungPart(row + ${first}u, ${degree}, x)`);
      expect(SOURCES.glsl).toContain(`rungPart(j, ${first}, ${degree}, x)`);
      first += Math.ceil((degree + 1) / 2);
    }
    expect(first).toBe(RUNG_VEC4S);
  });

  it("tests escape before advancing, wherever one iteration runs at a time", () => {
    // An escape test placed after the update shifts every smooth iteration
    // count by one; the fallback shader shipped that way once.
    const bodies: [string, string, RegExp][] = [
      [SOURCES.wgsl, "var mag2 = dot(z, z);", /z = squarePlusC\(z, c\);/],
      [SOURCES.glsl, "float mag2 = dot(z, z);", /z = squarePlusC\(z, c\);/],
      [SOURCES.cuda, "while (iter < maxIter)", /double ndx =/],
      [perturbation, "loop {", /let ndx =/],
    ];
    for (const [source, loopStart, advance] of bodies) {
      const body = source.slice(source.indexOf(loopStart));
      expect(body.length).toBeGreaterThan(0);
      expect(body.indexOf("4.0")).toBeGreaterThan(0);
      expect(body.indexOf("4.0")).toBeLessThan(body.search(advance));
    }
  });
});
