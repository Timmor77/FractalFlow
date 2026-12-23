// Proving that a point never escapes.
//
// An escape-time loop has no way to recognise the interior of a filled Julia
// set: it runs such a pixel to the iteration cap, gives up, and paints it black
// on the strength of having waited. When z² + c has an attracting cycle there
// is a proof instead. Fatou: the cycle attracts the critical point 0, so
// iterating 0 finds it. Around one of its points a, look for a disc D(a, r) that
// the p-th iterate maps into itself:
//
//   |f^p(a + d) - f^p(a)| <= M_p,  M_0 = r,  M_{k+1} = 2|a_k| M_k + M_k²,
//
// and the disc is a trap as soon as M_p < r. An orbit that enters it stays
// bounded for ever. The shader then needs one distance test instead of the rest
// of its iteration budget, and black means "proved interior".

export type Trap = {
  x: number;
  y: number;
  // Radius of the certified disc, with a margin for float32 arithmetic.
  radius: number;
  period: number;
};

const SETTLE_ITERATIONS = 20_000;
const MAX_PERIOD = 64;

// Below this radius an orbit takes so long to reach the disc that the test
// costs more than it saves (c next to the boundary of the Mandelbrot set).
const MIN_RADIUS = 1e-5;

// Slack for rounding: float64 here (the cycle is not exact), float32 in the
// shader (its iterates and its distance test are off by a few 1e-7).
const FLOAT64_SLACK = 1e-12;
const FLOAT32_SLACK = 1e-6;

type Point = { x: number; y: number };

function step(z: Point, cx: number, cy: number): Point {
  return { x: z.x * z.x - z.y * z.y + cx, y: 2 * z.x * z.y + cy };
}

// True when f^p maps D(a, r) into itself, with every intermediate image inside
// the escape radius.
function isTrapped(a: Point, period: number, r: number, cx: number, cy: number): boolean {
  let z = a;
  let bound = r;
  for (let k = 0; k < period; k++) {
    const size = Math.hypot(z.x, z.y);
    if (size + bound > 2) {
      return false;
    }
    bound = 2 * size * bound + bound * bound + FLOAT32_SLACK;
    z = step(z, cx, cy);
  }
  return bound + Math.hypot(z.x - a.x, z.y - a.y) + FLOAT64_SLACK < r;
}

// The largest trap found around the attracting cycle of z² + c, or null when
// there is none: c outside the Mandelbrot set, or too close to its boundary.
export function findTrap(cx: number, cy: number): Trap | null {
  let z: Point = { x: 0, y: 0 };
  for (let i = 0; i < SETTLE_ITERATIONS; i++) {
    z = step(z, cx, cy);
    if (z.x * z.x + z.y * z.y > 4) {
      return null;
    }
  }

  let period = 0;
  let w = z;
  for (let k = 1; k <= MAX_PERIOD; k++) {
    w = step(w, cx, cy);
    if (Math.hypot(w.x - z.x, w.y - z.y) < 1e-10) {
      period = k;
      break;
    }
  }
  if (period === 0) {
    return null;
  }

  let best: Trap | null = null;
  for (let k = 0; k < period; k++) {
    // The admissible radii form an interval (r_min, r_max), r_min tiny: scan
    // down for a member, then bisect towards the upper end.
    let low = 0;
    for (let r = 1; r > MIN_RADIUS && low === 0; r *= 0.7) {
      if (isTrapped(z, period, r, cx, cy)) {
        low = r;
      }
    }
    if (low > 0) {
      let high = low / 0.7;
      for (let i = 0; i < 30; i++) {
        const middle = (low + high) / 2;
        if (isTrapped(z, period, middle, cx, cy)) {
          low = middle;
        } else {
          high = middle;
        }
      }
      if (best === null || low > best.radius) {
        best = { x: z.x, y: z.y, radius: low, period };
      }
    }
    z = step(z, cx, cy);
  }
  return best;
}
