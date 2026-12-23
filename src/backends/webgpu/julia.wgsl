// Julia render shader (WebGPU / WGSL).
//
// The depth of the zoom never reaches this file. The CPU has followed the first
// n iterations of the whole view in arbitrary precision and summed them up in
// one polynomial (core/jump.ts): a pixel evaluates it, lands on its n-th
// iterate, at ordinary scale, and iterates z = z² + c from there in plain f32.
//
// The arithmetic is mirrored line by line in backends/webgl/julia.frag.glsl.
//
// Two fragment entry points share one iteration (`iterate`):
//   fs      colours the pixel through the palette: what the app draws;
//   fsRaw   writes the iteration count itself to a float target: what the
//           validation compares, so the palette cannot hide or invent a
//           difference.

struct Uniforms {
  resolution : vec2f, // size of the WHOLE image in pixels
  origin : vec2f,     // top-left pixel of this draw inside the image; (0, 0)
                      // on screen, the tile offset in a tiled export
  c : vec2f,
  offset : vec2f,     // the centre of the image, in the disc of the polynomial
  perHeight : f32,    // image heights -> units of that disc
  budget : u32,       // iterations allowed after the jump
  unrolled : u32,     // 1: four iterations between two escape tests are safe
  samples : u32,      // side of the grid of samples averaged in a pixel
  colorShift : f32,   // see FramePlan in core/planner.ts
  colorPhase : f32,
  jumped : f32,       // iterations replaced by the polynomial, for fsRaw
  pad : f32,
  trap : vec4f,       // centre and squared radius of the interior trap, 0 if none
  jump : array<vec4f, 9>, // Z_n, then the coefficients of q, q², …: two per vec4
};

@group(0) @binding(0) var<uniform> u : Uniforms;

// Palette as a colour lookup table (256×1 LUT) built on the CPU
// (ui/palettes.ts). Sampler in "repeat" mode -> smooth cyclic colouring.
@group(0) @binding(1) var paletteLut : texture_2d<f32>;
@group(0) @binding(2) var paletteSampler : sampler;

// Fullscreen triangle generated from the vertex index (no buffer needed).
@vertex
fn vs(@builtin(vertex_index) vi : u32) -> @builtin(position) vec4f {
  var pts = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  return vec4f(pts[vi], 0.0, 1.0);
}

// Outcome of one pixel: did the orbit escape, after how many iterations past the
// jump, and where it was then.
struct Escape {
  escaped : bool,
  iterations : f32,
  z : vec2f,
  mag2 : f32, // |z|²
};

// Smooth iteration count: avoids discrete bands.
fn smoothCount(iterations : f32, mag2 : f32) -> f32 {
  let nu = log2(0.5 * log2(mag2)); // log2(log2(|z|))
  return iterations + 1.0 - nu;
}

const JUMP_DEGREE = 16;

fn coefficient(k : i32) -> vec2f {
  let pair = u.jump[k / 2];
  return select(pair.xy, pair.zw, (k & 1) == 1);
}

fn cmul(a : vec2f, b : vec2f) -> vec2f {
  return vec2f(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x);
}

fn squarePlusC(z : vec2f) -> vec2f {
  return vec2f(z.x * z.x - z.y * z.y + u.c.x, 2.0 * z.x * z.y + u.c.y);
}

fn trapped(z : vec2f) -> bool {
  let d = z - u.trap.xy;
  return dot(d, d) < u.trap.z;
}

// Position of a pixel in the disc of the polynomial. fragCoord and origin are
// both (integer + 0.5)-or-integer values far below 2^24, so their sum is exact:
// a tile computes bit for bit the coordinates of a single full-size draw.
fn discPosition(fragCoord : vec2f) -> vec2f {
  let p = (fragCoord + u.origin - 0.5 * u.resolution) / u.resolution.y;
  return vec2f(p.x, -p.y) * u.perHeight + u.offset;
}

