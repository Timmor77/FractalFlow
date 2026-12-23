// julia.wgsl transcribed to JavaScript, one Math.fround per operation, so the
// whole chain (plan, uniforms, polynomial, f32 iteration) can be tested without
// a GPU. A GPU may contract multiply-adds and differ in the last bit; the real
// shaders are validated by scripts/gpu/ and /?validate.

import type { FramePlan } from "../../src/core/planner";
import { JUMP_DEGREE } from "../../src/core/jump";
import { shadeLadder } from "./ladderShader";

const f = Math.fround;

export type ShadedPixel = { escaped: boolean; count: number; proved: boolean };

export function shadePixel(
  plan: FramePlan,
  image: { width: number; height: number },
  px: number,
  py: number,
): ShadedPixel {
  const { width, height } = image;
  const x0 = f(f(px + 0.5 - f(0.5 * width)) / height);
  const y0 = f(f(py + 0.5 - f(0.5 * height)) / height);
  const sx = f(plan.stepX);
  const sy = f(plan.stepY);
  const qx = f(f(f(x0 * sx) - f(-y0 * sy)) + f(plan.offsetX));
  const qy = f(f(f(x0 * sy) + f(-y0 * sx)) + f(plan.offsetY));

  if (plan.ladder !== null) {
    const { escaped, count } = shadeLadder(plan, qx, qy);
    return { escaped, count, proved: false };
  }

  // In the parameter plane each pixel has its own c.
  const cx = f(f(plan.cx) + f(qx * f(plan.parameterRadius)));
  const cy = f(f(plan.cy) + f(qy * f(plan.parameterRadius)));

  const a = new Float32Array(plan.jump.coefficients);
  let x = a[2 * JUMP_DEGREE];
  let y = a[2 * JUMP_DEGREE + 1];
  for (let k = JUMP_DEGREE - 1; k >= 0; k--) {
    const re = f(f(f(x * qx) - f(y * qy)) + a[2 * k]);
    y = f(f(f(x * qy) + f(y * qx)) + a[2 * k + 1]);
    x = re;
  }
  x = f(x * 2 ** plan.jump.exponent);
  y = f(y * 2 ** plan.jump.exponent);

  for (let i = 0; i < plan.budget; i++) {
    const mag2 = f(f(x * x) + f(y * y));
    if (mag2 > 4) {
      return {
        escaped: true,
        count: plan.jump.iterations + i + 1 - Math.log2(0.5 * Math.log2(mag2)),
        proved: false,
      };
    }
    if (plan.trap !== null && Math.hypot(x - plan.trap.x, y - plan.trap.y) < plan.trap.radius) {
      return { escaped: false, count: -1, proved: true };
    }
    const re = f(f(f(x * x) - f(y * y)) + cx);
    y = f(f(f(2 * x) * y) + cy);
    x = re;
  }
  return { escaped: false, count: -1, proved: false };
}
