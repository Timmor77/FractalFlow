// Finding the way down the Mandelbrot set: the small copies around a place.
//
// A dive needs somewhere to go, with something to see all the way. A small copy is
// that: on the way to it the view goes through the patterns that surround it, twice as
// intricate each time the depth grows by half of what is left. And before it is reached
// there is another one, much smaller, in its surroundings. So the way down is a chain of
// copies, and each link may double the depth.
//
// All of this runs in a worker too (scout.worker.ts): deep down, finding the next copy
// takes seconds.

import type { BigComplex } from "./fixedPoint";
import { fixedToNumber, translate } from "./fixedPoint";
import type { Nucleus } from "./nucleus";
import { findNucleus, lowestPeriod } from "./nucleus";

export type ScoutRequest = {
  // The view to look in: its centre, its height (log2), and how far from the centre to
  // look, in view heights.
  center: BigComplex;
  log2Scale: number;
  reach: number;
  // How much of the way to the copy its digits must be good for, 1 being all of it.
  // Drawn at random between LEAVE_EARLIEST and LEAVE_LATEST when absent.
  share?: number;
  // Height of the deepest view of interest, if there is a limit (log2).
  deepest?: number;
  // Period of the copy the view is centred on, if it is.
  period?: number;
  // Time after which to give up, in ms.
  patience?: number;
};

export type Find = {
  copy: Nucleus;
  // The digits of its centre are good for views down to this height (log2).
  log2Reach: number;
};

// Longest orbit followed in search of a copy. Next to a copy of period p those worth
// going to have a few times that; from elsewhere, a few hundred per factor of two of
// depth is a lot. An orbit that takes far longer lingers inside the set.
function longestPeriod({ log2Scale, period }: ScoutRequest): number {
  return period === undefined ? 3000 + 300 * Math.abs(log2Scale) : 2000 + 12 * period;
}

// Deepest view the digits of a copy are computed for, unless it is told otherwise: its
// last digits may take minutes, and the dive finds others on the way.
const deepestFrom = (log2Scale: number): number => 2 * Math.min(0, log2Scale) - 200;

// A copy must be at least this much smaller than the view (log2): a sight of its own.
const SMALLER_BY = 14;

// A dive leaves a copy for another one somewhere along the last part of the way: what
// there is to see before looks like the surroundings of any other place. Not at the very
// end either: right around a copy the others are its satellites, hard to tell apart and
// hardly smaller. The last bound is in factors of two of its size.
const LEAVE_EARLIEST = 0.62;
const LEAVE_LATEST = 0.9;
const LEAVE_BEFORE = 9;

// Side of the sub-disc searched at a time, in view heights: 2^-SMALLEST … 2^-LARGEST.
const LARGEST = 3.5;
const SMALLEST = 10;

const DEFAULT_PATIENCE = 4000;

export function scout(request: ScoutRequest, random: () => number = Math.random): Find | null {
  const { center, log2Scale, reach, patience = DEFAULT_PATIENCE } = request;
  const share = request.share ?? LEAVE_EARLIEST + (LEAVE_LATEST - LEAVE_EARLIEST) * random();
  const before = request.share === undefined ? LEAVE_BEFORE : 0;
  const deepest = request.deepest ?? deepestFrom(log2Scale);
  const longest = longestPeriod(request);
  const smallestView = (log2Size: number): number =>
    Math.max(deepest, log2Size + before, log2Scale + share * (log2Size - log2Scale));
  const start = performance.now();
  while (performance.now() - start < patience) {
    const r = reach * Math.sqrt(random());
    const angle = 2 * Math.PI * random();
    const place = translate(center, r * Math.cos(angle), r * Math.sin(angle), log2Scale);
    const radius = log2Scale - LARGEST - (SMALLEST - LARGEST) * random();
    const copy = copyIn(place, radius, longest, smallestView);
    if (
      copy !== null &&
      copy.period !== request.period &&
      copy.log2Scale > SMALLER_BY - log2Scale
    ) {
      return { copy, log2Reach: smallestView(-copy.log2Scale) };
    }
  }
  return null;
}

function copyIn(
  place: BigComplex,
  log2Radius: number,
  longest: number,
  smallestView?: (log2Size: number) => number,
): Nucleus | null {
  const period = lowestPeriod(place, log2Radius, longest);
  return period === 0 ? null : findNucleus(place, log2Radius, period, smallestView);
}

// The largest copy near the middle of a view: where someone would point.
export function nearestCopy(request: ScoutRequest): Find | null {
  const { center, log2Scale, reach } = request;
  // From the whole neighbourhood down to what is right in the middle.
  for (let radius = Math.log2(reach); radius > -8; radius -= 0.7) {
    const copy = copyIn(center, log2Scale + radius, longestPeriod(request));
    if (copy !== null && copy.log2Scale > 2 - log2Scale) {
      return { copy, log2Reach: -copy.log2Scale };
    }
  }
  return scout({ ...request, share: 1, deepest: -Infinity }, sequence(center));
}

// The same place must lead to the same copy.
function sequence({ x, y, bits }: BigComplex): () => number {
  let state = 1 + Math.floor(1e9 * Math.abs(Math.sin(fixedToNumber(x + 3n * y, bits) * 1e4)));
  return () => (state = (state * 48_271) % 2_147_483_647) / 2_147_483_647;
}

// From a view, link by link, to a view of height 2^target. Its centre is a copy, or
// will be next to one further down. Null when the way is lost.
export function descend(
  request: ScoutRequest & { target: number },
  random: () => number = Math.random,
): BigComplex | null {
  const { target, patience = 60_000 } = request;
  const start = performance.now();
  let { center, log2Scale, reach, period } = request;
  while (log2Scale > target) {
    const left = patience - (performance.now() - start);
    // Not to the last digit of a copy much further down than asked for.
    const find: Find | null = scout(
      { center, log2Scale, reach, period, deepest: target, patience: left },
      random,
    );
    if (find === null) {
      return null;
    }
    ({ center, period } = find.copy);
    log2Scale = find.log2Reach;
    reach = 0.35;
  }
  return center;
}
