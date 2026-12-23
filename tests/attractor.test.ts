// The interior trap: a disc that provably never lets an orbit out.

import { describe, it, expect } from "vitest";
import { findTrap } from "../src/core/attractor";

describe("findTrap", () => {
  it.each([
    ["the disc", 0, 0, 1],
    ["the basilica", -1, 0, 2],
    ["the rabbit", -0.123, 0.745, 3],
    ["a fixed point", -0.5, 0.5, 1],
    ["period 4", -1.3, 0.02, 4],
  ])("finds the attracting cycle of %s", (_name, cx, cy, period) => {
    const trap = findTrap(cx, cy);
    expect(trap?.period).toBe(period);
    expect(trap?.radius).toBeGreaterThan(0.01);
  });

  it.each([
    ["outside the Mandelbrot set", -0.8, 0.156],
    ["just outside the cardioid", 0.285, 0.01],
    ["a dendrite", 0, 1],
    ["parabolic", 0.25, 0],
  ])("finds none %s", (_name, cx, cy) => {
    expect(findTrap(cx, cy)).toBeNull();
  });

  it("holds every orbit that starts in it", () => {
    for (const [cx, cy] of [
      [-0.123, 0.745],
      [-1, 0],
      [-1.3, 0.02],
    ]) {
      const trap = findTrap(cx, cy)!;
      for (let i = 0; i < 64; i++) {
        const angle = (2 * Math.PI * i) / 64;
        let x = trap.x + trap.radius * Math.cos(angle);
        let y = trap.y + trap.radius * Math.sin(angle);
        for (let n = 1; n <= 40 * trap.period; n++) {
          [x, y] = [x * x - y * y + cx, 2 * x * y + cy];
          if (n % trap.period === 0) {
            expect(Math.hypot(x - trap.x, y - trap.y)).toBeLessThan(trap.radius);
          }
        }
      }
    }
  });
});
