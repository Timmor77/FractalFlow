// How the colours keep up with the zoom.
//
// A detail that escapes after N iterations has the colour of N, less the iterations that
// the whole view spends being small: those grow with the depth, and only what is left
// tells its details apart. How fast they grow is what this file is about. In most places
// it is by one iteration at a time. But inside a small copy of the Mandelbrot set of
// period p nothing happens until the orbit is back close to 0, p iterations later: the
// view is then left behind by p iterations at once. The colours have to go by turns of
// p, or they would jump at each of them.
//
// So let the time be told by the orbit itself. The image of the view after n iterations
// has some size next to its distance to 0, and each time that ratio is larger than ever
// before there is something new to see: a record. The return of a small copy is one that
// beats those before by a large factor, about the square root of the size of the copy,
// and that is how it is told from the others. For a view of radius R:
//
//   origin: iterations before the ratio reaches the size where details show;
//   turn:   iterations of a turn, the period of the copy that the view is in, or 1. It
//           goes smoothly from one to the other when the copy comes into sight;
//   phase:  how far the palette has turned meanwhile, so that a typical detail, some way
//           above the origin, keeps its colour while the zoom goes past it.
//
// All three are averages over a few factors of two of R: continuous, however sudden the
// records. And they mean the same from inside a small copy (core/level.ts), where a turn
// of p is one iteration: the colours do not see the camera change planes.

// Ratio at which the details of a view start to show, and the factors of two below that
// over which a record comes in (both log2).
const SHOWS = Math.log2(0.02) - 1;
const FADE = 6;

// Palette turns per factor e of the iteration count, and where that logarithm starts:
// FLAT iterations, plus so many turns. Closer to the origin the colours change slowly.
const CURVE = 5.545 / Math.LN2;
const FLAT = 340;
const TURNS = 60;

// How many turns above the origin a typical detail is.
const TYPICAL = 9;

// A copy sets the pace from so many factors of two before its record on, and fully so
// many further down: from when it is a dot in the view to when it fills it.
const COMES = 40;
const FILLS = 6;

// It is left behind in so many.
const LEAVES = 20;

// A record is the return of a small copy when it beats the last one by this much (log2):
// not at all, for sure.
const WEAK = 8;
const STRONG = 24;

// The ratio itself (log2), for an image of size 2^log2Size, at 2^log2Z from 0, where the
// orbit has a derivative of 2^log2A. In the unit of a small copy, 1 / A, the middle of the
// copy is at 0 and the rest within 1: closer than that is no closer.
export function log2Record(log2Size: number, log2A: number, log2Z: number): number {
  return log2Size - 1 - Math.max(log2Z, -log2A);
}

export type Pace = { origin: number; turn: number; phase: number };

// The colour of a detail h iterations above the origin: phase + 5.545 log2(base + h).
export type Curve = { origin: number; base: number; phase: number };

// Palette turns that make up for one iteration, where a turn is that many. `worth`:
// iterations of the true orbit that one of this plane is worth.
function drift(turn: number, worth: number): number {
  return CURVE / (FLAT / worth + (TURNS + TYPICAL) * turn);
}

// The same for a turn that changes from `before` to `turn`, one of them that of a copy.
function growth(before: number, turn: number, worth: number, now = turn): number {
  const typical = FLAT / worth + TYPICAL * Math.max(before, turn);
  return CURVE * Math.log((typical + TURNS * before) / (typical + TURNS * now));
}

export function curveOf({ origin, turn, phase }: Pace, worth: number): Curve {
  return { origin, base: FLAT / worth + TURNS * turn, phase: phase - SURFACE };
}

// How a view is coloured: a pixel that escapes n iterations after the first polynomial is
// at phase + 5.545 log2(base + shift + n) on the palette. Those iterations are of the plane
// where the polynomial ends, one of the plane of the camera being worth `inner` of them;
// `position` is how many the polynomial stands for.
export type Hue = {
  phase: number;
  base: number;
  shift: number;
  position: bigint;
  inner: bigint;
  // n for the middle of the view.
  middle: number;
};

// What to turn the palette by for a picture b to look like the picture a, after the camera
// has gone out of a copy: `steps` iterations inside, and one outside.
export function turnBetween(a: Hue, b: Hue, passage: { steps: number; period: number }): number {
  // Where b ends in the terms of a, or the other way round if it ends further out.
  const inside = a.inner / BigInt(passage.period);
  const start = BigInt(passage.steps) * a.inner + inside;
  const finer = b.inner >= inside ? b.inner / inside : 1n;
  const coarser = b.inner >= inside ? 1n : inside / b.inner;
  const apart = Number(((a.position - start) * finer) / coarser - b.position);
  const n = a.middle;
  const other = Math.max(-b.shift, apart + (n * Number(finer)) / Number(coarser));
  const tone = (hue: Hue, count: number): number =>
    hue.phase + 5.545 * Math.log2(hue.base + hue.shift + count);
  return tone(a, n) - tone(b, other);
}

// So that a view of the whole set starts at the beginning of the palette.
const SURFACE = CURVE * Math.log(FLAT + TURNS);

// What a plane whose iterations are worth `period` of those outside adds to the phase of
// its views, after the outside has gone through `before`.
export function phaseInside(period: number, before: number): number {
  return before + CURVE * Math.log(period);
}

export function wrapped(phase: number): number {
  return phase - Math.floor(phase);
}

