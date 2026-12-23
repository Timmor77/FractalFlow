// In-browser benchmark, opened via `/?bench` (see main.ts): the frame time at
// increasing depth, this version against the previous one. The measurement
// itself is in depthBench.ts, shared with scripts/gpu/bench.ts.

import {
  benchCsv,
  BENCH_HEADER,
  benchLine,
  BENCH_HEIGHT,
  BENCH_WIDTH,
  runDepthBench,
} from "./depthBench";
import { createReportPage, describeAdapter } from "./page";
import spiral from "../../validation/spiral.json";

export async function runBench(): Promise<void> {
  const page = createReportPage(
    "benchmark",
    `Cost of depth, ${BENCH_WIDTH}×${BENCH_HEIGHT}, one sample per pixel`,
  );
  try {
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: "high-performance" });
    if (!adapter) {
      throw new Error("the benchmark needs WebGPU");
    }
    const timed = adapter.features.has("timestamp-query");
    const device = await adapter.requestDevice({
      requiredFeatures: timed ? ["timestamp-query"] : [],
    });
    const name = await describeAdapter();
    page.log(`adapter: ${name}`);
    page.log("");
    page.log(BENCH_HEADER);
    const { rows, method } = await runDepthBench(device, spiral, (row) => page.log(benchLine(row)));
    page.log("");
    page.log(`Done. Frame times from ${method}.`);
    const header = [
      `adapter: ${name}`,
      `browser: ${navigator.userAgent}`,
      `timing: ${method}`,
      "regenerate: npm run dev, then open /?bench",
    ];
    page.addDownload("Download depth_bench.csv", "depth_bench.csv", benchCsv(rows, header));
    // Machine-readable dump for automated runs.
    console.log("FRACTALFLOW_BENCH_RESULTS " + JSON.stringify({ adapter: name, method, rows }));
  } catch (error) {
    page.log(`error: ${error instanceof Error ? error.message : String(error)}`);
  }
}
