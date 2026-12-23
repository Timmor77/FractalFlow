#version 300 es
// Julia render shader for the WebGL2 fallback.
//
// Same algorithm as backends/webgpu/julia.wgsl, line by line, and the same
// inputs: the CPU has summed up the first n iterations of the view in one
// polynomial (core/jump.ts), a pixel evaluates it and iterates z = z² + c from
// there in plain f32. Nothing here depends on the depth, so this backend goes
// exactly as deep as WebGPU does.
precision highp float;
precision highp int;
precision highp sampler2D;

const int JUMP_DEGREE = 16;

uniform vec2 u_resolution; // size of the WHOLE image in pixels
uniform vec2 u_origin;     // bottom-left pixel of this draw inside the image;
                           // (0, 0) on screen, the tile offset in a tiled export
uniform vec2 u_c;
uniform float u_parameterRadius; // Mandelbrot set: how much c varies over the disc
                                 // of the polynomial; 0 for a Julia set
uniform bool u_parameterPlane;
// Deep views of the Mandelbrot set: see julia.wgsl. (x, y, exponent) where there is one.
uniform int u_jumpExponent;
uniform vec3 u_kappa;
uniform vec3 u_coreUnit;
uniform int u_corePeriod;
uniform vec4 u_core;       // C at the centre, then its slope
uniform int u_rungs;
uniform float u_rungScale;
uniform sampler2D u_ladder; // one rung per row
uniform vec2 u_offset;     // the centre of the image, in the disc of the polynomial
uniform vec2 u_step;       // image heights -> that disc: a scale and a rotation
uniform int u_budget;      // iterations allowed after the jump
uniform bool u_unrolled;   // four iterations between two escape tests are safe
uniform int u_samples;     // side of the grid of samples averaged in a pixel
uniform float u_colorShift; // see FramePlan in core/planner.ts
uniform float u_colorPhase;
uniform float u_colorBase;
// The way out of small copies (struct Level in julia.wgsl): unit and its exponent, period,
// c of the plane outside, first rung and number of rungs.
uniform int u_levelCount;
uniform vec3 u_levelUnit[3];
uniform int u_levelPeriod[3];
uniform vec2 u_levelC[3];
uniform ivec2 u_levelRungs[3];
uniform float u_relief;    // strength of the light, 0 for flat colours
uniform vec3 u_trap;       // centre and squared radius of the interior trap, 0 if none
uniform vec2 u_jump[JUMP_DEGREE + 1]; // Z_n, then the coefficients of q, q², …

// Palette colour lookup table (256×1 LUT), sampled by the smooth iteration
// count. Texture in "repeat" mode -> cyclic colouring.
uniform sampler2D u_lut;

out vec4 outColor;

vec2 cmul(vec2 a, vec2 b) {
  return vec2(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x);
}

vec2 squarePlusC(vec2 z, vec2 c) {
  return vec2(z.x * z.x - z.y * z.y + c.x, 2.0 * z.x * z.y + c.y);
}

// The two largest pieces of the inside of the Mandelbrot set: see julia.wgsl.
bool inMainBody(vec2 c) {
  float x = c.x - 0.25;
  float yy = c.y * c.y;
  float r = x * x + yy;
  float d = (c.x + 1.0) * (c.x + 1.0) + yy;
  return r * (r + x) < 0.25 * yy || d < 0.0625;
}

bool trapped(vec2 z) {
  vec2 d = z - u_trap.xy;
  return dot(d, d) < u_trap.z;
}

// Position of a pixel in the disc of the polynomial. Both terms are (integer +
// 0.5)-or-integer values far below 2^24, so the sum is exact: a tile gets the
// coordinates of a single full-size draw. Rows count from the bottom here, so y
// is not flipped.
vec2 discPosition(vec2 fragCoord) {
  vec2 p = (fragCoord + u_origin - 0.5 * u_resolution) / u_resolution.y;
  return cmul(p, u_step) + u_offset;
}

// --- The Mandelbrot set at depth: see julia.wgsl ---

const int FIRST_RUNG = -8;
const int RUNG_STEP = 4;
const int ITERATION_SPLIT = 4096;
const float NEAR2 = 0.00390625;
const int RUNG_WORK = 8;

