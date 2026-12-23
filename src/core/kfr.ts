// Locations of the Mandelbrot set as other deep-zoom programs save them: the .kfr files
// of Kalles Fraktaler, which many of them read and write.
//
//   Re: -7.145519235131990488163335631423597550599502e-1
//   Im: 3.540207347648327221719984333721934753758406e-1
//   Zoom: 1.256030E13
//
// The zoom is that of a view 4 high.

import type { BigComplex } from "./fixedPoint";

export type Location = { center: BigComplex; log2Scale: number };

// Longest coordinate accepted, in characters: more than any view that can be drawn.
const MAX_LENGTH = 40_000;

const NUMBER = /^([+-]?)(\d*)\.?(\d*)(?:e([+-]?\d{1,7}))?$/i;

// Null when the text is not such a file.
export function parseKfr(text: string): Location | null {
  const field = (name: string): string | null =>
    new RegExp(`^\\s*${name}\\s*:\\s*(\\S+)\\s*$`, "im").exec(text)?.[1] ?? null;
  const zoom = NUMBER.exec(field("Zoom") ?? "");
  const [re, im] = [field("Re"), field("Im")];
  if (zoom === null || re === null || im === null) {
    return null;
  }
  const mantissa = Number(`${zoom[2] || "0"}.${zoom[3] || "0"}`);
  const log2Scale = 2 - Math.log2(mantissa) - Number(zoom[4] ?? 0) * Math.log2(10);
  if (!Number.isFinite(log2Scale) || zoom[1] === "-") {
    return null;
  }
  const bits = Math.max(64, Math.ceil(-log2Scale)) + 64;
  const [x, y] = [toFixed(re, bits), toFixed(im, bits)];
  return x === null || y === null ? null : { center: { x, y, bits }, log2Scale };
}

// A decimal with an exponent, rounded down to a grid of 2^-bits.
function toFixed(text: string, bits: number): bigint | null {
  const match = text.length > MAX_LENGTH ? null : NUMBER.exec(text);
  if (match === null || match[2] + match[3] === "") {
    return null;
  }
  const [, sign, whole, fraction, exponent] = match;
  const shift = Number(exponent ?? 0) - fraction.length;
  const digits = BigInt(whole + fraction) << BigInt(bits);
  if (Math.abs(shift) > MAX_LENGTH) {
    return null;
  }
  const magnitude = shift >= 0 ? digits * 10n ** BigInt(shift) : digits / 10n ** BigInt(-shift);
  return sign === "-" ? -magnitude : magnitude;
}
