// Shadowing certificate: how far from its centre is each pixel exactly right?
//
//   npm run gpu:certify [-- --pixels 400 --image 1920x1080 --csv validation/results/x.csv]
//
// Draws a full frame of each validation view, takes a random sample of its
// pixels, records every iterate the GPU goes through for them (the iteration of
// julia.wgsl with a store after each step), and hands both to
// scripts/shadow_certificate.py. That one finds an exact starting point next to
// the pixel, iterates it in exact integers, and checks that it gives the value
// the frame shows.

import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import shaderCode from "../../src/backends/webgpu/julia.wgsl?raw";
import {
  LADDER_BINDING,
  UNIFORM_FLOATS,
  WebGPUEngine,
  writeUniforms,
} from "../../src/backends/webgpu/engine";
import { loadCases } from "../../src/bench/cases";
import { ITERATION_BUDGET } from "../../src/core/config";
import { formatLog2 } from "../../src/core/magnitude";
import { openDevice, option, readRepositoryFile, ROOT } from "./device";

const run = promisify(execFile);

// Iterates recorded per pixel: the budget, plus the start.
const STRIDE = ITERATION_BUDGET + 4;

// Pixels recorded per dispatch: a storage buffer holds 128 MB.
const BATCH = 256;

// The iteration of julia.wgsl, instrumented: same expressions, same order.
function recorder(): string {
  const begin = shaderCode.indexOf("fn iterate(");
  const end = shaderCode.indexOf("// Smooth iteration count of one sample");
  const replace = (code: string, from: string, to: string): string => {
    const parts = code.split(from);
    if (parts.length !== 2) {
      throw new Error(`julia.wgsl changed: expected exactly one "${from}"`);
    }
    return parts.join(to);
  };
  let body = shaderCode.slice(begin, end);
  body = replace(body, "fn iterate(fragCoord : vec2f)", "fn record(fragCoord : vec2f, at : u32)");
  body = replace(body, "var iter = 0u;", "var iter = 0u; path[at] = z;");
  body = replace(
    body,
    "let z4 = squarePlusC(squarePlusC(squarePlusC(squarePlusC(z, c), c), c), c);",
    "let z1 = squarePlusC(z, c); let z2 = squarePlusC(z1, c); let z3 = squarePlusC(z2, c); " +
      "let z4 = squarePlusC(z3, c); path[at + iter + 1u] = z1; path[at + iter + 2u] = z2; " +
      "path[at + iter + 3u] = z3; path[at + iter + 4u] = z4;",
  );
  body = replace(
    body,
    "if (trapped(z1)",
    "path[at + iter + 1u] = z1; path[at + iter + 2u] = z2; " +
      "path[at + iter + 3u] = z3; path[at + iter + 4u] = z4; if (trapped(z1)",
  );
  body = replace(body, "iter += 1u;", "iter += 1u; path[at + iter] = z;");
  return `${shaderCode.slice(0, end)}
@group(0) @binding(3) var<storage, read> pixels : array<vec2f>;
@group(0) @binding(4) var<storage, read_write> path : array<vec2f>;
@group(0) @binding(5) var<storage, read_write> counts : array<f32>;
${body}
@compute @workgroup_size(1)
fn main(@builtin(global_invocation_id) id : vec3u) {
  let pixel = record(pixels[id.x], id.x * ${STRIDE}u);
  counts[id.x] = select(-1.0, smoothCount(pixel.iterations, pixel.mag2), pixel.escaped);
}`;
}

type Recorded = { x: number; y: number; count: number; path: [number, number][] };

class Recorder {
  private readonly device: GPUDevice;
  private readonly pipeline: GPUComputePipeline;

  constructor(device: GPUDevice) {
    this.device = device;
    const module = device.createShaderModule({ code: recorder() });
    this.pipeline = device.createComputePipeline({
      layout: "auto",
      compute: { module, entryPoint: "main" },
    });
  }

