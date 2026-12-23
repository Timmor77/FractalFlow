// Constants shared by the orchestrator (main.ts) and the backends.
// Grouped here to avoid magic numbers scattered around.

// Default c parameter of the Julia set.
export const DEFAULT_C = { x: -0.8, y: 0.156 };

// --- The endless zoom ---
// The camera keeps its original coordinates down to a view height of about
// 1e-1050 (3500 bits): links then hold the whole centre, and the views validated
// against direct iteration in exact integers are drawn from it. Further down it is
// pushed forward along the orbit, again and again (core/descent.ts), and its
// coordinates stay short.
export const FIRST_PUSH_LOG2_SCALE = -3500;
export const NEXT_PUSH_LOG2_SCALE = -700;

// Zooming out, a push is undone when the view gets this large: the similarity
// behind it is still exact far below the rounding of the shaders.
export const POP_LOG2_SCALE = -72;

// --- The Mandelbrot set ---
// Views of the Mandelbrot set smaller than this (radius, log2) are drawn with the
// ladder of core/ladder.ts, which keeps every passage of an orbit close to 0 exact to
// the last float32 digit. Above, float32 is enough by itself, and a little faster.
export const LADDER_LOG2_RADIUS = -10;

// Deep enough, a view is the same as one of a Julia set, and the camera may cross over
// to it: below this height, or as soon as the two differ by less than this share of the
// view (both log2; see core/crossing.ts). It does so at 1e-1050, where its coordinates
// have grown long, or at once on the way to a depth that no digits can hold.
export const CROSSING_LOG2_SCALE = -36;
export const CROSSING_ERROR_LOG2 = -26;

// Where a zoom ends that a small copy keeps from crossing, all the way down: 1e-9000. (A
// copy that fills the view is entered long before: see below.)
export const PLANE_BOTTOM_LOG2_SCALE = -30_000;

// The camera enters a small copy of the set (core/level.ts) when its own coordinates have
// grown long, below FIRST_PUSH_LOG2_SCALE at first and NEXT_PUSH_LOG2_SCALE from then on,
// and the copy fills the view: height of the view in the unit of the copy (log2), and how
// far from its middle. It goes back out past LEAVE.
export const ENTER_LOG2_HEIGHT = [-16, 2.2] as const;
export const ENTER_RADIUS = 3;
export const LEAVE_LOG2_HEIGHT = 4;
export const LEAVE_RADIUS = 8;

// Where a zoom ends when the view shows no more detail, as it does around any
// point that is not on the Julia set. Below, there is only a flat colour.
export const DEAD_END_LOG2_SCALE = -3600;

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

// --- Relief ---
// Strength of the light when it is on: how steep a gradient of one iteration per pixel
// looks at 1080 lines.
export const RELIEF = 2.5;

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
