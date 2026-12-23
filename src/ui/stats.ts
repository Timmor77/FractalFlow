// Stats overlay shown in the top-left corner.
// Purely informative: active backend, position, depth, what the jump saved.

import { formatLog2 } from "../core/magnitude";

export type StatsData = {
  // Active render backend ("WebGPU" or "WebGL2").
  backend: string;

  // CPU time spent preparing the last frame, in milliseconds. Not the GPU's.
  cpuMs: number;

  // Frames per second (rolling average), 0 while unknown.
  fps: number;

  // Iterations the polynomial jump replaced.
  jumped: number;

  // Camera centre (float64 approximation, for display).
  centerX: number;
  centerY: number;

  // log2 of the vertical size visible in the complex plane.
  log2Scale: number;

  // Zoom level (1 level = ×2).
  zoomLevel: number;

  // True when the maximum depth is reached.
  atMaxDepth: boolean;
};

export class StatsOverlay {
  private readonly element: HTMLDivElement;

  constructor() {
    this.element = document.createElement("div");
    this.element.id = "stats-overlay";
    document.body.appendChild(this.element);
  }

  public update(data: StatsData): void {
    const fpsLine = data.fps > 0 ? `<div>fps: ${data.fps.toFixed(0)}</div>` : "";
    const jumpLine =
      data.jumped > 0 ? `<div>iterations skipped: ${data.jumped.toLocaleString("en")}</div>` : "";
    const limitLine = data.atMaxDepth
      ? `<div class="stats-limit">⚠ maximum depth reached</div>`
      : "";

    this.element.innerHTML = `
      <div class="stats-title">FractalFlow</div>
      <div>backend: ${data.backend}</div>
      ${fpsLine}
      <div>frame setup: ${data.cpuMs.toFixed(2)} ms (CPU)</div>
      ${jumpLine}
      <div>centerX: ${data.centerX.toExponential(6)}</div>
      <div>centerY: ${data.centerY.toExponential(6)}</div>
      <div>view height: ${formatLog2(data.log2Scale, 3)}</div>
      <div>zoom: ×${formatLog2(data.zoomLevel, 2)}</div>
      ${limitLine}
    `;
  }
}