  public async record(uniforms: Float32Array, points: [number, number][]): Promise<Recorded[]> {
    const { device } = this;
    const { STORAGE, UNIFORM, COPY_SRC, COPY_DST, MAP_READ } = GPUBufferUsage;
    const make = (size: number, usage: number): GPUBuffer => device.createBuffer({ size, usage });
    const n = points.length;
    const uniformBuffer = make(uniforms.byteLength, UNIFORM | COPY_DST);
    const pixelBuffer = make(n * 8, STORAGE | COPY_DST);
    const pathBuffer = make(n * STRIDE * 8, STORAGE | COPY_SRC);
    const countBuffer = make(n * 4, STORAGE | COPY_SRC);
    const ladderBuffer = make(16, STORAGE);
    const readback = make(pathBuffer.size + countBuffer.size, COPY_DST | MAP_READ);
    device.queue.writeBuffer(uniformBuffer, 0, uniforms);
    device.queue.writeBuffer(
      pixelBuffer,
      0,
      new Float32Array(points.flatMap(([x, y]) => [x + 0.5, y + 0.5])),
    );

    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(
      0,
      device.createBindGroup({
        layout: this.pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: uniformBuffer } },
          { binding: 3, resource: { buffer: pixelBuffer } },
          { binding: 4, resource: { buffer: pathBuffer } },
          { binding: 5, resource: { buffer: countBuffer } },
          // Only read for views of the Mandelbrot set.
          { binding: LADDER_BINDING, resource: { buffer: ladderBuffer } },
        ],
      }),
    );
    pass.dispatchWorkgroups(n);
    pass.end();
    encoder.copyBufferToBuffer(pathBuffer, 0, readback, 0, pathBuffer.size);
    encoder.copyBufferToBuffer(countBuffer, 0, readback, pathBuffer.size, countBuffer.size);
    device.queue.submit([encoder.finish()]);
    await readback.mapAsync(GPUMapMode.READ);
    const data = new Float32Array(readback.getMappedRange());

    const recorded = points.map(([x, y], i): Recorded => {
      const count = data[n * STRIDE * 2 + i];
      const path: [number, number][] = [];
      if (count >= 0) {
        // The path ends at the first iterate outside the escape radius.
        for (let k = 0; ; k++) {
          const re = data[2 * (i * STRIDE + k)];
          const im = data[2 * (i * STRIDE + k) + 1];
          path.push([re, im]);
          if (Math.fround(re * re + im * im) > 4) break;
        }
      }
      return { x, y, count, path };
    });
    for (const buffer of [
      uniformBuffer,
      pixelBuffer,
      pathBuffer,
      countBuffer,
      ladderBuffer,
      readback,
    ]) {
      buffer.destroy();
    }
    return recorded;
  }
}

// Bits the exact arithmetic needs: the depth, the expansion of the longest path,
// and room below a pixel.
function precisionFor(depth: number, pixels: Recorded[], fold: number): number {
  let expansion = 0;
  for (const { path } of pixels) {
    let total = 0;
    for (const [x, y] of path) total += Math.max(0, 1 + Math.log2(Math.hypot(x, y)));
    expansion = Math.max(expansion, total);
  }
  return Math.ceil(depth * Math.log2(10) * fold + expansion) + 160;
}

// The view height as digit · 10^-depth, exactly as the case was defined.
function decimalScale(log2Scale: number): { digit: number; depth: number } {
  for (let digit = 1; digit < 10; digit++) {
    const depth = (Math.log2(digit) - log2Scale) * Math.log10(2);
    if (Math.abs(depth - Math.round(depth)) < 1e-9) {
      return { digit, depth: Math.round(depth) };
    }
  }
  throw new Error(`view height 2^${log2Scale} is not a digit times a power of ten`);
}

type Certificate = { pixels: number; exact: number; median: number; p99: number; max: number };

