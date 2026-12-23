// The scout as main.ts sees it: questions to the worker, answers as promises. Only the
// last question matters: a new one ends the work on those before.

import type { BigComplex } from "./fixedPoint";
import type { Nucleus } from "./nucleus";
import type { Find, ScoutRequest } from "./scout";
import type { ScoutAnswer, ScoutJob } from "./scout.worker";

export class ScoutClient {
  private worker: Worker | null = null;
  private pending: { id: number; resolve: (answer: ScoutAnswer) => void } | null = null;
  private lastId = 0;

  public scout(request: ScoutRequest): Promise<Find | null> {
    return this.ask({ kind: "scout", request }) as Promise<Find | null>;
  }

  public nearestCopy(request: ScoutRequest): Promise<Find | null> {
    return this.ask({ kind: "nearest", request }) as Promise<Find | null>;
  }

  public descend(request: ScoutRequest & { target: number }): Promise<BigComplex | null> {
    return this.ask({ kind: "descend", request }) as Promise<BigComplex | null>;
  }

  // Copies to build a chain from (core/chain.ts).
  public links(): Promise<Nucleus[] | null> {
    return this.ask({ kind: "links" }) as Promise<Nucleus[] | null>;
  }

  // Drops the question being worked on, if any: it is answered with null.
  public cancel(): void {
    if (this.pending !== null) {
      this.pending.resolve(null);
      this.pending = null;
      // The search does not listen while it runs.
      this.worker?.terminate();
      this.worker = null;
    }
  }

  private ask(job: ScoutJob): Promise<ScoutAnswer> {
    this.cancel();
    this.worker ??= this.start();
    const id = ++this.lastId;
    return new Promise((resolve) => {
      this.pending = { id, resolve };
      this.worker!.postMessage({ id, job });
    });
  }

  private start(): Worker {
    const worker = new Worker(new URL("./scout.worker.ts", import.meta.url), { type: "module" });
    worker.addEventListener(
      "message",
      ({ data }: MessageEvent<{ id: number; answer: ScoutAnswer }>) => {
        if (this.pending?.id === data.id) {
          const { resolve } = this.pending;
          this.pending = null;
          resolve(data.answer);
        }
      },
    );
    worker.addEventListener("error", (event) => {
      console.error("The search for a way down failed:", event.message);
      this.cancel();
    });
    return worker;
  }
}
