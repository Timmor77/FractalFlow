// Offscreen WebGPU path for the two films. Import the app's actual perturbation
// kernel, double-double orbit and gradient, with a separate cinematography pass.
import kernel from "../../src/backends/webgpu/julia.wgsl?raw";
import { OrbitBuffer } from "../../src/core/referenceOrbit";
import { MAX_ITER_LIMIT } from "../../src/core/config";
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
  const uniforms = device.createBuffer({
    size: 48,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const camera = device.createBuffer({
    size: 32,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const refs = device.createBuffer({
    size: MAX_ITER_LIMIT * 8,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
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
    { buffer: refs },
    gradient.createView(),
    device.createSampler({ addressModeU: "repeat", magFilter: "linear", minFilter: "linear" }),
    { buffer: camera },
  ];
  const group = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: resources.map((resource, binding) => ({ binding, resource })),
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
  const orbit = new OrbitBuffer(MAX_ITER_LIMIT);
  const data = new Float32Array(12);
  const counts = new Uint32Array(data.buffer);
  let sent: Promise<void> = Promise.resolve();
  for (const [index, f] of path.entries()) {
    orbit.compute({ hi: f.x[0], lo: f.x[1] }, { hi: f.y[0], lo: f.y[1] }, f.c[0], f.c[1], f.limit);
    data.set([width, height, f.scale, width / height, 0, 0, f.x[0], f.y[0]]);
    counts[4] = f.limit;
    counts[5] = orbit.length;
    device.queue.writeBuffer(uniforms, 0, data);
    device.queue.writeBuffer(refs, 0, orbit.data, 0, 2 * orbit.length);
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
