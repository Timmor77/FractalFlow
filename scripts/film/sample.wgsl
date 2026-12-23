// Rotate the film gate around the orbit. A phase correction of one orbit
// period at the end of the loop keeps escape colours attached at the seam.
struct Camera {
  rotation: vec2f,
  offset: f32,
  phase: f32,
  exposure: f32,
  spin: f32,
};
@group(0) @binding(3) var<uniform> camera: Camera;
override samples: u32 = 1u;

@fragment
fn fsFilm(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let n = f32(samples);
  let total = n * n;
  let r = camera.rotation;
  let mid = u.resolution * 0.5;
  var sum = vec3f(0.0);
  for (var y = 0u; y < samples; y++) {
    for (var x = 0u; x < samples; x++) {
      let sub = (vec2f(f32(x), f32(y)) + 0.5) / n - 0.5;
      // For the 3x3 shutter, every row and column has the same mean
      // exposure time. This avoids stretching the pixel grid along one axis.
      var order = (x * samples + y) * 5u % (samples*samples);
      if (samples == 3u) {
        order = array<u32,9>(7,0,5,2,4,6,3,8,1)[x + 3u*y];
      }
      let time = (f32(order) + 0.5) / total - 0.5;
      let v0 = pos.xy - mid + sub;
      let p = v0 * (1.0 + time * camera.exposure) + vec2f(v0.y, -v0.x) * (time * camera.spin);
      let q = vec2f(r.x*p.x + r.y*p.y, r.x*p.y - r.y*p.x);
      let s = iterate(mid + q);
      if (s.escaped) {
        let t = 5.545 * log2(1.0 + (smoothCount(s.iterations, s.mag2) + u.jumped - camera.offset)/400.0) + camera.phase;
        let rgb = textureSampleLevel(paletteLut, paletteSampler, vec2f(t, 0.5), 0.0).rgb;
        sum += select(rgb/12.92, pow((rgb+0.055)/1.055,vec3f(2.4)),rgb>vec3f(0.04045));
      }
    }
  }
  let v = sum / total;
  let srgb = select(v*12.92, 1.055*pow(v,vec3f(1.0/2.4))-0.055, v>vec3f(0.0031308));
  return vec4f(srgb,1);
}
