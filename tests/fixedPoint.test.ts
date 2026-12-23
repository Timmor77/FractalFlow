// Fixed-point arithmetic: every conversion is checked against exact integers.

import { describe, it, expect } from "vitest";
import {
  bitLength,
  fixedFromDecimal,
  fixedFromHex,
  fixedFromNumber,
  fixedToHex,
  fixedToNumber,
  fixedToScaled,
  integerSqrt,
} from "../src/core/fixedPoint";
import { formatLog2, parseLog2 } from "../src/core/magnitude";

const SAMPLES = [0, 1, -1, 0.1, -0.8, 0.156, 1.9999999999999998, 1e-17, -3.2e-18, 2 ** -60];

describe("conversions", () => {
  it.each(SAMPLES)("float64 %d survives the round trip", (value) => {
    expect(fixedToNumber(fixedFromNumber(value, 200), 200)).toBe(value);
  });

  it("matches an exact decimal", () => {
    // 0.1 as a float64, written out in full.
    const exact = "0.1000000000000000055511151231257827021181583404541015625";
    expect(fixedFromDecimal(exact, 300)).toBe(fixedFromNumber(0.1, 300));
  });

  it("reaches magnitudes a float64 cannot hold", () => {
    const tiny = 3n; // 3 · 2^-4000
    const { mantissa, exponent } = fixedToScaled(tiny, 4000);
    expect(mantissa).toBe(3);
    expect(exponent).toBe(-4000);
    expect(fixedToNumber(tiny, 4000)).toBe(0);
    expect(fixedToNumber(1n, 1070)).toBe(2 ** -1070); // subnormal, still exact
  });

  it("round-trips hexadecimal links, signs and zeros included", () => {
    for (const value of [0n, 1n, -1n, 0x123456789abcdefn, -(1n << 300n) - 1n]) {
      const parsed = fixedFromHex(fixedToHex(value, 301))!;
      expect(parsed.value << 304n).toBe(value << BigInt(304 + parsed.bits - 301));
    }
    expect(fixedFromHex("1.2.3")).toBeNull();
    expect(fixedFromHex("")).toBeNull();
  });
});

describe("integers", () => {
  it("counts bits", () => {
    expect([0n, 1n, 2n, 255n, 256n, -256n, 1n << 4000n].map(bitLength)).toEqual([
      0, 1, 2, 8, 9, 9, 4001,
    ]);
  });

  it("takes exact square roots", () => {
    for (const root of [0n, 1n, 3n, 94906267n, 10n ** 60n + 7n, (1n << 2000n) + 12345n]) {
      expect(integerSqrt(root * root)).toBe(root);
      if (root > 1n) {
        expect(integerSqrt(root * root - 1n)).toBe(root - 1n);
        expect(integerSqrt(root * root + 1n)).toBe(root);
      }
    }
    expect(() => integerSqrt(-1n)).toThrow(RangeError);
  });
});

describe("magnitudes as text", () => {
  it("formats and reads sizes outside the float64 range", () => {
    expect(formatLog2(-1000 * Math.log2(10), 3)).toBe("1.000e-1000");
    expect(formatLog2(Math.log2(3), 2)).toBe("3.00e+0");
    expect(formatLog2(Math.log2(9.9999), 2)).toBe("1.00e+1");
    expect(parseLog2("1e-1000")).toBeCloseTo(-1000 * Math.log2(10), 9);
    expect(parseLog2("0.5")).toBe(-1);
    for (const bad of [null, "", "0", "-1", "1e", "abc", "Infinity"]) {
      expect(parseLog2(bad)).toBeNaN();
    }
  });
});
