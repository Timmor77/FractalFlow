// A small copy of the Mandelbrot set at any depth that can be written down.
//
// Inside a copy there is the whole set again, with the same copies in it. So take a few
// copies that are quick to find, 1e-100 to 1e-300 high, and put them one inside the other:
// the depths add up. With the right number of each the last one fills the view at the
// depth asked for, be it 1e-5000 or 10^-(10^100). The camera holds such a chain as a few
// pairs of a copy and a count (core/nest.ts).

import { log2Abs } from "./criticalOrbit";
import { complexFromNumbers } from "./fixedPoint";
import type { Level } from "./level";
import { levelAt } from "./level";
import type { Floor } from "./nest";
import { decadesOf } from "./nest";
import type { Nucleus } from "./nucleus";
import { scout } from "./scout";

// Sizes of the copies a chain is made of (log2): deep enough for their map to be exact,
// shallow enough to be found in a moment.
const SMALLEST = 260;
const LARGEST = 1000;

// Copies to choose from, and time to look for them (ms).
const ENOUGH = 5;
const PATIENCE = 6000;

// Height of the view in the unit of the last copy, at least (log2).
const FRAMING = 1.7;

// Most copies of each kind but one: enough combinations to land where one wants.
const FEW = 6;

export function findLinks(random: () => number = Math.random): Nucleus[] {
  const found: Nucleus[] = [];
  const start = performance.now();
  while (found.length < ENOUGH && performance.now() - start < PATIENCE) {
    // Down from the whole set, each time to a copy in the surroundings of the last one.
    let request = { center: complexFromNumbers(-0.65, 0), log2Scale: 1.4, reach: 0.4, period: 0 };
    for (;;) {
      const { period, ...view } = request;
      const find = scout(
        { ...view, ...(period > 0 ? { period } : {}), share: 1, patience: 700 },
        random,
      );
      if (find === null || find.copy.log2Scale > LARGEST) {
        break;
      }
      const { copy } = find;
      if (copy.log2Scale > SMALLEST) {
        found.push(copy);
      }
      request = {
        center: copy.center,
        log2Scale: -copy.log2Scale * (0.6 + 0.3 * random()),
        reach: 0.35,
        period: copy.period,
      };
    }
  }
  return found.slice(0, ENOUGH);
}

// Those copies as levels. (One after the other: what one of them is worth in the
// colours of the next is lost in their own.)
export function levelsOf(links: readonly Pick<Nucleus, "center" | "period">[]): Level[] {
  return links
    .map(({ center, period }) => levelAt(center, period))
    .filter((level) => level !== null);
}

// How many of each, so that the last one fills a view of height 10^-depth, and the height
// of that view in its unit (log2). Null when even one is too deep.
export function chainTo(
  levels: readonly Level[],
  depth: bigint,
): { floors: Floor[]; log2Height: number } | null {
  // In decades, as fixed-point numbers with 64 bits: what the camera will count in.
  const sizes = levels.map((level) => decadesOf(1n, log2Abs(level.scale) * Math.log10(2)));
  const target = (depth << 64n) + decadesOf(1n, FRAMING * Math.log10(2));
  let best: { counts: bigint[]; over: bigint } | null = null;
  levels.forEach((_, main) => {
    const counts = levels.map(() => 0n);
    const visit = (i: number, left: bigint): void => {
      if (i === levels.length) {
        const count = left > 0n ? (left + sizes[main] - 1n) / sizes[main] : 0n;
        const over = count * sizes[main] - left;
        if (best === null || over < best.over) {
          best = { counts: counts.map((n, k) => (k === main ? count : n)), over };
        }
        return;
      }
      if (i === main) {
        visit(i + 1, left);
        return;
      }
      for (let n = 0; n < FEW; n++) {
        counts[i] = BigInt(n);
        visit(i + 1, left - BigInt(n) * sizes[i]);
      }
      counts[i] = 0n;
    };
    visit(0, target);
  });
  if (best === null) {
    return null;
  }
  const { counts, over } = best as { counts: bigint[]; over: bigint };
  const floors = levels
    .map((level, i) => ({ level, count: counts[i] }))
    .filter(({ count }) => count > 0n)
    // The one there are many of inside: it is the one to be seen.
    .sort((a, b) => (a.count < b.count ? -1 : 1));
  return { floors, log2Height: FRAMING + (Number(over) / 2 ** 64) * Math.log2(10) };
}
