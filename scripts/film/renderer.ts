// Offscreen WebGPU path for the two films. Import the app's actual kernel, planner
// and gradient, with a separate cinematography pass.
import kernel from "../../src/backends/webgpu/julia.wgsl?raw";
import { LADDER_BINDING, UNIFORM_FLOATS, writeUniforms } from "../../src/backends/webgpu/engine";
import { fixedFromNumber } from "../../src/core/fixedPoint";
import { JumpPlanner } from "../../src/core/planner";
import type { ViewState } from "../../src/core/types";
import { buildPaletteLut, PALETTES } from "../../src/ui/palettes";
import film from "./sample.wgsl?raw";

type Frame = {
  x: [number, number];
  y: [number, number];
  c: [number, number];
  scale: number;
  angle: number;
  offset: number;
  phase: number;
  exposure: number;
  spin?: number;
  limit: number;
};
type Reel = { width: number; height: number; ss: number; path: Frame[] };

async function run() {
  const { width, height, ss, path } = (await fetch("./path").then((r) => r.json())) as Reel;
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: "high-performance" });
  if (!adapter || adapter.info.isFallbackAdapter) throw Error("Hardware WebGPU is required");
  const device = await adapter.requestDevice();
  device.onuncapturederror = (e) => {
    void fail(e.error.message);
  };
  const module = device.createShaderModule({ code: kernel + "\n" + film });
  const pipeline = await device.createRenderPipelineAsync({
    layout: "auto",
    vertex: { module, entryPoint: "vs" },
    fragment: {
      module,
      entryPoint: "fsFilm",
      constants: { samples: ss },
      targets: [{ format: "rgba8unorm" }],
    },
  });
  const data = new Float32Array(UNIFORM_FLOATS);
  const uniforms = device.createBuffer({
    size: data.byteLength,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const camera = device.createBuffer({
    size: 32,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const gradient = device.createTexture({
    size: [256, 1],
    format: "rgba8unorm",
    usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING,
  });
  const lut = buildPaletteLut(PALETTES[0]);
  device.queue.writeTexture({ texture: gradient }, lut, { bytesPerRow: 1024 }, [256, 1]);
  const resources = [
    { buffer: uniforms },
    gradient.createView(),
    device.createSampler({ addressModeU: "repeat", magFilter: "linear", minFilter: "linear" }),
    { buffer: camera },
  ];
  const group = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      ...resources.map((resource, binding) => ({ binding, resource })),
      // Only read for views of the Mandelbrot set.
      {
        binding: LADDER_BINDING,
        resource: { buffer: device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE }) },
      },
    ],
  });
  const target = device.createTexture({
    size: [width, height],
    format: "rgba8unorm",
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });
  const view = target.createView();
  const bytesPerRow = Math.ceil(width / 64) * 256;
  const readback = device.createBuffer({
    size: bytesPerRow * height,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  const planner = new JumpPlanner();
  const image = { width, height };
  const region = { image, tile: { x: 0, y: 0, width, height } };
  // The camera sends the centre as two float64s, exact on 256 bits.
  const sum = ([hi, lo]: [number, number]) => fixedFromNumber(hi, 256) + fixedFromNumber(lo, 256);
  let sent: Promise<void> = Promise.resolve();
  for (const [index, f] of path.entries()) {
    const state: ViewState = {
      center: { x: sum(f.x), y: sum(f.y), bits: 256 },
      log2Scale: Math.log2(f.scale),
      cx: f.c[0],
      cy: f.c[1],
      maxIterations: f.limit,
      paletteLut: lut,
    };
    // The film gate turns inside the disc of the plan, whose radius is the half
    // diagonal of the frame.
    writeUniforms(data, new Uint32Array(data.buffer), state, planner.plan(state, image), region);
    device.queue.writeBuffer(uniforms, 0, data);
    device.queue.writeBuffer(
      camera,
      0,
      new Float32Array([
        Math.cos(f.angle),
        Math.sin(f.angle),
        f.offset,
        f.phase,
        f.exposure,
        f.spin ?? 0,
        0,
        0,
      ]),
    );
    const enc = device.createCommandEncoder();
    const pass = enc.beginRenderPass({
      colorAttachments: [{ view, loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 1] }],
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    pass.draw(3);
    pass.end();
    enc.copyTextureToBuffer({ texture: target }, { buffer: readback, bytesPerRow }, [
      width,
      height,
    ]);
    device.queue.submit([enc.finish()]);
    await readback.mapAsync(GPUMapMode.READ);
    await sent;
    const body = readback.getMappedRange().slice(0);
    readback.unmap();
    sent = fetch("./frame/" + index, { method: "POST", body }).then((r) => {
      if (!r.ok) throw Error("Frame rejected");
    });
  }
  await sent;
  device.destroy();
}
async function fail(message: string) {
  await fetch("./error", { method: "POST", body: message });
}
void run().catch((e: unknown) => fail(String(e)));
