// The benchmark: what does depth cost?
//
// The same views at increasing depth, 1920×1080, one sample per pixel, drawn by
// this version's engine and by the previous one (baseline/). Both draw into the
// same off-screen texture on the same device, one after the other, so the ratio
// owes nothing to the machine. Two kinds of view, because they answer
// differently: next to a slowly repelling fixed point the old engine spends
// dozens of iterations per factor of ten; a typical boundary point passes such
// places only now and then.
//
// Time per frame, not iterations per second: the point of the new engine is the
// iterations it does not run.

import type { ViewState } from "../core/types";
import { complexFromNumbers, fixedFromDecimal } from "../core/fixedPoint";
import { findLanding } from "../core/landing";
import { float64Parameter } from "../core/parameter";
import { WebGPUEngine } from "../backends/webgpu/engine";
import { PerturbationRenderer, BASELINE_MAX_ITER } from "./baseline/perturbationRenderer";

export const BENCH_WIDTH = 1920;
export const BENCH_HEIGHT = 1080;

const DEPTHS = [1, 3, 5, 10, 15, 20, 50, 100, 200, 300, 500, 1000];

// Depth the previous version allowed.
const BASELINE_DEPTH = 20;

const WARMUP_FRAMES = 4;
const MIN_FRAMES = 15;
const MIN_TIMED_MS = 250;

export type BenchRow = {
  scene: string;
  depth: number;
  // Iterations summed up by the polynomial.
  skipped: number;
  // CPU time to open the view (orbit + polynomial), and to redraw it nearby.
  openMs: number;
  replanMs: number;
  // GPU frame time of this engine, and of the previous one where it can go.
  ms: number;
  baselineMs: number | null;
};

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[sorted.length >> 1];
}

// GPU time of a frame. Timestamps when the device has them, otherwise the wait
// for the queue, which includes a fixed cost of submission.
class FrameTimer {
  private readonly device: GPUDevice;
  private readonly querySet: GPUQuerySet | null;
  private readonly resolve: GPUBuffer | null;
  private readonly readback: GPUBuffer | null;

  constructor(device: GPUDevice) {
    this.device = device;
    const timed = device.features.has("timestamp-query");
    this.querySet = timed ? device.createQuerySet({ type: "timestamp", count: 2 }) : null;
    const { QUERY_RESOLVE, COPY_SRC, COPY_DST, MAP_READ } = GPUBufferUsage;
    this.resolve = timed
      ? device.createBuffer({ size: 16, usage: QUERY_RESOLVE | COPY_SRC })
      : null;
    this.readback = timed ? device.createBuffer({ size: 16, usage: COPY_DST | MAP_READ }) : null;
  }

  public get method(): string {
    return this.querySet === null ? "queue completion" : "GPU timestamps";
  }

  private async once(draw: (writes?: GPURenderPassTimestampWrites) => void): Promise<number> {
    const { querySet, resolve, readback, device } = this;
    if (querySet === null || resolve === null || readback === null) {
      const start = performance.now();
      draw();
      await device.queue.onSubmittedWorkDone();
      return performance.now() - start;
    }
    draw({ querySet, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 });
    const encoder = device.createCommandEncoder();
    encoder.resolveQuerySet(querySet, 0, 2, resolve, 0);
    encoder.copyBufferToBuffer(resolve, 0, readback, 0, 16);
    device.queue.submit([encoder.finish()]);
    await readback.mapAsync(GPUMapMode.READ);
    const [begin, end] = new BigUint64Array(readback.getMappedRange().slice(0));
    readback.unmap();
    return Number(end - begin) / 1e6;
  }

  // Median over enough frames for the GPU to reach its working clock.
  public async measure(draw: (writes?: GPURenderPassTimestampWrites) => void): Promise<number> {
    for (let i = 0; i < WARMUP_FRAMES; i++) await this.once(draw);
    const times: number[] = [];
    const start = performance.now();
    while (times.length < MIN_FRAMES || performance.now() - start < MIN_TIMED_MS) {
      times.push(await this.once(draw));
    }
    return median(times);
  }
}

// Park-Miller: the same "typical point" on every machine.
function sequence(seed: number): () => number {
  let state = seed;
  return () => (state = (state * 48_271) % 2_147_483_647) / 2_147_483_647;
}

