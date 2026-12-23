// The views the validation compares with arbitrary precision.
//
// Two sets: the six cases archived with the technical report, rendered by mpmath
// (paper/data/validation), and twenty-four deeper ones, down to 1e-10000, thirteen of
// them of the Mandelbrot set, iterated directly in exact integers (validation/,
// scripts/deep_reference.py).
//
// The deepest ones are drawn twice: from their own coordinates, and by a camera
// pushed forward along the orbit (core/descent.ts), which is how the endless zoom
// sees them. Same reference both times: that is the direct evidence that a push
// leaves the picture alone, rotation and iteration count included. The views of the
// Mandelbrot set around a Misiurewicz point are drawn as such, and once more as the
// Julia set the camera would cross over to. Those of a small copy, once more from inside
// the copy; and two of them, copies inside copies, from nothing but the list of the copies
// they are in, while the reference has all the digits of the point with that address.
// Shared by the /?validate page and by scripts/gpu/, which read the files differently.

import type { BigComplex } from "../core/fixedPoint";
import { complexFromNumbers, fixedFromDecimal, fixedFromNumber } from "../core/fixedPoint";
import { Descent } from "../core/descent";
import { float64Parameter, MisiurewiczPoint } from "../core/parameter";
import { crossingHeight } from "../core/viewport";
import { log2Abs } from "../core/criticalOrbit";
import type { Level } from "../core/level";
import { enter, levelAt } from "../core/level";
import { JumpPlanner } from "../core/planner";
import type { ViewState } from "../core/types";

export type ValidationCase = {
  id: string;
  label: string;
  view: ViewState;
  width: number;
  height: number;
  // Smooth iteration counts, row by row from the top; -1 for interior.
  reference: Float32Array;
  // log10 of the true view height.
  log10Height: number;
};

// Views at least this deep are also drawn by a pushed camera…
const PUSHED_FROM = 100;
// …and only by it when they are deeper than the original coordinates go.
const DIRECT_UNTIL = 1050;

// Reads a file of the repository, given its path from the root.
export type FileReader = (path: string) => Promise<ArrayBuffer>;

type DeepCase = {
  id: string;
  label: string;
  center_re: string;
  center_im: string;
  depth: number;
  c_re: number;
  c_im: number;
  max_iterations: number;
  // Views of the Mandelbrot set, around the Misiurewicz point of that preperiod.
  set?: "mandelbrot";
  preperiod?: number;
  // Copies inside copies: their address, a nucleus and its period from the outside in.
  levels?: { re: string; im: string; period: number }[];
  width: number;
  height: number;
};

const NO_PALETTE = new Uint8Array(256 * 4).fill(255);

function parseCsv(text: string): Record<string, string>[] {
  const lines = text.trim().split(/\r?\n/);
  const header = lines[0].split(",");
  return lines.slice(1).map((line) => {
    const cells = line.split(",");
    return Object.fromEntries(header.map((name, i): [string, string] => [name, cells[i]]));
  });
}

async function readCounts(read: FileReader, path: string, pixels: number): Promise<Float32Array> {
  const buffer = await read(path);
  if (buffer.byteLength !== pixels * 4) {
    throw new Error(`${path} holds ${buffer.byteLength / 4} values, expected ${pixels}`);
  }
  // Little-endian float32, as written by numpy ("<f4"); every platform WebGPU
  // runs on is little-endian.
  return new Float32Array(buffer);
}

async function loadReportCases(read: FileReader): Promise<ValidationCase[]> {
  const directory = "paper/data/validation";
  const text = new TextDecoder().decode(await read(`${directory}/validation_results.csv`));
  return Promise.all(
    parseCsv(text).map(async (row) => {
      const width = Number(row.width);
      const height = Number(row.height);
      // The centre the references were computed for: a pair of float64s.
      const bits = 256;
      const sum = (hi: string, lo: string): bigint =>
        fixedFromNumber(Number(hi), bits) + fixedFromNumber(Number(lo), bits);
      const center: BigComplex = {
        x: sum(row.center_re_hi, row.center_re_lo),
        y: sum(row.center_im_hi, row.center_im_lo),
        bits,
      };
      return {
        id: row.id,
        label: row.label ?? row.id,
        width,
        height,
        log10Height: Math.log10(Number(row.scale)),
        view: {
          center,
          log2Scale: Math.log2(Number(row.scale)),
          cx: Number(row.c_re),
          cy: Number(row.c_im),
          maxIterations: Number(row.max_iter),
          paletteLut: NO_PALETTE,
        },
        reference: await readCounts(read, `${directory}/${row.id}_reference.f32`, width * height),
      };
    }),
  );
}

