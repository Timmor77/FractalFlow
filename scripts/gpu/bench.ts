// Cost of depth, measured without a browser: the engine of this version against
// the previous one, on this machine's GPU.
//
//   npm run gpu:bench [-- --csv validation/results/<machine>_bench.csv]

import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { benchCsv, BENCH_HEADER, benchLine, runDepthBench } from "../../src/bench/depthBench";
import { openDevice, option, ROOT } from "./device";

export async function main(gpu: GPU, options: string[]): Promise<number> {
  const { device, name } = await openDevice(gpu);
  const text = await readFile(resolve(ROOT, "validation/spiral.json"), "utf-8");
  const spiral = JSON.parse(text) as { re: string; im: string };
  console.log(`adapter: ${name}\n\n${BENCH_HEADER}`);
  const { rows, method } = await runDepthBench(device, spiral, (row) =>
    console.log(benchLine(row)),
  );
  const csv = option(options, "csv");
  if (csv !== undefined) {
    const header = [
      `adapter: ${name}`,
      `timing: ${method}, under Node (Dawn)`,
      "npm run gpu:bench",
    ];
    await writeFile(csv, benchCsv(rows, header));
  }
  return 0;
}