float pow2(int e) {
  return e < -126 ? 0.0 : intBitsToFloat((min(e, 127) + 127) << 23);
}

int exponentOf(float x) {
  return (floatBitsToInt(x) >> 23) - 127;
}

void normalizeScaled(inout vec2 w, inout int e) {
  int m = exponentOf(max(max(abs(w.x), abs(w.y)), 1.2e-38));
  w *= pow2(-m);
  e += m;
}

// One rung per row, in columns of LADDER_ROWS: a texture has only so many.
const int RUNG_VEC4S = 16;
const int LADDER_ROWS = 2048;
vec4 rungTexel(int row, int i) {
  return texelFetch(u_ladder, ivec2(RUNG_VEC4S * (row / LADDER_ROWS) + i, row % LADDER_ROWS), 0);
}

vec2 rungPart(int row, int first, int degree, vec2 x) {
  vec2 p = vec2(0.0);
  for (int pair = degree / 2; pair >= 0; pair--) {
    vec4 two = rungTexel(row, first + pair);
    p = cmul(cmul(p, x) + two.zw, x) + two.xy;
  }
  return p;
}

float iterateLadder(vec2 q, vec2 c, inout vec2 z) {
  vec2 w = z;
  int e = u_jumpExponent;
  int iter = 0;
  int work = 0;
  vec2 coreC = u_core.xy + cmul(q, u_core.zw);
  bool coreInside = inMainBody(coreC);
  int unitExponent = int(u_coreUnit.z);
  int kappaExponent = int(u_kappa.z);

  while (work < u_budget) {
    z = w * pow2(e);
    float mag2 = dot(z, z);
    if (mag2 >= NEAR2) {
      while (work < u_budget) {
        vec2 z1 = squarePlusC(z, c);
        vec2 z2 = squarePlusC(z1, c);
        vec2 z3 = squarePlusC(z2, c);
        vec2 z4 = squarePlusC(z3, c);
        float far = dot(z4, z4);
        float near = min(min(dot(z1, z1), dot(z2, z2)), min(dot(z3, z3), far));
        if (!(far <= 4.0 && near >= NEAR2)) { break; }
        z = z4;
        iter += 4;
        work += 4;
      }
      mag2 = dot(z, z);
      for (int k = 0; k < 4; k++) {
        if (mag2 > 4.0 || mag2 < NEAR2) { break; }
        z = squarePlusC(z, c);
        mag2 = dot(z, z);
        iter++;
        work++;
      }
      if (mag2 > 4.0) { return float(iter); }
      w = z;
      e = 0;
      continue;
    }

    normalizeScaled(w, e);
    if (u_corePeriod > 0 && e + unitExponent < 8) {
      vec2 v = cmul(w, u_coreUnit.xy) * pow2(e + unitExponent);
      float size = dot(v, v);
      if (size <= 4.0) {
        if (coreInside) { return -1.0; }
        int turns = 0;
        while (work < u_budget && size >= NEAR2) {
          vec2 v1 = squarePlusC(v, coreC);
          vec2 v2 = squarePlusC(v1, coreC);
          vec2 v3 = squarePlusC(v2, coreC);
          vec2 v4 = squarePlusC(v3, coreC);
          float far = dot(v4, v4);
          float close = min(min(dot(v1, v1), dot(v2, v2)), min(dot(v3, v3), far));
          if (!(far <= 4.0 && close >= NEAR2)) { break; }
          v = v4;
          turns += 4;
          work += 4;
        }
        size = dot(v, v);
        for (int k = 0; k < 4; k++) {
          if (size > 4.0 || size < NEAR2) { break; }
          v = squarePlusC(v, coreC);
          size = dot(v, v);
          turns++;
          work++;
        }
        if (turns > 0) {
          iter += turns * u_corePeriod;
          vec2 unit = u_coreUnit.xy;
          w = cmul(v, vec2(unit.x, -unit.y)) / dot(unit, unit);
          e = -unitExponent;
          normalizeScaled(w, e);
        }
      }
    }

    int es = max(2 * e, kappaExponent);
    vec2 s = cmul(w, w) * pow2(2 * e - es) + cmul(u_kappa.xy, q) * pow2(kappaExponent - es);
    int top = ((exponentOf(max(dot(s, s), 1.2e-38)) + 2) >> 1) + es;
    int j = clamp((FIRST_RUNG - top) >> 2, 0, u_rungs - 1);
    vec2 x = s * pow2(es - FIRST_RUNG + RUNG_STEP * j);
    vec4 header = rungTexel(j, 0);
    vec2 r = q * u_rungScale;
    w = rungPart(j, 13, 3, x) + cmul(rungPart(j, 15, 1, x), r);
    w = rungPart(j, 9, 7, x) + cmul(w, r);
    w = rungPart(j, 1, 15, x) + cmul(w, r);
    e = int(header.z);
    iter += int(header.x) * ITERATION_SPLIT + int(header.y);
    work += RUNG_WORK;
  }
  return -1.0;
}

