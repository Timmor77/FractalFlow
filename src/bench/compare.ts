// Verdict on a rendered case: escape times against the reference.
//
// A float32 orbit and an exact one cannot agree everywhere. Next to the Julia set
// the escape time changes completely within a thousandth of a pixel, so the
// result splits into a bulk that agrees to a fraction of an iteration and a tail
// that does not. That tail is not an error of the renderer: the shadowing
// certificate (scripts/gpu/certify.ts) shows, pixel by pixel, that each value is
// the exact one for a point about 0.001 pixel away. The gate tests each part for
// what it can tell:
//
//   - the MEDIAN error catches anything systematic. An off-by-one in the count,
//     a wrong escape radius or a shifted pixel grid moves every pixel, hence the
//     median, by about one iteration;
//   - the share of pixels more than ONE iteration off bounds the tail. A wrong
//     polynomial or a wrong orbit puts most of the image there;
//   - interior/exterior flips are counted apart: there the two do not even agree
//     on whether the point escapes. They come from the same tail, and only show
//     in the cases of the report whose iteration cap cuts through it (up to 2%).
//
// The limits leave room above the measurements for the rounding of other GPUs
// (multiply-add contraction differs between drivers).

export const GATE = {
  medianAbsIter: 1e-3,
  offByOnePercent: 12,
  flipsPercent: 3,
} as const;

// Sentinel for "never escaped" in every raw grid (shaders, CUDA, Python).
export const INTERIOR = -1;

// Agreement, in iterations. The counts are stored as float32: at 36,000
// iterations their own spacing is 0.004.
const TOLERANCE = 0.01;

export type Comparison = {
  pixels: number;
  interiorFlips: number;
  overTolerance: number;
  offByOne: number;
  medianAbsIter: number;
  maxAbsIter: number;
  pass: boolean;
};

export function compareCounts(candidate: Float32Array, reference: Float32Array): Comparison {
  let interiorFlips = 0;
  let overTolerance = 0;
  let offByOne = 0;
  const differences: number[] = [];
  for (let p = 0; p < reference.length; p++) {
    const candidateInterior = candidate[p] === INTERIOR;
    const referenceInterior = reference[p] === INTERIOR;
    // A NaN fails every comparison below: count it where it cannot be missed.
    if (candidateInterior !== referenceInterior || Number.isNaN(candidate[p])) {
      interiorFlips++;
      continue;
    }
    if (referenceInterior) {
      continue;
    }
    const difference = Math.abs(candidate[p] - reference[p]);
    differences.push(difference);
    if (difference > TOLERANCE) overTolerance++;
    if (difference > 1) offByOne++;
  }
  differences.sort((a, b) => a - b);
  const medianAbsIter = differences.length > 0 ? differences[differences.length >> 1] : 0;
  const pixels = reference.length;
  return {
    pixels,
    interiorFlips,
    overTolerance,
    offByOne,
    medianAbsIter,
    maxAbsIter: differences.at(-1) ?? 0,
    pass:
      medianAbsIter <= GATE.medianAbsIter &&
      (100 * offByOne) / pixels <= GATE.offByOnePercent &&
      (100 * interiorFlips) / pixels <= GATE.flipsPercent,
  };
}

export const REPORT_HEADER =
  `${"case".padEnd(18)} ${"height".padStart(7)} ${"skipped".padStart(8)}  ` +
  `${"flips".padStart(6)} ${">0.01".padStart(6)} ${">1 iter".padStart(7)} ` +
  `${"median".padStart(8)}  verdict`;

export function reportLine(id: string, height: string, skipped: number, c: Comparison): string {
  const percent = (count: number): string => `${((100 * count) / c.pixels).toFixed(2)}%`;
  return (
    `${id.padEnd(18)} ${height.padStart(7)} ${String(skipped).padStart(8)}  ` +
    `${percent(c.interiorFlips).padStart(6)} ${percent(c.overTolerance).padStart(6)} ` +
    `${percent(c.offByOne).padStart(7)} ${c.medianAbsIter.toExponential(1).padStart(8)}  ` +
    (c.pass ? "PASS" : "FAIL")
  );
}

export type ReportRow = { id: string; height: string; skipped: number; comparison: Comparison };

export function reportCsv(rows: ReportRow[], header: string[]): string {
  return [
    ...header.map((line) => `# ${line}`),
    `# gate: medianAbsIter <= ${GATE.medianAbsIter}, offByOne <= ${GATE.offByOnePercent}% of ` +
      `pixels, interiorFlips <= ${GATE.flipsPercent}% of pixels`,
    `# overTolerance counts escape times more than ${TOLERANCE} iteration off; offByOne, more than 1`,
    "id,viewHeight,iterationsSkipped,pixels,interiorFlips,overTolerance,offByOne,medianAbsIter," +
      "maxAbsIter,verdict",
    ...rows.map(({ id, height, skipped, comparison: c }) =>
      [
        id,
        height,
        skipped,
        c.pixels,
        c.interiorFlips,
        c.overTolerance,
        c.offByOne,
        c.medianAbsIter.toExponential(3),
        c.maxAbsIter.toFixed(3),
        c.pass ? "PASS" : "FAIL",
      ].join(","),
    ),
    "",
  ].join("\n");
}
