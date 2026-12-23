// FractalFlow — CUDA Julia renderer using PERTURBATION (native, heavily optimized).
//
// Same algorithm as the version 1 WebGPU engine (src/bench/baseline/perturbation.wgsl;
// the browser has moved on since, see docs/depth-free-zoom.md), but native and
// massively parallel:
//   - the reference orbit is computed on the HOST in double-double (high
//     precision), which positions the reference correctly in deep zoom;
//   - it is uploaded RELATIVE to Z0 (D_n = Z_n - Z0), like the browser: the
//     rebasing step needs z - Z0, and forming it from absolute doubles caps the
//     usable depth at ~1e-13 (see computeReference);
//   - each pixel tracks its delta δ on the GPU in double (more precise than
//     the f32 of that engine, hence cleaner images);
//   - Zhuoran rebasing to handle glitches and stretch the reference.
//
// Two modes:
//   (default) renders a PNG image for a given view;
//   --bench   measures throughput (GIter/s, Mpix/s) at increasing zoom depths.
//
// Build:   nvcc -O3 julia.cu -o julia
// Example: ./julia --scale 3.0 --iter 500 --w 1600 --h 1600 --out ../artifacts/cuda.png

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <cmath>
#include <cuda_runtime.h>

#define STB_IMAGE_WRITE_IMPLEMENTATION
#include "stb_image_write.h"

// Checks the return code of a CUDA call and exits cleanly on error.
#define CUDA_CHECK(call)                                                        \
  do {                                                                          \
    cudaError_t err = (call);                                                   \
    if (err != cudaSuccess) {                                                   \
      fprintf(stderr, "CUDA error %s:%d: %s\n", __FILE__, __LINE__,             \
              cudaGetErrorString(err));                                         \
      exit(1);                                                                  \
    }                                                                           \
  } while (0)

// ============================================================================
// Host-side double-double arithmetic (reference orbit precision).
// Same spirit as src/bench/baseline/doubleDouble.ts.
// ============================================================================

struct dd {
  double hi, lo;
};

static inline dd two_sum(double a, double b) {
  double s = a + b;
  double bb = s - a;
  return { s, (a - (s - bb)) + (b - bb) };
}
static inline dd quick_two_sum(double a, double b) {
  double s = a + b;
  return { s, b - (s - a) };
}
static inline dd two_prod(double a, double b) {
  double p = a * b;
  double ca = 134217729.0 * a, ah = ca - (ca - a), al = a - ah;
  double cb = 134217729.0 * b, bh = cb - (cb - b), bl = b - bh;
  return { p, ((ah * bh - p) + ah * bl + al * bh) + al * bl };
}
static inline dd dd_from(double x) { return { x, 0.0 }; }
static inline double dd_to(dd a) { return a.hi + a.lo; }
static inline dd dd_add(dd a, dd b) {
  dd s = two_sum(a.hi, b.hi);
  return quick_two_sum(s.hi, s.lo + a.lo + b.lo);
}
static inline dd dd_addd(dd a, double b) {
  dd s = two_sum(a.hi, b);
  return quick_two_sum(s.hi, s.lo + a.lo);
}
static inline dd dd_sub(dd a, dd b) { return dd_add(a, { -b.hi, -b.lo }); }
static inline dd dd_mul(dd a, dd b) {
  dd p = two_prod(a.hi, b.hi);
  return quick_two_sum(p.hi, p.lo + (a.hi * b.lo + a.lo * b.hi));
}
static inline dd dd_div(dd a, dd b) {
  // Division via Newton correction (two passes suffice for DD precision).
  double q1 = a.hi / b.hi;
  dd r = dd_sub(a, dd_mul(b, dd_from(q1)));
  double q2 = r.hi / b.hi;
  r = dd_sub(r, dd_mul(b, dd_from(q2)));
  double q3 = r.hi / b.hi;
  dd q = quick_two_sum(q1, q2);
  return dd_addd(q, q3);
}

