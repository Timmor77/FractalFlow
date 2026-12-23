// How deep the camera is, without a limit.
//
// A view height is 10^-d. The logarithm d itself outgrows a float64 when the
// zoom is deep enough: at a googolplex, d has a hundred digits, and a float64
// would lose the last eighty-four of them, zoom position included. So d is an
// integer of any size plus a fraction.

export type Depth = {
  whole: bigint;
  part: number; // in [0, 1)
};

export const SURFACE: Depth = { whole: 0n, part: 0 };

const LOG10_2 = Math.log10(2);

export function depthFrom(whole: bigint, part: number): Depth {
  const carry = Math.floor(part);
  return { whole: whole + BigInt(carry), part: part - carry };
}

export function deeper(depth: Depth, decades: number): Depth {
  return depthFrom(depth.whole, depth.part + decades);
}

export function sumOfDepths(a: Depth, b: Depth, sign: 1n | -1n = 1n): Depth {
  return depthFrom(a.whole + sign * b.whole, a.part + Number(sign) * b.part);
}

// Depth of a view height given by its base-2 logarithm.
export function depthOfLog2(log2Scale: number): number {
  return -log2Scale * LOG10_2;
}

// As a float64: exact enough below 10^15, only an order of magnitude above, and
// Infinity past 10^308.
export function depthToNumber(depth: Depth): number {
  return Number(depth.whole) + depth.part;
}

function groupDigits(value: bigint): string {
  return value.toString().replace(/\B(?=(\d{3})+$)/g, ",");
}

// An integer that may be too long to be read in full: "36,067", "1.234·10^17",
// and "10^100 + 7" when what is left out is short enough to matter.
export function shortInteger(value: bigint): string {
  const digits = value.toString();
  if (digits.length <= 15) {
    return groupDigits(value);
  }
  const lead = digits.slice(0, 4).replace(/0+$/, "");
  const mantissa = lead.length > 1 ? `${lead[0]}.${lead.slice(1)}` : lead;
  const power = `10^${digits.length - 1}`;
  const text = mantissa === "1" ? power : `${mantissa}·${power}`;
  const rest = BigInt(digits.slice(lead.length));
  return rest > 0n && rest < 1_000_000n ? `${text} + ${groupDigits(rest)}` : text;
}

// The view height 10^-d (or, for a magnification, 10^+d), as compact as its size
// allows: "3.162e-7", "10^-1,234,567", "10^-(10^100)".
export function formatPowerOfTen(depth: Depth, sign: 1 | -1, digits = 3): string {
  // Rounding first: 41.9999999999 is 42.
  const { whole, part } = depthFrom(depth.whole, Math.round(depth.part * 1e9) / 1e9);
  if (whole < 1_000_000n && whole > -1_000_000n) {
    const log10 = sign * part;
    let exponent = BigInt(sign) * whole + BigInt(Math.floor(log10));
    let mantissa = (10 ** (log10 - Math.floor(log10))).toFixed(digits);
    if (mantissa.startsWith("10")) {
      exponent += 1n;
      mantissa = (1).toFixed(digits);
    }
    return `${mantissa}e${exponent >= 0n ? "+" : ""}${exponent}`;
  }
  const text = shortInteger(whole);
  const power = text.includes("^") ? `(${text})` : text;
  return `10^${sign < 0 ? "-" : ""}${power}`;
}

// Largest depth accepted from the user, in decimal digits of the depth itself:
// view heights down to 10^-(10^1000).
const MAX_DIGITS = 1000;

// Reads a depth typed by a person: "1000", "1,000,000", "1e6", "10^100",
// "googol". Null when it is not a positive integer of reasonable length.
export function parseDepth(text: string): bigint | null {
  const plain = text
    .trim()
    .toLowerCase()
    .replace(/[\s,_']/g, "");
  if (plain === "googol") {
    return 10n ** 100n;
  }
  // "10^100" is ten to the hundredth; "5e6" is five million.
  const power = /^10\^(\d+)$/.exec(plain);
  const scientific = /^(\d+)(?:e(\d+))?$/.exec(plain);
  if (power === null && scientific === null) {
    return null;
  }
  const mantissa = power === null ? scientific![1] : "1";
  const exponent = Number(power === null ? (scientific![2] ?? 0) : power[1]);
  if (exponent > MAX_DIGITS || mantissa.length > MAX_DIGITS) {
    return null;
  }
  const value = BigInt(mantissa) * 10n ** BigInt(exponent);
  return value > 0n && value.toString().length <= MAX_DIGITS + 1 ? value : null;
}
