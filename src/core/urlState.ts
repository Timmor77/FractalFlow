// Shareable view state, carried in the URL hash (#x=…&y=…&s=…&cx=…&cy=…&p=…).
//
// Past 1e-1050 the camera has moved along the orbit (core/descent.ts). x, y and s
// are then its current, short coordinates, and three more fields say where that
// is: d the decades gained, r the rotation, n the iterations, f the palette. Such a link
// shows the exact picture, but not the way back up.
//
// A camera inside small copies of the Mandelbrot set (core/level.ts) says which: v, for
// the last few, a point of each, its period and how many times it is entered in a row; and
// the sums over all of them in vd, vr, vf and vw, the iterations as a power of ten.
//
// The centre is an exact hexadecimal fraction ("0x-0.870a3d…"), as long as the
// depth requires: about 830 digits per coordinate at 1e-1000. The view height s
// is a decimal, c and the palette index are plain numbers. Links written before
// 2.0 carry the centre as a pair of float64s ("hi_lo") and are still read. Pure
// functions, no DOM: main.ts reads and writes location.hash around them.

import type { BigComplex } from "./fixedPoint";
import { fixedFromHex, fixedFromNumber, fixedToHex, fixedToNumber } from "./fixedPoint";
import type { Depth } from "./depth";
import type { Shed } from "./nest";
import { MAX_PREPERIOD } from "./parameter";
import { formatLog2, parseLog2 } from "./magnitude";

// Which set, and for the Mandelbrot set the point c* where the camera has crossed
// over to a Julia set: m=1, and k its preperiod with cx, cy its first digits (all
// the others follow from its equation). k=0 for a point known by its digits only:
// cx and cy then hold them all.
export type CrossingState = { x: number; y: number; preperiod: number; point?: BigComplex };

// A camera that has been pushed forward along the orbit.
export type Pushed = { gained: Depth; angle: number; iterations: bigint; phase?: number };

// A camera inside small copies, from the outside in. `isOpen`: there are more of them
// outside the first one.
export type Copies = {
  floors: { point: BigComplex; period: number; count: bigint }[];
  shed: Shed;
  isOpen: boolean;
};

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
  copies?: Copies | null;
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
  copies: Copies | null;
};

const HEX_PREFIX = "0x";

// Small copies a link says all about. The picture needs three.
const MAX_COPIES = 6;

// Digits kept past the size of the view: 2^-48 of the view height.
const SPARE_BITS = 48;

// Longest depth or iteration count accepted from a link, in digits.
const MAX_COUNT_LENGTH = 1100;

// Longest centre accepted from a link, in characters. Ten times what the zoom
// floor needs; without a limit a crafted link could stall the page.
const MAX_CENTER_LENGTH = 10_000;

// Longest period accepted for a small copy: its orbit is followed when the link opens.
const MAX_COPY_PERIOD = 2_000_000;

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
    const { gained, angle, iterations, phase } = state.pushed;
    params.set("d", formatDepth(gained));
    params.set("r", String(angle));
    params.set("n", String(iterations));
    if (phase !== undefined) {
      params.set("f", phase.toFixed(4));
    }
  }
  if (state.copies) {
    const { floors, shed, isOpen } = state.copies;
    const last = floors.slice(-MAX_COPIES);
    params.set(
      "v",
      last
        .map(
          ({ point, period, count }) =>
            `${fixedToHex(point.x, point.bits)}_${fixedToHex(point.y, point.bits)}_${period}_${count}`,
        )
        .join("~"),
    );
    if (isOpen || last.length < floors.length) {
      params.set("vo", "1");
    }
    params.set("vd", formatDepth(shed.gained));
    params.set("vr", String(shed.angle));
    params.set("vf", shed.phase.toFixed(4));
    params.set("vw", formatDepth(shed.worth));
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

function formatDepth({ whole, part }: Depth): string {
  return `${whole}_${part}`;
}

function parseDepthField(text: string | null): Depth | null {
  const [wholeText, partText] = (text ?? "").split("_");
  const whole = parseCount(wholeText);
  const part = parseNumber(partText ?? null);
  return whole !== null && part >= 0 && part < 1 ? { whole, part } : null;
}

// Null when the link does not mention any; undefined when it does, badly.
function parseCopies(params: URLSearchParams): Copies | null | undefined {
  const text = params.get("v");
  if (text === null) {
    return null;
  }
  const gained = parseDepthField(params.get("vd"));
  const worth = parseDepthField(params.get("vw"));
  const angle = parseNumber(params.get("vr"));
  const phase = parseNumber(params.get("vf"));
  const entries = text.split("~");
  if (
    gained === null ||
    worth === null ||
    !Number.isFinite(angle) ||
    !(phase >= 0 && phase <= 1) ||
    entries.length > MAX_COPIES
  ) {
    return undefined;
  }
  const floors: Copies["floors"] = [];
  for (const entry of entries) {
    const [x, y, periodText, countText] = entry.split("_");
    const px = x.length <= MAX_CENTER_LENGTH ? fixedFromHex(x) : null;
    const py = y !== undefined && y.length <= MAX_CENTER_LENGTH ? fixedFromHex(y) : null;
    const period = parseNumber(periodText ?? null);
    const count = parseCount(countText ?? null);
    if (
      px === null ||
      py === null ||
      count === null ||
      count === 0n ||
      !Number.isInteger(period) ||
      period < 2 ||
      period > MAX_COPY_PERIOD
    ) {
      return undefined;
    }
    floors.push({ point: pointOf(px, py), period, count });
  }
  return { floors, shed: { gained, angle, phase, worth }, isOpen: params.get("vo") === "1" };
}

// Null when the link does not mention a push; undefined when it does, badly.
function parsePushed(params: URLSearchParams): Pushed | null | undefined {
  if (!params.has("d")) {
    return null;
  }
  const gained = parseDepthField(params.get("d"));
  const angle = parseNumber(params.get("r"));
  const iterations = parseCount(params.get("n"));
  if (gained === null || iterations === null || !Number.isFinite(angle)) {
    return undefined;
  }
  const phase = parseNumber(params.get("f"));
  return { gained, angle, iterations, ...(phase >= 0 && phase <= 1 ? { phase } : {}) };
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
  const mandelbrot = params.get("m") === "1";
  const copies = mandelbrot ? parseCopies(params) : null;
  if (
    x === null ||
    y === null ||
    !Number.isFinite(log2Scale) ||
    pushed === undefined ||
    copies === undefined
  ) {
    return null;
  }
  const center = pointOf(x, y);

  const cx = parseNumber(params.get("cx"));
  const cy = parseNumber(params.get("cy"));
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

  return { center, log2Scale, c, palette, relief, pushed, mandelbrot, crossing, copies };
}
