// Shareable view state, carried in the URL hash (#x=…&y=…&s=…&cx=…&cy=…&p=…).
//
// Past 1e-1050 the camera has moved along the orbit (core/descent.ts). x, y and s
// are then its current, short coordinates, and three more fields say where that
// is: d the decades gained, r the rotation, n the iterations. Such a link shows
// the exact picture, but not the way back up.
//
// The centre is an exact hexadecimal fraction ("0x-0.870a3d…"), as long as the
// depth requires: about 830 digits per coordinate at 1e-1000. The view height s
// is a decimal, c and the palette index are plain numbers. Links written before
// 2.0 carry the centre as a pair of float64s ("hi_lo") and are still read. Pure
// functions, no DOM: main.ts reads and writes location.hash around them.

import type { BigComplex } from "./fixedPoint";
import { fixedFromHex, fixedFromNumber, fixedToHex, fixedToNumber } from "./fixedPoint";
import type { Depth } from "./depth";
import { MAX_PREPERIOD } from "./parameter";
import { formatLog2, parseLog2 } from "./magnitude";

// Which set, and for the Mandelbrot set the point c* where the camera has crossed
// over to a Julia set: m=1, and k its preperiod with cx, cy its first digits (all
// the others follow from its equation). k=0 for a point known by its digits only:
// cx and cy then hold them all.
export type CrossingState = { x: number; y: number; preperiod: number; point?: BigComplex };

// A camera that has been pushed forward along the orbit.
export type Pushed = { gained: Depth; angle: number; iterations: bigint };

export type SharedState = {
  center: BigComplex;
  log2Scale: number;
  cx: number;
  cy: number;
  palette: number;
  relief?: boolean;
  pushed?: Pushed | null;
  mandelbrot?: boolean;
  crossing?: CrossingState | null;
};

// What a hash yields. The camera part is mandatory; c and the palette are
// optional (null = "not in the link, keep the current one"); the relief is off unless
// the link says otherwise.
export type ParsedState = {
  center: BigComplex;
  log2Scale: number;
  c: { x: number; y: number } | null;
  palette: number | null;
  relief: boolean;
  pushed: Pushed | null;
  mandelbrot: boolean;
  crossing: CrossingState | null;
};

const HEX_PREFIX = "0x";

// Digits kept past the size of the view: 2^-48 of the view height.
const SPARE_BITS = 48;

// Longest depth or iteration count accepted from a link, in digits.
const MAX_COUNT_LENGTH = 1100;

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
  if (state.mandelbrot) {
    params.set("m", "1");
  }
  if (state.crossing) {
    params.set("k", String(state.crossing.preperiod));
  }
  const point = state.crossing?.point;
  if (point !== undefined) {
    params.set("cx", HEX_PREFIX + fixedToHex(point.x, point.bits));
    params.set("cy", HEX_PREFIX + fixedToHex(point.y, point.bits));
  } else {
    params.set("cx", String(state.crossing?.x ?? state.cx));
    params.set("cy", String(state.crossing?.y ?? state.cy));
  }
  params.set("p", String(state.palette));
  if (state.relief) {
    params.set("l", "1");
  }
  if (state.pushed) {
    const { gained, angle, iterations } = state.pushed;
    params.set("d", `${gained.whole}_${gained.part}`);
    params.set("r", String(angle));
    params.set("n", String(iterations));
  }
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

function parseCount(text: string | null): bigint | null {
  return text !== null && text.length <= MAX_COUNT_LENGTH && /^\d+$/.test(text)
    ? BigInt(text)
    : null;
}

// Null when the link does not mention a push; undefined when it does, badly.
function parsePushed(params: URLSearchParams): Pushed | null | undefined {
  if (!params.has("d")) {
    return null;
  }
  const [wholeText, partText] = (params.get("d") ?? "").split("_");
  const whole = parseCount(wholeText);
  const part = parseNumber(partText ?? null);
  const angle = parseNumber(params.get("r"));
  const iterations = parseCount(params.get("n"));
  if (
    whole === null ||
    iterations === null ||
    !(part >= 0 && part < 1) ||
    !Number.isFinite(angle)
  ) {
    return undefined;
  }
  return { gained: { whole, part }, angle, iterations };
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

// Two coordinates of different lengths, on one grid.
function pointOf(x: Coordinate, y: Coordinate): BigComplex {
  const bits = Math.max(x.bits, y.bits);
  return {
    x: x.value << BigInt(bits - x.bits),
    y: y.value << BigInt(bits - y.bits),
    bits,
  };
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
  const pushed = parsePushed(params);
  if (x === null || y === null || !Number.isFinite(log2Scale) || pushed === undefined) {
    return null;
  }
  const center = pointOf(x, y);

  const cx = parseNumber(params.get("cx"));
  const cy = parseNumber(params.get("cy"));
  const mandelbrot = params.get("m") === "1";
  let crossing: CrossingState | null = null;
  if (mandelbrot && pushed !== null) {
    // Deep in the Mandelbrot set the crossing is part of the camera.
    const preperiod = parseNumber(params.get("k"));
    if (!Number.isInteger(preperiod) || preperiod < 0 || preperiod > MAX_PREPERIOD) {
      return null;
    }
    if (preperiod === 0) {
      const digitsX = parseCoordinate(params.get("cx"));
      const digitsY = parseCoordinate(params.get("cy"));
      if (digitsX === null || digitsY === null) {
        return null;
      }
      const point = pointOf(digitsX, digitsY);
      crossing = {
        x: fixedToNumber(point.x, point.bits),
        y: fixedToNumber(point.y, point.bits),
        preperiod,
        point,
      };
    } else {
      crossing = { x: cx, y: cy, preperiod };
    }
    if (!(Math.hypot(crossing.x, crossing.y) < 3)) {
      return null;
    }
  }
  const c = !mandelbrot && Number.isFinite(cx) && Number.isFinite(cy) ? { x: cx, y: cy } : null;

  const p = parseNumber(params.get("p"));
  const palette = Number.isFinite(p) && p >= 0 && p < paletteCount ? Math.floor(p) : null;

  const relief = params.get("l") === "1";

  return { center, log2Scale, c, palette, relief, pushed, mandelbrot, crossing };
}
