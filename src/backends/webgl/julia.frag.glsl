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

const int JUMP_DEGREE = 16;

uniform vec2 u_resolution; // size of the WHOLE image in pixels
uniform vec2 u_origin;     // bottom-left pixel of this draw inside the image;
                           // (0, 0) on screen, the tile offset in a tiled export
uniform vec2 u_c;
uniform vec2 u_offset;     // the centre of the image, in the disc of the polynomial
uniform float u_perHeight; // image heights -> units of that disc
uniform int u_budget;      // iterations allowed after the jump
uniform bool u_unrolled;   // four iterations between two escape tests are safe
uniform int u_samples;     // side of the grid of samples averaged in a pixel
uniform float u_colorShift; // see FramePlan in core/planner.ts
uniform float u_colorPhase;
uniform vec3 u_trap;       // centre and squared radius of the interior trap, 0 if none
uniform vec2 u_jump[JUMP_DEGREE + 1]; // Z_n, then the coefficients of q, q², …

// Palette colour lookup table (256×1 LUT), sampled by the smooth iteration
// count. Texture in "repeat" mode -> cyclic colouring.
uniform sampler2D u_lut;

out vec4 outColor;

vec2 cmul(vec2 a, vec2 b) {
  return vec2(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x);
}

vec2 squarePlusC(vec2 z) {
  return vec2(z.x * z.x - z.y * z.y + u_c.x, 2.0 * z.x * z.y + u_c.y);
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
  return p * u_perHeight + u_offset;
}

// Iterations past the jump when the pixel escapes, and where it was then; -1 when
// it does not.
float iterate(vec2 fragCoord, out vec2 z) {
  vec2 q = discPosition(fragCoord);

  // The jump: Horner's rule on w = Z_n + a1 q + a2 q² + …
  z = u_jump[JUMP_DEGREE];
  for (int k = JUMP_DEGREE - 1; k >= 0; k--) {
    z = cmul(z, q) + u_jump[k];
  }

  int iter = 0;
  if (u_trap.z > 0.0) {
    // c has an attracting cycle: an orbit that reaches it is proved interior.
    while (iter + 4 <= u_budget) {
      vec2 z1 = squarePlusC(z);
      vec2 z2 = squarePlusC(z1);
      vec2 z3 = squarePlusC(z2);
      vec2 z4 = squarePlusC(z3);
      if (dot(z4, z4) > 4.0) { break; }
      if (trapped(z1) || trapped(z2) || trapped(z3) || trapped(z4)) { return -1.0; }
      z = z4;
      iter += 4;
    }
  } else if (u_unrolled) {
    // Four iterations per escape test: no overflow, and an escaped orbit stays
    // out (see julia.wgsl).
    while (iter + 4 <= u_budget) {
      vec2 z4 = squarePlusC(squarePlusC(squarePlusC(squarePlusC(z))));
      if (dot(z4, z4) > 4.0) { break; }
      z = z4;
      iter += 4;
    }
  }

  // The last few, one at a time, to find the iteration that escapes.
  float mag2 = dot(z, z);
  while (mag2 <= 4.0 && iter < u_budget) {
    z = squarePlusC(z);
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

// Colour of one sample, in linear light. Black inside the set.
vec3 shade(vec2 fragCoord) {
  vec2 z;
  float iterations = iterate(fragCoord, z);
  if (iterations < 0.0) { return vec3(0.0); }
  // Smooth count three iterations further out, log-damped colour density: see
  // julia.wgsl for both.
  float smoothIter = smoothCount(iterations, dot(z, z)) + u_colorShift;
  if (u_unrolled) {
    vec2 far = squarePlusC(squarePlusC(squarePlusC(z)));
    smoothIter = smoothCount(iterations + 3.0, dot(far, far)) + u_colorShift;
  }
  float t = 5.545 * log2(1.0 + smoothIter / 400.0) + u_colorPhase;
  vec3 rgb = textureLod(u_lut, vec2(t, 0.5), 0.0).rgb;
  return mix(rgb / 12.92, pow((rgb + 0.055) / 1.055, vec3(2.4)), greaterThan(rgb, vec3(0.04045)));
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
      sum += shade(gl_FragCoord.xy + sub);
    }
  }
  outColor = vec4(encode(sum / float(u_samples * u_samples)), 1.0);
}
