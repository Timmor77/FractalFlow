// The previous renderer, kept as the baseline of the benchmark.
//
// Until version 2 every pixel followed a double-double reference orbit through
// perturbation, delta' = 2Z·delta + delta², with Zhuoran's rebasing, from its
// first iteration to its last (perturbation.wgsl, unchanged). It is what the
// technical report describes and what the CUDA renderer still does. Measuring
// both on the same machine is the only way to say what the polynomial jump
// brings; nothing in the application uses this file.

import { fixedToNumber } from "../../core/fixedPoint";
import type { ViewState } from "../../core/types";
import { OrbitBuffer } from "./referenceOrbit";
import shaderCode from "./perturbation.wgsl?raw";

// The old engine's hard iteration cap, which sized its orbit buffer.
export const BASELINE_MAX_ITER = 4000;

const UNIFORM_SIZE = 40;

export class PerturbationRenderer {
  private readonly device: GPUDevice;
  private readonly pipeline: GPURenderPipeline;
  private readonly bindGroup: GPUBindGroup;
  private readonly uniformBuffer: GPUBuffer;
  private readonly orbitBuffer: GPUBuffer;
  private readonly orbit = new OrbitBuffer(BASELINE_MAX_ITER);

  // Draws raw escape times (r32float): colouring costs nothing next to them.
  constructor(device: GPUDevice) {
    this.device = device;
    const module = device.createShaderModule({ code: shaderCode });
    this.pipeline = device.createRenderPipeline({
      layout: "auto",
      vertex: { module, entryPoint: "vs" },
      fragment: { module, entryPoint: "fsRaw", targets: [{ format: "r32float" }] },
      primitive: { topology: "triangle-list" },
    });
    this.uniformBuffer = device.createBuffer({
      size: UNIFORM_SIZE,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.orbitBuffer = device.createBuffer({
      size: BASELINE_MAX_ITER * 8,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.bindGroup = device.createBindGroup({
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuffer } },
        { binding: 1, resource: { buffer: this.orbitBuffer } },
      ],
    });
  }

  public render(
    view: ViewState,
    maxIter: number,
    target: GPUTextureView,
    width: number,
    height: number,
    timestampWrites?: GPURenderPassTimestampWrites,
  ): void {
    const { bits } = view.center;
    const toDd = (value: bigint): { hi: number; lo: number } => {
      const hi = fixedToNumber(value, bits);
      const scaled = BigInt(Math.trunc(hi * 2 ** 60)) << BigInt(bits);
      return { hi, lo: fixedToNumber((value << 60n) - scaled, bits) / 2 ** 60 };
    };
    const x = toDd(view.center.x);
    const y = toDd(view.center.y);
    this.orbit.compute(x, y, view.cx, view.cy, maxIter);

    const floats = new Float32Array(UNIFORM_SIZE / 4);
    const uints = new Uint32Array(floats.buffer);
    floats[0] = width;
    floats[1] = height;
    floats[2] = 2 ** view.log2Scale;
    floats[3] = width / height;
    uints[4] = maxIter;
    uints[5] = this.orbit.length;
    floats[6] = x.hi;
    floats[7] = y.hi;
    this.device.queue.writeBuffer(this.uniformBuffer, 0, floats);
    this.device.queue.writeBuffer(this.orbitBuffer, 0, this.orbit.data, 0, this.orbit.length * 2);

    const encoder = this.device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: target, loadOp: "clear", storeOp: "store" }],
      timestampWrites,
    });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup);
    pass.draw(3);
    pass.end();
    this.device.queue.submit([encoder.finish()]);
  }
}
