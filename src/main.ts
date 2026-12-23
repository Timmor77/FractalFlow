// Application entry point.
//
// Role: create the canvas, pick the render backend (WebGPU if possible, else
// WebGL2) and wire the pieces together — camera, controls, panel, render loop,
// export, shareable URL. Each piece lives in its own module; this file only
// connects them.
//
// Opening the page with `?bench` runs the reproducible benchmark harness and
// `?validate` the WebGPU-vs-reference comparison (src/bench/) instead of the
// interactive app.

import "./style.css";

import { Viewport } from "./core/viewport";
import { MisiurewiczPoint } from "./core/parameter";
import { PlanePoint } from "./core/crossing";
import { chainTo, levelsOf } from "./core/chain";
import { ScoutClient } from "./core/scoutClient";
import { FrameLoop } from "./core/frameLoop";
import { Refinement } from "./core/refinement";
import { serializeState, parseState } from "./core/urlState";
import type { Copies } from "./core/urlState";
import { levelAt } from "./core/level";
import { turnBetween } from "./core/pace";
import type { Floor } from "./core/nest";
import { downloadBlob } from "./core/download";
import { parseKfr } from "./core/kfr";
import type { Renderer, ViewState } from "./core/types";
import {
  DEFAULT_C,
  EXPORT_SAMPLE_GRID,
  INTRO_DURATION_MS,
  INTRO_START_SCALE,
  RELIEF,
} from "./core/config";
import { attachControls, shouldIgnoreShortcut } from "./controls/controls";
import { exportPng } from "./export/exportImage";
import { exportSize } from "./export/tiles";
import { StatsOverlay } from "./ui/stats";
import { createControlPanel } from "./ui/panel";
import { PALETTES, DEFAULT_PALETTE, buildPaletteLut } from "./ui/palettes";
import { createToast } from "./ui/toast";
import { showFatalMessage } from "./ui/fatal";
import { WebGPURenderer } from "./backends/webgpu/webgpuRenderer";
import { WebGLRenderer } from "./backends/webgl/webglRenderer";

function makeCanvas(): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.id = "fractal-canvas";
  canvas.setAttribute("role", "img");
  canvas.setAttribute(
    "aria-label",
    "Julia or Mandelbrot set. Drag or use the arrow keys to pan, scroll or press plus and minus to zoom.",
  );
  return canvas;
}

// A lost GPU device or WebGL context freezes the image for good. The view is
// in the URL hash, so offering a reload brings the user back to it.
function onGpuLost(): void {
  showFatalMessage(
    "The graphics device was lost",
    "The browser or the driver reset the GPU, so the view can no longer be redrawn. " +
      "Reloading restores it where you left off.",
    true,
  );
}

// WebGPU first; WebGL2 as a fallback, with the same picture and the same depth.
// Returns the renderer together with the canvas it ended up drawing into.
async function createRenderer(
  app: HTMLElement,
): Promise<{ renderer: Renderer; canvas: HTMLCanvasElement }> {
  const canvas = makeCanvas();
  app.appendChild(canvas);
  try {
    return { renderer: await WebGPURenderer.create(canvas, onGpuLost), canvas };
  } catch (error) {
    console.warn("WebGPU unavailable, falling back to WebGL2:", error);
    // Start from a fresh element: a canvas that already handed out a "webgpu"
    // context returns null for "webgl2", which would turn a recoverable
    // WebGPU failure into "WebGL2 is not supported".
    const fresh = makeCanvas();
    canvas.replaceWith(fresh);
    const renderer = new WebGLRenderer(fresh);
    fresh.addEventListener("webglcontextlost", onGpuLost);
    return { renderer, canvas: fresh };
  }
}