// Converts a decimal string (possibly with many digits) into a DD.
// Exact method: accumulate ALL the digits as a DD integer, then divide once by
// 10^(number of decimals). Avoids the error of repeatedly multiplying by 0.1
// (which is not representable).
static dd dd_from_string(const char* s) {
  int i = 0;
  bool neg = false;
  while (s[i] == ' ') i++;
  if (s[i] == '+' || s[i] == '-') { neg = (s[i] == '-'); i++; }

  dd val = dd_from(0.0);
  int fracDigits = 0;
  bool inFrac = false;
  for (; s[i]; i++) {
    if (s[i] == '.') { inFrac = true; continue; }
    if (s[i] < '0' || s[i] > '9') break;
    val = dd_addd(dd_mul(val, dd_from(10.0)), (double)(s[i] - '0'));
    if (inFrac) fracDigits++;
  }

  dd tenPow = dd_from(1.0);
  for (int k = 0; k < fracDigits; k++) tenPow = dd_mul(tenPow, dd_from(10.0));
  val = dd_div(val, tenPow);

  if (neg) { val.hi = -val.hi; val.lo = -val.lo; }
  return val;
}

// ============================================================================
// Reference orbit (host, DD). Same as src/bench/baseline/referenceOrbit.ts.
// Output: Dx[], Dy[] as double, RELATIVE to Z0 (D_n = Z_n - Z0, so D_0 = 0);
// returns the number of valid points.
//
// Relative, not absolute, for the same reason as the browser: the rebasing step
// needs z - Z0. Storing absolute Z_n would compute it as (Z_n + delta) - Z0,
// a subtraction of two order-one doubles that quantises the result on a grid of
// ~2e-16 and wipes out pixel offsets below a view scale of ~1e-13. The
// subtraction is done here in double-double, where it is exact, and rounded
// once; D_n + delta then keeps full relative precision however small it is.
// ============================================================================

static int computeReference(dd cx0, dd cy0, double jcx, double jcy, int maxIter,
                            double* Dx, double* Dy) {
  dd zx = cx0, zy = cy0;
  int len = 0;
  for (int i = 0; i < maxIter; i++) {
    Dx[i] = dd_to(dd_sub(zx, cx0));
    Dy[i] = dd_to(dd_sub(zy, cy0));
    len = i + 1;

    // Escape test on the absolute reference point. We always keep at least two
    // points (even when Z0 itself is outside the escape radius): the kernel
    // reads the successor of the point it just used, so a one-point orbit would
    // send it past the end of the buffer.
    double zf = dd_to(zx), zi = dd_to(zy);
    if (i > 0 && zf * zf + zi * zi > 4.0) break;

    dd zx2 = dd_mul(zx, zx);
    dd zy2 = dd_mul(zy, zy);
    dd xy = dd_mul(zx, zy);
    dd twoXy = { 2.0 * xy.hi, 2.0 * xy.lo };
    dd nx = dd_addd(dd_sub(zx2, zy2), jcx);  // Zx² - Zy² + cx
    dd ny = dd_addd(twoXy, jcy);             // 2·Zx·Zy + cy
    zx = nx;
    zy = ny;
  }
  return len;
}

// ============================================================================
// Device kernel: perturbation in double + rebasing. One thread per pixel.
// ============================================================================

// "Ice fractal" gradient (deep blue -> white -> gold -> black), same stops as
// the browser's default palette (src/ui/palettes.ts) so all three backends
// colour a given view identically. t wraps like the browser's repeat sampler.
__device__ static float3 palette(float t) {
  const float pos[6] = {0.0f, 0.16f, 0.42f, 0.6425f, 0.8575f, 1.0f};
  const float col[6][3] = {
      {0, 7, 100}, {32, 107, 203}, {237, 255, 255},
      {255, 170, 0}, {0, 2, 0}, {0, 7, 100},
  };
  t = t - floorf(t);
  for (int k = 0; k < 5; k++) {
    if (t <= pos[k + 1]) {
      float f = (t - pos[k]) / (pos[k + 1] - pos[k]);
      return make_float3((col[k][0] + (col[k + 1][0] - col[k][0]) * f) / 255.0f,
                         (col[k][1] + (col[k + 1][1] - col[k][1]) * f) / 255.0f,
                         (col[k][2] + (col[k + 1][2] - col[k][2]) * f) / 255.0f);
    }
  }
  return make_float3(0.0f, 7.0f / 255.0f, 100.0f / 255.0f);
}

// rawOut (optional): the smooth iteration count per pixel, before colouring,
// with INTERIOR_SENTINEL where the orbit never escapes. The validation harness
// compares that instead of RGB when it wants arithmetic differences separated
// from palette differences.
#define INTERIOR_SENTINEL (-1.0f)