function scenes(spiral: { re: string; im: string }) {
  const c = { cx: -0.8, cy: 0.156 };
  const bits = 3500;
  const typical = findLanding({
    center: complexFromNumbers(0, 0),
    log2Scale: Math.log2(3),
    radius: 0.4,
    parameter: float64Parameter(c.cx, c.cy),
    bits,
    random: sequence(2),
  });
  if (typical === null) {
    throw new Error("no boundary point found");
  }
  return [
    { name: "typical", center: typical.point, ...c },
    {
      name: "spiral",
      center: { x: fixedFromDecimal(spiral.re, bits), y: fixedFromDecimal(spiral.im, bits), bits },
      ...c,
    },
  ];
}

export async function runDepthBench(
  device: GPUDevice,
  // The repelling fixed point of the spiral scene, to a thousand digits.
  spiral: { re: string; im: string },
  onRow: (row: BenchRow) => void,
): Promise<{ rows: BenchRow[]; method: string }> {
  const target = device
    .createTexture({
      size: [BENCH_WIDTH, BENCH_HEIGHT],
      format: "r32float",
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    })
    .createView();
  const colorTarget = device
    .createTexture({
      size: [BENCH_WIDTH, BENCH_HEIGHT],
      format: "rgba8unorm",
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    })
    .createView();
  const baseline = new PerturbationRenderer(device);
  const timer = new FrameTimer(device);
  const image = { width: BENCH_WIDTH, height: BENCH_HEIGHT };
  const paletteLut = new Uint8Array(1024).fill(255);
  const rows: BenchRow[] = [];

  for (const { name, center, cx, cy } of scenes(spiral)) {
    for (const depth of DEPTHS) {
      const view: ViewState = { center, log2Scale: -depth * Math.log2(10), cx, cy, paletteLut };
      // A new engine each time: opening the view has to compute its orbit.
      const engine = await WebGPUEngine.create(device, "rgba8unorm");
      const opened = performance.now();
      const plan = engine.plan(view, image);
      const openMs = performance.now() - opened;
      const nearby = { ...view, log2Scale: view.log2Scale - 0.01 };
      const replanned = performance.now();
      engine.plan(nearby, image);
      const replanMs = performance.now() - replanned;

      const ms = await timer.measure((writes) =>
        engine.renderToTexture(view, colorTarget, BENCH_WIDTH, BENCH_HEIGHT, writes),
      );
      const baselineMs =
        depth <= BASELINE_DEPTH
          ? await timer.measure((writes) =>
              baseline.render(view, BASELINE_MAX_ITER, target, BENCH_WIDTH, BENCH_HEIGHT, writes),
            )
          : null;
      const row = {
        scene: name,
        depth,
        skipped: plan.jump.iterations,
        openMs,
        replanMs,
        ms,
        baselineMs,
      };
      rows.push(row);
      onRow(row);
    }
  }
  return { rows, method: timer.method };
}

export const BENCH_HEADER =
  `${"scene".padEnd(8)} ${"height".padStart(7)} ${"skipped".padStart(8)} ` +
  `${"open".padStart(9)} ${"replan".padStart(9)} ${"GPU frame".padStart(10)} ` +
  `${"v1 engine".padStart(10)}  speed-up`;

export function benchLine(row: BenchRow): string {
  const ms = (value: number, width: number): string => `${value.toFixed(2)} ms`.padStart(width);
  return (
    `${row.scene.padEnd(8)} ${`1e-${row.depth}`.padStart(7)} ${String(row.skipped).padStart(8)} ` +
    `${ms(row.openMs, 9)} ${ms(row.replanMs, 9)} ${ms(row.ms, 10)} ` +
    (row.baselineMs === null
      ? `${"-".padStart(10)}  out of reach`
      : `${ms(row.baselineMs, 10)}  x${(row.baselineMs / row.ms).toFixed(1)}`)
  );
}

export function benchCsv(rows: BenchRow[], header: string[]): string {
  return [
    ...header.map((line) => `# ${line}`),
    `# ${BENCH_WIDTH}x${BENCH_HEIGHT}, 1 sample per pixel, median of at least ${MIN_FRAMES} frames`,
    "# gpuMs: this version. baselineGpuMs: the version 1 engine, on the same device",
    "scene,depth,iterationsSkipped,openCpuMs,replanCpuMs,gpuMs,baselineGpuMs",
    ...rows.map((row) =>
      [
        row.scene,
        row.depth,
        row.skipped,
        row.openMs.toFixed(3),
        row.replanMs.toFixed(3),
        row.ms.toFixed(3),
        row.baselineMs?.toFixed(3) ?? "",
      ].join(","),
    ),
    "",
  ].join("\n");
}
