// Validates the WebGPU engine against arbitrary precision, without a browser.
//
//   npm run gpu:validate [-- --csv validation/results/<machine>.csv]
//
// Same cases, same comparison and same gate as the /?validate page. Exits with
// an error when a case fails, so it can guard a build.

import { writeFile } from "node:fs/promises";
import { WebGPUEngine } from "../../src/backends/webgpu/engine";
import { loadCases } from "../../src/bench/cases";
import type { ReportRow } from "../../src/bench/compare";
import {
  compareCounts,
  iterationsBefore,
  REPORT_HEADER,
  reportCsv,
  reportLine,
} from "../../src/bench/compare";
import { formatLog2 } from "../../src/core/magnitude";
import { openDevice, option, readRepositoryFile } from "./device";

export async function main(gpu: GPU, options: string[]): Promise<number> {
  const { device, name } = await openDevice(gpu);
  const engine = await WebGPUEngine.create(device, "rgba8unorm");
  console.log(`adapter: ${name}\n\n${REPORT_HEADER}`);

  const rows: ReportRow[] = [];
  for (const { id, view, width, height, reference, log10Height } of await loadCases(
    readRepositoryFile,
  )) {
    const before = iterationsBefore(view);
    const counts = await engine.renderRaw(view, width, height);
    const comparison = compareCounts(
      counts,
      reference,
      width,
      before,
      before + (view.maxIterations ?? Infinity),
    );
    const { jump, worth } = engine.plan(view, { width, height });
    const skipped = before + jump.iterations * worth;
    const viewHeight = formatLog2(log10Height * Math.log2(10), 0);
    rows.push({ id, height: viewHeight, skipped, comparison });
    console.log(reportLine(id, viewHeight, skipped, comparison));
  }

  const csv = option(options, "csv");
  if (csv !== undefined) {
    const header = [`WebGPU engine under Node (Dawn). adapter: ${name}`, "npm run gpu:validate"];
    await writeFile(csv, reportCsv(rows, header));
  }
  const failed = rows.filter((row) => !row.comparison.pass);
  console.log(failed.length === 0 ? `\nPASS: ${rows.length} cases` : `\nFAIL: ${failed.length}`);
  return failed.length === 0 ? 0 : 1;
}
