// Julia render shader (WebGPU / WGSL).
//
// The depth of the zoom never reaches this file. The CPU has followed the first
// n iterations of the whole view in arbitrary precision and summed them up in
// one polynomial (core/jump.ts): a pixel evaluates it, lands on its n-th
// iterate, at ordinary scale, and iterates z = z² + c from there in plain f32.
//
// Deep views of the Mandelbrot set need more: their orbits come back so close to 0
// that a float32 forgets where they were. `iterateLadder` takes each of these passages
// in one polynomial, picked from a table by scale (core/ladder.ts).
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
  step : vec2f,       // image heights -> that disc: a scale and a rotation
  budget : u32,       // iterations allowed after the jump
  unrolled : u32,     // 1: four iterations between two escape tests are safe
  samples : u32,      // side of the grid of samples averaged in a pixel
  colorShift : f32,   // see FramePlan in core/planner.ts
  colorPhase : f32,
  jumped : f32,       // iterations replaced by the polynomial (scripts/film)
  trap : vec3f,       // centre and squared radius of the interior trap, 0 if none
  parameterRadius : f32, // Mandelbrot set: how much c varies over that disc; 0
                      // for a Julia set, where all pixels share one c
  // The rest of this block is for the Mandelbrot set. A quantity with an exponent
  // stands for value · 2^exponent.
  kappa : vec2f,      // κ R: how much the place of a pixel counts next to w²
  kappaExponent : i32,
  jumpExponent : i32, // of the polynomial below: the view may be back close to 0
  coreUnit : vec2f,   // the small copy the view is about: u = w · unit iterates as
  coreUnitExponent : i32, // u² + C, C = coreC + q · coreSlope, one step of it being
  corePeriod : u32,   // worth that many iterations; 0 when there is none
  coreC : vec2f,
  coreSlope : vec2f,
  rungs : u32,        // number of rungs; 0: plain iteration is enough
  rungScale : f32,    // q of the rungs over q of the view
  parameterPlane : u32,
  relief : f32,       // strength of the light, 0 for flat colours
  colorBase : f32,    // see FramePlan in core/planner.ts
  levelCount : u32,   // small copies the camera is in
  jump : array<vec4f, 9>, // Z_n, then the coefficients of q, q², …: two per vec4
  levels : array<Level, 3>, // from the inside out
};

// The way out of a small copy (core/level.ts): u = w · unit, w being a point of the plane
// outside, where c is about constant next to the copy.
struct Level {
  unit : vec2f,
  unitExponent : i32,
  period : u32,
  c : vec2f,
  first : u32,        // of its rungs
  count : u32,
};

@group(0) @binding(0) var<uniform> u : Uniforms;

// Palette as a colour lookup table (256×1 LUT) built on the CPU
// (ui/palettes.ts). Sampler in "repeat" mode -> smooth cyclic colouring.
@group(0) @binding(1) var paletteLut : texture_2d<f32>;
@group(0) @binding(2) var paletteSampler : sampler;

// The ladder, RUNG_VEC4S vec4 per rung: see packRungs in core/ladder.ts.
// (scripts/ add bindings of their own to this file, from 3 to 5.)
@group(0) @binding(6) var<storage, read> ladder : array<vec4f>;

// Fullscreen triangle generated from the vertex index (no buffer needed).
@vertex
fn vs(@builtin(vertex_index) vi : u32) -> @builtin(position) vec4f {
  var pts = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  return vec4f(pts[vi], 0.0, 1.0);
}

