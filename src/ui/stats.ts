// Stats overlay shown in the top-left corner.
// Purely informative: active backend, position, depth, what the jump saved.

import type { Depth } from "../core/depth";
import { deeper, formatPowerOfTen, shortInteger } from "../core/depth";

export type StatsData = {
  // Active render backend ("WebGPU" or "WebGL2").
  backend: string;

  // CPU time spent preparing the last frame, in milliseconds. Not the GPU's.
  cpuMs: number;

  // Frames per second (rolling average), 0 while unknown.
  fps: number;

  // Iterations no pixel had to run: those the camera has been through, and those
  // the polynomial jump replaced; each of them is worth 10^worth.
  skipped: bigint;
  worth: Depth;

  // Period of the small copy of the Mandelbrot set in view, 0 if there is none, and how
  // many copies the camera is already in, one inside the other.
  copyPeriod: number;
  copies: bigint;

  // Camera centre (float64 approximation, for display), or null once the camera
  // has left the original coordinates: there are too many digits to it.
  center: { x: number; y: number } | null;

  // The view height is 10^-depth.
  depth: Depth;

  // Rotation of the picture with respect to the original one, in radians.
  angle: number;
};

const LOG10_DEFAULT_HEIGHT = Math.log10(3);

export class StatsOverlay {
  private readonly element: HTMLDivElement;

  constructor() {
    this.element = document.createElement("div");
    this.element.id = "stats-overlay";
    document.body.appendChild(this.element);
  }

  public update(data: StatsData): void {
    const fpsLine = data.fps > 0 ? `<div>fps: ${data.fps.toFixed(0)}</div>` : "";
    const inside = data.copies > 0n;
    const jumpLine =
      data.skipped > 0n
        ? `<div>iterations skipped: ${
            inside
              ? formatPowerOfTen(deeper(data.worth, Math.log10(Number(data.skipped))), 1, 1)
              : shortInteger(data.skipped)
          }</div>`
        : "";
    const nestLine = inside ? `<div>copies in copies: ${shortInteger(data.copies)}</div>` : "";
    const copyLine =
      data.copyPeriod > 0
        ? `<div>mini-Mandelbrot: period ${shortInteger(BigInt(data.copyPeriod))}</div>`
        : "";
    const placeLines =
      data.center === null
        ? `<div>turned by ${((data.angle * 180) / Math.PI).toFixed(1)}°</div>`
        : `<div>centerX: ${data.center.x.toExponential(6)}</div>
           <div>centerY: ${data.center.y.toExponential(6)}</div>`;
    const magnification = deeper(data.depth, LOG10_DEFAULT_HEIGHT);

    this.element.innerHTML = `
      <div class="stats-title">FractalFlow</div>
      <div>backend: ${data.backend}</div>
      ${fpsLine}
      <div>frame setup: ${data.cpuMs.toFixed(2)} ms (CPU)</div>
      ${jumpLine}
      ${nestLine}
      ${copyLine}
      ${placeLines}
      <div>view height: ${formatPowerOfTen(data.depth, -1)}</div>
      <div>zoom: ×${formatPowerOfTen(magnification, 1, 2)}</div>
    `;
  }
}
