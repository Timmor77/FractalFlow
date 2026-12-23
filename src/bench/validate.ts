// In-browser validation, opened via `/?validate` (see main.ts).
//
// Renders the validation cases with the real backends, WebGPU and WebGL2, in the
// real browser, and compares the escape time of every pixel with arbitrary
// precision. Escape times, not colours: a palette can hide a difference or
// invent one. WebGPU writes them to a float target (fsRaw in julia.wgsl); WebGL2
// has no such output, so its picture is compared with the WebGPU one instead.
//
// The verdict is at the bottom of the page, in the console
// (FRACTALFLOW_VALIDATION_RESULTS) and in the page title, for automated runs.

import { formatLog2 } from "../core/magnitude";
import type { ViewState } from "../core/types";
import { WebGLRenderer } from "../backends/webgl/webglRenderer";
import { WebGPURenderer } from "../backends/webgpu/webgpuRenderer";
import { PALETTES, DEFAULT_PALETTE, buildPaletteLut } from "../ui/palettes";
import { loadCases } from "./cases";
import type { ReportRow } from "./compare";
import { compareCounts, iterationsBefore, REPORT_HEADER, reportCsv, reportLine } from "./compare";
import { createReportPage, describeAdapter } from "./page";
import type { ReportPage } from "./page";

// WebGL2 against WebGPU: pixels whose colour differs by more than this many
// levels, and how many of them are accepted. The two compilers round
// differently, so the chaotic tail differs; nothing else should.
const COLOR_TOLERANCE = 8;
const COLOR_GATE_PERCENT = 15;

// fetch() resolves on a 404 too; and a dev server answers unknown paths with
// its index page. Either would otherwise be parsed as data.
async function fetchFile(path: string): Promise<ArrayBuffer> {
  const url = import.meta.env.BASE_URL + path;
  const response = await fetch(url);
  const type = response.headers.get("content-type") ?? "";
  if (!response.ok || type.includes("text/html")) {
    throw new Error(
      `Validation data not found at ${url}. It lives in the repository, not in the ` +
        "deployed site: clone it, run `npm run dev` and open /?validate there.",
    );
  }
  return response.arrayBuffer();
}

function hiddenCanvas(): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  canvas.style.cssText = "position:fixed;left:-9999px";
  document.body.appendChild(canvas);
  return canvas;
}

function differingPixels(a: Uint8Array, b: Uint8Array): number {
  let count = 0;
  for (let i = 0; i < a.length; i += 4) {
    const worst = Math.max(
      Math.abs(a[i] - b[i]),
      Math.abs(a[i + 1] - b[i + 1]),
      Math.abs(a[i + 2] - b[i + 2]),
    );
    if (worst > COLOR_TOLERANCE) count++;
  }
  return count;
}

async function validate(page: ReportPage): Promise<boolean> {
  const cases = await loadCases(fetchFile);
  const webgpu = await WebGPURenderer.create(hiddenCanvas());
  const webgl = new WebGLRenderer(hiddenCanvas());
  const adapter = await describeAdapter();
  const lut = buildPaletteLut(PALETTES[DEFAULT_PALETTE]);

  page.log(`adapter: ${adapter}`);
  page.log("");
  page.log(`${REPORT_HEADER}   WebGL2 vs WebGPU`);

  const rows: (ReportRow & { webglDiffering: number })[] = [];
  let pass = true;
  for (const { id, view, width, height, reference, log10Height } of cases) {
    const counts = await webgpu.engine.renderRaw(view, width, height);
    const before = iterationsBefore(view);
    const comparison = compareCounts(
      counts,
      reference,
      width,
      before,
      before + (view.maxIterations ?? Infinity),
    );
    const { jump, worth } = webgpu.engine.plan(view, { width, height });
    const skipped = before + jump.iterations * worth;

    const colored: ViewState = { ...view, paletteLut: lut };
    const image = { width, height };
    const tile = { x: 0, y: 0, width, height };
    const webglDiffering = differingPixels(
      await webgpu.renderTile(colored, image, tile),
      await webgl.renderTile(colored, image, tile),
    );
    const webglPercent = (100 * webglDiffering) / (width * height);
    const webglPass = webglPercent <= COLOR_GATE_PERCENT;

    pass &&= comparison.pass && webglPass;
    const viewHeight = formatLog2(log10Height * Math.log2(10), 0);
    rows.push({ id, height: viewHeight, skipped, comparison, webglDiffering });
    page.log(
      `${reportLine(id, viewHeight, skipped, comparison)}   ` +
        `${webglPercent.toFixed(2).padStart(5)}% differ  ${webglPass ? "PASS" : "FAIL"}`,
    );
  }

  const record = { adapter, browser: navigator.userAgent, pass, cases: rows };
  console.log("FRACTALFLOW_VALIDATION_RESULTS " + JSON.stringify(record));
  Object.assign(window, { FRACTALFLOW_VALIDATION_RESULTS: record });

  const header = [
    `WebGPU backend in a browser. adapter: ${adapter}`,
    `browser: ${navigator.userAgent}`,
    "regenerate: npm run dev, then open /?validate",
  ];
  page.addDownload("Download the results", "webgpu_validation.csv", reportCsv(rows, header));
  return pass;
}

export async function runValidation(): Promise<void> {
  const page = createReportPage(
    "validation",
    "Escape times of the WebGPU shader against arbitrary precision, and WebGL2 against WebGPU",
  );
  let verdict = "FAIL";
  try {
    verdict = (await validate(page)) ? "PASS" : "FAIL";
  } catch (error) {
    // No WebGPU, a lost device, missing data: a page without a verdict would
    // look like one that is still running.
    page.log(`error: ${error instanceof Error ? error.message : String(error)}`);
  }
  page.log("");
  page.log(verdict);
  page.log("");
  page.log("* drawn by a camera pushed forward along the orbit, as the endless zoom does.");
  page.log("† a view of the Mandelbrot set drawn as the Julia set it resembles there.");
  page.log("‡ a small copy of the Mandelbrot set drawn from inside.");
  page.log("flips, >0.01 and >1 iter are shares of the image; the median is in iterations.");
  document.title = `${verdict} - FractalFlow validation`;
}
