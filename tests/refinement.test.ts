// Refinement at rest: more samples per pixel, only while the view is still and
// only when the GPU can afford it.

import { describe, it, expect } from "vitest";
import { Refinement } from "../src/core/refinement";
import { REFINEMENT_GRIDS, REFINEMENT_MAX_MS } from "../src/core/config";

// A GPU that takes `msPerSample` per sample, on a clock of its own.
function fakeGpu(msPerSample: number) {
  let now = 0;
  let pending = msPerSample; // the sharp frame has just been submitted
  const drawn: number[] = [];
  let onIdle: (() => void) | null = null;
  return {
    drawn,
    whenIdle: (callback: () => void) => (onIdle = callback),
    host: {
      draw: (grid: number) => {
        drawn.push(grid);
        pending = msPerSample * grid * grid;
      },
      idle: () => {
        now += pending;
        pending = 0;
        onIdle?.();
        return Promise.resolve();
      },
      now: () => now,
    },
  };
}

describe("Refinement", () => {
  it("runs every pass on a fast GPU", async () => {
    const gpu = fakeGpu(1);
    await new Refinement(gpu.host).start();
    expect(gpu.drawn).toEqual([...REFINEMENT_GRIDS]);
  });

  it("stops before a pass that would hold the GPU too long", async () => {
    const gpu = fakeGpu(REFINEMENT_MAX_MS / 8); // 4 samples fit, 16 do not
    await new Refinement(gpu.host).start();
    expect(gpu.drawn).toEqual([2]);
  });

  it("supersamples in motion only on a GPU that has shown it can", async () => {
    const fast = new Refinement(fakeGpu(0.5).host);
    expect(fast.motionGrid).toBe(1); // nothing measured yet
    await fast.start();
    expect(fast.motionGrid).toBe(2);
    const slow = new Refinement(fakeGpu(8).host);
    await slow.start();
    expect(slow.motionGrid).toBe(1);
  });

  it("draws nothing once cancelled", async () => {
    const gpu = fakeGpu(1);
    const refinement = new Refinement(gpu.host);
    gpu.whenIdle(() => refinement.cancel());
    await refinement.start();
    expect(gpu.drawn).toEqual([]);
  });

  it("keeps a single run going when started twice", async () => {
    const gpu = fakeGpu(1);
    const refinement = new Refinement(gpu.host);
    await Promise.all([refinement.start(), refinement.start()]);
    expect(gpu.drawn).toEqual([...REFINEMENT_GRIDS]);
  });
});
