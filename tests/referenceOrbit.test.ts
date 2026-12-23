// Reference orbit tests.
//
// The orbit is compared against a plain float64 JS iteration: at shallow depth
// (centre of order 1) the DD computation must agree with float64 to within the
// float32 rounding of the stored array. The stored values are RELATIVE to Z0
// (D_n = Z_n − Z_0); with a centre of 0 they coincide with the absolute orbit.

import { describe, it, expect } from "vitest";
import { computeReferenceOrbit, OrbitBuffer } from "../src/bench/baseline/referenceOrbit";
import { ddFromNumber } from "../src/bench/baseline/doubleDouble";

const C = { x: -0.8, y: 0.156 }; // default Julia parameter (bounded orbit at 0)

describe("agreement with direct float64 iteration", () => {
  it("matches a float64 orbit within float32 rounding", () => {
    const maxIter = 200;
    const orbit = computeReferenceOrbit(ddFromNumber(0), ddFromNumber(0), C.x, C.y, maxIter);

    let zx = 0;
    let zy = 0;
    for (let i = 0; i < orbit.length; i++) {
      // The stored value is the float32 rounding of the (higher-precision) orbit.
      // Float64 drift stays orders of magnitude below one f32 ulp here, so the
      // float32-rounded float64 value must match bit-for-bit.
      expect(orbit.data[i * 2]).toBe(Math.fround(zx));
      expect(orbit.data[i * 2 + 1]).toBe(Math.fround(zy));
      const nx = zx * zx - zy * zy + C.x;
      const ny = 2 * zx * zy + C.y;
      zx = nx;
      zy = ny;
    }
  });
});

describe("orbit length invariants", () => {
  it("runs to maxIter for a bounded orbit", () => {
    // c = -0.5: the orbit of 0 converges to an attracting fixed point, so it
    // is provably bounded. (The default c = -0.8 + 0.156i sits near the
    // boundary and its centre orbit actually escapes after ~253 iterations.)
    const orbit = computeReferenceOrbit(ddFromNumber(0), ddFromNumber(0), -0.5, 0, 500);
    expect(orbit.length).toBe(500);
    // Centre 0 => stored offsets equal the absolute orbit, which must stay
    // within the escape radius since it is bounded.
    for (let i = 0; i < orbit.length; i++) {
      const x = orbit.data[i * 2];
      const y = orbit.data[i * 2 + 1];
      expect(x * x + y * y).toBeLessThanOrEqual(4.0);
    }
  });

  it("keeps at least 2 points even when the centre escapes immediately", () => {
    // (2, 2) escapes at once, but the shader's rebasing reads Z[m+1], so the
    // orbit must contain the successor of the last reference point.
    const orbit = computeReferenceOrbit(ddFromNumber(2), ddFromNumber(2), C.x, C.y, 100);
    expect(orbit.length).toBeGreaterThanOrEqual(2);
    expect(orbit.length).toBeLessThanOrEqual(100);
  });

  it("stores the orbit relative to Z0 with full relative precision", () => {
    // Repelling fixed point of z² + c for c = -0.8 + 0.156i (it lies on the
    // Julia set, so it is the natural target of a deep zoom). The orbit of the
    // f64-rounded fixed point drifts away from it like |2z*|^n ≈ 3^n starting
    // from the ~1e-16 rounding error, so after 20 iterations every offset is
    // still below ~1e-6. Absolute f32 storage would put ~1.5 in data[2]:
    // this is the regression guard for the blocky deep-zoom glitches.
    const fx = 1.5275031186435346;
    const fy = -0.07591217835228788;
    const orbit = computeReferenceOrbit(ddFromNumber(fx), ddFromNumber(fy), C.x, C.y, 20);
    expect(orbit.length).toBe(20);
    expect(orbit.data[0]).toBe(0); // D_0 = Z_0 − Z_0 exactly
    expect(orbit.data[1]).toBe(0);
    for (let i = 0; i < orbit.length; i++) {
      const mag = Math.hypot(orbit.data[i * 2], orbit.data[i * 2 + 1]);
      expect(mag).toBeLessThan(1e-3);
    }
  });

  it("always allocates maxIter * 2 floats (GPU upload contract)", () => {
    for (const maxIter of [1, 7, 300]) {
      const orbit = computeReferenceOrbit(ddFromNumber(3), ddFromNumber(0), C.x, C.y, maxIter);
      expect(orbit.data.length).toBe(maxIter * 2);
      expect(orbit.length).toBeLessThanOrEqual(maxIter);
    }
  });
});

describe("OrbitBuffer (reused storage)", () => {
  it("matches a freshly allocated orbit, compute after compute", () => {
    const buffer = new OrbitBuffer(500);
    const views: [number, number, number][] = [
      [0, 0, 400], // long orbit first...
      [2, 2, 100], // ...then one that escapes at once, leaving stale data behind it
      [0.3, -0.2, 500],
    ];
    for (const [x, y, maxIter] of views) {
      const fresh = computeReferenceOrbit(ddFromNumber(x), ddFromNumber(y), C.x, C.y, maxIter);
      buffer.compute(ddFromNumber(x), ddFromNumber(y), C.x, C.y, maxIter);
      expect(buffer.length).toBe(fresh.length);
      // Only the first `length` points are meaningful (and uploaded).
      expect(buffer.data.subarray(0, buffer.length * 2)).toEqual(
        fresh.data.subarray(0, fresh.length * 2),
      );
    }
  });

  it("refuses an iteration count beyond its capacity", () => {
    const buffer = new OrbitBuffer(100);
    expect(() => buffer.compute(ddFromNumber(0), ddFromNumber(0), C.x, C.y, 101)).toThrow(
      RangeError,
    );
  });
});
