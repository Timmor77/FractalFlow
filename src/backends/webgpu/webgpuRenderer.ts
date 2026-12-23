// WebGPU render backend: the engine (engine.ts) behind a canvas.

import type { Renderer, ViewState, RenderInfo, ImageSize, Tile } from "../../core/types";
import { MAX_DPR } from "../../core/config";
import { WebGPUEngine } from "./engine";

export class WebGPURenderer implements Renderer {
  public readonly name = "WebGPU";
  public readonly engine: WebGPUEngine;

  private readonly canvas: HTMLCanvasElement;
  private readonly context: GPUCanvasContext;
  private lost = false;

  private constructor(canvas: HTMLCanvasElement, context: GPUCanvasContext, engine: WebGPUEngine) {
    this.canvas = canvas;
    this.context = context;
    this.engine = engine;
    void engine.device.lost.then(() => {
      this.lost = true;
    });
    this.resize();
  }

  // Async factory: WebGPU initializes asynchronously.
  // Throws if WebGPU is unavailable (the caller falls back to WebGL2).
  //
  // `onDeviceLost` is called if the GPU device disappears later (driver reset,
  // sleep, Windows TDR): nothing drawn after that point reaches the screen, so
  // the caller must tell the user instead of leaving a frozen image.
  public static async create(
    canvas: HTMLCanvasElement,
    onDeviceLost?: (message: string) => void,
  ): Promise<WebGPURenderer> {
    if (!navigator.gpu) {
      throw new Error("WebGPU is not supported by this browser");
    }

    // On dual-GPU laptops, explicitly request the high-performance GPU.
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
    if (!adapter) {
      throw new Error("No WebGPU adapter available");
    }

    const device = await adapter.requestDevice();

    void device.lost.then((info) => {
      if (info.reason !== "destroyed") {
        console.error(`WebGPU device lost (${info.reason}): ${info.message}. Reload the page.`);
        onDeviceLost?.(info.message);
      }
    });

    try {
      // Everything that can fail runs BEFORE the canvas is bound to WebGPU. A
      // canvas that has handed out a "webgpu" context can never give a
      // "webgl2" one afterwards, so failing later would break the fallback.
      const format = navigator.gpu.getPreferredCanvasFormat();
      const engine = await WebGPUEngine.create(device, format);

      const context = canvas.getContext("webgpu");
      if (!context) {
        throw new Error("Could not get a WebGPU context");
      }
      context.configure({ device, format, alphaMode: "opaque" });

      return new WebGPURenderer(canvas, context, engine);
    } catch (error) {
      device.destroy(); // reason "destroyed": does not trigger onDeviceLost
      throw error;
    }
  }

  public render(view: ViewState): RenderInfo {
    return this.engine.renderToTexture(
      view,
      this.context.getCurrentTexture().createView(),
      this.canvas.width,
      this.canvas.height,
    );
  }

  public async renderTile(view: ViewState, image: ImageSize, tile: Tile): Promise<Uint8Array> {
    try {
      return await this.engine.renderTile(view, image, tile);
    } catch (error) {
      // A lost device rejects the readback with an AbortError, which a caller
      // would take for the user cancelling.
      throw this.lost ? new Error("The graphics device was lost", { cause: error }) : error;
    }
  }

  public async idle(): Promise<void> {
    await this.engine.device.queue.onSubmittedWorkDone();
  }

  // Adjusts the canvas's internal resolution. qualityScale reduces resolution
  // during interaction to stay smooth (DPR capped).
  public resize(qualityScale = 1): void {
    const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    const width = Math.max(1, Math.floor(this.canvas.clientWidth * dpr * qualityScale));
    const height = Math.max(1, Math.floor(this.canvas.clientHeight * dpr * qualityScale));

    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
  }
}
