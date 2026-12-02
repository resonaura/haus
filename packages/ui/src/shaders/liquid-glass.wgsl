// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright © 2026 Andrii Vynohradov. All rights reserved.
// Haus Liquid Glass optical refraction, prism dispersion, and rim highlight WGSL shader.

struct LiquidGlassUniforms {
  resolution: vec2<f32>,
  corner_radius: f32,
  bevel_width: f32,
  ior: f32,
  refraction_dial: f32,
  dispersion: f32,
  saturation: f32,
  specular_dial: f32,
  tint_opacity: f32,
  is_dark: f32,
  magnification: f32,
  tint_color: vec4<f32>,
};

@group(0) @binding(0) var<uniform> u: LiquidGlassUniforms;
@group(0) @binding(1) var backdrop_tex: texture_2d<f32>;
@group(0) @binding(2) var backdrop_sampler: sampler;

fn haus_glass_shape(point: vec2<f32>, half_size: vec2<f32>, radius: f32) -> vec3<f32> {
  let r = max(min(abs(radius), min(half_size.x, half_size.y)), 0.0001);
  let extent = r * 1.5286649465560913;
  let blend = clamp((half_size / r - vec2<f32>(1.52866)) / -0.52866, vec2<f32>(0.0), vec2<f32>(1.0));
  let normal_extent = mix(extent, r, max(blend.x, blend.y));
  let corner = abs(point) - half_size + vec2<f32>(normal_extent);
  let q = max((abs(point) - half_size + vec2<f32>(extent)) / extent, vec2<f32>(0.0));
  let major = max(q.x, q.y);
  let minor = min(q.x, q.y);
  let t = select(0.0, clamp(minor / major, 0.0, 1.0), major > 0.0);
  let poly = (((3.1560099 - t * 0.926054) * t - 3.641220) * t + 1.268030) * t + 0.268531;
  let mag = length(q);
  let continuous = mag + 1.0 - 1.0 / (1.0 - t * t * clamp(mag, 0.0, 1.0) * poly);
  let circular = length(max(q * 1.5286649 - vec2<f32>(0.528665), vec2<f32>(0.0))) * 0.6541656 + 0.3458344;
  let orient = select(-1.0, 1.0, q.y > q.x);
  let weight = clamp(0.5 - orient + orient * t, 0.0, 1.0);
  let dists = mix(vec2<f32>(continuous), vec2<f32>(circular), blend);
  let dist = (mix(dists.x, dists.y, weight) - 1.0) * extent + min(max(corner.x, corner.y), 0.0);
  let n_raw = max(corner, vec2<f32>(0.0));
  let n_len = length(n_raw);
  let fallback_n = select(vec2<f32>(0.0, 1.0), vec2<f32>(1.0, 0.0), corner.x > corner.y);
  let n = select(fallback_n, n_raw / max(n_len, 0.0001), n_len > 0.0) * sign(point);
  return vec3<f32>(dist, n.x, n.y);
}

fn haus_bevel_disp(inside_px: f32, z_r: f32, ior: f32) -> f32 {
  let u_b = clamp(1.0 - (inside_px / z_r), 0.0, 1.0);
  let u_smooth = u_b * u_b * (3.0 - 2.0 * u_b);
  let meniscus = smoothstep(0.0, 2.8, inside_px);
  let sin_i = u_smooth * 0.86;
  return tan(asin(sin_i) - asin(clamp(sin_i / max(ior, 1.05), -0.999, 0.999))) * 1.32 * meniscus;
}

