// A small view that leaves a small copy: from the plane of the copy to the one outside.
//
// The surroundings of a copy belong to the planes outside. Seen from inside, a view of them
// is one whose image goes past |u| = 2 while it is still a dot. Its pixels are then too
// close to each other for a float32, and the first polynomial has to follow the image
// further: a few squarings on, then from w = u / A along the orbit outside, as the shaders
// do pixel by pixel (`leave`). How a pixel's own c differs from the others no longer counts
// out there: that is 1 / |A D| of what it was.
//
// Which also says what the camera can do. To the last digit of a float32 the view is now one
// of the Julia set of c, in the plane outside (compare core/crossing.ts), and the way there
// is a similarity. So it follows the image out, and goes on in that Julia set, where every
// point can be zoomed into without a bottom. `passOutside` does it in full precision.

import { follow } from "./blob";
import { log2Abs } from "./criticalOrbit";
import { pointParameter } from "./criticalOrbit";
import type { BigComplex } from "./fixedPoint";
import { bitLength, fixedToScaled } from "./fixedPoint";
import type { JumpPlan } from "./jump";
import { JUMP_DEGREE } from "./jump";
import type { Level } from "./level";
import { exactMap, leave, OUTER_BOUND } from "./level";
import { ReferenceOrbit } from "./orbit";
import type { Records } from "./pace";
import { log2Record } from "./pace";
import type { Parameter } from "./parameter";

type Series = { x: Float64Array; y: Float64Array; e: number };

// a² + b, up to degree JUMP_DEGREE, back to coefficients of order one.
function squared(a: Series): Series {
  const x = new Float64Array(JUMP_DEGREE + 1);
  const y = new Float64Array(JUMP_DEGREE + 1);
  for (let k = 0; k <= JUMP_DEGREE; k++) {
    for (let i = 0; i <= k; i++) {
      x[k] += a.x[i] * a.x[k - i] - a.y[i] * a.y[k - i];
      y[k] += a.x[i] * a.y[k - i] + a.y[i] * a.x[k - i];
    }
  }
  return scaled({ x, y, e: 2 * a.e });
}

function scaled({ x, y, e }: Series): Series {
  const by = Math.floor(Math.log2(Math.hypot(x[0], y[0])));
  const factor = 2 ** -by;
  return { x: x.map((v) => v * factor), y: y.map((v) => v * factor), e: e + by };
}

// log2 of the size of an image, its middle left out.
function log2SizeOf({ x, y, e }: Series): number {
  return Math.log2(x.reduce((sum, v, k) => (k === 0 ? 0 : sum + Math.hypot(v, y[k])), 0)) + e;
}

// The way of a small image from c0 + s on, one step at a time but for the beginning: its
// size and its distance to 0, for the colours (core/pace.ts). Until it is no longer small.
function noteWay(
  { orbit, period }: Level,
  s: Series,
  note: (n: number, log2Size: number, log2Z: number) => void,
): void {
  const { x, y } = orbit.orbit;
  let from = { x: s.x[0], y: s.y[0], e: s.e };
  let log2Size = log2SizeOf(s);
  // Close to 0 it starts again from c0, with s = z².
  for (let turn = 0, before = 0; turn < 100; turn++) {
    const start = orbit.linearUntil(from.e + 1, -Infinity, 40, period);
    const { a } = orbit.at(start);
    let dx = (from.x * a.x - from.y * a.y) * 2 ** (a.e + from.e);
    let dy = (from.x * a.y + from.y * a.x) * 2 ** (a.e + from.e);
    log2Size += log2Abs(a);
    let n = start;
    for (; ; n++) {
      const near = Math.hypot(x[n], y[n]) < 2 ** -8;
      const zx = x[n] + dx;
      const zy = y[n] + dy;
      const z = Math.hypot(zx, zy);
      note(before + n, log2Size, Math.log2(z));
      if (z > 4 || log2Size > -4) {
        return;
      }
      if ((near && z < 2 * Math.hypot(dx, dy)) || n + 2 >= orbit.length) {
        const by = Math.floor(Math.log2(z));
        const [ux, uy] = [zx * 2 ** -by, zy * 2 ** -by];
        from = { x: ux * ux - uy * uy, y: 2 * ux * uy, e: 2 * by };
        log2Size += Math.log2(2 * z);
        before += n + 1;
        break;
      }
      // d' = (Z + z) d
      [dx, dy] = [(x[n] + zx) * dx - (y[n] + zy) * dy, (x[n] + zx) * dy + (y[n] + zy) * dx];
      log2Size += Math.log2(2 * z);
    }
  }
}

