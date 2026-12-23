// The views the validation compares with arbitrary precision.
//
// Two sets: the six cases archived with the technical report, rendered by mpmath
// (paper/data/validation), and ten deeper ones, down to 1e-1000, iterated
// directly in exact integers (validation/, scripts/deep_reference.py). Shared by
// the /?validate page and by scripts/gpu/, which read the files differently.

import type { BigComplex } from "../core/fixedPoint";
import { fixedFromDecimal, fixedFromNumber } from "../core/fixedPoint";
import type { ViewState } from "../core/types";

export type ValidationCase = {
  id: string;
  label: string;
  view: ViewState;
  width: number;
  height: number;
  // Smooth iteration counts, row by row from the top; -1 for interior.
  reference: Float32Array;
};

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
  return Promise.all(
    (JSON.parse(text) as DeepCase[]).map(async (entry) => {
      const { id, label, width, height } = entry;
      const bits = Math.ceil(entry.center_re.length * Math.log2(10)) + 32;
      return {
        id,
        label,
        width,
        height,
        view: {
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
        },
        reference: await readCounts(read, `validation/references/${id}.f32`, width * height),
      };
    }),
  );
}

export async function loadCases(read: FileReader): Promise<ValidationCase[]> {
  return [...(await loadReportCases(read)), ...(await loadDeepCases(read))];
}