@fragment
fn fs_main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
  let sz = max(u.resolution, vec2<f32>(1.0));
  let half_size = sz * 0.5;
  let p = (uv - vec2<f32>(0.5)) * sz;
  let shape = haus_glass_shape(p, half_size, u.corner_radius);
  let inside = -shape.x;
  let z_r = max(u.bevel_width, 4.0);
  let grad_eps = 0.75;
  let sdf_dx = haus_glass_shape(p + vec2<f32>(grad_eps, 0.0), half_size, u.corner_radius).x
    - haus_glass_shape(p - vec2<f32>(grad_eps, 0.0), half_size, u.corner_radius).x;
  let sdf_dy = haus_glass_shape(p + vec2<f32>(0.0, grad_eps), half_size, u.corner_radius).x
    - haus_glass_shape(p - vec2<f32>(0.0, grad_eps), half_size, u.corner_radius).x;
  let grad_raw = vec2<f32>(sdf_dx, sdf_dy);
  let grad_len = length(grad_raw);
  let n_edge = select(
    normalize(shape.yz + vec2<f32>(0.0001)),
    grad_raw / max(grad_len, 0.0001),
    grad_len > 0.0001,
  );
  let norm_p = clamp(p / max(half_size, vec2<f32>(1.0)), vec2<f32>(-1.0), vec2<f32>(1.0));
  let n_out = normalize(n_edge * 0.88 + normalize(norm_p + vec2<f32>(0.0001)) * 0.12);

  let mag = select(1.0, clamp(u.magnification, 0.5, 2.5), u.magnification > 0.01);
  let zoom_factor = 1.0 - (1.0 / mag);
  let edge_amount = min(z_r * 1.25, 20.0) * u.refraction_dial;
  let refr_sign = select(-1.0, 1.0, u.refraction_dial >= 0.0);

  var frosted = vec3<f32>(0.0);
  if inside < z_r + 1.0 && abs(u.refraction_dial) > 0.001 {
    var rook_offsets = array<vec2<f32>, 8>(
      vec2<f32>(-0.4375, -0.1875),
      vec2<f32>(-0.3125,  0.3125),
      vec2<f32>(-0.1875, -0.4375),
      vec2<f32>(-0.0625,  0.0625),
      vec2<f32>( 0.0625, -0.3125),
      vec2<f32>( 0.1875,  0.4375),
      vec2<f32>( 0.3125, -0.0625),
      vec2<f32>( 0.4375,  0.1875),
    );
    var acc = vec3<f32>(0.0);
    for (var i: i32 = 0; i < 8; i = i + 1) {
      let sub_delta = rook_offsets[i];
      let p_sub = p + sub_delta;
      let inside_sub = max(inside - dot(sub_delta, n_edge), 0.0);
      let disp_sub = haus_bevel_disp(inside_sub, z_r, u.ior);
      let refr_sub = (-p_sub * zoom_factor) - n_out * (disp_sub * edge_amount);
      let chroma_sub = -n_out * (refr_sign * disp_sub * 3.8 * u.dispersion) - p_sub * (zoom_factor * 0.08 * u.dispersion);
      let base_sub = p_sub + half_size + refr_sub;
      let uv_r = clamp((base_sub + chroma_sub) / sz, vec2<f32>(0.0), vec2<f32>(1.0));
      let uv_g = clamp(base_sub / sz, vec2<f32>(0.0), vec2<f32>(1.0));
      let uv_b = clamp((base_sub - chroma_sub) / sz, vec2<f32>(0.0), vec2<f32>(1.0));
      acc += vec3<f32>(
        textureSampleLevel(backdrop_tex, backdrop_sampler, uv_r, 0.0).r,
        textureSampleLevel(backdrop_tex, backdrop_sampler, uv_g, 0.0).g,
        textureSampleLevel(backdrop_tex, backdrop_sampler, uv_b, 0.0).b,
      );
    }
    frosted = acc * 0.125;
  } else {
    let disp_edge = haus_bevel_disp(inside, z_r, u.ior);
    let refr = ((-p * zoom_factor) - n_out * (disp_edge * edge_amount)) / sz;
    let chroma = (-n_out * (refr_sign * disp_edge * 3.8 * u.dispersion) - p * (zoom_factor * 0.08 * u.dispersion)) / sz;
    let r = textureSampleLevel(backdrop_tex, backdrop_sampler, clamp(uv + refr + chroma, vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).r;
    let g = textureSampleLevel(backdrop_tex, backdrop_sampler, clamp(uv + refr, vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).g;
    let b = textureSampleLevel(backdrop_tex, backdrop_sampler, clamp(uv + refr - chroma, vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).b;
    frosted = vec3<f32>(r, g, b);
  }
  let luma = dot(frosted, vec3<f32>(0.2126, 0.7152, 0.0722));
  let sat_col = mix(vec3<f32>(luma), frosted, u.saturation);
  let tinted = mix(sat_col, u.tint_color.rgb, u.tint_opacity);
  return vec4<f32>(tinted, 1.0);
}
