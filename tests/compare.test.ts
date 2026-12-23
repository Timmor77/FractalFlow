// The verdict of the validation: what it must let through, and what it must not.

import { describe, it, expect } from "vitest";
import { compareCounts } from "../src/bench/compare";

// Counts as the references hold them, float32, around a typical value.
const counts = (typical: number): Float32Array =>
  Float32Array.from({ length: 1000 }, (_, i) => typical * (1 + i / 2000) + 0.37);
const moved = (from: Float32Array, by: number): Float32Array => from.map((count) => count + by);

describe.each([50, 3000, 20_000, 300_000])("counts around %i", (typical) => {
  const reference = counts(typical);

  it("accepts the rounding of the reference itself", () => {
    const { resolution } = compareCounts(reference, reference, 40);
    expect(resolution).toBeLessThanOrEqual(typical * 2 ** -22);
    expect(compareCounts(moved(reference, resolution), reference, 40).pass).toBe(true);
  });

  it("rejects a count that is systematically off, by one or by a tenth", () => {
    expect(compareCounts(moved(reference, 1), reference, 40).pass).toBe(false);
    expect(compareCounts(moved(reference, 0.1), reference, 40).pass).toBe(false);
  });

  it("accepts rounding that goes both ways, and rejects a picture shifted by two pixels", () => {
    const noisy = reference.map((count, i) => count * (1 + ((i % 3) - 1) * 1e-6));
    expect(compareCounts(noisy, reference, 40).pass).toBe(true);
    // Rows of 40 pixels whose counts change from one to the next.
    const uneven = reference.map((_, i) => typical + 5 * (i % 40));
    const shifted = uneven.map((_, i) => uneven[i % 40 < 38 ? i + 2 : i]);
    const verdict = compareCounts(shifted, uneven, 40);
    expect(verdict.misplaced).toBeGreaterThan(800);
    expect(verdict.pass).toBe(false);
  });

  it("takes what lies past the cap of the reference for interior", () => {
    const capped = reference.map((count) => (count > 1.25 * typical ? -1 : count));
    const verdict = compareCounts(reference, capped, 40, 0, 1.25 * typical);
    expect(verdict.interiorFlips).toBe(0);
    expect(verdict.pass).toBe(true);
    expect(compareCounts(reference, capped, 40).pass).toBe(false);
  });
});
