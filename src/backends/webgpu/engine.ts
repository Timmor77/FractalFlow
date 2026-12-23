// The WebGPU engine: everything that draws, nothing that needs a page.
//
// Given a device, it draws a view into any texture, a tile of a larger picture,
// or the raw iteration counts. webgpuRenderer.ts puts it behind a canvas for the
// app; scripts/gpu/ runs the very same class under Node, for the validation and
// the benchmark.

import type { ViewState, RenderInfo, ImageSize, Tile } from "../../core/types";
import type { FramePlan } from "../../core/planner";
import { describePlan, JumpPlanner } from "../../core/planner";
import { VISIBLE_LEVELS } from "../../core/nest";
import { JUMP_DEGREE } from "../../core/jump";
import { RUNG_VEC4S } from "../../core/ladder";

// The shader is imported as raw text (Vite, ?raw); it stays in its own file.
import shaderCode from "./julia.wgsl?raw";

// Size of the uniform block (struct Uniforms in the shader): 16 scalars, the
// trap, what the Mandelbrot set needs, 17 complex coefficients in 9 vec4, then the
// levels, 2 vec4 each.
const JUMP_VEC4S = Math.ceil((JUMP_DEGREE + 1) / 2);
const JUMP_OFFSET = 40;
const LEVELS_OFFSET = JUMP_OFFSET + 4 * JUMP_VEC4S;
export const UNIFORM_FLOATS = LEVELS_OFFSET + 8 * VISIBLE_LEVELS;

// Where the shader reads the ladder.
export const LADDER_BINDING = 6;

// Rungs the storage buffer has room for at first: views down to 1e-300 or so.
const INITIAL_RUNGS = 256;

// Width of the palette colour lookup table (LUT). See ui/palettes.ts.
const PALETTE_SIZE = 256;

// Of the raw output: iterations, and the fraction that makes them smooth.
const RAW_FORMAT = "rg32float";

// Texture-to-buffer copies need each row to start on a multiple of 256 bytes.
function alignedBytesPerRow(width: number, bytesPerPixel: number): number {
  return Math.ceil((width * bytesPerPixel) / 256) * 256;
}

// Where a draw lands: the size of the whole image the view is mapped onto,
// and the part of it actually rasterised.
type DrawRegion = { image: ImageSize; tile: Tile };

type Pipeline = { pipeline: GPURenderPipeline; bindGroup: GPUBindGroup | null };

// A render target with the buffer used to read it back, grown on demand.
type ReadbackTarget = {
  texture: GPUTexture;
  view: GPUTextureView;
  buffer: GPUBuffer;
  width: number;
  height: number;
  bytesPerRow: number;
};

// Fills the uniform block. Exported for scripts/gpu/, which adds its own passes.
export function writeUniforms(
  floats: Float32Array,
  uints: Uint32Array,
  view: ViewState,
  plan: FramePlan,
  region: DrawRegion,
): void {
  floats[0] = region.image.width;
  floats[1] = region.image.height;
  floats[2] = region.tile.x;
  floats[3] = region.tile.y;
  floats[4] = plan.cx;
  floats[5] = plan.cy;
  floats[6] = plan.offsetX;
  floats[7] = plan.offsetY;
  floats[8] = plan.stepX;
  floats[9] = plan.stepY;
  uints[10] = plan.budget;
  uints[11] = plan.unrolled ? 1 : 0;
  uints[12] = view.sampleGrid ?? 1;
  floats[13] = plan.colorShift;
  floats[14] = plan.colorPhase;
  floats[15] = plan.jump.iterations;
  floats[16] = plan.trap?.x ?? 0;
  floats[17] = plan.trap?.y ?? 0;
  floats[18] = plan.trap === null ? 0 : plan.trap.radius ** 2;
  floats[19] = plan.parameterRadius;
  const { ladder } = plan;
  const core = ladder?.core ?? null;
  const ints = new Int32Array(uints.buffer, uints.byteOffset, uints.length);
  floats[20] = ladder?.kappa.x ?? 0;
  floats[21] = ladder?.kappa.y ?? 0;
  ints[22] = ladder?.kappa.e ?? 0;
  ints[23] = plan.jump.exponent;
  floats[24] = core?.unit.x ?? 0;
  floats[25] = core?.unit.y ?? 0;
  ints[26] = core?.unit.e ?? 0;
  uints[27] = core?.period ?? 0;
  floats[28] = core?.c.x ?? 0;
  floats[29] = core?.c.y ?? 0;
  floats[30] = core?.slope.x ?? 0;
  floats[31] = core?.slope.y ?? 0;
  uints[32] = ladder?.count ?? 0;
  floats[33] = ladder?.scale ?? 0;
  uints[34] = plan.parameterPlane ? 1 : 0;
  floats[35] = view.relief ?? 0;
  floats[36] = plan.colorBase;
  uints[37] = plan.levels.length;
  floats.set(plan.jump.coefficients, JUMP_OFFSET);
  plan.levels.forEach(({ unit, period, c, first, count }, i) => {
    const at = LEVELS_OFFSET + 8 * i;
    floats[at] = unit.x;
    floats[at + 1] = unit.y;
    ints[at + 2] = unit.e;
    uints[at + 3] = period;
    floats[at + 4] = c.x;
    floats[at + 5] = c.y;
    uints[at + 6] = first;
    uints[at + 7] = count;
  });
}

