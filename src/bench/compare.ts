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
//   - the BIAS, the median of the signed errors, catches anything systematic. An
//     off-by-one in the count, a wrong escape radius or a shifted pixel grid moves
//     every pixel the same way, hence the median, by about one iteration. Rounding
//     goes both ways and leaves it at 0. The references are stored as float32, whose
//     own spacing is 0.002 at 20,000 iterations: the bias may be that much larger;
//   - the share of MISPLACED pixels bounds the tail. Those show a value that is
//     nowhere to be found within a pixel of there. A wrong polynomial or a wrong orbit
//     puts most of the image there. (How far off a count is, in iterations, says less:
//     around a small copy of a small copy they change by dozens from one pixel to the
//     next. It is reported all the same.)
//   - interior/exterior flips are counted apart: there the two do not even agree
//     on whether the point escapes. They come from the same tail, and only show
//     in the cases of the report whose iteration cap cuts through it (up to 2%).
//
// The limits leave room above the measurements for the rounding of other GPUs
// (multiply-add contraction differs between drivers).

import type { ViewState } from "../core/types";

export const GATE = {
  bias: 1e-3,
  misplacedPercent: 6,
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
  // Median of the signed errors.
  bias: number;
  // Spacing of float32 at the median count of the reference.
  resolution: number;
  maxAbsIter: number;
  // Pixels whose value is nowhere to be found within a pixel of there: outside the range
  // of the reference over the pixel and its neighbours.
  misplaced: number;
  pass: boolean;
};

// `before`: iterations the view of the candidate had already been through. `cap`: the
// iteration cap of the reference. Where the shaders jump from one passage near 0 to the
// next they do not stop at it by themselves.
export function compareCounts(
  candidate: Float32Array,
  reference: Float32Array,
  width: number,
  before = 0,
  cap = Infinity,
): Comparison {
  let interiorFlips = 0;
  let overTolerance = 0;
  let offByOne = 0;
  let misplaced = 0;
  const differences: number[] = [];
  const signed: number[] = [];
  const counts: number[] = [];
  for (let p = 0; p < reference.length; p++) {
    const candidateInterior = candidate[p] === INTERIOR || candidate[p] + before > cap;
    const referenceInterior = reference[p] === INTERIOR;
    // A NaN fails every comparison below: count it where it cannot be missed.
    if (!isNearby(candidateInterior ? INTERIOR : candidate[p] + before, reference, p, width)) {
      misplaced++;
    }
    if (candidateInterior !== referenceInterior || Number.isNaN(candidate[p])) {
      interiorFlips++;
      continue;
    }
    if (referenceInterior) {
      continue;
    }
    // Rounded like the reference was when it was stored: at 33,000 iterations two
    // neighbouring float32s are 0.004 apart.
    const error = Math.fround(candidate[p] + before) - reference[p];
    const difference = Math.abs(error);
    signed.push(error);
    differences.push(difference);
    counts.push(reference[p]);
    if (difference > TOLERANCE) overTolerance++;
    if (difference > 1) offByOne++;
  }
  differences.sort((a, b) => a - b);
  const medianAbsIter = differences.length > 0 ? differences[differences.length >> 1] : 0;
  signed.sort((a, b) => a - b);
  const bias = signed[signed.length >> 1] ?? 0;
  counts.sort((a, b) => a - b);
  const typical = counts[counts.length >> 1] ?? 1;
  const resolution = 2 ** (Math.floor(Math.log2(Math.max(1, typical))) - 23);
  const pixels = reference.length;
  return {
    pixels,
    interiorFlips,
    overTolerance,
    offByOne,
    medianAbsIter,
    bias,
    resolution,
    maxAbsIter: differences.at(-1) ?? 0,
    misplaced,
    pass:
      Math.abs(bias) <= GATE.bias + resolution &&
      (100 * misplaced) / pixels <= GATE.misplacedPercent &&
      (100 * interiorFlips) / pixels <= GATE.flipsPercent,
  };
}

// Is this value within the range of the reference over a pixel and its neighbours? The
// inside of the set counts as an endless count.
function isNearby(value: number, reference: Float32Array, p: number, width: number): boolean {
  const height = reference.length / width;
  const [x, y] = [p % width, Math.floor(p / width)];
  let low = Infinity;
  let high = -Infinity;
  for (let j = Math.max(0, y - 1); j <= Math.min(height - 1, y + 1); j++) {
    for (let i = Math.max(0, x - 1); i <= Math.min(width - 1, x + 1); i++) {
      const count = reference[j * width + i];
      const known = count === INTERIOR ? Infinity : count;
      low = Math.min(low, known);
      high = Math.max(high, known);
    }
  }
  const drawn = value === INTERIOR ? Infinity : value;
  return drawn >= low - TOLERANCE && drawn <= high + TOLERANCE;
}

export const REPORT_HEADER =
  `${"case".padEnd(18)} ${"height".padStart(7)} ${"skipped".padStart(8)}  ` +
  `${"flips".padStart(6)} ${">0.01".padStart(6)} ${">1 iter".padStart(7)} ` +
  `${"median".padStart(8)} ${"bias".padStart(8)} ${"misplaced".padStart(9)}  verdict`;

export function reportLine(id: string, height: string, skipped: number, c: Comparison): string {
  const percent = (count: number): string => `${((100 * count) / c.pixels).toFixed(2)}%`;
  return (
    `${id.padEnd(18)} ${height.padStart(7)} ${String(skipped).padStart(8)}  ` +
    `${percent(c.interiorFlips).padStart(6)} ${percent(c.overTolerance).padStart(6)} ` +
    `${percent(c.offByOne).padStart(7)} ${c.medianAbsIter.toExponential(1).padStart(8)} ` +
    `${c.bias.toExponential(1).padStart(8)} ` +
    `${percent(c.misplaced).padStart(9)}  ` +
    (c.pass ? "PASS" : "FAIL")
  );
}

// Iterations every pixel of a view has been through before it starts, counted outside of
// all small copies.
export function iterationsBefore({ iterationsBefore = 0n, levels = [] }: ViewState): number {
  return levels.reduce((product, { period }) => product * period, Number(iterationsBefore));
}

export type ReportRow = { id: string; height: string; skipped: number; comparison: Comparison };

export function reportCsv(rows: ReportRow[], header: string[]): string {
  return [
    ...header.map((line) => `# ${line}`),
    `# gate: |bias| <= ${GATE.bias} + the spacing of float32 at that count, misplaced <= ` +
      `${GATE.misplacedPercent}% of pixels, interiorFlips <= ${GATE.flipsPercent}% of pixels`,
    "# misplaced: the value is not in the range of the reference over the pixel and its neighbours",
    `# overTolerance counts escape times more than ${TOLERANCE} iteration off; offByOne, more than 1`,
    "id,viewHeight,iterationsSkipped,pixels,interiorFlips,overTolerance,offByOne,medianAbsIter," +
      "maxAbsIter,bias,misplaced,verdict",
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
        c.bias.toExponential(3),
        c.misplaced,
        c.pass ? "PASS" : "FAIL",
      ].join(","),
    ),
    "",
  ].join("\n");
}