export async function main(gpu: GPU, options: string[]): Promise<number> {
  const [width, height] = (option(options, "image") ?? "1920x1080").split("x").map(Number);
  const wanted = Number(option(options, "pixels") ?? 400);
  const only = option(options, "id")?.split(",");
  const { device, name } = await openDevice(gpu);
  const engine = await WebGPUEngine.create(device, "rgba8unorm");
  const recorderPass = new Recorder(device);
  const directory = await mkdtemp(join(tmpdir(), "fractalflow-"));

  console.log(`adapter: ${name}\nframe:   ${width}x${height}, a random sample of its pixels\n`);
  console.log(
    `${"case".padEnd(18)} ${"height".padStart(7)} ${"escaped".padStart(8)} ` +
      `${"certified".padStart(10)} ${"median".padStart(9)} ${"99%".padStart(9)} ${"max".padStart(9)}  (pixels)`,
  );
  const lines: string[] = [];
  let failed = false;
  // Reproducible sample (Park-Miller).
  let seed = 20_261_223;
  const random = (): number => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647;

  try {
    for (const validationCase of await loadCases(readRepositoryFile)) {
      const { id } = validationCase;
      // The certificate works from the original coordinates.
      if (validationCase.view.iterationsBefore !== undefined) continue;
      if (only !== undefined && !only.includes(id)) continue;
      // The app's own budget, not the cap of the reference.
      const view = { ...validationCase.view, maxIterations: undefined };
      const image = { width, height };
      const plan = engine.plan(view, image);
      const { digit, depth } = decimalScale(view.log2Scale);

      // Exact iteration costs iterations × digits: fewer pixels very deep.
      const cost = plan.jump.iterations * depth;
      const count = Math.max(48, Math.min(wanted, Math.round((wanted * 5e5) / (cost + 1))));
      const points = Array.from({ length: count }, (): [number, number] => [
        Math.floor(random() * width),
        Math.floor(random() * height),
      ]);
      const region = { image, tile: { x: 0, y: 0, width, height } };
      const uniforms = new Float32Array(UNIFORM_FLOATS);
      writeUniforms(uniforms, new Uint32Array(uniforms.buffer), view, plan, region);
      const recorded: Recorded[] = [];
      for (let i = 0; i < points.length; i += BATCH) {
        recorded.push(...(await recorderPass.record(uniforms, points.slice(i, i + BATCH))));
      }

      // What is certified is the value DRAWN. The recorded orbit only tells the
      // exact arithmetic which way to go: compiled in another shader, it may differ
      // in a last bit, and an orbit that went elsewhere would fail the final check.
      const raw = await engine.renderRaw(view, width, height);
      const pixels: Recorded[] = [];
      for (const pixel of recorded) {
        const drawn = raw[pixel.y * width + pixel.x];
        if (drawn < 0 !== pixel.count < 0) {
          throw new Error(`${id}: pixel ${pixel.x},${pixel.y} drawn as ${drawn}, not recorded so`);
        }
        if (drawn >= 0) {
          pixels.push({ ...pixel, count: drawn - plan.jump.iterations });
        }
      }

      const file = join(directory, `${id}.json`);
      const bits = precisionFor(depth, pixels, id.startsWith("dendrite") ? 2 : 1);
      const centerBits = view.center.bits;
      await writeFile(
        file,
        JSON.stringify({
          width,
          height,
          digit,
          depth,
          skipped: plan.jump.iterations,
          c: [view.cx, view.cy],
          center: [String(view.center.x), String(view.center.y)],
          centerBits,
          bits: Math.max(bits, centerBits),
          pixels,
        }),
      );
      const { stdout } = await run(
        "uv",
        ["run", "--no-sync", "python", "scripts/shadow_certificate.py", file],
        { cwd: ROOT, maxBuffer: 1 << 26 },
      );
      const result = JSON.parse(stdout) as Certificate;
      const viewHeight = formatLog2(view.log2Scale, 0);
      failed ||= result.exact !== result.pixels || result.max > 0.1;
      const small = (value: number): string => value.toExponential(1).padStart(9);
      console.log(
        `${id.padEnd(18)} ${viewHeight.padStart(7)} ${String(pixels.length).padStart(8)} ` +
          `${`${result.exact}/${result.pixels}`.padStart(10)} ` +
          `${small(result.median)} ${small(result.p99)} ${small(result.max)}`,
      );
      lines.push(
        [
          id,
          viewHeight,
          plan.jump.iterations,
          recorded.length,
          pixels.length,
          result.exact,
          result.median.toExponential(3),
          result.p99.toExponential(3),
          result.max.toExponential(3),
        ].join(","),
      );
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }

  const csv = option(options, "csv");
  if (csv !== undefined) {
    const header = [
      `# Shadowing certificate of the WebGPU engine. adapter: ${name}`,
      `# ${width}x${height} frames, random pixels. npm run gpu:certify`,
      "# certified: pixels whose value is, exactly, that of a point at the given distance (pixels)",
      "id,viewHeight,iterationsSkipped,sampled,escaped,certified,medianShift,p99Shift,maxShift",
    ];
    await writeFile(csv, [...header, ...lines, ""].join("\n"));
  }
  console.log(failed ? "\nFAIL" : "\nPASS: every sampled value is exact, within 0.1 pixel");
  return failed ? 1 : 0;
}