// What the jump of a view that has left the copy becomes in the plane outside. `c`: C at the
// centre of the view, and how it varies over it (`radius`, 0 for a Julia set). `notes` is
// for the colours: the records of the view, counted from the end of the jump, and what one
// iteration inside this copy is worth. The iterations of the new jump are those outside,
// after so many turns inside.
export function followOutside(
  jump: JumpPlan,
  level: Level,
  c: { x: number; y: number; radius: number },
  radiusPixels: number,
  tolerances: { shift: number; rounding: number },
  deep: boolean,
  notes: { records: Records; log2Radius: number; unit: number },
): JumpPlan & { turns: number } {
  let u: Series = scaled({
    x: Float64Array.from({ length: JUMP_DEGREE + 1 }, (_, k) => jump.coefficients[2 * k]),
    y: Float64Array.from({ length: JUMP_DEGREE + 1 }, (_, k) => jump.coefficients[2 * k + 1]),
    e: jump.exponent,
  });
  const log2A = log2Abs(level.unit);
  let turns = 0;
  // s = (u / A)²: as long as it is that small the return is u² + C.
  const note = (at: number, log2Size: number, log2Z: number, turn: number): void => {
    const relative = log2Size - notes.log2Radius;
    const record = log2Record(relative, relative, log2Z);
    notes.records.add(at * notes.unit, record, turn * notes.unit);
  };
  while (2 * (u.e + 1 - log2A) <= level.log2Simple - 4) {
    note(turns, log2SizeOf(u), u.e + Math.log2(Math.hypot(u.x[0], u.y[0])), 1);
    u = squared(u);
    const unit = 2 ** -u.e;
    u.x[0] += c.x * unit;
    u.y[0] += c.y * unit;
    u.x[1] += c.radius * unit;
    turns += 1;
  }
  const { x: ax, y: ay, e: ae } = level.unit;
  const size = ax * ax + ay * ay;
  const w = {
    x: u.x.map((x, k) => (x * ax + u.y[k] * ay) / size),
    y: u.x.map((x, k) => (u.y[k] * ax - x * ay) / size),
    e: u.e - ae,
  };
  const s = squared(w);
  noteWay(level, s, (n, log2Size, log2Z) =>
    note(turns + (n + 1) / level.period, log2Size, log2Z, 1 / level.period),
  );
  const image = follow(
    level.orbit,
    {
      degrees: [JUMP_DEGREE, -1, -1, -1],
      parts: Array.from(s.x, (x, k) => ({ part: 0, k, x, y: s.y[k] })),
      exponent: s.e,
      drift: { part: 0, k: 0 },
      log2Radius: -Infinity,
    },
    {
      tolerance: tolerances.shift / radiusPixels,
      enough: tolerances.rounding / radiusPixels,
      bound: deep ? OUTER_BOUND : 2,
      cyclic: true,
    },
  );
  const unit = 2 ** image.exponent;
  return {
    turns,
    iterations: image.iterations + 1,
    stop: image.stop === "return" ? "degree" : image.stop,
    coefficients: image.parts[0],
    exponent: image.exponent,
    shift: image.truncation * radiusPixels,
    oneToOne: !image.folded,
    error: image.error * unit,
    size: image.size * unit,
  };
}

// Bits kept below the size of the image.
const GUARD_BITS = 96;

// Digits of C that the c outside is made from.
const PARAMETER_BITS = 256;

export type Passage = {
  // Where the point has gone, one iteration after it left, and the c of the plane there.
  point: BigComplex;
  parameter: BigComplex;
  // Iterations inside on the way.
  steps: number;
  // The similarity: log2 of the scale, and the angle.
  log2: number;
  angle: number;
};

