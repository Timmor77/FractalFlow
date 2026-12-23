// Shareable-link tests: a view must survive the URL round trip exactly, and a
// malformed or partial hash must never turn into a plausible wrong view.

import { describe, it, expect } from "vitest";
import { serializeState, parseState } from "../src/core/urlState";
import { complexFromNumbers, fixedFromNumber, translate } from "../src/core/fixedPoint";

const PALETTE_COUNT = 6;
const LOG2_10 = Math.log2(10);

describe("round trip", () => {
  it.each([0.5, 20, 300, 1000])("restores a view at 1e-%d", (depth) => {
    const log2Scale = -depth * LOG2_10;
    const center = translate(complexFromNumbers(-0.5275, 0.0759), 0.123, -0.456, log2Scale);
    const link = serializeState({ center, log2Scale, cx: -0.8, cy: 0.156, palette: 4 });
    const parsed = parseState(link, PALETTE_COUNT)!;
    expect(parsed.c).toEqual({ x: -0.8, y: 0.156 });
    expect(parsed.palette).toBe(4);
    expect(parsed.log2Scale).toBeCloseTo(log2Scale, 8);

    // The centre, to a billionth of the view.
    const shift = BigInt(Math.max(0, parsed.center.bits - center.bits));
    const back = BigInt(Math.max(0, center.bits - parsed.center.bits));
    const error = (parsed.center.x << back) - (center.x << shift);
    const bits = Math.max(parsed.center.bits, center.bits);
    const allowed = 1n << BigInt(Math.floor(bits + log2Scale - 30));
    expect(error < 0n ? -error : error).toBeLessThan(allowed);

    // Opening a link and copying it again gives the same link.
    const again = { ...parsed, cx: parsed.c!.x, cy: parsed.c!.y, palette: parsed.palette! };
    expect(serializeState(again)).toBe(link);
  });

  it("reads links written before arbitrary precision, both words of them", () => {
    const parsed = parseState(
      "x=-0.5275031186435346_1.9e-17&y=0.07591217835228788_-3.2e-18&s=1e-20&cx=-0.7269&cy=0.1889&p=2",
      PALETTE_COUNT,
    )!;
    const { x, bits } = parsed.center;
    expect(x).toBe(fixedFromNumber(-0.5275031186435346, bits) + fixedFromNumber(1.9e-17, bits));
    expect(parsed.log2Scale).toBeCloseTo(-20 * LOG2_10, 10);
    expect(parsed.c).toEqual({ x: -0.7269, y: 0.1889 });
    expect(parsed.palette).toBe(2);
  });
});

describe("rejected hashes", () => {
  it.each([
    ["empty", ""],
    ["no camera", "cx=-0.8&cy=0.156"],
    ["centre without its low word", "x=0&y=0_0&s=3"],
    ["empty centre parts", "x=_&y=0_0&s=3"],
    ["non-numeric centre", "x=a_b&y=0_0&s=3"],
    ["missing scale", "x=0_0&y=0_0"],
    ["zero scale", "x=0_0&y=0_0&s=0"],
    ["negative scale", "x=0_0&y=0_0&s=-1"],
    ["infinite scale", "x=0_0&y=0_0&s=Infinity"],
    ["broken hexadecimal", "x=0x0.12g&y=0x0&s=3"],
    ["an absurdly long centre", `x=0x0.${"1".repeat(20_000)}&y=0x0&s=3`],
  ])("returns null for %s", (_label, hash) => {
    expect(parseState(hash, PALETTE_COUNT)).toBeNull();
  });
});

describe("optional fields", () => {
  // Number(null) is 0: a link without c used to load c = 0 (a plain circle)
  // and reset the palette, instead of keeping the current ones.
  it("leaves c and the palette untouched when the link omits them", () => {
    const parsed = parseState("x=0_0&y=0_0&s=3", PALETTE_COUNT);
    expect(parsed).not.toBeNull();
    expect(parsed?.c).toBeNull();
    expect(parsed?.palette).toBeNull();
  });

  it("ignores half a c", () => {
    expect(parseState("x=0_0&y=0_0&s=3&cx=0.285", PALETTE_COUNT)?.c).toBeNull();
  });

  it("ignores a palette index out of range", () => {
    expect(parseState("x=0_0&y=0_0&s=3&p=6", PALETTE_COUNT)?.palette).toBeNull();
    expect(parseState("x=0_0&y=0_0&s=3&p=-1", PALETTE_COUNT)?.palette).toBeNull();
    expect(parseState("x=0_0&y=0_0&s=3&p=5", PALETTE_COUNT)?.palette).toBe(5);
  });
});
