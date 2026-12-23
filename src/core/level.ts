// Inside a small copy of the Mandelbrot set, the Mandelbrot set again: the levels.
//
// Next to a small copy of period p the return to 0 is, in the unit u = A w,
//
//   u -> u² + C,   C = c + A D (point - c0),
//
// the map of the whole set (Douady and Hubbard's renormalisation, 1985), up to a relative
// error of about 1/|A|: 1e-500 for a copy of size 1e-1000. So a camera that enters a copy
// may take C for its coordinate, and forget those of the plane it came from. Its digits
// are short again. In the plane of C there are small copies too, and so on: levels, one
// inside the other, without a bottom and at a constant cost.
//
// Is it still the same picture? The centres of the copies, and all other points of the
// set that the orbit of 0 defines, move analytically with whatever is added to u² + C.
// They never meet, so by the λ-lemma (Mañé, Sad and Sullivan, 1983) the whole picture
// moves with them by a quasiconformal map, whose distortion is no larger than that error.
// And such a map is as close to a similarity in any small view as it is at large. What
// the camera shows is therefore the Mandelbrot set around a point that exists, whose
// address is the list of the copies it went through. docs/levels.md has the argument.
//
// A pixel that leaves the copy, |u| > 2, goes on in the plane outside, from w = u / A: the
// rungs of the ladder (core/ladder.ts) that lead there are part of the level. What
// surrounds a copy, its arms and the thousands of smaller copies on them, is then all
// there. It leaves that plane in turn, into the next one out. Each level counts for less
// than a thousandth of an iteration of the one inside, so that the last few are enough.

import type { CriticalOrbit, ScaledComplex } from "./criticalOrbit";
import { CriticalOrbit as Orbit, log2Abs } from "./criticalOrbit";
import type { BigComplex } from "./fixedPoint";
import { complexFromNumbers, offsetInUnits, translate, withBits } from "./fixedPoint";
import type { Ladder } from "./ladder";
import { buildLadder, FIRST_RUNG, packRungs, RUNG_STEP } from "./ladder";
import type { Outer } from "./pace";
import { phaseInside, Records, wrapped } from "./pace";

export type Level = {
  // The orbit of c0, in the plane outside.
  orbit: CriticalOrbit;
  // log2 of the disc of values of w² where the return is as simple as in the first line.
  log2Simple: number;
  // A point c0 of the plane outside, in the copy or next to it, and C there.
  point: BigComplex;
  c: { x: number; y: number };
  // Iterations of the plane outside that one of this level is worth.
  period: number;
  // A, and A D.
  unit: ScaledComplex;
  scale: ScaledComplex;
  // log2 of how far the map is from u² + C, relative to u² where |u| <= 2.
  log2Error: number;
  // For the colours (core/pace.ts): palette turns between the two planes, when the one
  // outside is that of the set itself and when it is that of another copy, and the last
  // record outside before this one.
  phases: { surface: number; deep: number };
  outer: Outer;
  // The rungs of the plane outside, packed, from the largest scale down to where the
  // return is as simple as that. For the plane of the set itself they end where a pixel
  // may escape; `deep`, for that of another copy, a little further.
  rungs(deep: boolean): Float32Array;
};

// An orbit inside a copy is followed as far as this from 0, when it is about to leave it.
export const OUTER_BOUND = 16;

// Largest error a level is made with (log2). It must stay invisible through as many
// iterations as a view takes, and the digits of C be good for something.
const MAX_LOG2_ERROR = -48;

// Relative error of the return as A s, at the smallest rung that is kept (log2): float32
// does not tell the difference.
const LINEAR = -26;

// Digits of c0 kept below the size of the copy.
const SPARE_BITS = 96;

const BITS = 160;

// The level of the small copy that a ladder has found around the start of its orbit; null
// when there is none, or when it is too large for its map to be simple enough.
export function levelOf(orbit: CriticalOrbit, ladder: Ladder): Level | null {
  const { core } = ladder;
  if (core === null) {
    return null;
  }
  const { period, unit, scale } = core;
  const log2A = log2Abs(unit);
  const { worstA, worstD } = orbit.derivatives(period - 1);
  const log2Error = Math.max(worstA + 3 - 2 * log2A, worstD + 2 - log2Abs(scale));
  if (log2Error > MAX_LOG2_ERROR) {
    return null;
  }
  // The first rung from which on everything is linear.
  const last = Math.ceil((FIRST_RUNG + worstA - LINEAR) / RUNG_STEP);
  if (last >= ladder.rungs.length || ladder.rungs[last].iterations !== period) {
    return null;
  }
  const phaseFor = (worth: number): Outer & { phase: number } => {
    const records = new Records(worth);
    for (const { n, value } of orbit.records) {
      records.add(n, value);
    }
    const { phase, ...outer } = records.until(period - 1);
    return { ...outer, phase: wrapped(phaseInside(period, phase)) };
  };
  const { value, turn, phase } = phaseFor(1);
  const packed: (Float32Array | null)[] = [null, null];
  const digits = Math.ceil(log2Abs(scale)) + SPARE_BITS;
  const { start } = orbit;
  const by = BigInt(Math.max(0, start.bits - digits));
  return {
    orbit,
    log2Simple: FIRST_RUNG - RUNG_STEP * last,
    point: { x: start.x >> by, y: start.y >> by, bits: start.bits - Number(by) },
    c: { x: core.cx, y: core.cy },
    period,
    unit: normalized(unit),
    scale: normalized(scale),
    log2Error,
    phases: { surface: phase, deep: phaseFor(Infinity).phase },
    outer: { value: value - log2Abs(scale), turn: turn / period },
    rungs: (deep) => {
      // Built when it is first asked for: most cameras are in one copy at most.
      packed[Number(deep)] ??= packRungs({
        ...ladder,
        rungs: (deep
          ? buildLadder(orbit, ladder.log2Radius, undefined, false, OUTER_BOUND)
          : ladder
        ).rungs.slice(0, last + 1),
      });
      return packed[Number(deep)]!;
    },
  };
}