// Outcome of one pixel: did the orbit escape, after how many iterations past the
// jump, and where it was then. The iterations are counted in the plane the camera is in,
// and those outside of it for the fraction they are worth.
struct Escape {
  escaped : bool,
  iterations : f32,
  z : vec2f,
  mag2 : f32, // |z|²
  c : vec2f,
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

fn squarePlusC(z : vec2f, c : vec2f) -> vec2f {
  return vec2f(z.x * z.x - z.y * z.y + c.x, 2.0 * z.x * z.y + c.y);
}

// The two largest pieces of the inside of the Mandelbrot set, in closed form: the
// c whose cycle has period 1 (the cardioid) or 2 (the disc to its left).
fn inMainBody(c : vec2f) -> bool {
  let x = c.x - 0.25;
  let yy = c.y * c.y;
  let r = x * x + yy;
  let d = (c.x + 1.0) * (c.x + 1.0) + yy;
  return r * (r + x) < 0.25 * yy || d < 0.0625;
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
  return cmul(vec2f(p.x, -p.y), u.step) + u.offset;
}

// --- The Mandelbrot set at depth ---

const RUNG_VEC4S = 16u;
const FIRST_RUNG = -8;
const RUNG_STEP = 4;
const ITERATION_SPLIT = 4096.0;

// |z|² below which an orbit takes the ladder.
const NEAR2 = 0.00390625;

// A rung is worth this many iterations in the budget.
const RUNG_WORK = 8u;

fn pow2(e : i32) -> f32 {
  return select(bitcast<f32>(u32(min(e, 127) + 127) << 23u), 0.0, e < -126);
}

// floor(log2(x)) for a normal positive x.
fn exponentOf(x : f32) -> i32 {
  return i32(bitcast<u32>(x) >> 23u) - 127;
}

// w · 2^e with the larger part of w brought into [1, 2).
struct Scaled { w : vec2f, e : i32 };
fn normalized(w : vec2f, e : i32) -> Scaled {
  let m = exponentOf(max(max(abs(w.x), abs(w.y)), 1.2e-38));
  return Scaled(w * pow2(-m), e + m);
}

// Horner's rule on a polynomial of a rung, its coefficients from `first` on.
fn rungPart(first : u32, degree : i32, x : vec2f) -> vec2f {
  var p = vec2f(0.0);
  for (var pair = degree / 2; pair >= 0; pair--) {
    let two = ladder[first + u32(pair)];
    p = cmul(cmul(p, x) + two.zw, x) + two.xy;
  }
  return p;
}

fn iterateLadder(q : vec2f, c : vec2f, start : vec2f) -> Escape {
  var w = start;
  var e = u.jumpExponent;
  var iter = 0u;
  var work = 0u;
  let coreC = u.coreC + cmul(q, u.coreSlope);
  let coreInside = inMainBody(coreC);

  while (work < u.budget) {
    var z = w * pow2(e);
    var mag2 = dot(z, z);
    if (mag2 >= NEAR2) {
      // Ordinary scale: z = z² + c, until it escapes or comes back close to 0.
      loop {
        if (work >= u.budget) { break; }
        let z1 = squarePlusC(z, c);
        let z2 = squarePlusC(z1, c);
        let z3 = squarePlusC(z2, c);
        let z4 = squarePlusC(z3, c);
        let far = dot(z4, z4);
        let near = min(min(dot(z1, z1), dot(z2, z2)), min(dot(z3, z3), far));
        // (Written so that an overflow to NaN stops the loop too.)
        if (!(far <= 4.0 && near >= NEAR2)) { break; }
        z = z4;
        iter += 4u;
        work += 4u;
      }
      mag2 = dot(z, z);
      for (var k = 0; k < 4; k++) {
        if (mag2 > 4.0 || mag2 < NEAR2) { break; }
        z = squarePlusC(z, c);
        mag2 = dot(z, z);
        iter += 1u;
        work += 1u;
      }
      if (mag2 > 4.0) {
        return Escape(true, f32(iter), z, mag2, c);
      }
      w = z;
      e = 0;
      continue;
    }

    // Close to 0.
    var near = normalized(w, e);
    if (u.corePeriod > 0u && near.e + u.coreUnitExponent < 8) {
      // In the unit of the small copy the first return map is u² + C.
      var v = cmul(near.w, u.coreUnit) * pow2(near.e + u.coreUnitExponent);
      var size = dot(v, v);
      if (size <= 4.0) {
        if (coreInside) {
          return Escape(false, 0.0, vec2f(0.0), 0.0, c);
        }
        var turns = 0u;
        loop {
          // (Closer to 0, v² would vanish next to C: that is what the rungs are for.)
          if (work >= u.budget || size < NEAR2) { break; }
          let v1 = squarePlusC(v, coreC);
          let v2 = squarePlusC(v1, coreC);
          let v3 = squarePlusC(v2, coreC);
          let v4 = squarePlusC(v3, coreC);
          let far = dot(v4, v4);
          let close = min(min(dot(v1, v1), dot(v2, v2)), min(dot(v3, v3), far));
          if (!(far <= 4.0 && close >= NEAR2)) { break; }
          v = v4;
          turns += 4u;
          work += 4u;
        }
        size = dot(v, v);
        for (var k = 0; k < 4; k++) {
          if (size > 4.0 || size < NEAR2) { break; }
          v = squarePlusC(v, coreC);
          size = dot(v, v);
          turns += 1u;
          work += 1u;
        }
        if (turns > 0u) {
          iter += turns * u.corePeriod;
          let unit = u.coreUnit;
          near = normalized(
            cmul(v, vec2f(unit.x, -unit.y)) / dot(unit, unit),
            -u.coreUnitExponent,
          );
        }
      }
    }

    // One rung: s = w² + κ δ, |s| < 2^top.
    let es = max(2 * near.e, u.kappaExponent);
    let s = cmul(near.w, near.w) * pow2(2 * near.e - es)
      + cmul(u.kappa, q) * pow2(u.kappaExponent - es);
    let top = ((exponentOf(max(dot(s, s), 1.2e-38)) + 2) >> 1u) + es;
    let j = clamp((FIRST_RUNG - top) >> 2u, 0, i32(u.rungs) - 1);
    let x = s * pow2(es - FIRST_RUNG + RUNG_STEP * j);
    let row = u32(j) * RUNG_VEC4S;
    let header = ladder[row];
    let r = q * u.rungScale;
    w = rungPart(row + 13u, 3, x) + cmul(rungPart(row + 15u, 1, x), r);
    w = rungPart(row + 9u, 7, x) + cmul(w, r);
    w = rungPart(row + 1u, 15, x) + cmul(w, r);
    e = i32(header.z);
    iter += u32(header.x) * u32(ITERATION_SPLIT) + u32(header.y);
    work += RUNG_WORK;
  }
  return Escape(false, 0.0, vec2f(0.0), 0.0, c);
}

// Out of the small copies the camera is in, one after the other, until the pixel escapes
// for good. `share` is what an iteration of the last plane is worth, `count` the number of
// them all, from the jump on.
struct Outside { pixel : Escape, share : f32, count : u32 };

fn leave(inside : Escape) -> Outside {
  var pixel = inside;
  var share = 1.0;
  var count = u32(inside.iterations);
  for (var k = 0u; k < u.levelCount; k++) {
    let level = u.levels[k];
    let reach = FIRST_RUNG - RUNG_STEP * i32(level.count);
    // The pixel is at u in the copy, at w = u / unit in the plane outside.
    var near = normalized(pixel.z, 0);
    var turns = 0u;
    var iter = 0u;
    var work = 0u;
    var z = vec2f(0.0);
    loop {
      if (work >= u.budget) { return Outside(Escape(false, 0.0, z, 0.0, pixel.c), share, 0u); }
      // s = w², |s| < 2^top.
      let square = cmul(near.w, near.w);
      let w = cmul(near.w, vec2f(level.unit.x, -level.unit.y)) / dot(level.unit, level.unit);
      let es = 2 * (near.e - level.unitExponent);
      let s = cmul(w, w);
      let top = ((exponentOf(max(dot(s, s), 1.2e-38)) + 2) >> 1u) + es;
      if (top <= reach) {
        // Still where the return is u² + C.
        near = normalized(square + pixel.c * pow2(-2 * near.e), 2 * near.e);
        turns += 1u;
        work += 1u;
        continue;
      }
      let j = clamp((FIRST_RUNG - top) >> 2u, 0, i32(level.count) - 1);
      let row = (level.first + u32(j)) * RUNG_VEC4S;
      let header = ladder[row];
      let end = rungPart(row + 1u, 15, s * pow2(es - FIRST_RUNG + RUNG_STEP * j));
      z = end * pow2(i32(header.z));
      iter += u32(header.x) * u32(ITERATION_SPLIT) + u32(header.y);
      work += RUNG_WORK;
      var mag2 = dot(z, z);
      if (mag2 < NEAR2) {
        // Back close to 0 already, maybe too close for a float32: another rung, or the
        // copy itself.
        let back = normalized(end, i32(header.z));
        near = normalized(cmul(back.w, level.unit), back.e + level.unitExponent);
        continue;
      }
      loop {
        if (mag2 > 4.0 || mag2 < NEAR2 || work >= u.budget) { break; }
        z = squarePlusC(z, level.c);
        mag2 = dot(z, z);
        iter += 1u;
        work += 1u;
      }
      if (mag2 > 4.0) { break; }
      near = normalized(cmul(z, level.unit), level.unitExponent);
    }
    count = (count + turns) * level.period + iter;
    pixel.iterations += share * f32(turns);
    share /= f32(level.period);
    pixel.iterations += share * f32(iter);
    pixel.z = z;
    pixel.mag2 = dot(z, z);
    pixel.c = level.c;
  }
  return Outside(pixel, share, count);
}

fn iterate(fragCoord : vec2f) -> Escape {
  let q = discPosition(fragCoord);
  let c = u.c + q * u.parameterRadius;
  if (u.parameterPlane == 1u && inMainBody(c)) {
    return Escape(false, 0.0, vec2f(0.0), 0.0, c);
  }

  // The jump: Horner's rule on w = Z_n + a₁q + a₂q² + …
  var z = coefficient(JUMP_DEGREE);
  for (var k = JUMP_DEGREE - 1; k >= 0; k--) {
    z = cmul(z, q) + coefficient(k);
  }
  if (u.rungs > 0u) {
    return iterateLadder(q, c, z);
  }
  z *= pow2(u.jumpExponent);

  var iter = 0u;
  if (u.trap.z > 0.0) {
    // c has an attracting cycle: an orbit that reaches it is proved interior
    // and stops there, instead of running out its budget.
    loop {
      if (iter + 4u > u.budget) { break; }
      let z1 = squarePlusC(z, c);
      let z2 = squarePlusC(z1, c);
      let z3 = squarePlusC(z2, c);
      let z4 = squarePlusC(z3, c);
      if (dot(z4, z4) > 4.0) { break; }
      if (trapped(z1) || trapped(z2) || trapped(z3) || trapped(z4)) {
        return Escape(false, 0.0, z4, 0.0, c);
      }
      z = z4;
      iter += 4u;
    }
  } else if (u.unrolled == 1u) {
    // Four iterations per escape test. From |z| <= 2 and |c| <= 2 the fourth
    // square is still below 10^8: no overflow, and an escaped orbit stays out.
    loop {
      if (iter + 4u > u.budget) { break; }
      let z4 = squarePlusC(squarePlusC(squarePlusC(squarePlusC(z, c), c), c), c);
      if (dot(z4, z4) > 4.0) { break; }
      z = z4;
      iter += 4u;
    }
  }

  // The last few, one at a time, to find the iteration that escapes.
  var mag2 = dot(z, z);
  loop {
    if (mag2 > 4.0 || iter >= u.budget) { break; }
    z = squarePlusC(z, c);
    mag2 = dot(z, z);
    iter += 1u;
  }
  if (iter >= u.budget) {
    return Escape(false, 0.0, z, mag2, c);
  }

  return Escape(true, f32(iter), z, mag2, c);
}

// Smooth iteration count of one sample, as the colours want it; -1 inside the set.
//
// The smooth count is only smooth in the limit of a large escape radius: at 2
// its slope breaks from one iteration to the next, and wide gradients show it
// as faint contour lines. Three more iterations put |z| in the thousands and
// the lines out of sight. (Only when |c| <= 2: otherwise z may come back.) The
// raw output keeps the definition everyone shares.
fn height(fragCoord : vec2f) -> f32 {
  var pixel = iterate(fragCoord);
  var share = 1.0;
  if (pixel.escaped && u.levelCount > 0u) {
    let outside = leave(pixel);
    pixel = outside.pixel;
    share = outside.share;
  }
  if (!pixel.escaped) {
    return -1.0;
  }
  var smoothed = smoothCount(0.0, pixel.mag2);
  if (u.unrolled == 1u) {
    let far = squarePlusC(squarePlusC(squarePlusC(pixel.z, pixel.c), pixel.c), pixel.c);
    smoothed = smoothCount(3.0, dot(far, far));
  }
  return max(0.0, pixel.iterations + share * smoothed + u.colorShift);
}

// Colour of a sample, in linear light.
// Log-damped colour density (identical in GLSL/CUDA/Python): a linear
// t = height * 0.02 cycles the palette several times per pixel in dense
// regions and dissolves them into grey speckle. The slope at 0 matches the
// old 0.02 (5.545 = 0.02 * 400 / ln 2), so shallow views are unchanged.
fn paint(height : f32) -> vec3f {
  // The "repeat" sampler makes the palette cycle.
  let t = 5.545 * log2(u.colorBase + height) + u.colorPhase;
  let rgb = textureSampleLevel(paletteLut, paletteSampler, vec2f(t, 0.5), 0.0).rgb;
  return select(rgb / 12.92, pow((rgb + 0.055) / 1.055, vec3f(2.4)), rgb > vec3f(0.04045));
}

// Light on the picture seen as a landscape, `slope` being that of the smooth count, in
// iterations per pixel, x to the right and y up. Comes from the upper left; 1 on flat
// ground.
const LIGHT = vec3f(-0.5, 0.5, 0.7071);
fn lit(color : vec3f, slope : vec2f) -> vec3f {
  let s = clamp(slope * u.relief * u.resolution.y / 1080.0, vec2f(-8.0), vec2f(8.0));
  let normal = normalize(vec3f(-s, 1.0));
  let facing = dot(normal, LIGHT);
  let shine = pow(max(0.0, dot(normal, normalize(LIGHT + vec3f(0.0, 0.0, 1.0)))), 24.0);
  let flat = pow(0.9239, 24.0); // the same on flat ground
  return color * (0.12 + 0.88 * max(0.0, facing) / LIGHT.z) + 0.35 * max(0.0, shine - flat);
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
      let h = height(fragCoord.xy + sub);
      let slope = vec2f(dpdx(h), -dpdy(h));
      if (h >= 0.0) {
        let color = paint(h);
        sum += select(color, lit(color, slope), u.relief > 0.0);
      }
    }
  }
  return vec4f(encode(sum / f32(n * n)), 1.0);
}

// Raw output for validation: the iterations after the jump and the fraction that makes
// the count smooth, apart, in the first two channels of a float target. Their sum would
// not fit in a float32 past a few thousand iterations. -1 for pixels that never escape
// (the same sentinel as the CUDA --raw dump and the Python reference).
@fragment
fn fsRaw(@builtin(position) fragCoord : vec4f) -> @location(0) vec4f {
  var pixel = iterate(fragCoord.xy);
  var iterations = pixel.iterations;
  if (pixel.escaped && u.levelCount > 0u) {
    let outside = leave(pixel);
    pixel = outside.pixel;
    iterations = f32(outside.count);
  }
  let count = vec4f(iterations, smoothCount(0.0, pixel.mag2), 0.0, 1.0);
  return select(vec4f(-1.0, 0.0, 0.0, 1.0), count, pixel.escaped);
}
