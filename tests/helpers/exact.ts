// Ground truth for the numerical tests: z = z² + c iterated directly in fixed
// point, for one pixel, with none of the application's shortcuts. No reference
// orbit, no polynomial, and its own arithmetic.

import type { BigComplex } from "../../src/core/fixedPoint";

// Exact conversion, independent of src/core/fixedPoint.ts.
export function exactFixed(value: number, bits: number): bigint {
  // A float64 times 2^1074 is an integer.
  let integer = value;
  let exponent = 0;
  while (!Number.isInteger(integer)) {
    integer *= 2;
    exponent += 1;
  }
  return (BigInt(integer) << BigInt(bits)) >> BigInt(exponent);
}

// The same for the Mandelbrot set: z starts from 0 and c is the pixel. The centre
// is a value of c, the view 2^log2Scale high.
export function exactMandelbrotPixel(
  center: BigComplex,
  log2Scale: number,
  image: { width: number; height: number },
  px: number,
  py: number,
  maxIterations: number,
  bits: number,
): ExactPixel {
  const { width, height } = image;
  const shift = BigInt(bits - center.bits);
  const whole = Math.floor(log2Scale);
  const scale = exactFixed(2 ** (log2Scale - whole), 200) << BigInt(bits - 200);
  const place = (v: number): bigint => ((scale * BigInt(v)) / BigInt(2 * height)) >> BigInt(-whole);
  const cx = (center.x << shift) + (whole > 0 ? 0n : place(2 * px + 1 - width));
  const cy = (center.y << shift) + (whole > 0 ? 0n : place(height - 2 * py - 1));
  const down = BigInt(bits);
  const four = 4n << down;
  let x = 0n;
  let y = 0n;
  for (let n = 0; n < maxIterations; n++) {
    const xx = (x * x) >> down;
    const yy = (y * y) >> down;
    if (xx + yy > four) {
      const mag2 = Number((xx + yy) >> BigInt(bits - 60)) / 2 ** 60;
      return { escaped: true, count: n + 1 - Math.log2(0.5 * Math.log2(mag2)) };
    }
    y = ((2n * x * y) >> down) + cy;
    x = xx - yy + cx;
  }
  return { escaped: false, count: -1 };
}

export type ExactPixel = { escaped: boolean; count: number };

// Smooth iteration count of pixel (px, py) of a width × height image of the view
// of height 10^-depth around `center`.
export function exactPixel(
  center: BigComplex,
  depth: number,
  c: { x: number; y: number },
  image: { width: number; height: number },
  px: number,
  py: number,
  maxIterations: number,
  bits: number,
): ExactPixel {
  const { width, height } = image;
  const shift = BigInt(bits - center.bits);
  const scale = (1n << BigInt(bits)) / 10n ** BigInt(depth);
  let x = (center.x << shift) + (scale * BigInt(2 * px + 1 - width)) / BigInt(2 * height);
  let y = (center.y << shift) + (scale * BigInt(height - 2 * py - 1)) / BigInt(2 * height);
  const cx = exactFixed(c.x, bits);
  const cy = exactFixed(c.y, bits);
  const down = BigInt(bits);
  const four = 4n << down;
  for (let n = 0; n < maxIterations; n++) {
    const xx = (x * x) >> down;
    const yy = (y * y) >> down;
    if (xx + yy > four) {
      const mag2 = Number((xx + yy) >> BigInt(bits - 60)) / 2 ** 60;
      return { escaped: true, count: n + 1 - Math.log2(0.5 * Math.log2(mag2)) };
    }
    y = ((2n * x * y) >> down) + cy;
    x = xx - yy + cx;
  }
  return { escaped: false, count: -1 };
}