fn iterate(fragCoord : vec2f) -> Escape {
  let q = discPosition(fragCoord);

  // The jump: Horner's rule on w = Z_n + a₁q + a₂q² + …
  var z = coefficient(JUMP_DEGREE);
  for (var k = JUMP_DEGREE - 1; k >= 0; k--) {
    z = cmul(z, q) + coefficient(k);
  }

  var iter = 0u;
  if (u.trap.z > 0.0) {
    // c has an attracting cycle: an orbit that reaches it is proved interior
    // and stops there, instead of running out its budget.
    loop {
      if (iter + 4u > u.budget) { break; }
      let z1 = squarePlusC(z);
      let z2 = squarePlusC(z1);
      let z3 = squarePlusC(z2);
      let z4 = squarePlusC(z3);
      if (dot(z4, z4) > 4.0) { break; }
      if (trapped(z1) || trapped(z2) || trapped(z3) || trapped(z4)) {
        return Escape(false, 0.0, z4, 0.0);
      }
      z = z4;
      iter += 4u;
    }
  } else if (u.unrolled == 1u) {
    // Four iterations per escape test. From |z| <= 2 and |c| <= 2 the fourth
    // square is still below 10^8: no overflow, and an escaped orbit stays out.
    loop {
      if (iter + 4u > u.budget) { break; }
      let z4 = squarePlusC(squarePlusC(squarePlusC(squarePlusC(z))));
      if (dot(z4, z4) > 4.0) { break; }
      z = z4;
      iter += 4u;
    }
  }

  // The last few, one at a time, to find the iteration that escapes.
  var mag2 = dot(z, z);
  loop {
    if (mag2 > 4.0 || iter >= u.budget) { break; }
    z = squarePlusC(z);
    mag2 = dot(z, z);
    iter += 1u;
  }
  if (iter >= u.budget) {
    return Escape(false, 0.0, z, mag2);
  }

  return Escape(true, f32(iter), z, mag2);
}

// Colour of one sample, in linear light. Black inside the set.
fn shade(fragCoord : vec2f) -> vec3f {
  let pixel = iterate(fragCoord);
  if (!pixel.escaped) {
    return vec3f(0.0);
  }
  // The smooth count is only smooth in the limit of a large escape radius: at 2
  // its slope breaks from one iteration to the next, and wide gradients show it
  // as faint contour lines. Three more iterations put |z| in the thousands and
  // the lines out of sight. (Only when |c| <= 2: otherwise z may come back.) The
  // raw output keeps the definition everyone shares.
  // NB: `smooth` is a reserved WGSL word, hence the name smoothIter.
  var smoothIter = smoothCount(pixel.iterations, pixel.mag2) + u.colorShift;
  if (u.unrolled == 1u) {
    let far = squarePlusC(squarePlusC(squarePlusC(pixel.z)));
    smoothIter = smoothCount(pixel.iterations + 3.0, dot(far, far)) + u.colorShift;
  }
  // Sample the LUT; the "repeat" sampler makes the palette cycle.
  // Log-damped colour density (identical in GLSL/CUDA/Python): a linear
  // t = smoothIter * 0.02 cycles the palette several times per pixel in dense
  // regions and dissolves them into grey speckle. The slope at 0 matches the
  // old 0.02 (5.545 = 0.02 * 400 / ln 2), so shallow views are unchanged.
  let t = 5.545 * log2(1.0 + smoothIter / 400.0) + u.colorPhase;
  let rgb = textureSampleLevel(paletteLut, paletteSampler, vec2f(t, 0.5), 0.0).rgb;
  return select(rgb / 12.92, pow((rgb + 0.055) / 1.055, vec3f(2.4)), rgb > vec3f(0.04045));
}

fn encode(linear : vec3f) -> vec3f {
  return select(
    linear * 12.92,
    1.055 * pow(linear, vec3f(1.0 / 2.4)) - 0.055,
    linear > vec3f(0.0031308),
  );
}

@fragment
fn fs(@builtin(position) fragCoord : vec4f) -> @location(0) vec4f {
  let n = u.samples;
  var sum = vec3f(0.0);
  for (var j = 0u; j < n; j++) {
    for (var i = 0u; i < n; i++) {
      let sub = (vec2f(f32(i), f32(j)) + 0.5) / f32(n) - 0.5;
      sum += shade(fragCoord.xy + sub);
    }
  }
  return vec4f(encode(sum / f32(n * n)), 1.0);
}

// Raw output for validation: the smooth iteration count, from the pixel's own
// starting point, in the red channel of a float target; -1 for pixels that
// never escape (the same sentinel as the CUDA --raw dump and the Python
// reference).
@fragment
fn fsRaw(@builtin(position) fragCoord : vec4f) -> @location(0) vec4f {
  let pixel = iterate(fragCoord.xy);
  let count = smoothCount(pixel.iterations, pixel.mag2) + u.jumped;
  return vec4f(select(-1.0, count, pixel.escaped), 0.0, 0.0, 1.0);
}