// The same number with |x + iy| in [1, 2): the shaders square it.
function normalized({ x, y, e }: ScaledComplex): ScaledComplex {
  const by = Math.floor(Math.log2(Math.hypot(x, y)));
  return { x: x * 2 ** -by, y: y * 2 ** -by, e: e + by };
}

// The same from a point in the copy and its period: for a link, or for a copy that has
// only been looked for. Null when there is no such copy there.
export function levelAt(point: BigComplex, period: number): Level | null {
  const orbit = new Orbit(point, SPARE_BITS / 2 - point.bits);
  const { a, d } = orbit.derivatives(period - 1);
  if (orbit.length < period) {
    return null;
  }
  const ladder = buildLadder(orbit, 1 - log2Abs(a) - log2Abs(d));
  return ladder.core?.period === period ? levelOf(orbit, ladder) : null;
}

// Between the coordinates outside and C, for a point next to a view whose height outside
// is 2^log2Scale.
export function enter(level: Level, place: BigComplex, log2Scale: number): BigComplex {
  const { x, y } = offsetInUnits(place, level.point, log2Scale);
  const { x: sx, y: sy, e } = level.scale;
  return translate(
    complexFromNumbers(level.c.x, level.c.y, BITS),
    x * sx - y * sy,
    x * sy + y * sx,
    log2Scale + e,
  );
}

// Height of a view inside below which 53 bits of A D are not enough to come back out
// without the picture moving (log2).
const COARSE = -26;

// A pixel, and what may be left of the difference between the return map and u² + C.
const FINE = 14;

// True when the picture is the same from the plane outside, down to that height (log2).
export function canLeaveFrom({ log2Error }: Level, log2Scale: number): boolean {
  return log2Error < log2Scale - FINE;
}

// The way back, from a view whose height inside is 2^log2Scale.
export function leave(level: Level, place: BigComplex, log2Scale: number): BigComplex {
  if (log2Scale < COARSE) {
    return leaveExactly(level, place, log2Scale);
  }
  const { x, y } = offsetInUnits(place, complexFromNumbers(level.c.x, level.c.y, BITS), log2Scale);
  const { x: sx, y: sy, e } = level.scale;
  const size = sx * sx + sy * sy;
  return translate(
    level.point,
    (x * sx + y * sy) / size,
    (y * sx - x * sy) / size,
    log2Scale - e,
    SPARE_BITS,
  );
}

// A number of any precision, as an integer times 2^-bits.
type Exact = { x: bigint; y: bigint };

function times(a: Exact, b: Exact, bits: bigint): Exact {
  return { x: (a.x * b.x - a.y * b.y) >> bits, y: (a.x * b.y + a.y * b.x) >> bits };
}

function over(a: Exact, b: Exact, bits: bigint): Exact {
  const size = b.x * b.x + b.y * b.y;
  return {
    x: ((a.x * b.x + a.y * b.y) << bits) / size,
    y: ((a.y * b.x - a.x * b.y) << bits) / size,
  };
}

// A, D and C at c0 with that many bits after the point, by following its orbit again.
export function exactMap(
  level: Level,
  bits: number,
): { a: Exact; d: Exact; c: Exact; bits: number } {
  const known = EXACT.get(level);
  if (known !== undefined && known.bits >= bits) {
    return known;
  }
  // z has to be right to its last digits when it comes back within 1 / A of 0.
  const work = bits + 2 * Math.ceil(log2Abs(level.unit)) + 64;
  const down = BigInt(work);
  const start = withBits(level.point, work);
  const extra = BigInt(start.bits - work);
  const c0 = { x: start.x >> extra, y: start.y >> extra };
  let z = c0;
  let a = { x: 1n << BigInt(bits), y: 0n };
  let d = a;
  const one = a.x;
  for (let n = 1; n < level.period; n++) {
    const twice = { x: 2n * z.x, y: 2n * z.y };
    a = times(twice, a, down);
    d = times(twice, d, down);
    d.x += one;
    const square = times(z, z, down);
    z = { x: square.x + c0.x, y: square.y + c0.y };
  }
  const map = { a, d, c: times(a, z, down), bits };
  EXACT.set(level, map);
  return map;
}

const EXACT = new WeakMap<Level, ReturnType<typeof exactMap>>();

function fixed(place: BigComplex, bits: number): Exact {
  const { x, y, bits: from } = withBits(place, bits);
  const extra = BigInt(from - bits);
  return { x: x >> extra, y: y >> extra };
}

// `leave` with all the digits that a deep view inside calls for.
function leaveExactly(level: Level, place: BigComplex, log2Scale: number): BigComplex {
  const bits = Math.ceil(-log2Scale) + SPARE_BITS;
  const { a, d, c, bits: known } = exactMap(level, bits);
  const down = BigInt(known);
  const inside = fixed(place, known);
  const size = Math.ceil(log2Abs(level.scale));
  const apart = over(
    { x: (inside.x - c.x) << BigInt(size), y: (inside.y - c.y) << BigInt(size) },
    times(a, d, down),
    down,
  );
  // That is (C - c) / A D in units of 2^-(known + size).
  const all = withBits(level.point, known + size);
  const shift = BigInt(all.bits - known - size);
  return { x: all.x + (apart.x << shift), y: all.y + (apart.y << shift), bits: all.bits };
}
