// Refinement at rest: more samples per pixel, once there is time for them.
//
// The sharp frame shown when the view settles has one sample per pixel. Close to
// the Julia set that is a lottery: a pixel holds detail far smaller than itself,
// and shows the colour of whichever point its centre hits. Redrawing the frame
// with a grid of samples per pixel replaces the lottery by an average.
//
// Each pass is a complete frame that replaces the previous one, so stopping at
// any point leaves a finished picture. Passes run only while the view is still,
// and only when the last one says the next will not hold the GPU for long.

import { MOTION_SAMPLES_MAX_MS, REFINEMENT_GRIDS, REFINEMENT_MAX_MS } from "./config";

export type RefinementHost = {
  // Draws the settled view with a grid × grid samples per pixel.
  draw(grid: number): void;
  // Resolves when the GPU is done.
  idle(): Promise<void>;
  // Time source (ms).
  now(): number;
};

export class Refinement {
  private readonly host: RefinementHost;
  private run = 0;
  // Time of a full-resolution frame with one sample per pixel, once measured.
  private perSampleMs = Infinity;

  constructor(host: RefinementHost) {
    this.host = host;
  }

  // Call when the view is about to change: no further pass will be drawn.
  public cancel(): void {
    this.run += 1;
  }

  // Side of the sample grid a full-resolution frame can afford in motion.
  public get motionGrid(): number {
    return this.perSampleMs * 4 <= MOTION_SAMPLES_MAX_MS ? 2 : 1;
  }

  // Call right after submitting the sharp frame.
  public async start(): Promise<void> {
    const run = ++this.run;
    let started = this.host.now();
    let samples = 1;
    for (const grid of REFINEMENT_GRIDS) {
      await this.host.idle();
      if (this.run !== run) {
        return;
      }
      this.perSampleMs = (this.host.now() - started) / samples;
      if (this.perSampleMs * grid * grid > REFINEMENT_MAX_MS) {
        return;
      }
      samples = grid * grid;
      started = this.host.now();
      this.host.draw(grid);
    }
  }
}
