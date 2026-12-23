// The small copies of the Mandelbrot set a camera is in, one inside the other.
//
// Entering one (core/level.ts) is a change of coordinates like a push along the orbit
// (core/descent.ts): the camera sheds some depth, an angle and a number of iterations, and
// remembers the way back. The same copy may be entered many times in a row, each time
// inside the last one: a copy in itself, in itself, … That is one step of the stack
// however many times it is, so that any depth that can be written down is a few
// steps away, and its cost does not depend on it.

import { log2Abs } from "./criticalOrbit";
import type { Depth } from "./depth";
import { depthFrom, sumOfDepths, SURFACE } from "./depth";
import type { Similarity } from "./descent";
import { wrapAngle } from "./descent";
import type { Level } from "./level";
import { enter, leave } from "./level";
import { wrapped } from "./pace";

const LOG10_2 = Math.log10(2);

// Levels a picture is made of: each counts for less than a thousandth of an iteration of
// the one inside.
export const VISIBLE_LEVELS = 3;

// Levels a view comes with: its image may go through several before it is large enough to
// be drawn (core/outside.ts).
const KNOWN_LEVELS = 16;

export type Floor = { level: Level; count: bigint };

// What the camera has shed in all: depth, angle, palette turns, and iterations (as a power
// of ten).
export type Shed = { gained: Depth; angle: number; phase: number; worth: Depth };

const NOTHING: Shed = { gained: SURFACE, angle: 0, phase: 0, worth: SURFACE };

// count · value, for counts that no float64 holds: in fixed point with 64 bits, exact in
// the count.
export function decadesOf(count: bigint, value: number): bigint {
  return count * BigInt(Math.round(value * 2 ** 40)) * (1n << 24n);
}

function times(count: bigint, value: number): Depth {
  const scaled = decadesOf(count, value);
  const whole = scaled >> 64n;
  return depthFrom(whole, Number(scaled - (whole << 64n)) / 2 ** 64);
}

export class Nest {
  public readonly floors: Floor[] = [];
  // Set when there are more of them outside, which nobody remembers (a shared link).
  public isOpen = false;
  private total: Shed = NOTHING;
  private visible: readonly Level[] = [];

  public get isEmpty(): boolean {
    return this.floors.length === 0;
  }

  // True when the plane outside the last copy is known.
  public get canLeave(): boolean {
    return this.floors.length > 1 || (!this.isEmpty && (!this.isOpen || this.floors[0].count > 1n));
  }

  // The last level, the plane of which the camera looks at.
  public get last(): Level | null {
    return this.floors.at(-1)?.level ?? null;
  }

  // The last of them, from the outside in. The same array until it changes.
  public get levels(): readonly Level[] {
    return this.visible;
  }

  // Number of copies the camera is in, one inside the other.
  public get count(): bigint {
    return this.floors.reduce((all, { count }) => all + count, 0n);
  }

  // What the camera has shed: a view of height h has a true height of h · 10^-gained, is
  // turned by `angle`, and one of its iterations is worth 10^worth.
  public get shed(): Shed {
    return this.total;
  }

  public get gained(): Depth {
    return this.total.gained;
  }

  public get angle(): number {
    return this.total.angle;
  }

  public get phase(): number {
    return this.total.phase;
  }

  public get worth(): Depth {
    return this.total.worth;
  }

  // Enters a copy, `count` times in a row. The similarity takes the points of the plane
  // outside to the one inside; for more than one time there is none.
  public enter(level: Level, count = 1n): Similarity {
    const top = this.floors.at(-1);
    if (top !== undefined && top.level === level) {
      top.count += count;
    } else {
      this.floors.push({ level, count });
    }
    this.account(level, count, 1n);
    return {
      log2: log2Abs(level.scale),
      map: (point, log2Scale) => enter(level, point, log2Scale),
    };
  }

  // Goes back out of the last one. Null at the surface.
  public leave(): Similarity | null {
    const top = this.floors.at(-1);
    if (top === undefined || !this.canLeave) {
      return null;
    }
    const { level } = top;
    top.count -= 1n;
    if (top.count === 0n) {
      this.floors.pop();
    }
    this.account(level, 1n, -1n);
    return {
      log2: -log2Abs(level.scale),
      map: (point, log2Scale) => leave(level, point, log2Scale),
    };
  }

  // Restores what a link says: the last levels, and the sum of all of them. `isOpen` when
  // it leaves some out.
  public resume(floors: readonly Floor[], total: Shed, isOpen: boolean): void {
    this.floors.length = 0;
    this.floors.push(...floors.map((floor) => ({ ...floor })));
    this.total = total;
    this.isOpen = isOpen;
    this.look();
  }

  private account(level: Level, count: bigint, sign: 1n | -1n): void {
    const { scale, period, phases } = level;
    // One of them may be in the plane of the set itself.
    const surface = !this.isOpen && this.count === (sign > 0n ? count : 0n);
    const phase =
      times(count - (surface ? 1n : 0n), phases.deep).part + (surface ? phases.surface : 0);
    const turns = times(count, Math.atan2(scale.y, scale.x) / (2 * Math.PI)).part;
    const { gained, angle, worth } = this.total;
    this.total = {
      gained: sumOfDepths(gained, times(count, log2Abs(scale) * LOG10_2), sign),
      angle: wrapAngle(angle + 2 * Math.PI * Number(sign) * turns),
      phase: wrapped(this.total.phase + Number(sign) * phase),
      worth: sumOfDepths(worth, times(count, Math.log10(period)), sign),
    };
    if (this.floors.length === 0) {
      // Back in the original coordinates, to the last digit.
      this.total = NOTHING;
    }
    this.look();
  }

  private look(): void {
    const levels: Level[] = [];
    for (let i = this.floors.length - 1; i >= 0 && levels.length < KNOWN_LEVELS; i--) {
      const { level, count } = this.floors[i];
      for (let k = 0n; k < count && levels.length < KNOWN_LEVELS; k++) {
        levels.unshift(level);
      }
    }
    this.visible = levels;
  }
}
