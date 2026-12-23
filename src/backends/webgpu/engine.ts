// The WebGPU engine: everything that draws, nothing that needs a page.
//
// Given a device, it draws a view into any texture, a tile of a larger picture,
// or the raw iteration counts. webgpuRenderer.ts puts it behind a canvas for the
// app; scripts/gpu/ runs the very same class under Node, for the validation and
// the benchmark.

import type { ViewState, RenderInfo, ImageSize, Tile } from "../../core/types";
import type { FramePlan } from "../../core/planner";
import { JumpPlanner } from "../../core/planner";
import { JUMP_DEGREE } from "../../core/jump";

// The shader is imported as raw text (Vite, ?raw); it stays in its own file.
import shaderCode from "./julia.wgsl?raw";

// Size of the uniform block (struct Uniforms in the shader): 16 scalars, the
// trap, then 17 complex coefficients in 9 vec4.
const JUMP_VEC4S = Math.ceil((JUMP_DEGREE + 1) / 2);
const UNIFORM_FLOATS = 16 + 4 + 4 * JUMP_VEC4S;

// Width of the palette colour lookup table (LUT). See ui/palettes.ts.
const PALETTE_SIZE = 256;

// Texture-to-buffer copies need each row to start on a multiple of 256 bytes.
function alignedBytesPerRow(width: number, bytesPerPixel: number): number {
  return Math.ceil((width * bytesPerPixel) / 256) * 256;
}

// Where a draw lands: the size of the whole image the view is mapped onto,
// and the part of it actually rasterised.
type DrawRegion = { image: ImageSize; tile: Tile };

type Pipeline = { pipeline: GPURenderPipeline; bindGroup: GPUBindGroup };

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
  floats[4] = view.cx;
  floats[5] = view.cy;
  floats[6] = plan.offsetX;
  floats[7] = plan.offsetY;
  floats[8] = plan.perHeight;
  uints[9] = plan.budget;
  uints[10] = plan.unrolled ? 1 : 0;
  uints[11] = view.sampleGrid ?? 1;
  floats[12] = plan.colorShift;
  floats[13] = plan.colorPhase;
  floats[14] = plan.jump.iterations;
  floats[15] = 0;
  floats[16] = plan.trap?.x ?? 0;
  floats[17] = plan.trap?.y ?? 0;
  floats[18] = plan.trap === null ? 0 : plan.trap.radius ** 2;
  floats[19] = 0;
  floats.set(plan.jump.coefficients, 20);
}

export class WebGPUEngine {
  public readonly device: GPUDevice;
  public readonly format: GPUTextureFormat;

  private readonly module: GPUShaderModule;
  private readonly color: Pipeline;
  private readonly uniformBuffer: GPUBuffer;
  private readonly paletteTexture: GPUTexture;
  private readonly planner = new JumpPlanner();

  // Reused CPU buffer for writing uniforms (avoids per-frame reallocation).
  private readonly uniformFloats = new Float32Array(UNIFORM_FLOATS);
  private readonly uniformUints = new Uint32Array(this.uniformFloats.buffer);

  // Last uploaded palette LUT: we only re-upload on change.
  private lastLut: Uint8Array | null = null;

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
    const bindGroup = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuffer } },
        { binding: 1, resource: this.paletteTexture.createView() },
        {
          binding: 2,
          resource: device.createSampler({
            addressModeU: "repeat",
            magFilter: "linear",
            minFilter: "linear",
          }),
        },
      ],
    });
    this.color = { pipeline, bindGroup };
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
    return { cpuMs: performance.now() - start, jumped: plan.jump.iterations };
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
        fragment: { module: this.module, entryPoint: "fsRaw", targets: [{ format: "r32float" }] },
        primitive: { topology: "triangle-list" },
      });
      // fsRaw does not touch the palette, so its auto layout has no slot for it.
      const bindGroup = this.device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: this.uniformBuffer } }],
      });
      this.raw = { pipeline, bindGroup };
    }

    const target = this.ensureTarget("raw", width, height);
    this.draw(view, target.view, this.raw, {
      image: { width, height },
      tile: { x: 0, y: 0, width, height },
    });
    const mapped = await this.readBack(target, width, height);
    const raw = new Float32Array(width * height);
    const floatsPerRow = target.bytesPerRow / 4;
    const padded = new Float32Array(mapped.buffer, mapped.byteOffset, mapped.byteLength / 4);
    for (let y = 0; y < height; y++) {
      raw.set(padded.subarray(y * floatsPerRow, y * floatsPerRow + width), y * width);
    }
    target.buffer.unmap();
    return raw;
  }

  // Uploads whatever changed (palette, uniforms) and submits one draw.
  private draw(
    view: ViewState,
    target: GPUTextureView,
    { pipeline, bindGroup }: Pipeline,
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
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindGroup);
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

    const format = kind === "tile" ? this.format : "r32float";
    const texture = this.device.createTexture({
      size: [width, height],
      format,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const bytesPerRow = alignedBytesPerRow(width, 4);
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
