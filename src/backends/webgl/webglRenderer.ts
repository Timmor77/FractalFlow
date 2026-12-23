// WebGL2 render backend, for browsers without WebGPU.
//
// Same method and same depth as the WebGPU backend: the CPU plans the polynomial
// jump (core/planner.ts), the fragment shader evaluates it and finishes in plain
// f32. The two shaders are written to the same arithmetic, line by line; the
// /?validate page holds both to the same references.

import type { Renderer, ViewState, RenderInfo, ImageSize, Tile } from "../../core/types";
import type { FramePlan } from "../../core/planner";
import { describePlan, JumpPlanner } from "../../core/planner";
import { MAX_DPR } from "../../core/config";
import { RUNG_VEC4S } from "../../core/ladder";
import vertexShaderSource from "./julia.vert.glsl?raw";
import fragmentShaderSource from "./julia.frag.glsl?raw";

function createShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) {
    throw new Error("Failed to create shader");
  }
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`Shader compilation failed:\n${log}`);
  }
  return shader;
}

function createProgram(gl: WebGL2RenderingContext, fragmentSource: string): WebGLProgram {
  const vs = createShader(gl, gl.VERTEX_SHADER, vertexShaderSource);
  const fs = createShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
  const program = gl.createProgram();
  if (!program) {
    throw new Error("Failed to create WebGL program");
  }
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program);
    gl.deleteProgram(program);
    throw new Error(`Program linking failed:\n${log}`);
  }
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  return program;
}

function getUniform(
  gl: WebGL2RenderingContext,
  program: WebGLProgram,
  name: string,
): WebGLUniformLocation {
  const location = gl.getUniformLocation(program, name);
  if (location === null) {
    throw new Error(`Uniform not found: ${name}`);
  }
  return location;
}

// Rungs in a column of the ladder texture, as in the shader.
const LADDER_ROWS = 2048;

const UNIFORMS = [
  "resolution",
  "origin",
  "c",
  "parameterRadius",
  "parameterPlane",
  "jumpExponent",
  "kappa",
  "coreUnit",
  "corePeriod",
  "core",
  "rungs",
  "rungScale",
  "ladder",
  "offset",
  "step",
  "budget",
  "unrolled",
  "samples",
  "colorShift",
  "colorPhase",
  "colorBase",
  "levelCount",
  "levelUnit",
  "levelPeriod",
  "levelC",
  "levelRungs",
  "relief",
  "trap",
  "jump",
  "lut",
] as const;
type UniformName = (typeof UNIFORMS)[number];

export class WebGLRenderer implements Renderer {
  public readonly name = "WebGL2";

  private readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly lutTexture: WebGLTexture;

  private readonly planner = new JumpPlanner();

  // Last uploaded palette LUT: we only re-upload on change.
  private lastLut: Uint8Array | null = null;

  // The ladder of core/ladder.ts, one rung per row, re-uploaded on change too.
  private readonly ladderTexture: WebGLTexture;
  private lastLadder: Float32Array | null = null;

  // Off-screen target for renderTile (export), created on first use.
  private tileTarget: {
    framebuffer: WebGLFramebuffer;
    texture: WebGLTexture;
    size: number;
  } | null = null;

  private readonly u: Record<UniformName, WebGLUniformLocation>;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;

    // No preserveDrawingBuffer: the export renders into its own framebuffer
    // (renderTile), so nothing reads the canvas back after it was presented.
    const gl = canvas.getContext("webgl2");
    if (!gl) {
      throw new Error("WebGL2 is not supported by this browser");
    }
    this.gl = gl;
    this.program = createProgram(gl, fragmentShaderSource);

