// Constants shared by the orchestrator (main.ts) and the backends.
// Grouped here to avoid magic numbers scattered around.

// Default c parameter of the Julia set.
export const DEFAULT_C = { x: -0.8, y: 0.156 };

// Zoom floor: the deepest view height the release validates against arbitrary
// precision (validation/, scripts/gpu/). Nothing in the arithmetic stops here;
// the camera does, because the evidence does.
export const VALIDATED_DEPTH = 1000; // decimal digits: a view height of 1e-1000
export const VALIDATED_MIN_LOG2_SCALE = -VALIDATED_DEPTH * Math.log2(10);

// Iterations a pixel may run after the polynomial jump (core/jump.ts) before it
// is painted as interior. The depth does not enter: the jump has absorbed it. A
// c with an attracting cycle does not use this budget either, its interior
// being recognised (core/attractor.ts); it only matters for the pixels that
// linger next to the boundary.
export const ITERATION_BUDGET = 4000;

// --- Adaptive rendering: stay smooth during interaction ---
// GPU cost grows with (pixels × iterations). During a zoom/pan we reduce the
// RESOLUTION (fewer pixels), but each pixel keeps ALL of its iterations.
// This matters: capping iterations would paint not-yet-escaped areas black.
// By reducing resolution instead, every pixel is computed fully → correct
// colours, just blurrier. A full-resolution pass follows as soon as input stops.

// devicePixelRatio cap (cost grows with the square of the resolution).
export const MAX_DPR = 2;

// Resolution factor during interaction. This is a STARTING value: it then
// adapts to the actual frame rate (see main.ts). Higher = sharper in motion;
// it only drops if the GPU cannot keep up.
export const INTERACTIVE_RES_SCALE = 0.7;

// Bounds for the resolution adaptation during interaction.
export const INTERACTIVE_RES_MIN = 0.4; // floor when the GPU struggles
export const INTERACTIVE_RES_MAX = 1.0; // ceiling (full resolution)

// Per-frame time thresholds (ms) driving the adaptation:
// above SLOW we reduce resolution, below FAST we raise it back.
// These are floors, suited to displays faster than ~75 Hz. On a slower display
// no frame can ever beat FAST, so core/resolutionGovernor.ts widens both to a
// multiple of the display's own frame interval.
export const FRAME_SLOW_MS = 20; // < 50 fps -> lighten the load
export const FRAME_FAST_MS = 13; // > ~75 fps -> we can afford sharper

// Consecutive on-time frames required before each step back up.
export const RES_RAISE_AFTER_FRAMES = 4;

// Idle delay without input before the final sharp render pass (ms).
export const IDLE_DELAY_MS = 110;

// --- Refinement at rest ---
// Once the sharp frame is on screen, it is redrawn with more samples per pixel:
// detail finer than a pixel then averages out instead of turning into speckle.
// Each entry is the side of the sample grid (4 = 16 samples per pixel).
export const REFINEMENT_GRIDS = [2, 4] as const;

// A refinement pass expected to keep the GPU busy longer than this is skipped:
// the next input would have to wait for it.
export const REFINEMENT_MAX_MS = 150;

// In motion, four samples per pixel are used when they fit in this much GPU time
// (ms), which leaves most of a 120 Hz frame free.
export const MOTION_SAMPLES_MAX_MS = 5;

// --- Dive ---
// Zoom speed of the autopilot, in factors of ten per second.
export const DIVE_DECADES_PER_SECOND = 1;

// --- Image export ---
// Longest side (px) offered for the PNG export; the other side follows the
// screen's aspect ratio. The export is rendered in tiles and encoded as a
// stream (see export/exportImage.ts), so 16K is fine even though it is twice
// the largest texture a default WebGPU device can create.
export const EXPORT_SIZES = [
  { label: "4K", side: 3840 },
  { label: "8K", side: 7680 },
  { label: "16K", side: 15360 },
] as const;
export const DEFAULT_EXPORT_SIZE = 1; // 8K

// Side of an export tile (px). Small enough that one tile at the iteration cap
// stays far below a driver watchdog even on integrated graphics, large enough
// that the per-tile overhead (submission, readback) does not dominate.
export const EXPORT_TILE_SIZE = 512;

// Side of the sample grid of an exported pixel: 3 = 9 samples.
export const EXPORT_SAMPLE_GRID = 3;

// --- Intro animation ---
// On load, the view starts slightly zoomed out then eases into the default
// view. Purely cosmetic; cancelled on the first interaction.
export const INTRO_DURATION_MS = 1500;
export const INTRO_START_SCALE = 4.0; // the default view is 3.0 (max = 4.0)
