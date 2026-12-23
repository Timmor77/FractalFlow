// Types shared between the core (camera, math) and the render backends.
// Goal: a backend (WebGPU, WebGL2) only depends on these types, never on the
// other backend nor on camera internals.

import type { BigComplex } from "./fixedPoint";

// Snapshot of the camera + parameters for ONE frame.
// Pure data: core/planner.ts turns it into what the shaders need.
export type ViewState = {
  // View centre in the complex plane, in arbitrary precision.
  center: BigComplex;

  // log2 of the vertical size visible in the complex plane. The logarithm
  // because the size itself leaves the float64 range at 1e-308.
  log2Scale: number;

  // Where the camera is heading, if anywhere: a good place for the reference
  // orbit, since it will still be in view later. Only a hint.
  focus?: BigComplex;

  // c parameter of the Julia set (constant across the whole image).
  cx: number;
  cy: number;

  // Cap on the total iteration count, counted from the pixel's own starting
  // point. Only the validation sets it, to match its references.
  maxIterations?: number;

  // Side of the grid of samples averaged in each pixel. Default: 1.
  sampleGrid?: number;

  // Colour lookup table (256×1 RGBA LUT) built by main.ts from the selected
  // palette. The backend uploads it as a texture; the reference only changes
  // when the palette changes (lazy upload).
  paletteLut: Uint8Array;
};

// Size of a whole image, in pixels.
export type ImageSize = {
  width: number;
  height: number;
};

// A rectangle of a larger image: top-left corner and size, in pixels, with y
// growing downwards (image convention).
export type Tile = {
  x: number;
  y: number;
  width: number;
  height: number;
};

// What a render returns, for the stats overlay.
export type RenderInfo = {
  // CPU time spent planning and submitting the frame, in milliseconds. The GPU
  // is still drawing at that point: see Renderer.idle().
  cpuMs: number;

  // Iterations the polynomial jump replaced.
  jumped: number;
};

// Interface common to all render backends.
// main.ts picks an implementation and only talks to this interface.
export interface Renderer {
  // Human-readable name shown in the overlay (e.g. "WebGPU", "WebGL2").
  readonly name: string;

  // Draws one frame for the given view state.
  render(view: ViewState): RenderInfo;

  // Resolves once the GPU has finished everything submitted so far.
  idle(): Promise<void>;

  // Adjusts the canvas's internal size. qualityScale < 1 reduces resolution
  // (fast render during interaction); 1 = full resolution.
  resize(qualityScale?: number): void;

  // Renders one tile of a `image`-sized picture of the view, off-screen, and
  // returns its pixels: tightly packed RGBA, rows from the top. The result is
  // exactly what those pixels would be in a single draw of the whole image, so
  // tiles can be assembled into pictures far larger than the screen — or than
  // the GPU's biggest texture (see export/exportImage.ts). The promise resolves
  // once the GPU has finished the tile.
  renderTile(view: ViewState, image: ImageSize, tile: Tile): Promise<Uint8Array>;
}
