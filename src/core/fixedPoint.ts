// Fixed-point numbers of any precision, on top of the platform's BigInt.
//
// A value v with `bits` fractional bits stands for v · 2^-bits. That is all deep
// zoom needs: every quantity here (a view centre, a reference orbit) stays
// inside |z| <= 2, so the exponent never moves and only the number of
// fractional bits grows with the depth. Additions and shifts to the left are
// exact; a product of two b-bit values is exact on 2b bits until it is shifted
// back.
//
// Quantities that are tiny rather than precise (a view height of 1e-1000) are
// not fixed-point: they travel as a float64 times a power of two, "scaled".

// A point of the complex plane.
export type BigComplex = {
  x: bigint;
  y: bigint;
  bits: number;
};

// mantissa · 2^exponent, with a float64 mantissa and an integer exponent.
export type Scaled = {
  mantissa: number;
  exponent: number;
};

const float64 = new DataView(new ArrayBuffer(8));

// Splits a float64 into an integer and a power of two, exactly.
function decompose(value: number): { integer: bigint; exponent: number } {
  float64.setFloat64(0, value);
  const word = float64.getBigUint64(0);
  const biased = Number((word >> 52n) & 0x7ffn);
  const fraction = word & 0xfffffffffffffn;
  const integer = biased === 0 ? fraction : fraction | 0x10000000000000n;
  return {
    integer: word >> 63n === 1n ? -integer : integer,
    exponent: Math.max(biased, 1) - 1075,
  };
}

function shift(value: bigint, by: number): bigint {
  return by >= 0 ? value << BigInt(by) : value >> BigInt(-by);
}

// value · 2^exponent on a grid of 2^-bits: exact when the grid is fine enough,
// rounded down otherwise.
export function fixedFromScaled(value: number, exponent: number, bits: number): bigint {
  if (!Number.isFinite(value)) {
    throw new RangeError(`cannot represent ${value}`);
  }
  const parts = decompose(value);
  return shift(parts.integer, parts.exponent + exponent + bits);
}

export function fixedFromNumber(value: number, bits: number): bigint {
  return fixedFromScaled(value, 0, bits);
}

// Number of significant bits of |value|.
export function bitLength(value: bigint): number {
  const magnitude = value < 0n ? -value : value;
  if (magnitude === 0n) {
    return 0;
  }
  const hex = magnitude.toString(16);
  return hex.length * 4 - (Math.clz32(parseInt(hex[0], 16)) - 28);
}

// The value as a float64 mantissa and a power of two. Never underflows,
// whatever the magnitude.
export function fixedToScaled(value: bigint, bits: number): Scaled {
  // Keep 64 bits: Number() then rounds them once to 53.
  const dropped = Math.max(0, bitLength(value) - 64);
  return { mantissa: Number(value >> BigInt(dropped)), exponent: dropped - bits };
}

export function fixedToNumber(value: bigint, bits: number): number {
  const { mantissa, exponent } = fixedToScaled(value, bits);
  // In two steps: 2^exponent alone may underflow while the product does not.
  const half = Math.trunc(exponent / 2);
  return mantissa * 2 ** half * 2 ** (exponent - half);
}

// The same point on a grid of at least `bits` fractional bits. Exact.
export function withBits(point: BigComplex, bits: number): BigComplex {
  if (point.bits >= bits) {
    return point;
  }
  const by = BigInt(bits - point.bits);
  return { x: point.x << by, y: point.y << by, bits };
}

export function complexFromNumbers(x: number, y: number, bits = 128): BigComplex {
  return { x: fixedFromNumber(x, bits), y: fixedFromNumber(y, bits), bits };
}

// The displacement from b to a, in units of 2^log2Unit: two ordinary float64s,
// as long as the points are within a reasonable number of units of each other.
export function offsetInUnits(
  a: BigComplex,
  b: BigComplex,
  log2Unit: number,
): { x: number; y: number } {
  const bits = Math.max(a.bits, b.bits);
  const p = withBits(a, bits);
  const q = withBits(b, bits);
  const inUnits = (difference: bigint): number => {
    const { mantissa, exponent } = fixedToScaled(difference, bits);
    return mantissa === 0 ? 0 : mantissa * 2 ** (exponent - log2Unit);
  };
  return { x: inUnits(p.x - q.x), y: inUnits(p.y - q.y) };
}