// Out of the small copies the camera is in: `leave` in julia.wgsl. Returns the iterations,
// those outside for the fraction they are worth, or -1; `share` is what one of the last
// plane is worth.
float leave(float iterations, inout vec2 z, inout vec2 c, out float share) {
  share = 1.0;
  for (int k = 0; k < u_levelCount; k++) {
    vec2 unit = u_levelUnit[k].xy;
    int unitExponent = int(u_levelUnit[k].z);
    int first = u_levelRungs[k].x;
    int count = u_levelRungs[k].y;
    int reach = FIRST_RUNG - RUNG_STEP * count;
    vec2 w = z;
    int e = 0;
    normalizeScaled(w, e);
    int turns = 0;
    int iter = 0;
    int work = 0;
    while (true) {
      if (work >= u_budget) { return -1.0; }
      // s = (u / unit)², |s| < 2^top.
      vec2 outside = cmul(w, vec2(unit.x, -unit.y)) / dot(unit, unit);
      int es = 2 * (e - unitExponent);
      vec2 s = cmul(outside, outside);
      int top = ((exponentOf(max(dot(s, s), 1.2e-38)) + 2) >> 1) + es;
      if (top <= reach) {
        // Still where the return is u² + C.
        w = cmul(w, w) + c * pow2(-2 * e);
        e = 2 * e;
        normalizeScaled(w, e);
        turns++;
        work++;
        continue;
      }
      int j = clamp((FIRST_RUNG - top) >> 2, 0, count - 1);
      vec4 header = rungTexel(first + j, 0);
      vec2 end = rungPart(first + j, 1, 15, s * pow2(es - FIRST_RUNG + RUNG_STEP * j));
      z = end * pow2(int(header.z));
      iter += int(header.x) * ITERATION_SPLIT + int(header.y);
      work += RUNG_WORK;
      float mag2 = dot(z, z);
      if (mag2 < NEAR2) {
        // Back close to 0 already, maybe too close for a float32.
        w = end;
        e = int(header.z);
        normalizeScaled(w, e);
        w = cmul(w, unit);
        e += unitExponent;
        normalizeScaled(w, e);
        continue;
      }
      while (mag2 <= 4.0 && mag2 >= NEAR2 && work < u_budget) {
        z = squarePlusC(z, u_levelC[k]);
        mag2 = dot(z, z);
        iter++;
        work++;
      }
      if (mag2 > 4.0) { break; }
      w = cmul(z, unit);
      e = unitExponent;
      normalizeScaled(w, e);
    }
    iterations += share * float(turns);
    share /= float(u_levelPeriod[k]);
    iterations += share * float(iter);
    c = u_levelC[k];
  }
  return iterations;
}