// Follows a point out of a copy. `parameter` is the C of a Julia set, or null for a view of
// the Mandelbrot set, where the point is its own. `log2Radius`: of the view around it. Null
// when it does not leave.
export function passOutside(
  level: Level,
  start: BigComplex,
  parameter: Parameter | null,
  log2Radius: number,
): Passage | null {
  const inPlane = parameter === null;
  const orbit = new ReferenceOrbit(start, parameter ?? pointParameter(start));
  // The derivative of what the point has become: (x + iy) · 2^e.
  let [x, y, e] = [1, 0, 0];
  let steps = 0;
  while (Math.hypot(orbit.x[steps], orbit.y[steps]) <= 4) {
    const [zx, zy] = [2 * orbit.x[steps], 2 * orbit.y[steps]];
    [x, y] = [zx * x - zy * y + (inPlane ? 2 ** -e : 0), zx * y + zy * x];
    const by = Math.floor(Math.log2(Math.hypot(x, y)));
    [x, y, e] = [x * 2 ** -by, y * 2 ** -by, e + by];
    if (e + log2Radius > -4 || steps > MAX_STEPS) {
      return null;
    }
    orbit.advance(e + log2Radius);
    steps += 1;
  }

  // On in integers: from here on |u| may outgrow a float64.
  const log2A = log2Abs(level.unit);
  const { bits } = orbit.last;
  let { x: ux, y: uy } = orbit.last;
  const c = (parameter ?? pointParameter(start)).at(bits);
  const size = (): number => Math.max(bitLength(ux), bitLength(uy)) - bits;
  while (2 * (size() + 1 - log2A) <= level.log2Simple - 4) {
    const z = { x: fixedToScaled(ux, bits), y: fixedToScaled(uy, bits) };
    const ze = Math.max(z.x.exponent, z.y.exponent);
    const zx = z.x.mantissa * 2 ** (z.x.exponent - ze);
    const zy = z.y.mantissa * 2 ** (z.y.exponent - ze);
    [x, y] = [2 * (zx * x - zy * y), 2 * (zx * y + zy * x)];
    const by = Math.floor(Math.log2(Math.hypot(x, y)));
    [x, y, e] = [x * 2 ** -by, y * 2 ** -by, e + ze + by];
    const down = BigInt(bits);
    [ux, uy] = [((ux * ux - uy * uy) >> down) + c.x, ((2n * ux * uy) >> down) + c.y];
    steps += 1;
  }

  // w = u / A, then z = w² + c. The derivative goes by 2 w / A.
  const { a, bits: known } = exactMap(level, GUARD_BITS + Math.ceil(Math.max(0, -e - log2Radius)));
  const wide = BigInt(2 * Math.ceil(log2A) + bits + GUARD_BITS);
  const norm = a.x * a.x + a.y * a.y;
  const over = (value: bigint): bigint =>
    ((value << BigInt(known)) << (wide - BigInt(bits))) / norm;
  const wx = over(ux * a.x + uy * a.y);
  const wy = over(uy * a.x - ux * a.y);
  const w = { x: fixedToScaled(wx, Number(wide)), y: fixedToScaled(wy, Number(wide)) };
  const we = Math.max(w.x.exponent, w.y.exponent);
  const vx = w.x.mantissa * 2 ** (w.x.exponent - we);
  const vy = w.y.mantissa * 2 ** (w.y.exponent - we);
  const { x: ax, y: ay, e: ae } = level.unit;
  const square = ax * ax + ay * ay;
  const [tx, ty] = [(2 * (vx * ax + vy * ay)) / square, (2 * (vy * ax - vx * ay)) / square];
  [x, y] = [x * tx - y * ty, x * ty + y * tx];
  const log2 = Math.log2(Math.hypot(x, y)) + e + we - ae;

  const inside = (parameter ?? pointParameter(start)).at(PARAMETER_BITS);
  const outer = leave(level, inside, GUARD_BITS - PARAMETER_BITS);
  const digits = Math.max(outer.bits, Math.ceil(-log2 - log2Radius) + GUARD_BITS);
  const up = BigInt(digits - outer.bits);
  const drop = 2n * wide - BigInt(digits);
  const fit = (value: bigint): bigint => (drop >= 0n ? value >> drop : value << -drop);
  return {
    point: {
      x: fit(wx * wx - wy * wy) + (outer.x << up),
      y: fit(2n * wx * wy) + (outer.y << up),
      bits: digits,
    },
    parameter: outer,
    steps,
    log2,
    angle: Math.atan2(y, x),
  };
}

const MAX_STEPS = 400_000;
