// What the GPU scripts share: a device, the repository's files, options.

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

export const ROOT = resolve(import.meta.dirname, "../..");

export type Machine = { device: GPUDevice; name: string };

export async function openDevice(gpu: GPU): Promise<Machine> {
  const adapter = await gpu.requestAdapter({ powerPreference: "high-performance" });
  if (!adapter) {
    throw new Error("No WebGPU adapter: this needs a GPU, or a software Vulkan driver");
  }
  const timed = adapter.features.has("timestamp-query");
  const device = await adapter.requestDevice({
    requiredFeatures: timed ? ["timestamp-query"] : [],
    requiredLimits: {
      maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
      maxBufferSize: adapter.limits.maxBufferSize,
      maxTextureDimension2D: adapter.limits.maxTextureDimension2D,
    },
  });
  device.addEventListener("uncapturederror", (event) => {
    console.error(event.error.message);
    process.exitCode = 1;
  });
  const { vendor, architecture, device: model, description } = adapter.info;
  return { device, name: [vendor, architecture, model, description].filter(Boolean).join(" / ") };
}

export async function readRepositoryFile(path: string): Promise<ArrayBuffer> {
  const buffer = await readFile(resolve(ROOT, path));
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
}

// Value of `--name value`, or undefined.
export function option(options: string[], name: string): string | undefined {
  const index = options.indexOf(`--${name}`);
  return index >= 0 ? options[index + 1] : undefined;
}