// `count` turns of one iteration each. Counts may have a hundred digits: the product is
// taken modulo 1 exactly, on a rate rounded to 53 bits.
export function phaseOfSteps(count: bigint, worth = 1): number {
  const step = BigInt(Math.round(drift(1, worth) * 2 ** 53));
  return Number((count * step) % (1n << 53n)) / 2 ** 53;
}

// What a plane inherits from the one outside: its last record there, for a view of radius
// 1 in the new coordinates, and what a turn was then, in the new iterations.
export type Outer = { value: number; turn: number };

// The records of one orbit, in the order of the iterations. A record is the log2 of the
// ratio for a view of radius 1; it goes down with the radius.
export class Records {
  // Iterations, values, turns from then on, and the phase at each.
  private readonly at: number[] = [];
  private readonly values: number[] = [];
  private readonly turns: number[] = [];
  private readonly phases: number[] = [];
  // The part of the phase that comes with a longer turn, record by record.
  private readonly grown: number[] = [];
  private readonly worth: number;
  private readonly outer: Outer;

  constructor(worth = 1, outer: Outer = { value: -Infinity, turn: 1 }) {
    this.worth = worth;
    this.outer = outer;
  }

  // The same so far, to go on from apart, with the iterations counted from `start` on.
  public from(start: number): Records {
    const copy = new Records(this.worth, this.outer);
    copy.at.push(...this.at.map((n) => n - start));
    copy.values.push(...this.values);
    copy.turns.push(...this.turns);
    copy.phases.push(...this.phases);
    copy.grown.push(...this.grown);
    return copy;
  }

  public get highest(): number {
    return this.values.length === 0 ? -Infinity : this.values[this.values.length - 1];
  }

  // For the orbit of 0 of a view of the Mandelbrot set a record far above the others is the
  // return of a small copy, and n + 1 its period. Elsewhere a turn is what the caller says:
  // one iteration of the plane that the orbit is in.
  public add(n: number, value: number, turnThere?: number): void {
    if (!(value > this.highest)) {
      return;
    }
    const i = this.at.length - 1;
    if (i >= 0 && n <= this.at[i]) {
      // The same iteration again, from another plane.
      this.values[i] = value;
      return;
    }
    const before = i < 0 ? this.outer : { value: this.values[i], turn: this.turns[i] };
    const beats = (value - before.value - WEAK) / (STRONG - WEAK);
    // (The first record of all beats nothing.)
    const strength = before.value === -Infinity ? 0 : Math.min(1, Math.max(0, beats));
    const steps = i < 0 ? 0 : n - this.at[i];
    // As long as it comes back once in a turn it is in the copy. Otherwise it was only
    // near it, and has left.
    const kept = i < 0 ? before.turn : Math.min(before.turn, steps);
    const turn = turnThere ?? kept * ((n + 1) / kept) ** strength;
    const grown = growth(before.turn, turn, this.worth);
    this.at.push(n);
    this.values.push(value);
    this.turns.push(turn);
    // (What the first one owes to the plane outside is counted there.)
    this.phases.push(i < 0 ? 0 : this.phases[i] + steps * drift(turn, this.worth) + grown);
    this.grown.push(grown);
  }

  // The last record before iteration n, and the phase at n, whether or not there is one.
  public until(n: number): Outer & { phase: number } {
    let i = this.at.length - 1;
    while (i > 0 && this.at[i] >= n) {
      i--;
    }
    // The one at n itself, if there is one, has the phase that belongs to it.
    const phase =
      this.at[i + 1] === n
        ? this.phases[i + 1]
        : (this.phases[i] ?? 0) + (n - (this.at[i] ?? 0)) * drift(this.turns[i] ?? 1, this.worth);
    return { value: this.values[i] ?? -Infinity, turn: this.turns[i] ?? 1, phase };
  }

  // Of a view of radius 2^log2Radius.
  public pace(log2Radius: number): Pace {
    const { at, values, phases, turns, outer } = this;
    const top = SHOWS - log2Radius;
    let from = top - FADE;
    let low = 0;
    let high = values.length - 1;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (values[middle] >= from) {
        high = middle;
      } else {
        low = middle + 1;
      }
    }
    const pace = { origin: 0, turn: 0, phase: 0 };
    for (let i = low; from < top; i++) {
      // Between the records i - 1 and i the origin is at the latter, and its turn grows.
      const before = i === 0 ? outer : { value: values[i - 1], turn: turns[i - 1] };
      const end = i < at.length ? values[i] : Infinity;
      const to = i >= at.length - 1 ? top : Math.min(top, end);
      if (to > from) {
        const share = (to - from) / FADE;
        const next = turns[i] ?? before.turn;
        // It comes into sight at the end of the way, and leaves at the beginning.
        const length = Math.min(next < before.turn ? LEAVES : COMES, end - before.value);
        const start = next < before.turn ? before.value : end - length;
        const way = ((from + to) / 2 - start) / (length * (1 - FILLS / COMES));
        const turn = before.turn * (next / before.turn) ** Math.min(1, Math.max(0, way));
        const missing = (this.grown[i] ?? 0) - growth(before.turn, next, this.worth, turn);
        pace.origin += share * (at[i] ?? 0);
        pace.turn += share * turn;
        pace.phase += share * ((phases[i] ?? 0) - missing);
        from = to;
      }
    }
    return pace;
  }
}

// Record past which the pace of a view of radius 2^log2Radius is settled.
export function settledAt(log2Radius: number): number {
  return SHOWS - log2Radius;
}