async function loadDeepCases(read: FileReader): Promise<ValidationCase[]> {
  const text = new TextDecoder().decode(await read("validation/cases.json"));
  const cases = await Promise.all(
    (JSON.parse(text) as DeepCase[]).map(async (entry) => {
      const { id, label, width, height } = entry;
      const bits = Math.ceil(entry.center_re.length * Math.log2(10)) + 32;
      const view: ViewState = {
        center: {
          x: fixedFromDecimal(entry.center_re, bits),
          y: fixedFromDecimal(entry.center_im, bits),
          bits,
        },
        log2Scale: -entry.depth * Math.log2(10),
        cx: entry.c_re,
        cy: entry.c_im,
        maxIterations: entry.max_iterations,
        paletteLut: NO_PALETTE,
      };
      return {
        id,
        label,
        width,
        height,
        log10Height: -entry.depth,
        // The first iterate of 0 is c, where the pixels start from.
        view:
          entry.set === "mandelbrot"
            ? {
                ...view,
                iterationsBefore: 1n,
                maxIterations: entry.max_iterations - 1,
                parameterPlane: true,
              }
            : view,
        preperiod: entry.preperiod ?? 0,
        address: entry.levels ?? null,
        reference: await readCounts(read, `validation/references/${id}.f32`, width * height),
      };
    }),
  );
  const all = cases.flatMap((entry) => {
    const crossed = entry.preperiod > 0 ? crossOver(entry) : null;
    const inside =
      entry.address !== null
        ? atAddress(entry, entry.address)
        : entry.view.parameterPlane
          ? enterCopy(entry)
          : null;
    return [entry, crossed, inside].filter((version) => version !== null);
  });
  return all.flatMap((entry) => {
    const direct = -entry.log10Height <= DIRECT_UNTIL ? [entry] : [];
    const pushed =
      -entry.log10Height >= PUSHED_FROM && !entry.view.parameterPlane ? push(entry) : null;
    return pushed === null ? direct : [...direct, pushed];
  });
}

// The same place drawn as the Julia set of the Misiurewicz point c* it is centred on,
// which is what the camera crosses over to on its way to a googolplex. Null when the view
// is too large for that.
function crossOver(entry: ValidationCase & { preperiod: number }): ValidationCase | null {
  const { view, preperiod } = entry;
  const point = new MisiurewiczPoint(view.cx, view.cy, preperiod);
  if (view.log2Scale >= crossingHeight(point)) {
    return null;
  }
  const { log2, angle } = point.similarity;
  return {
    ...entry,
    id: `${entry.id}†`,
    view: {
      ...view,
      parameterPlane: false,
      // Its own digits, not those of the reference.
      center: point.at(Math.ceil(-view.log2Scale) + 128),
      log2Scale: view.log2Scale + log2,
      angle,
      exactC: point,
    },
  };
}

// The same place from inside levels: `log2` and `angle` are what they add up to.
function insideOf(
  entry: ValidationCase,
  levels: Level[],
  center: BigComplex,
  log2: number,
  angle: number,
): ValidationCase {
  const { view } = entry;
  const worth = levels.reduce((product, { period }) => product * period, 1);
  return {
    ...entry,
    id: `${entry.id}‡`,
    view: {
      ...view,
      center,
      log2Scale: view.log2Scale + log2,
      angle,
      levels,
      maxIterations: (view.maxIterations ?? Infinity) + 1 - worth,
    },
  };
}

const angleOf = ({ scale }: Level): number => Math.atan2(scale.y, scale.x);

// A small copy seen from inside, as the camera would once it has entered it. Null when the
// view is not about one, or when the copy is too large for that.
function enterCopy(entry: ValidationCase): ValidationCase | null {
  const { view, width, height } = entry;
  const level = new JumpPlanner().plan(view, { width, height }).copy?.level() ?? null;
  return level === null
    ? null
    : insideOf(
        entry,
        [level],
        enter(level, view.center, view.log2Scale),
        log2Abs(level.scale),
        angleOf(level),
      );
}

// The same from the address of the place alone.
function atAddress(
  entry: ValidationCase,
  address: NonNullable<DeepCase["levels"]>,
): ValidationCase | null {
  const levels: Level[] = [];
  for (const { re, im, period } of address) {
    const bits = Math.ceil(re.length * Math.log2(10)) + 32;
    const point = { x: fixedFromDecimal(re, bits), y: fixedFromDecimal(im, bits), bits };
    const level = levelAt(point, period);
    if (level === null) {
      throw new Error(`${entry.id}: no copy of period ${period} there`);
    }
    levels.push(level);
  }
  return insideOf(
    entry,
    levels,
    complexFromNumbers(0, 0),
    levels.reduce((sum, { scale }) => sum + log2Abs(scale), 0),
    levels.reduce((sum, level) => sum + angleOf(level), 0),
  );
}

// The same case, seen by a camera pushed forward along the orbit. Null for a view
// centred on the critical point: f folds it in two, and no push is possible.
function push(entry: ValidationCase): ValidationCase | null {
  const { view } = entry;
  const descent = new Descent(view.exactC ?? float64Parameter(view.cx, view.cy));
  const move = descent.push(view.center, 64 - view.log2Scale, view.log2Scale + 2);
  if (move === null) {
    return null;
  }
  const before = Number(descent.iterations);
  return {
    ...entry,
    id: `${entry.id}*`,
    view: {
      ...view,
      center: move.map(view.center, view.log2Scale),
      log2Scale: view.log2Scale + move.log2,
      angle: (view.angle ?? 0) + descent.angle,
      iterationsBefore: (view.iterationsBefore ?? 0n) + descent.iterations,
      maxIterations: view.maxIterations === undefined ? undefined : view.maxIterations - before,
    },
  };
}

export async function loadCases(read: FileReader): Promise<ValidationCase[]> {
  return [...(await loadReportCases(read)), ...(await loadDeepCases(read))];
}
