// The jump of core/jump.ts in the parameter plane: the first n iterations of a whole
// view of the Mandelbrot set in one polynomial of the pixel's position q.
//
// Each pixel iterates with its own c = c0 + R q, which adds R q at every step; for the
// rest, and for what makes it fast at any depth, see core/blob.ts.

import type { CriticalOrbit } from "./criticalOrbit";
import { follow } from "./blob";
import type { JumpPlan } from "./jump";
import { COLOR_FADE, COLOR_SIZE, JUMP_DEGREE, MAX_SHIFT } from "./jump";

// Where the polynomial is handed over to float32: at the last step where rounding it
// moves no pixel by more than this many pixels. Past a fold, or far from 0, the
// image may have become too small or too uneven for that.
const MAX_ROUNDING = 0.004;

export type ParameterRequest = {
  // log2 of the radius R of the disc around c0 that holds every pixel, the same
  // in pixels, and the radius of the view over that of the disc.
  log2Radius: number;
  radiusPixels: number;
  viewShare?: number;
};

export function planParameterJump(
  orbit: CriticalOrbit,
  { log2Radius, radiusPixels, viewShare = 1 }: ParameterRequest,
): JumpPlan {
  const image = follow(
    orbit,
    { degrees: [JUMP_DEGREE, -1, -1, -1], drift: { part: 0, k: 1 }, log2Radius },
    {
      tolerance: MAX_SHIFT / radiusPixels,
      enough: MAX_ROUNDING / radiusPixels,
      smallBelow: Math.log2(COLOR_SIZE / viewShare),
      smallFade: COLOR_FADE,
    },
  );
  const unit = 2 ** image.exponent;
  return {
    iterations: image.iterations,
    stop: image.stop === "return" ? "degree" : image.stop,
    coefficients: image.parts[0],
    exponent: image.exponent,
    shift: image.truncation * radiusPixels,
    oneToOne: !image.folded,
    error: image.error * unit,
    size: image.size * unit,
    colorOrigin: image.smallIterations,
  };
}
