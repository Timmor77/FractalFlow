// Locations saved by other programs: read to the last digit, or refused.

import { describe, it, expect } from "vitest";
import { fixedToNumber } from "../src/core/fixedPoint";
import { parseKfr } from "../src/core/kfr";

const FILE = `Re: -7.145519235131990488163335631423597550599502471617637408317e-1
Im: 3.540207347648327221719984333721934753758406620526068439482e-1
Zoom: 1.256030E13
Iterations: 3840
`;

describe("a .kfr file", () => {
  it("gives the centre with all its digits, and the height of the view", () => {
    const { center, log2Scale } = parseKfr(FILE)!;
    expect(fixedToNumber(center.x, center.bits)).toBeCloseTo(-0.714551923513199, 15);
    expect(fixedToNumber(center.y, center.bits)).toBeCloseTo(0.3540207347648327, 15);
    // The zoom is that of a view 4 high.
    expect(2 ** log2Scale).toBeCloseTo(4 / 1.25603e13, 24);
    // Past the digits of a float64.
    const digits = (-center.x * 10n ** 30n) >> BigInt(center.bits);
    expect(digits).toBe(714551923513199048816333563142n);
  });

  it("holds depths far below what a float64 can", () => {
    const { log2Scale } = parseKfr("Zoom: 1E3000\r\nRe: -2\r\nIm: 1.5e-2900\r\n")!;
    expect(log2Scale).toBeCloseTo(2 - 3000 * Math.log2(10), 6);
  });

  it.each([
    "",
    "Re: 1\nIm: 2",
    "Re: x\nIm: 0\nZoom: 1",
    "Re: 0\nIm: 0\nZoom: 0",
    "Re: 0\nIm: 0\nZoom: -3",
    "Re: .\nIm: 0\nZoom: 10",
    "Re: 1e9999999\nIm: 0\nZoom: 10",
  ])("is refused when it is not one: %j", (text) => {
    expect(parseKfr(text)).toBeNull();
  });
});