// The point moved by (dx, dy) · 2^log2Unit, on a grid that resolves the move
// with room to spare.
export function translate(
  point: BigComplex,
  dx: number,
  dy: number,
  log2Unit: number,
  guardBits = 64,
): BigComplex {
  const whole = Math.floor(log2Unit);
  const unit = 2 ** (log2Unit - whole);
  const from = withBits(point, Math.max(0, Math.ceil(-log2Unit)) + guardBits);
  return {
    x: from.x + fixedFromScaled(dx * unit, whole, from.bits),
    y: from.y + fixedFromScaled(dy * unit, whole, from.bits),
    bits: from.bits,
  };
}

// --- Text ---
//
// Decimal for people and for other programs, hexadecimal for links: a binary
// fraction is exact in both, but four times shorter to convert in hex.

export function fixedToHex(value: bigint, bits: number): string {
  const digits = Math.ceil(bits / 4);
  const magnitude = (value < 0n ? -value : value) << BigInt(digits * 4 - bits);
  const text = magnitude.toString(16).padStart(digits + 1, "0");
  const whole = text.slice(0, text.length - digits);
  const fraction = text.slice(text.length - digits).replace(/0+$/, "");
  return `${value < 0n ? "-" : ""}${whole}${fraction === "" ? "" : `.${fraction}`}`;
}

// Inverse of fixedToHex. Null when the text is not a plain hexadecimal number.
export function fixedFromHex(text: string): { value: bigint; bits: number } | null {
  const match = /^(-?)([0-9a-f]+)(?:\.([0-9a-f]+))?$/.exec(text);
  if (match === null) {
    return null;
  }
  const [, sign, whole, fraction = ""] = match;
  const magnitude = BigInt(`0x${whole}${fraction}`);
  return { value: sign === "-" ? -magnitude : magnitude, bits: fraction.length * 4 };
}

// Reads a decimal such as "-0.52750311864…", rounded down to the grid.
export function fixedFromDecimal(text: string, bits: number): bigint {
  const match = /^([+-]?)(\d+)(?:\.(\d*))?$/.exec(text.trim());
  if (match === null) {
    throw new RangeError(`not a decimal number: ${text}`);
  }
  const [, sign, whole, fraction = ""] = match;
  const magnitude = (BigInt(whole + fraction) << BigInt(bits)) / 10n ** BigInt(fraction.length);
  return sign === "-" ? -magnitude : magnitude;
}

// Integer square root, needed by the inverse map z = ±sqrt(w - c). Newton's
// iteration with a precision that doubles at every step, so that only the last
// division is full length (the algorithm of Python's math.isqrt).
export function integerSqrt(value: bigint): bigint {
  if (value < 0n) {
    throw new RangeError("square root of a negative number");
  }
  if (value === 0n) {
    return 0n;
  }
  const half = (bitLength(value) - 1) >> 1;
  let root = 1n;
  let done = 0;
  for (let s = 31 - Math.clz32(half); s >= 0; s--) {
    const before = done;
    done = half >> s;
    root =
      (root << BigInt(done - before - 1)) + (value >> BigInt(2 * half - before - done + 1)) / root;
  }
  return root * root > value ? root - 1n : root;
}

// The square root of w with a non-negative real part, on the grid of w.
export function principalRoot(w: BigComplex): BigComplex {
  const bits = BigInt(w.bits);
  const modulus = integerSqrt(w.x * w.x + w.y * w.y);
  const ax = w.x < 0n ? -w.x : w.x;
  const s = integerSqrt(((modulus + ax) << bits) >> 1n);
  if (s === 0n) {
    return { x: 0n, y: 0n, bits: w.bits };
  }
  const t = (w.y << bits) / (2n * s);
  return w.x >= 0n
    ? { x: s, y: t, bits: w.bits }
    : { x: t < 0n ? -t : t, y: w.y < 0n ? -s : s, bits: w.bits };
}