__global__ static void renderKernel(unsigned char* out, float* rawOut, int W, int H,
                                     double scale, double aspect, int maxIter,
                                     double Z0x, double Z0y,
                                     const double* Dx, const double* Dy, int refLen) {
  int x = blockIdx.x * blockDim.x + threadIdx.x;
  int y = blockIdx.y * blockDim.y + threadIdx.y;
  if (x >= W || y >= H) return;

  // Initial δ = pixel offset from the centre. Image y (top->bottom) inverted.
  double uvx = (x + 0.5) / W;
  double uvy = (y + 0.5) / H;
  double dx = (uvx - 0.5) * aspect * scale;
  double dy = (0.5 - uvy) * scale;

  int m = 0, iter = 0;
  bool escaped = false;
  double zx = 0.0, zy = 0.0, mag2 = 0.0;

  while (iter < maxIter) {
    // z = Z[m] + δ, with Z[m] = Z0 + D[m]. Rebuilding Z[m] this way costs an
    // absolute error of ~1e-16, which only feeds the order-one product 2·Z·δ.
    double Zxm = Z0x + Dx[m], Zym = Z0y + Dy[m];
    zx = Zxm + dx;
    zy = Zym + dy;
    mag2 = zx * zx + zy * zy;
    if (mag2 > 4.0) { escaped = true; break; }

    // δ' = 2·Z·δ + δ²
    double ndx = 2.0 * (Zxm * dx - Zym * dy) + (dx * dx - dy * dy);
    double ndy = 2.0 * (Zxm * dy + Zym * dx) + 2.0 * dx * dy;
    dx = ndx;
    dy = ndy;
    m++;
    iter++;

    // Rebasing: restart from Z[0] when |z - Z0| < |δ| or at the end of the
    // reference. The new delta is z - Z0 = D[m] + δ, a sum of two offsets that
    // are both small exactly when the pixel orbit is near the reference.
    // min(): a reference that escapes on its first step leaves m == refLen here.
    int mNext = min(m, refLen - 1);
    double fx = Dx[mNext] + dx, fy = Dy[mNext] + dy;
    if ((fx * fx + fy * fy) < (dx * dx + dy * dy) || m >= refLen - 1) {
      dx = fx;
      dy = fy;
      m = 0;
    }
  }

  unsigned char* px = out + (size_t)(y * W + x) * 3;
  if (!escaped) {
    px[0] = 0; px[1] = 0; px[2] = 0;
    if (rawOut) rawOut[y * W + x] = INTERIOR_SENTINEL;
    return;
  }

  // Smooth colouring, identical to the browser backends.
  float nu = log2f(0.5f * log2f((float)mag2));
  float si = (float)iter + 1.0f - nu;
  if (rawOut) rawOut[y * W + x] = si;
  // Log-damped colour density. A linear t = si * 0.02 cycles the palette
  // several times per pixel wherever the set fills the frame (neighbouring
  // pixels differ by hundreds of iterations), dissolving detail into grey
  // speckle. The log keeps band width constant per iteration *ratio*; its
  // slope at 0 equals the old 0.02 (5.545 = 0.02 * 400 / ln 2), so shallow
  // views are unchanged.
  float t = 5.545f * log2f(1.0f + si / 400.0f);
  float3 c = palette(t);
  px[0] = (unsigned char)fminf(255.0f, fmaxf(0.0f, c.x * 255.0f));
  px[1] = (unsigned char)fminf(255.0f, fmaxf(0.0f, c.y * 255.0f));
  px[2] = (unsigned char)fminf(255.0f, fmaxf(0.0f, c.z * 255.0f));
}

// ============================================================================
// Host orchestration.
// ============================================================================

// Renders one view and returns the GPU time (ms). Uses the provided buffers.
static float renderView(unsigned char* dOut, float* dRaw, int W, int H, dd cx, dd cy,
                        double jcx, double jcy, double scale, int maxIter,
                        double* hZx, double* hZy, double* dZx, double* dZy) {
  int refLen = computeReference(cx, cy, jcx, jcy, maxIter, hZx, hZy);
  CUDA_CHECK(cudaMemcpy(dZx, hZx, refLen * sizeof(double), cudaMemcpyHostToDevice));
  CUDA_CHECK(cudaMemcpy(dZy, hZy, refLen * sizeof(double), cudaMemcpyHostToDevice));

  dim3 block(16, 16);
  dim3 grid((W + block.x - 1) / block.x, (H + block.y - 1) / block.y);

  cudaEvent_t t0, t1;
  CUDA_CHECK(cudaEventCreate(&t0));
  CUDA_CHECK(cudaEventCreate(&t1));
  CUDA_CHECK(cudaEventRecord(t0));
  renderKernel<<<grid, block>>>(dOut, dRaw, W, H, scale, (double)W / H, maxIter,
                                dd_to(cx), dd_to(cy), dZx, dZy, refLen);
  CUDA_CHECK(cudaEventRecord(t1));
  CUDA_CHECK(cudaEventSynchronize(t1));
  CUDA_CHECK(cudaGetLastError());

  float ms = 0.0f;
  CUDA_CHECK(cudaEventElapsedTime(&ms, t0, t1));
  cudaEventDestroy(t0);
  cudaEventDestroy(t1);
  return ms;
}

