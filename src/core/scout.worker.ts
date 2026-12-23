// core/scout.ts in a thread of its own: finding the way down takes seconds at great
// depth, and the picture must not stop for it.

import type { BigComplex } from "./fixedPoint";
import type { Find, ScoutRequest } from "./scout";
import { descend, nearestCopy, scout } from "./scout";

export type ScoutJob =
  | { kind: "scout" | "nearest"; request: ScoutRequest }
  | { kind: "descend"; request: ScoutRequest & { target: number } };

export type ScoutAnswer = Find | BigComplex | null;

function run(job: ScoutJob): ScoutAnswer {
  switch (job.kind) {
    case "scout":
      return scout(job.request);
    case "nearest":
      return nearestCopy(job.request);
    case "descend":
      return descend(job.request);
  }
}

self.addEventListener("message", ({ data }: MessageEvent<{ id: number; job: ScoutJob }>) => {
  let answer: ScoutAnswer = null;
  try {
    answer = run(data.job);
  } catch (error) {
    // Nothing found is an answer; silence would leave the page waiting.
    console.error("The search for a way down failed:", error);
  }
  self.postMessage({ id: data.id, answer });
});