    // Two fullscreen triangles.
    const positionLocation = gl.getAttribLocation(this.program, "a_position");
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW,
    );
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.enableVertexAttribArray(positionLocation);
    gl.vertexAttribPointer(positionLocation, 2, gl.FLOAT, false, 0, 0);

    this.u = Object.fromEntries(
      UNIFORMS.map((name) => [name, getUniform(gl, this.program, `u_${name}`)]),
    ) as Record<UniformName, WebGLUniformLocation>;

    // Palette texture (256×1): horizontal wrap + linear filtering.
    this.lutTexture = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.lutTexture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    // Read with texelFetch only: float textures need no extension for that.
    this.ladderTexture = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.ladderTexture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    this.uploadLadder(new Float32Array(RUNG_VEC4S * 4));

    this.resize();
  }

  private uploadLadder(data: Float32Array): void {
    const gl = this.gl;
    const rung = RUNG_VEC4S * 4;
    const rows = data.length / rung;
    const columns = Math.ceil(rows / LADDER_ROWS);
    let texels = data;
    if (columns > 1) {
      texels = new Float32Array(columns * LADDER_ROWS * rung);
      for (let row = 0; row < rows; row++) {
        const at = (row % LADDER_ROWS) * columns + Math.floor(row / LADDER_ROWS);
        texels.set(data.subarray(row * rung, (row + 1) * rung), at * rung);
      }
    }
    const width = columns * RUNG_VEC4S;
    const height = texels.length / (4 * width);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.ladderTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, width, height, 0, gl.RGBA, gl.FLOAT, texels);
    gl.activeTexture(gl.TEXTURE0);
  }

  public render(view: ViewState): RenderInfo {
    const start = performance.now();
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    const plan = this.draw(view, this.canvas.width, this.canvas.height, 0, 0);
    return { cpuMs: performance.now() - start, ...describePlan(plan) };
  }

  // One tile of a larger image, as tightly packed RGBA rows from the top (see
  // Renderer.renderTile). Drawn into an off-screen framebuffer: the canvas is
  // not touched, and readPixels blocks until the GPU is done with the tile.
  // eslint-disable-next-line @typescript-eslint/require-await -- WebGL reads back synchronously
  public async renderTile(view: ViewState, image: ImageSize, tile: Tile): Promise<Uint8Array> {
    const gl = this.gl;
    const target = this.ensureTileTarget(Math.max(tile.width, tile.height));

    gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
    gl.viewport(0, 0, tile.width, tile.height);
    // GL counts rows from the bottom: the tile's lower-left corner in image
    // coordinates is what the shader adds to gl_FragCoord.
    this.draw(view, image.width, image.height, tile.x, image.height - tile.y - tile.height);

    const bottomUp = new Uint8Array(tile.width * tile.height * 4);
    gl.readPixels(0, 0, tile.width, tile.height, gl.RGBA, gl.UNSIGNED_BYTE, bottomUp);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    // After a context loss every call above does nothing, silently: the buffer is
    // still all zeros, and would end up in the picture as a black tile.
    if (gl.isContextLost()) {
      throw new Error("The graphics context was lost");
    }

    // Flip to image order (first row = top).
    const rowBytes = tile.width * 4;
    const pixels = new Uint8Array(bottomUp.length);
    for (let y = 0; y < tile.height; y++) {
      const from = (tile.height - 1 - y) * rowBytes;
      pixels.set(bottomUp.subarray(from, from + rowBytes), y * rowBytes);
    }
    return pixels;
  }

  private ensureTileTarget(size: number): {
    framebuffer: WebGLFramebuffer;
    texture: WebGLTexture;
    size: number;
  } {
    const gl = this.gl;
    if (this.tileTarget !== null && this.tileTarget.size >= size) {
      return this.tileTarget;
    }
    if (this.tileTarget !== null) {
      gl.deleteFramebuffer(this.tileTarget.framebuffer);
      gl.deleteTexture(this.tileTarget.texture);
    }
    const texture = gl.createTexture();
    const framebuffer = gl.createFramebuffer();
    // Unit 1: unit 0 belongs to the palette LUT.
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.activeTexture(gl.TEXTURE0);
    if (!complete) {
      throw new Error("WebGL2: could not create the off-screen export target");
    }
    this.tileTarget = { framebuffer, texture, size };
    return this.tileTarget;
  }

  // Sets the uniforms and draws into whatever framebuffer is bound.
  // (originX, originY): bottom-left pixel of the draw inside the image.
  private draw(
    view: ViewState,
    imageWidth: number,
    imageHeight: number,
    originX: number,
    originY: number,
  ): FramePlan {
    const gl = this.gl;
    const u = this.u;
    const plan = this.planner.plan(view, { width: imageWidth, height: imageHeight });
    const trap = plan.trap;

    gl.useProgram(this.program);
    gl.uniform2f(u.resolution, imageWidth, imageHeight);
    gl.uniform2f(u.origin, originX, originY);
    gl.uniform2f(u.c, plan.cx, plan.cy);
    gl.uniform1f(u.parameterRadius, plan.parameterRadius);
    gl.uniform1i(u.parameterPlane, plan.parameterPlane ? 1 : 0);
    gl.uniform1i(u.jumpExponent, plan.jump.exponent);
    const { ladder } = plan;
    gl.uniform1i(u.ladder, 2);
    gl.uniform1i(u.rungs, ladder?.count ?? 0);
    if (plan.rungs !== null && plan.rungs !== this.lastLadder) {
      this.uploadLadder(plan.rungs);
      this.lastLadder = plan.rungs;
    }
    if (ladder !== null) {
      const { kappa, core, scale } = ladder;
      gl.uniform1f(u.rungScale, scale);
      gl.uniform3f(u.kappa, kappa.x, kappa.y, kappa.e);
      gl.uniform1i(u.corePeriod, core?.period ?? 0);
      if (core !== null) {
        gl.uniform3f(u.coreUnit, core.unit.x, core.unit.y, core.unit.e);
        gl.uniform4f(u.core, core.c.x, core.c.y, core.slope.x, core.slope.y);
      }
    }
    gl.uniform2f(u.offset, plan.offsetX, plan.offsetY);
    gl.uniform2f(u.step, plan.stepX, plan.stepY);
    gl.uniform1i(u.budget, plan.budget);
    gl.uniform1i(u.unrolled, plan.unrolled ? 1 : 0);
    gl.uniform1i(u.samples, view.sampleGrid ?? 1);
    gl.uniform1f(u.colorShift, plan.colorShift);
    gl.uniform1f(u.colorPhase, plan.colorPhase);
    gl.uniform1f(u.colorBase, plan.colorBase);
    gl.uniform1i(u.levelCount, plan.levels.length);
    if (plan.levels.length > 0) {
      const { levels } = plan;
      gl.uniform3fv(
        u.levelUnit,
        levels.flatMap(({ unit }) => [unit.x, unit.y, unit.e]),
      );
      gl.uniform1iv(
        u.levelPeriod,
        levels.map(({ period }) => period),
      );
      gl.uniform2fv(
        u.levelC,
        levels.flatMap(({ c }) => [c.x, c.y]),
      );
      gl.uniform2iv(
        u.levelRungs,
        levels.flatMap(({ first, count }) => [first, count]),
      );
    }
    gl.uniform1f(u.relief, view.relief ?? 0);
    gl.uniform3f(u.trap, trap?.x ?? 0, trap?.y ?? 0, trap === null ? 0 : trap.radius ** 2);
    gl.uniform2fv(u.jump, new Float32Array(plan.jump.coefficients));

    // Palette: upload the LUT only when it changed, then bind on unit 0.
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.lutTexture);
    if (view.paletteLut !== this.lastLut) {
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        view.paletteLut.length / 4,
        1,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        view.paletteLut,
      );
      this.lastLut = view.paletteLut;
    }
    gl.uniform1i(this.u.lut, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    return plan;
  }

  // Resolves once the GPU has drawn what was submitted. WebGL2 has no callback
  // for that, only a fence to poll.
  public async idle(): Promise<void> {
    const gl = this.gl;
    const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (fence === null) {
      return;
    }
    gl.flush();
    while (gl.clientWaitSync(fence, 0, 0) === gl.TIMEOUT_EXPIRED) {
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    gl.deleteSync(fence);
  }

  // --- Benchmark harness helpers ---

  // Sets an exact backing-store size, bypassing the clientWidth·DPR logic of
  // resize(). Used to benchmark at a fixed resolution (e.g. 1920×1080).
  public setExactSize(width: number, height: number): void {
    this.canvas.width = width;
    this.canvas.height = height;
    this.gl.viewport(0, 0, width, height);
  }

  // Blocks until all submitted GL work has completed (frame timing).
  // gl.finish() alone is not reliably blocking under ANGLE/D3D11, so a 1×1
  // readPixels is used as well: it forces a full pipeline sync for a
  // negligible transfer cost.
  public finish(): void {
    const gl = this.gl;
    gl.finish();
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, this.syncPixel);
  }

  private readonly syncPixel = new Uint8Array(4);

  // Mean luma of the current framebuffer (sanity check: a silently-black
  // output would invalidate the benchmark numbers). Forces a sync — keep it
  // out of timed sections.
  public sampleMeanLuma(): number {
    const gl = this.gl;
    const w = this.canvas.width;
    const h = this.canvas.height;
    const pixels = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    let sum = 0;
    let count = 0;
    // Sparse sampling is plenty for a mean.
    for (let i = 0; i < pixels.length; i += 4 * 61) {
      sum += (pixels[i] + pixels[i + 1] + pixels[i + 2]) / 3;
      count++;
    }
    return count > 0 ? sum / count : 0;
  }

  public resize(qualityScale = 1): void {
    const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    const width = Math.max(1, Math.floor(this.canvas.clientWidth * dpr * qualityScale));
    const height = Math.max(1, Math.floor(this.canvas.clientHeight * dpr * qualityScale));
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
  }
}