export class WebGPUEngine {
  public readonly device: GPUDevice;
  public readonly format: GPUTextureFormat;

  private readonly module: GPUShaderModule;
  private readonly color: Pipeline;
  private readonly uniformBuffer: GPUBuffer;
  private readonly paletteTexture: GPUTexture;
  private readonly paletteSampler: GPUSampler;
  private readonly planner = new JumpPlanner();

  // Reused CPU buffer for writing uniforms (avoids per-frame reallocation).
  private readonly uniformFloats = new Float32Array(UNIFORM_FLOATS);
  private readonly uniformUints = new Uint32Array(this.uniformFloats.buffer);

  // Last uploaded palette LUT: we only re-upload on change.
  private lastLut: Uint8Array | null = null;

  // The ladder (core/ladder.ts), re-uploaded on change too.
  private ladderBuffer: GPUBuffer;
  private lastLadder: Float32Array | null = null;

  // Created on first use: the export and the validation need them, the
  // interactive app does not.
  private tileTarget: ReadbackTarget | null = null;
  private rawTarget: ReadbackTarget | null = null;
  private raw: Pipeline | null = null;

  private constructor(
    device: GPUDevice,
    format: GPUTextureFormat,
    module: GPUShaderModule,
    pipeline: GPURenderPipeline,
  ) {
    this.device = device;
    this.format = format;
    this.module = module;

    this.uniformBuffer = device.createBuffer({
      size: UNIFORM_FLOATS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    // Palette texture (256×1) + repeating/linear sampler.
    this.paletteTexture = device.createTexture({
      size: [PALETTE_SIZE, 1],
      format: "rgba8unorm",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    this.paletteSampler = device.createSampler({
      addressModeU: "repeat",
      magFilter: "linear",
      minFilter: "linear",
    });
    this.ladderBuffer = this.createLadderBuffer(INITIAL_RUNGS * RUNG_VEC4S * 16);
    this.color = { pipeline, bindGroup: null };
  }

  // Throws when the shader does not compile or the driver refuses the
  // pipeline: the caller can then fall back instead of showing a black screen.
  public static async create(device: GPUDevice, format: GPUTextureFormat): Promise<WebGPUEngine> {
    // A WGSL error does not throw synchronously.
    const module = device.createShaderModule({ code: shaderCode });
    const info = await module.getCompilationInfo();
    const errors = info.messages.filter((m) => m.type === "error");
    if (errors.length > 0) {
      throw new Error(`WGSL shader compilation failed: ${errors[0].message}`);
    }

    // The async variant rejects when the driver refuses the pipeline (for
    // instance a backend shader translation failure); the sync one would only
    // report it later, as an uncaptured validation error.
    const pipeline = await device.createRenderPipelineAsync({
      layout: "auto",
      vertex: { module, entryPoint: "vs" },
      fragment: { module, entryPoint: "fs", targets: [{ format }] },
      primitive: { topology: "triangle-list" },
    });
    return new WebGPUEngine(device, format, module, pipeline);
  }

  // The plan a view is drawn with. Cached: asking again costs nothing.
  public plan(view: ViewState, image: ImageSize): FramePlan {
    return this.planner.plan(view, image);
  }

  // Renders one full frame into an arbitrary texture view.
  public renderToTexture(
    view: ViewState,
    target: GPUTextureView,
    width: number,
    height: number,
    timestampWrites?: GPURenderPassTimestampWrites,
  ): RenderInfo {
    const start = performance.now();
    const region = { image: { width, height }, tile: { x: 0, y: 0, width, height } };
    const plan = this.draw(view, target, this.color, region, timestampWrites);
    return { cpuMs: performance.now() - start, ...describePlan(plan) };
  }

  // One tile of a larger image, as tightly packed RGBA rows from the top.
  // The shader maps pixels from the image size and the tile origin, so the
  // tile holds exactly the pixels a single full-size draw would produce.
  public async renderTile(view: ViewState, image: ImageSize, tile: Tile): Promise<Uint8Array> {
    const target = this.ensureTarget("tile", tile.width, tile.height);
    this.draw(view, target.view, this.color, { image, tile });
    const mapped = await this.readBack(target, tile.width, tile.height);

    // Un-pad the rows, and undo the BGRA order most canvas formats use.
    const bgra = this.format.startsWith("bgra");
    const pixels = new Uint8Array(tile.width * tile.height * 4);
    for (let y = 0; y < tile.height; y++) {
      const row = mapped.subarray(y * target.bytesPerRow, y * target.bytesPerRow + tile.width * 4);
      const out = y * tile.width * 4;
      if (bgra) {
        for (let i = 0; i < row.length; i += 4) {
          pixels[out + i] = row[i + 2];
          pixels[out + i + 1] = row[i + 1];
          pixels[out + i + 2] = row[i];
          pixels[out + i + 3] = row[i + 3];
        }
      } else {
        pixels.set(row, out);
      }
    }
    target.buffer.unmap();
    return pixels;
  }

  // The smooth iteration count of every pixel, before any colouring: row-major
  // from the top, -1 for pixels that never escape. Same layout and sentinel as
  // the CUDA --raw dump and the Python reference.
  public async renderRaw(view: ViewState, width: number, height: number): Promise<Float32Array> {
    if (this.raw === null) {
      // Same module, other fragment entry point: the iteration is shared with
      // the colour path, only the output differs.
      const pipeline = await this.device.createRenderPipelineAsync({
        layout: "auto",
        vertex: { module: this.module, entryPoint: "vs" },
        fragment: { module: this.module, entryPoint: "fsRaw", targets: [{ format: RAW_FORMAT }] },
        primitive: { topology: "triangle-list" },
      });
      this.raw = { pipeline, bindGroup: null };
    }

    const target = this.ensureTarget("raw", width, height);
    const plan = this.draw(view, target.view, this.raw, {
      image: { width, height },
      tile: { x: 0, y: 0, width, height },
    });
    const mapped = await this.readBack(target, width, height);
    const raw = new Float32Array(width * height);
    const floatsPerRow = target.bytesPerRow / 4;
    const padded = new Float32Array(mapped.buffer, mapped.byteOffset, mapped.byteLength / 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const at = y * floatsPerRow + 2 * x;
        raw[y * width + x] =
          padded[at] < 0 ? -1 : padded[at] + plan.jump.iterations * plan.worth + padded[at + 1];
      }
    }
    target.buffer.unmap();
    return raw;
  }

  private createLadderBuffer(size: number): GPUBuffer {
    return this.device.createBuffer({
      size,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
  }

  // Made on first use, and again when the ladder has moved to a larger buffer.
  private bindGroupOf(program: Pipeline): GPUBindGroup {
    if (program.bindGroup === null) {
      const entries: GPUBindGroupEntry[] = [
        { binding: 0, resource: { buffer: this.uniformBuffer } },
        { binding: LADDER_BINDING, resource: { buffer: this.ladderBuffer } },
      ];
      // fsRaw does not touch the palette, so its auto layout has no slot for it.
      if (program === this.color) {
        entries.push(
          { binding: 1, resource: this.paletteTexture.createView() },
          { binding: 2, resource: this.paletteSampler },
        );
      }
      program.bindGroup = this.device.createBindGroup({
        layout: program.pipeline.getBindGroupLayout(0),
        entries,
      });
    }
    return program.bindGroup;
  }

  // Uploads whatever changed (palette, ladder, uniforms) and submits one draw.
  private draw(
    view: ViewState,
    target: GPUTextureView,
    program: Pipeline,
    region: DrawRegion,
    timestampWrites?: GPURenderPassTimestampWrites,
  ): FramePlan {
    const device = this.device;
    const plan = this.planner.plan(view, region.image);

    if (view.paletteLut !== this.lastLut) {
      device.queue.writeTexture(
        { texture: this.paletteTexture },
        view.paletteLut,
        { bytesPerRow: PALETTE_SIZE * 4, rowsPerImage: 1 },
        { width: PALETTE_SIZE, height: 1 },
      );
      this.lastLut = view.paletteLut;
    }

    if (plan.rungs !== null && plan.rungs !== this.lastLadder) {
      const data = plan.rungs;
      if (data.byteLength > this.ladderBuffer.size) {
        // Room to spare: the next few will be a little longer still.
        this.ladderBuffer.destroy();
        this.ladderBuffer = this.createLadderBuffer(2 * data.byteLength);
        this.color.bindGroup = null;
        if (this.raw !== null) {
          this.raw.bindGroup = null;
        }
      }
      device.queue.writeBuffer(this.ladderBuffer, 0, data as Float32Array<ArrayBuffer>);
      this.lastLadder = data;
    }

    writeUniforms(this.uniformFloats, this.uniformUints, view, plan, region);
    device.queue.writeBuffer(this.uniformBuffer, 0, this.uniformFloats);

    // Fullscreen triangle (3 vertices), clipped to the region when the target
    // is larger than what this draw covers.
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: target,
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
          loadOp: "clear",
          storeOp: "store",
        },
      ],
      timestampWrites,
    });
    pass.setPipeline(program.pipeline);
    pass.setBindGroup(0, this.bindGroupOf(program));
    pass.setViewport(0, 0, region.tile.width, region.tile.height, 0, 1);
    pass.setScissorRect(0, 0, region.tile.width, region.tile.height);
    pass.draw(3);
    pass.end();
    device.queue.submit([encoder.finish()]);
    return plan;
  }

  // Returns the off-screen target of the given kind, (re)created when the
  // requested size does not fit the current one.
  private ensureTarget(kind: "tile" | "raw", width: number, height: number): ReadbackTarget {
    const current = kind === "tile" ? this.tileTarget : this.rawTarget;
    if (current !== null && current.width >= width && current.height >= height) {
      return current;
    }
    current?.texture.destroy();
    current?.buffer.destroy();

    const format = kind === "tile" ? this.format : RAW_FORMAT;
    const texture = this.device.createTexture({
      size: [width, height],
      format,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const bytesPerRow = alignedBytesPerRow(width, kind === "tile" ? 4 : 8);
    const target: ReadbackTarget = {
      texture,
      view: texture.createView(),
      buffer: this.device.createBuffer({
        size: bytesPerRow * height,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      }),
      width,
      height,
      bytesPerRow,
    };
    if (kind === "tile") {
      this.tileTarget = target;
    } else {
      this.rawTarget = target;
    }
    return target;
  }

  // Copies the top-left width×height of a target into its buffer and maps it.
  // The caller unmaps the buffer once it has copied what it needs. Awaiting
  // the map is also what waits for the GPU to finish the draw.
  private async readBack(
    target: ReadbackTarget,
    width: number,
    height: number,
  ): Promise<Uint8Array> {
    const encoder = this.device.createCommandEncoder();
    encoder.copyTextureToBuffer(
      { texture: target.texture },
      { buffer: target.buffer, bytesPerRow: target.bytesPerRow },
      [width, height],
    );
    this.device.queue.submit([encoder.finish()]);
    await target.buffer.mapAsync(GPUMapMode.READ);
    return new Uint8Array(target.buffer.getMappedRange());
  }
}
