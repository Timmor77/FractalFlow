// Times scenes given as .kfr files, each from nothing: the digits of the centre, then the
// reference orbit, the ladder, the polynomial, and the frame on the GPU until it is done.
//
//   npm run gpu:scenes -- <directory> [--image 3840x2160] [--rounds 3] [--out <directory>]
//
// The scenes measured in docs/anywhere.md are those of the public benchmark kit of
// Fractadyne (bench-kit/ladder in github.com/WindySnowOwl/fractadyne), which other
// programs have been timed on.

import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { WebGPUEngine } from "../../src/backends/webgpu/engine";
import { parseKfr } from "../../src/core/kfr";
import type { ViewState } from "../../src/core/types";
import { exportPng } from "../../src/export/exportImage";
import { buildPaletteLut, DEFAULT_PALETTE, PALETTES } from "../../src/ui/palettes";
import { openDevice, option } from "./device";

export async function main(gpu: GPU, options: string[]): Promise<number> {
  const directory = options[0];
  if (directory === undefined || directory.startsWith("--")) {
    console.error("usage: npm run gpu:scenes -- <directory of .kfr files> [options]");
    return 2;
  }
  const [width, height] = (option(options, "image") ?? "3840x2160").split("x").map(Number);
  const rounds = Number(option(options, "rounds") ?? 3);
  const out = option(options, "out");
  const { device, name } = await openDevice(gpu);
  const paletteLut = buildPaletteLut(PALETTES[DEFAULT_PALETTE]);
  const target = device.createTexture({
    size: [width, height],
    format: "rgba8unorm",
    usage: GPUTextureUsage.RENDER_ATTACHMENT,
  });
  console.log(`adapter: ${name}\nframe:   ${width}x${height}, 1 sample, best of ${rounds}\n`);
  console.log(
    `${"scene".padEnd(26)} ${"height".padStart(9)} ${"skipped".padStart(10)} ` +
      `${"period".padStart(8)} ${"CPU".padStart(9)} ${"GPU".padStart(9)} ${"total".padStart(9)}  (ms)`,
  );

  for (const file of (await readdir(directory)).filter((entry) => entry.endsWith(".kfr")).sort()) {
    const text = await readFile(join(directory, file), "utf-8");
    let best = { cpu: Infinity, gpu: Infinity, total: Infinity };
    let line = "";
    for (let round = 0; round < rounds; round++) {
      // A new engine every time: nothing is kept from one round to the next. Compiling
      // the shader is not part of a frame, and stays out of the time.
      const engine = await WebGPUEngine.create(device, "rgba8unorm");
      await device.queue.onSubmittedWorkDone();
      const start = performance.now();
      const place = parseKfr(text);
      if (place === null) {
        console.error(`${file}: not a .kfr file`);
        return 1;
      }
      const view: ViewState = {
        ...place,
        cx: 0,
        cy: 0,
        parameterPlane: true,
        iterationsBefore: 1n,
        paletteLut,
      };
      const info = engine.renderToTexture(view, target.createView(), width, height);
      const submitted = performance.now();
      await device.queue.onSubmittedWorkDone();
      const end = performance.now();
      if (end - start < best.total) {
        best = { cpu: submitted - start, gpu: end - submitted, total: end - start };
      }
      const decades = (place.log2Scale * Math.log10(2)).toFixed(1);
      line =
        `${file.replace(".kfr", "").padEnd(26)} ${`1e${decades}`.padStart(9)} ` +
        `${String(info.jumped).padStart(10)} ${String(info.copy?.period ?? "-").padStart(8)}`;
      if (out !== undefined && round === 0) {
        await mkdir(out, { recursive: true });
        await savePicture(engine, view, join(out, file.replace(".kfr", ".png")));
      }
    }
    const cells = [best.cpu, best.gpu, best.total].map((ms) => ms.toFixed(1).padStart(9));
    console.log(`${line} ${cells.join(" ")}`);
  }
  return 0;
}

// A smaller picture, with nine samples per pixel, to look at.
async function savePicture(engine: WebGPUEngine, view: ViewState, path: string): Promise<void> {
  const png = await exportPng(engine, { ...view, sampleGrid: 3 }, 960, 540);
  await writeFile(path, new Uint8Array(await png.arrayBuffer()));
}