// Iterations past the jump when the pixel escapes, and where it was then; -1 when
// it does not.
float iterate(vec2 fragCoord, out vec2 z, out vec2 c) {
  vec2 q = discPosition(fragCoord);
  c = u_c + q * u_parameterRadius;
  if (u_parameterPlane && inMainBody(c)) {
    z = vec2(0.0);
    return -1.0;
  }

  // The jump: Horner's rule on w = Z_n + a1 q + a2 q² + …
  z = u_jump[JUMP_DEGREE];
  for (int k = JUMP_DEGREE - 1; k >= 0; k--) {
    z = cmul(z, q) + u_jump[k];
  }
  if (u_rungs > 0) { return iterateLadder(q, c, z); }
  z *= pow2(u_jumpExponent);

  int iter = 0;
  if (u_trap.z > 0.0) {
    // c has an attracting cycle: an orbit that reaches it is proved interior.
    while (iter + 4 <= u_budget) {
      vec2 z1 = squarePlusC(z, c);
      vec2 z2 = squarePlusC(z1, c);
      vec2 z3 = squarePlusC(z2, c);
      vec2 z4 = squarePlusC(z3, c);
      if (dot(z4, z4) > 4.0) { break; }
      if (trapped(z1) || trapped(z2) || trapped(z3) || trapped(z4)) { return -1.0; }
      z = z4;
      iter += 4;
    }
  } else if (u_unrolled) {
    // Four iterations per escape test: no overflow, and an escaped orbit stays
    // out (see julia.wgsl).
    while (iter + 4 <= u_budget) {
      vec2 z4 = squarePlusC(squarePlusC(squarePlusC(squarePlusC(z, c), c), c), c);
      if (dot(z4, z4) > 4.0) { break; }
      z = z4;
      iter += 4;
    }
  }

  // The last few, one at a time, to find the iteration that escapes.
  float mag2 = dot(z, z);
  while (mag2 <= 4.0 && iter < u_budget) {
    z = squarePlusC(z, c);
    mag2 = dot(z, z);
    iter++;
  }
  return iter >= u_budget ? -1.0 : float(iter);
}

// Smooth iteration count: avoids discrete bands.
float smoothCount(float iterations, float mag2) {
  float nu = log2(0.5 * log2(mag2)); // log2(log2(|z|))
  return iterations + 1.0 - nu;
}

// Smooth iteration count of one sample, three iterations further out; -1 inside the
// set. This and what follows: see julia.wgsl.
float height(vec2 fragCoord) {
  vec2 z;
  vec2 c;
  float iterations = iterate(fragCoord, z, c);
  float share = 1.0;
  if (iterations >= 0.0 && u_levelCount > 0) { iterations = leave(iterations, z, c, share); }
  if (iterations < 0.0) { return -1.0; }
  float smoothed = smoothCount(0.0, dot(z, z));
  if (u_unrolled) {
    vec2 far = squarePlusC(squarePlusC(squarePlusC(z, c), c), c);
    smoothed = smoothCount(3.0, dot(far, far));
  }
  return max(0.0, iterations + share * smoothed + u_colorShift);
}

vec3 paint(float height) {
  float t = 5.545 * log2(u_colorBase + height) + u_colorPhase;
  vec3 rgb = textureLod(u_lut, vec2(t, 0.5), 0.0).rgb;
  return mix(rgb / 12.92, pow((rgb + 0.055) / 1.055, vec3(2.4)), greaterThan(rgb, vec3(0.04045)));
}

const vec3 LIGHT = vec3(-0.5, 0.5, 0.7071);
vec3 lit(vec3 color, vec2 slope) {
  vec2 s = clamp(slope * u_relief * u_resolution.y / 1080.0, vec2(-8.0), vec2(8.0));
  vec3 normal = normalize(vec3(-s, 1.0));
  float facing = dot(normal, LIGHT);
  float shine = pow(max(0.0, dot(normal, normalize(LIGHT + vec3(0.0, 0.0, 1.0)))), 24.0);
  float flatShine = pow(0.9239, 24.0);
  return color * (0.12 + 0.88 * max(0.0, facing) / LIGHT.z) + 0.35 * max(0.0, shine - flatShine);
}

vec3 encode(vec3 linear) {
  return mix(
    linear * 12.92,
    1.055 * pow(linear, vec3(1.0 / 2.4)) - 0.055,
    greaterThan(linear, vec3(0.0031308))
  );
}

void main() {
  vec3 sum = vec3(0.0);
  for (int j = 0; j < u_samples; j++) {
    for (int i = 0; i < u_samples; i++) {
      vec2 sub = (vec2(float(i), float(j)) + 0.5) / float(u_samples) - 0.5;
      float h = height(gl_FragCoord.xy + sub);
      vec2 slope = vec2(dFdx(h), dFdy(h));
      if (h >= 0.0) {
        vec3 color = paint(h);
        sum += u_relief > 0.0 ? lit(color, slope) : color;
      }
    }
  }
  outColor = vec4(encode(sum / float(u_samples * u_samples)), 1.0);
}