static const char* argStr(int argc, char** argv, const char* key, const char* def) {
  for (int i = 1; i < argc - 1; i++)
    if (strcmp(argv[i], key) == 0) return argv[i + 1];
  return def;
}
static double argNum(int argc, char** argv, const char* key, double def) {
  const char* s = argStr(argc, argv, key, nullptr);
  return s ? atof(s) : def;
}
static bool argFlag(int argc, char** argv, const char* key) {
  for (int i = 1; i < argc; i++)
    if (strcmp(argv[i], key) == 0) return true;
  return false;
}

// Rejects sizes the kernel cannot run with (atof turns a typo into 0, which
// would otherwise surface as a division by zero or an empty allocation).
static void requirePositive(const char* name, double value) {
  if (!(value > 0.0)) {
    fprintf(stderr, "invalid %s: must be a positive number\n", name);
    exit(1);
  }
}

// Benchmark mode: throughput at increasing depths. Writes a CSV.
static void runBenchmark(int argc, char** argv) {
  int W = (int)argNum(argc, argv, "--w", 1920);
  int H = (int)argNum(argc, argv, "--h", 1080);
  double jcx = argNum(argc, argv, "--cre", -0.8);
  double jcy = argNum(argc, argv, "--cim", 0.156);
  // Boundary centre for long orbits (realistic deep-zoom scenario).
  dd cx = dd_from_string(argStr(argc, argv, "--re", "0.76"));
  dd cy = dd_from_string(argStr(argc, argv, "--im", "0.24"));
  requirePositive("--w", W);
  requirePositive("--h", H);

  // Open the output first: a benchmark that cannot be saved is not worth the
  // minutes it takes. Binary mode so Windows writes LF like everyone else (the
  // repository stores LF, and the report's manifest hashes these files).
  const char* csvPath = argStr(argc, argv, "--out", "../artifacts/cuda_bench.csv");
  FILE* csv = fopen(csvPath, "wb");
  if (!csv) { fprintf(stderr, "cannot write %s\n", csvPath); exit(1); }
  fprintf(csv, "scale,maxIter,ms,GIterPerSec,MpixPerSec\n");

  double* hZx = (double*)malloc(sizeof(double) * 200000);
  double* hZy = (double*)malloc(sizeof(double) * 200000);
  double *dZx, *dZy;
  unsigned char* dOut;
  CUDA_CHECK(cudaMalloc(&dZx, sizeof(double) * 200000));
  CUDA_CHECK(cudaMalloc(&dZy, sizeof(double) * 200000));
  CUDA_CHECK(cudaMalloc(&dOut, (size_t)W * H * 3));

  printf("Benchmark %dx%d, c=%.4f%+.4fi (RTX / CUDA)\n", W, H, jcx, jcy);
  printf("%-12s %8s %9s %11s %11s\n", "scale", "iter", "ms", "GIter/s", "Mpix/s");

  double scale = 3.0;
  for (int level = 0; level <= 24; level += 2) {
    int maxIter = 300 + level * 400;  // deeper zoom needs more iterations
    // Cap at the version 1 browser engine's iteration limit, so the
    // per-pixel work — hence Mpix/s — stays comparable across backends.
    if (maxIter > 4000) maxIter = 4000;
    // Warm-up (JIT compile, caches) then measure the mean of 3 renders.
    renderView(dOut, nullptr, W, H, cx, cy, jcx, jcy, scale, maxIter, hZx, hZy, dZx, dZy);
    float ms = 0.0f;
    for (int r = 0; r < 3; r++)
      ms += renderView(dOut, nullptr, W, H, cx, cy, jcx, jcy, scale, maxIter, hZx, hZy, dZx, dZy);
    ms /= 3.0f;

    double pixels = (double)W * H;
    double giter = (pixels * maxIter) / (ms * 1e-3) / 1e9;  // upper bound (max iterations)
    double mpix = pixels / (ms * 1e-3) / 1e6;
    printf("%-12.2e %8d %9.2f %11.2f %11.1f\n", scale, maxIter, ms, giter, mpix);
    fprintf(csv, "%.6e,%d,%.3f,%.3f,%.1f\n", scale, maxIter, ms, giter, mpix);

    scale *= 0.1;  // one step deeper
  }

  fclose(csv);
  printf("CSV -> %s\n", csvPath);
  free(hZx); free(hZy);
  cudaFree(dZx); cudaFree(dZy); cudaFree(dOut);
}

