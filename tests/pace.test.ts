// The colours of a zoom: continuous all the way, and the same from inside a small copy.

import { describe, it, expect } from "vitest";
import { curveOf, phaseInside, phaseOfSteps, Records } from "../src/core/pace";

// An orbit whose view grows by `growth` factors of two per iteration, with a small copy of
// period p on the way: nothing for p iterations, then a return that beats all records.
function throughCopy(p: number, worth = 1): Records {
  const records = new Records(worth);
  for (let n = 0; n < 40; n++) {
    records.add(n, 0.8 * n);
  }
  for (let turn = 1; turn < 60; turn++) {
    records.add(turn * p - 1, 300 + 0.4 * turn);
  }
  return records;
}

const colour = (records: Records, log2Radius: number, count: number, worth = 1): number => {
  const { origin, base, phase } = curveOf(records.pace(log2Radius), worth);
  return phase + 5.545 * Math.log2(base + Math.max(0, count - origin));
};

describe("the pace of the colours", () => {
  it("starts from the first iteration, at the beginning of the palette", () => {
    const records = throughCopy(5000);
    expect(records.pace(0).origin).toBe(0);
    expect(colour(records, 0, 0)).toBeCloseTo(0, 9);
  });

  it("does not jump, not even at the returns of a small copy", () => {
    const records = throughCopy(5000);
    let previous = Number.NaN;
    let fastest = 0;
    // A detail that escapes twenty turns after the origin, whatever the depth.
    for (let r = 0; r > -318; r -= 0.05) {
      const { origin, turn } = records.pace(r);
      const now = colour(records, r, origin + 20 * turn);
      if (r < 0) {
        fastest = Math.max(fastest, Math.abs(now - previous));
      }
      previous = now;
    }
    expect(fastest).toBeLessThan(0.12);
  });

  it("goes by turns of its period inside a copy, and only there", () => {
    const records = throughCopy(5000);
    expect(records.pace(-100).turn).toBeCloseTo(1, 6);
    expect(records.pace(-250).turn).toBeCloseTo(1, 6);
    expect(records.pace(-310).turn).toBeCloseTo(5000, 6);
  });

  it("is the same from inside the copy", () => {
    const period = 5000;
    const outside = throughCopy(period);
    const { value, turn, phase } = outside.until(period - 1);
    const scale = 290;
    const inside = new Records(period, { value: value - scale, turn: turn / period });
    for (let m = 0; m < 59; m++) {
      inside.add(m, 300.4 + 0.4 * m - scale);
    }
    const before = phaseInside(period, phase);
    for (const r of [-285, -292, -297, -303, -310]) {
      const count = 100 * period;
      const a = colour(outside, r, count);
      const b = before + colour(inside, r + scale, count / period - 1, period);
      expect(Math.abs(a - b - Math.round(a - b))).toBeLessThan(0.02);
    }
  });

  it("counts googols of steps, and back", () => {
    const many = 10n ** 100n;
    const some = 987_654_321n;
    const sum = phaseOfSteps(many) + phaseOfSteps(some);
    expect(phaseOfSteps(many + some)).toBeCloseTo(sum - Math.floor(sum), 9);
  });
});