async function startApp(): Promise<void> {
  const app = document.querySelector<HTMLDivElement>("#app");
  if (!app) {
    throw new Error("#app element not found");
  }
  app.innerHTML = "";

  const { renderer, canvas } = await createRenderer(app);
  const viewport = new Viewport();
  const stats = new StatsOverlay();
  const toast = createToast();

  // UI-driven state (the renderer knows nothing about it, it receives a ViewState).
  const currentC = { x: DEFAULT_C.x, y: DEFAULT_C.y }; // c parameter (picked on the map)
  let paletteIndex = DEFAULT_PALETTE; // selected colour palette
  let relief = false; // light on the picture

  // LUT of each palette, built once (stable references: the backend only
  // re-uploads the texture when the palette changes).
  const paletteLuts = PALETTES.map((palette) => buildPaletteLut(palette));

  // Builds the frame's view state from the camera + UI state.
  function buildView(sampleGrid = 1): ViewState {
    return {
      center: viewport.center,
      log2Scale: viewport.log2Scale,
      focus: viewport.focus,
      angle: viewport.angle,
      iterationsBefore: viewport.iterationsBefore,
      phase: viewport.phase,
      levels: viewport.levels,
      cx: viewport.parameter.x,
      cy: viewport.parameter.y,
      exactC: viewport.parameter,
      parameterPlane: viewport.inParameterPlane,
      paletteLut: paletteLuts[paletteIndex],
      relief: relief ? RELIEF : 0,
      sampleGrid,
    };
  }

  // --- Rendering ---
  // Once the view is still, it is redrawn with more samples per pixel.
  const refinement = new Refinement({
    draw: (grid) => renderer.render(buildView(grid)),
    idle: () => renderer.idle(),
    now: () => performance.now(),
  });

  // Whether the last frame was one smooth colour.
  let flat = false;

  // Draws one frame at the given fraction of the full resolution.
  function drawFrame(resolution: number): void {
    refinement.cancel();
    renderer.resize(resolution);
    const moving = loop.isMoving;
    const grid = moving && resolution === 1 ? refinement.motionGrid : 1;
    let info = renderer.render(buildView(grid));
    if (info.left !== null) {
      // The view is about what surrounds the copy the camera is in: it goes there too.
      const passage = viewport.goOutside(info.left);
      if (passage !== null) {
        const { hue } = renderer.render(buildView(grid));
        viewport.turnPalette(turnBetween(info.hue, hue, passage));
        info = renderer.render(buildView(grid));
      }
    }
    flat = info.flat;

    stats.update({
      backend: renderer.name,
      cpuMs: info.cpuMs,
      fps: loop.fps,
      skipped: viewport.iterationsBefore + BigInt(info.jumped),
      worth: viewport.copies.worth,
      copyPeriod: info.copy?.period ?? 0,
      copies: viewport.copies.count,
      center: viewport.isUnderway
        ? null
        : { x: viewport.getCenterXNumber(), y: viewport.getCenterYNumber() },
      depth: viewport.depth,
      angle: viewport.angle,
    });
    panel.setDepth(viewport.depth);
    panel.setDiving(viewport.isDiving);

    // Deep in the Mandelbrot set the camera goes on inside the copy that fills the view.
    if (viewport.shouldEnter(info.copy)) {
      const level = info.copy.level();
      if (level !== null) {
        viewport.enter(level);
      }
    }
  }

  // The view has come to rest: store it in the URL, then refine the picture.
  function onSettled(): void {
    updateHash();
    void refinement.start();
  }

  const loop = new FrameLoop({
    advance: (elapsedMs) => viewport.advance(elapsedMs),
    draw: drawFrame,
    settled: onSettled,
  });
  const requestRender = (): void => loop.requestRender();

  // --- Shareable state via the URL (#...) ---
  // Centre (exact at any depth), scale, c and palette: see
  // core/urlState.ts. Reloading = same view; "Copy link" shares it.
  function updateHash(): void {
    const state = serializeState({
      center: viewport.center,
      log2Scale: viewport.log2Scale,
      cx: currentC.x,
      cy: currentC.y,
      palette: paletteIndex,
      relief,
      pushed: viewport.pushed,
      mandelbrot: viewport.fractal === "mandelbrot",
      crossing: viewport.crossing,
      copies: viewport.copies.isEmpty
        ? null
        : {
            floors: viewport.copies.floors.map(({ level, count }) => ({ ...level, count })),
            shed: viewport.copies.shed,
            isOpen: viewport.copies.isOpen,
          },
    });
    // replaceState: updates the URL without pushing history or scrolling.
    history.replaceState(null, "", `#${state}`);
  }

  function loadStateFromHash(): boolean {
    const state = parseState(location.hash.slice(1), PALETTES.length);
    if (state === null) {
      return false;
    }
    // c and the palette are optional in a link: absent, the current ones stay.
    // c comes first: the camera follows the dynamics of its set.
    if (state.c !== null) {
      currentC.x = state.c.x;
      currentC.y = state.c.y;
      viewport.setParameter(state.c.x, state.c.y);
    }
    const { crossing, copies } = state;
    const floors = copies === null ? [] : floorsOf(copies.floors);
    if (floors === null) {
      return false;
    }
    viewport.fractal = state.mandelbrot ? "mandelbrot" : "julia";
    viewport.setView(
      state.center,
      state.log2Scale,
      state.pushed ?? undefined,
      crossing === null
        ? undefined
        : crossing.point !== undefined
          ? PlanePoint.fromDigits(crossing.point)
          : new MisiurewiczPoint(crossing.x, crossing.y, crossing.preperiod),
      copies === null ? undefined : { ...copies, floors },
    );
    relief = state.relief;
    if (state.palette !== null) {
      paletteIndex = state.palette;
    }
    return true;
  }

  // The small copies a link names, as levels. Null when one of them is not there.
  function floorsOf(named: Copies["floors"]): Floor[] | null {
    const floors: Floor[] = [];
    for (const { point, period, count } of named) {
      const level = levelAt(point, period);
      if (level === null) {
        return null;
      }
      floors.push({ level, count });
    }
    return floors;
  }

  async function copyLink(): Promise<void> {
    updateHash(); // make sure the URL reflects the current view before copying
    try {
      await navigator.clipboard.writeText(location.href);
      panel.flashCopied();
    } catch {
      // clipboard unavailable: the URL is in the address bar anyway.
    }
  }

  // --- Full-quality PNG export (tiled: see export/exportImage.ts) ---
  // The interactive loop is paused meanwhile: the export has the GPU to itself
  // and the view it captured cannot change under it.
  let exportAbort: AbortController | null = null;

  async function saveImage(): Promise<void> {
    if (exportAbort !== null) {
      return;
    }
    exportAbort = new AbortController();
    const { signal } = exportAbort;
    loop.pause();
    refinement.cancel();
    panel.setSaving(true);

    try {
      const aspect = canvas.clientWidth / canvas.clientHeight;
      const { width, height } = exportSize(panel.getExportSide(), aspect);
      const blob = await exportPng(renderer, buildView(EXPORT_SAMPLE_GRID), width, height, {
        onProgress: (fraction) => panel.setSaveProgress(fraction),
        signal,
      });
      downloadBlob(blob, `fractalflow-${width}x${height}-${Date.now()}.png`);
    } catch (error) {
      // Ask the signal, not the error: a lost GPU device also rejects with an
      // AbortError, and nobody cancelled anything then.
      if (!signal.aborted) {
        console.error("Image export failed:", error);
        toast.show("Image export failed — try a smaller size", 4000);
      }
    } finally {
      exportAbort = null;
      panel.setSaving(false);
      loop.resume();
    }
  }

  // --- Smooth zoom: wheel / pinch / keys move a target, the loop animates ---
  // The message is only shown when hitting the limit while zooming IN: blocked
  // at max zoom-out, we say nothing (it would be misleading).
  function applyZoomResult(result: "zoom" | "blocked", zoomingIn: boolean): void {
    if (zoomingIn && (flat || result === "blocked")) {
      toast.show("Nothing more to see here: aim at the edge of the set");
    }
    if (result === "blocked") {
      return;
    }
    loop.startAnimation();
  }

  function onWheel(
    mouseX: number,
    mouseY: number,
    rect: DOMRect,
    deltaY: number,
    pinch: boolean,
  ): void {
    applyZoomResult(viewport.nudgeZoom(mouseX, mouseY, rect, deltaY, pinch), deltaY < 0);
  }

  // Zoom by a factor around a screen point: touch pinch (two fingers spreading
  // => factor < 1 => zoom in) and the keyboard's plus / minus keys.
  function onZoomBy(midX: number, midY: number, rect: DOMRect, factor: number): void {
    applyZoomResult(viewport.nudgeZoomByFactor(midX, midY, rect, factor), factor < 1);
  }

  // --- Going deep on purpose: the dive, the small copies, the chosen depth ---
  // All aim at a point of the set, found in the current view: anywhere else there would
  // be nothing to see on the way. In the Mandelbrot set it takes a search, which at
  // great depth lasts seconds: a worker does it while the picture stays alive.
  const nothingHere = "Nothing to dive into here: move to the edge of the set";
  const aspectRatio = (): number => canvas.clientWidth / canvas.clientHeight;
  const scouts = new ScoutClient();
  viewport.scoutService = (request, done) => void scouts.scout(request).then(done);

  // Waits for a search made from the current view, unless the user moves on.
  async function search<T>(question: Promise<T | null>, use: (answer: T) => void): Promise<void> {
    const { center, log2Scale } = viewport;
    const slow = window.setTimeout(() => toast.show("Looking for a way down…", 60_000), 250);
    const answer = await question;
    clearTimeout(slow);
    toast.hide();
    if (viewport.center !== center || viewport.log2Scale !== log2Scale) {
      return;
    }
    if (answer === null) {
      toast.show(nothingHere);
      return;
    }
    use(answer);
    loop.startAnimation();
  }

  function toggleDive(): void {
    stopIntro?.();
    if (viewport.isDiving) {
      viewport.stopDive();
      requestRender();
    } else if (viewport.inParameterPlane) {
      const request = viewport.scoutRequest(aspectRatio());
      void search(scouts.scout(request), (find) => viewport.diveTo(find));
    } else if (viewport.startDive(aspectRatio())) {
      loop.startAnimation();
    } else {
      toast.show(nothingHere);
    }
  }

  function visitCopy(): void {
    stopIntro?.();
    if (viewport.fractal !== "mandelbrot") {
      return;
    }
    if (!viewport.inParameterPlane) {
      toast.show("No small copies this deep: the view is one of a Julia set now");
      return;
    }
    viewport.stopDive();
    const request = viewport.scoutRequest(aspectRatio());
    void search(scouts.nearestCopy(request), (find) => viewport.visit(find));
  }

  // To a small copy of the Mandelbrot set that fills the view at that depth, in others
  // like it.
  async function goToCopy(depth: bigint): Promise<void> {
    await search(scouts.links(), (links) => {
      const chain = chainTo(levelsOf(links), depth);
      if (chain !== null) {
        viewport.arriveInside(chain.floors, chain.log2Height);
      } else if (!viewport.goToDepth(depth, aspectRatio())) {
        toast.show(nothingHere);
      }
    });
  }

  function goToDepth(depth: bigint): void {
    stopIntro?.();
    if (viewport.fractal === "mandelbrot" && !viewport.isPlaneDepth(depth)) {
      viewport.stopDive();
      void goToCopy(depth);
      return;
    }
    if (viewport.isPlaneDepth(depth)) {
      const request = viewport.descentRequest(depth, aspectRatio());
      requestRender();
      void search(scouts.descend(request), (place) => viewport.arrive(place, request.target));
      return;
    }
    if (!viewport.goToDepth(depth, aspectRatio())) {
      toast.show(nothingHere);
    }
    requestRender();
  }

  function setRelief(on: boolean): void {
    relief = on;
    panel.setRelief(on);
    requestRender();
  }

  // Possibly resume a location from the URL (before building the panel).
  const restored = loadStateFromHash();

  // --- Control panel (palettes, c map, export, reset, link) ---
  const panel = createControlPanel({
    initialPalette: paletteIndex,
    initialC: currentC,
    initialFractal: viewport.fractal,
    onSelectFractal: (fractal) => {
      stopIntro?.();
      viewport.setFractal(fractal);
      requestRender();
    },
    onSelectPalette: (index) => {
      paletteIndex = index;
      requestRender();
    },
    onPickC: (cx, cy) => {
      currentC.x = cx;
      currentC.y = cy;
      if (viewport.setParameter(cx, cy)) {
        toast.show("Another set: back to the surface");
      }
      requestRender();
    },
    initialRelief: relief,
    onToggleRelief: () => setRelief(!relief),
    onPickDepth: goToDepth,
    onToggleDive: toggleDive,
    onVisitCopy: visitCopy,
    onSave: () => void saveImage(),
    onCancelSave: () => exportAbort?.abort(),
    onReset: () => {
      viewport.reset();
      requestRender();
    },
    onCopyLink: () => void copyLink(),
  });
  document.body.appendChild(panel.element);
  document.body.appendChild(panel.toggleElement);

  // --- Intro animation: the view gently eases into the default zoom ---
  let stopIntro: (() => void) | null = null;

  function runIntro(): void {
    const target = viewport.log2Scale; // default view (3.0)
    const from = Math.log2(INTRO_START_SCALE);
    const t0 = performance.now();
    let cancelled = false;

    // Any interaction ends the intro. The inertial zoom takes over from the
    // scale the intro had reached and eases to the camera's own target: the
    // default view, or wherever the user's first wheel notch pointed.
    const cancel = (): void => {
      cancelled = true;
      loop.startAnimation();
    };
    window.addEventListener("pointerdown", cancel, { once: true });
    window.addEventListener("wheel", cancel, { once: true, passive: true });
    window.addEventListener("keydown", cancel, { once: true });
    // Whatever moves the camera meanwhile (a link, the depth slider, a dive) sets
    // its own view: do not animate over it.
    stopIntro = cancel;

    const step = (now: number): void => {
      if (cancelled || loop.isPaused) {
        return; // the render loop (or an export) owns the camera from here
      }
      const p = Math.min(1, (now - t0) / INTRO_DURATION_MS);
      const eased = 1 - Math.pow(1 - p, 3); // easeOutCubic
      viewport.log2Scale = from + (target - from) * eased;
      drawFrame(1);
      if (p < 1) {
        requestAnimationFrame(step);
      } else {
        stopIntro = null;
        onSettled();
      }
    };
    requestAnimationFrame(step);
  }

  // --- Locations of other programs: a .kfr file dropped on the page ---
  async function openLocation(file: File): Promise<void> {
    const location = file.size < 1_000_000 ? parseKfr(await file.text()) : null;
    if (location === null) {
      toast.show("Not a location: drop a .kfr file, as saved by Kalles Fraktaler", 4000);
      return;
    }
    stopIntro?.();
    scouts.cancel();
    viewport.setFractal("mandelbrot");
    viewport.arrive(location.center, location.log2Scale);
    panel.setFractal("mandelbrot");
    requestRender();
  }
  window.addEventListener("dragover", (event) => event.preventDefault());
  window.addEventListener("drop", (event) => {
    event.preventDefault();
    const file = event.dataTransfer?.files[0];
    if (file !== undefined) {
      void openLocation(file);
    }
  });

  // --- Final wiring ---
  attachControls(canvas, viewport, requestRender, onWheel, onZoomBy);
  window.addEventListener("resize", requestRender);

  // Shortcuts: S saves the image, D dives, M goes to the next small copy of the
  // Mandelbrot set, L switches the light; Escape cancels a save or a search in progress
  // (ignored while typing or with Ctrl/Alt).
  window.addEventListener("keydown", (event) => {
    if (shouldIgnoreShortcut(event)) {
      return;
    }
    switch (event.key.toLowerCase()) {
      case "s":
        void saveImage();
        break;
      case "d":
        toggleDive();
        break;
      case "m":
        visitCopy();
        break;
      case "l":
        setRelief(!relief);
        break;
      case "escape":
        exportAbort?.abort();
        scouts.cancel();
        break;
    }
  });

  // Pasting a shared link into the address bar (or navigating history) reloads
  // the corresponding view without a page reload.
  window.addEventListener("hashchange", () => {
    stopIntro?.();
    if (loadStateFromHash()) {
      panel.setC(currentC.x, currentC.y);
      panel.setFractal(viewport.fractal);
      panel.setPalette(paletteIndex);
      panel.setRelief(relief);
      requestRender();
    }
  });

  // If resuming a shared location, show it directly; otherwise play the intro
  // (skipped for users who asked their system to reduce motion).
  if (restored || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    drawFrame(1);
    onSettled();
  } else {
    runIntro();
  }
}

// The dynamic imports keep the benchmark and validation pages out of the main
// chunk.
const params = new URLSearchParams(location.search);
if (params.has("bench")) {
  const { runBench } = await import("./bench/bench");
  await runBench();
} else if (params.has("validate")) {
  const { runValidation } = await import("./bench/validate");
  await runValidation();
} else {
  try {
    await startApp();
  } catch (error) {
    // Neither backend could start: say so instead of leaving a black page.
    console.error(error);
    showFatalMessage(
      "FractalFlow cannot start in this browser",
      "It needs WebGPU or WebGL2, and neither could be initialised. " +
        "Try a recent Chrome, Edge, Firefox or Safari with hardware acceleration enabled.",
    );
  }
}
