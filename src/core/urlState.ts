// Shareable view state, carried in the URL hash (#x=…&y=…&s=…&cx=…&cy=…&p=…).
//
// The centre is an exact hexadecimal fraction ("0x-0.870a3d…"), as long as the
// depth requires: about 830 digits per coordinate at 1e-1000. The view height s
// is a decimal, c and the palette index are plain numbers. Links written before
// 2.0 carry the centre as a pair of float64s ("hi_lo") and are still read. Pure
// functions, no DOM: main.ts reads and writes location.hash around them.

import type { BigComplex } from "./fixedPoint";
import { fixedFromHex, fixedFromNumber, fixedToHex } from "./fixedPoint";
import { formatLog2, parseLog2 } from "./magnitude";

export type SharedState = {
  center: BigComplex;
  log2Scale: number;
  cx: number;
  cy: number;
  palette: number;
};

// What a hash yields. The camera part is mandatory; c and the palette are
// optional (null = "not in the link, keep the current one").
export type ParsedState = {
  center: BigComplex;
  log2Scale: number;
  c: { x: number; y: number } | null;
  palette: number | null;
};

const HEX_PREFIX = "0x";

// Digits kept past the size of the view: 2^-48 of the view height.
const SPARE_BITS = 48;

// Longest centre accepted from a link, in characters. Ten times what the zoom
// floor needs; without a limit a crafted link could stall the page.
const MAX_CENTER_LENGTH = 10_000;

export function serializeState(state: SharedState): string {
  // Digits far below the view carry nothing. Cutting them moves the centre by
  // less than SPARE_BITS says, and always to the same place: opening a link and
  // copying it again gives the same link.
  const bits = Math.max(64, Math.ceil(-state.log2Scale) + SPARE_BITS);
  const cut = (value: bigint): string => {
    const extra = state.center.bits - bits;
    return extra > 0
      ? fixedToHex(value >> BigInt(extra), bits)
      : fixedToHex(value, state.center.bits);
  };

  const params = new URLSearchParams();
  params.set("x", HEX_PREFIX + cut(state.center.x));
  params.set("y", HEX_PREFIX + cut(state.center.y));
  params.set("s", formatLog2(state.log2Scale, 9));
  params.set("cx", String(state.cx));
  params.set("cy", String(state.cy));
  params.set("p", String(state.palette));
  return params.toString();
}

// Number("") and Number(null) are both 0: a missing or empty field must not
// silently become a valid zero.
function parseNumber(text: string | null): number {
  if (text === null || text.trim() === "") {
    return Number.NaN;
  }
  return Number(text);
}

type Coordinate = { value: bigint; bits: number };

function parseCoordinate(text: string | null): Coordinate | null {
  if (text === null || text.length > MAX_CENTER_LENGTH) {
    return null;
  }
  if (text.startsWith(HEX_PREFIX)) {
    return fixedFromHex(text.slice(HEX_PREFIX.length));
  }
  const parts = text.split("_");
  if (parts.length !== 2) {
    return null;
  }
  const hi = parseNumber(parts[0]);
  const lo = parseNumber(parts[1]);
  if (!Number.isFinite(hi) || !Number.isFinite(lo)) {
    return null;
  }
  // 256 bits hold the sum of the two words exactly in any link the application
  // could have written (view heights down to 1e-20).
  const bits = 256;
  return { value: fixedFromNumber(hi, bits) + fixedFromNumber(lo, bits), bits };
}

// Parses a hash (without the leading "#"). Returns null when the camera part
// is missing or malformed: the caller then keeps its current view.
export function parseState(raw: string, paletteCount: number): ParsedState | null {
  if (!raw) {
    return null;
  }
  const params = new URLSearchParams(raw);
  const x = parseCoordinate(params.get("x"));
  const y = parseCoordinate(params.get("y"));
  const log2Scale = parseLog2(params.get("s"));
  if (x === null || y === null || !Number.isFinite(log2Scale)) {
    return null;
  }
  const bits = Math.max(x.bits, y.bits);
  const center: BigComplex = {
    x: x.value << BigInt(bits - x.bits),
    y: y.value << BigInt(bits - y.bits),
    bits,
  };

  const cx = parseNumber(params.get("cx"));
  const cy = parseNumber(params.get("cy"));
  const c = Number.isFinite(cx) && Number.isFinite(cy) ? { x: cx, y: cy } : null;

  const p = parseNumber(params.get("p"));
  const palette = Number.isFinite(p) && p >= 0 && p < paletteCount ? Math.floor(p) : null;

  return { center, log2Scale, c, palette };
}