// Render mode: one PNG image.
static void runRender(int argc, char** argv) {
  int W = (int)argNum(argc, argv, "--w", 1600);
  int H = (int)argNum(argc, argv, "--h", 1600);
  int maxIter = (int)argNum(argc, argv, "--iter", 500);
  double jcx = argNum(argc, argv, "--cre", -0.8);
  double jcy = argNum(argc, argv, "--cim", 0.156);
  double scale = argNum(argc, argv, "--scale", 3.0);
  dd cx = dd_from_string(argStr(argc, argv, "--re", "0.0"));
  dd cy = dd_from_string(argStr(argc, argv, "--im", "0.0"));
  const char* out = argStr(argc, argv, "--out", "../artifacts/cuda.png");
  // --raw: also dump the smooth iteration count as W*H little-endian float32,
  // for a comparison that owes nothing to the palette (see scripts/validate_release.py).
  const char* rawPath = argStr(argc, argv, "--raw", nullptr);
  requirePositive("--w", W);
  requirePositive("--h", H);
  requirePositive("--iter", maxIter);
  requirePositive("--scale", scale);

  double* hZx = (double*)malloc(sizeof(double) * maxIter);
  double* hZy = (double*)malloc(sizeof(double) * maxIter);
  double *dZx, *dZy;
  unsigned char* dOut;
  float* dRaw = nullptr;
  CUDA_CHECK(cudaMalloc(&dZx, sizeof(double) * maxIter));
  CUDA_CHECK(cudaMalloc(&dZy, sizeof(double) * maxIter));
  CUDA_CHECK(cudaMalloc(&dOut, (size_t)W * H * 3));
  if (rawPath) CUDA_CHECK(cudaMalloc(&dRaw, (size_t)W * H * sizeof(float)));

  float ms = renderView(dOut, dRaw, W, H, cx, cy, jcx, jcy, scale, maxIter, hZx, hZy, dZx, dZy);

  unsigned char* hOut = (unsigned char*)malloc((size_t)W * H * 3);
  CUDA_CHECK(cudaMemcpy(hOut, dOut, (size_t)W * H * 3, cudaMemcpyDeviceToHost));
  // stbi returns 0 on failure (missing directory, read-only path): without
  // this check the run would report success and leave no image behind.
  if (!stbi_write_png(out, W, H, 3, hOut, W * 3)) {
    fprintf(stderr, "cannot write %s\n", out);
    exit(1);
  }

  if (rawPath) {
    float* hRaw = (float*)malloc((size_t)W * H * sizeof(float));
    CUDA_CHECK(cudaMemcpy(hRaw, dRaw, (size_t)W * H * sizeof(float), cudaMemcpyDeviceToHost));
    FILE* rawFile = fopen(rawPath, "wb");
    if (!rawFile) { fprintf(stderr, "cannot write %s\n", rawPath); exit(1); }
    fwrite(hRaw, sizeof(float), (size_t)W * H, rawFile);
    fclose(rawFile);
    printf("Raw escape times -> %s\n", rawPath);
    free(hRaw);
    cudaFree(dRaw);
  }

  printf("Rendered %dx%d, scale=%.3e, iter=%d in %.2f ms -> %s\n", W, H, scale, maxIter, ms, out);

  free(hZx); free(hZy); free(hOut);
  cudaFree(dZx); cudaFree(dZy); cudaFree(dOut);
}

int main(int argc, char** argv) {
  if (argFlag(argc, argv, "--bench")) {
    runBenchmark(argc, argv);
  } else {
    runRender(argc, argv);
  }
  return 0;
}
