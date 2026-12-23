// The parameter-plane part of julia.wgsl transcribed to JavaScript, one Math.fround
// per operation: the first polynomial, the ladder, the core loop and the plain one.

import type { FramePlan } from "../../src/core/planner";
import {
  FIRST_RUNG,
  ITERATION_SPLIT,
  RUNG_DEGREES,
  RUNG_STEP,
  RUNG_VEC4S,
} from "../../src/core/ladder";
import { JUMP_DEGREE } from "../../src/core/jump";

const f = Math.fround;
type V = [number, number];

const mul = (a: V, b: V): V => [
  f(f(a[0] * b[0]) - f(a[1] * b[1])),
  f(f(a[0] * b[1]) + f(a[1] * b[0])),
];
const add = (a: V, b: V): V => [f(a[0] + b[0]), f(a[1] + b[1])];
const scale = (a: V, s: number): V => [f(a[0] * s), f(a[1] * s)];
const norm2 = (a: V): number => f(f(a[0] * a[0]) + f(a[1] * a[1]));
const pow2 = (e: number): number => (e < -126 ? 0 : 2 ** Math.min(127, e));
const log2floor = (x: number): number => Math.floor(Math.log2(x));

const NEAR2 = 2 ** -8;

export type LadderPixel = {
  escaped: boolean;
  count: number; // from the pixel's starting point c
  rungs: number;
  plain: number;
  returns: number;
};

function inMainBody(c: V): boolean {
  const x = c[0] - 0.25;
  const yy = c[1] * c[1];
  const r = x * x + yy;
  const d = (c[0] + 1) * (c[0] + 1) + yy;
  return r * (r + x) < 0.25 * yy || d < 0.0625;
}

// (qx, qy): position of the pixel in the disc of the first polynomial. The plan must
// have a ladder.
export function shadeLadder(plan: FramePlan, qx: number, qy: number): LadderPixel {
  const { jump } = plan;
  const { data, kappa, core, scale: rungScale } = plan.ladder!;
  const q: V = [f(qx), f(qy)];
  const c = add([f(plan.cx), f(plan.cy)], scale(q, f(plan.parameterRadius)));
  const a = new Float32Array(jump.coefficients);
  let w: V = [a[2 * JUMP_DEGREE], a[2 * JUMP_DEGREE + 1]];
  for (let k = JUMP_DEGREE - 1; k >= 0; k--) {
    w = add(mul(w, q), [a[2 * k], a[2 * k + 1]]);
  }
  let e = jump.exponent;
  let count = 0;
  let work = 0;
  const seen = { rungs: 0, plain: 0, returns: 0 };
  const rungCount = data.length / (RUNG_VEC4S * 4);
  const interior = (): LadderPixel => ({ escaped: false, count: -1, ...seen });
  let C: V = [0, 0];
  let coreInterior = false;
  if (core !== null) {
    C = add([f(core.c.x), f(core.c.y)], mul(q, [f(core.slope.x), f(core.slope.y)]));
    coreInterior = inMainBody(C);
  }

  while (work < plan.budget) {
    let z = scale(w, pow2(e));
    let mag2 = norm2(z);
    if (mag2 >= NEAR2) {
      // Ordinary scale.
      while (work < plan.budget) {
        if (mag2 > 4) {
          return {
            escaped: true,
            count: jump.iterations + count + 1 - Math.log2(0.5 * Math.log2(mag2)),
            ...seen,
          };
        }
        if (mag2 < NEAR2) {
          break;
        }
        z = add(mul(z, z), c);
        mag2 = norm2(z);
        count += 1;
        work += 1;
        seen.plain += 1;
      }
      w = z;
      e = 0;
      continue;
    }

    // Close to 0.
    const m = log2floor(Math.max(Math.abs(w[0]), Math.abs(w[1]), 2 ** -126));
    w = scale(w, pow2(-m));
    e += m;
    if (core !== null) {
      const ue = e + core.unit.e;
      if (ue < 8) {
        const unit: V = [f(core.unit.x), f(core.unit.y)];
        let u = scale(mul(w, unit), pow2(ue));
        let size = norm2(u);
        if (size <= 4) {
          if (coreInterior) {
            return interior();
          }
          let turns = 0;
          while (size <= 4 && size >= NEAR2 && work < plan.budget) {
            u = add(mul(u, u), C);
            size = norm2(u);
            turns += 1;
            work += 1;
          }
          if (turns > 0) {
            seen.returns += turns;
            count += turns * core.period;
            // w = u / unit
            const n2 = norm2(unit);
            w = scale(mul(u, [unit[0], -unit[1]]), f(1 / n2));
            e = -core.unit.e;
            const again = log2floor(Math.max(Math.abs(w[0]), Math.abs(w[1]), 2 ** -126));
            w = scale(w, pow2(-again));
            e += again;
          }
        }
      }
    }
    // s = w² + κ R q, in units of 2^es, |s| < 2^top
    const es = Math.max(2 * e, kappa.e);
    const s = add(
      scale(mul(w, w), pow2(2 * e - es)),
      scale(mul([f(kappa.x), f(kappa.y)], q), pow2(kappa.e - es)),
    );
    const top = Math.ceil((log2floor(Math.max(norm2(s), 2 ** -120)) + 1) / 2) + es;
    const j = Math.max(0, Math.min(rungCount - 1, Math.floor((FIRST_RUNG - top) / RUNG_STEP)));
    const x = scale(s, pow2(es - FIRST_RUNG + RUNG_STEP * j));
    const at = j * RUNG_VEC4S * 4;
    let from = at + 4;
    const values = RUNG_DEGREES.map((degree) => {
      let p: V = [data[from + 2 * degree], data[from + 2 * degree + 1]];
      for (let k = degree - 1; k >= 0; k--) {
        p = add(mul(p, x), [data[from + 2 * k], data[from + 2 * k + 1]]);
      }
      from += 4 * Math.ceil((degree + 1) / 2);
      return p;
    });
    const r = scale(q, f(rungScale));
    w = values.reduceRight((sum, value) => add(value, mul(sum, r)));
    e = data[at + 2];
    count += data[at] * ITERATION_SPLIT + data[at + 1];
    work += 8;
    seen.rungs += 1;
  }
  return interior();
}
