/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Packs a GPUI [`ShaderQuad`] into the pixel-shader constant registers expected
//! by the Haus `ps_3_0` / `ps_2_0` shaders (`shaders_glass`, `shaders_glass20`).

#![allow(dead_code)]

use gpui::ShaderQuad;

/// Constant registers `c0..=c14` (each `[f32; 4]`).
pub(crate) type GlassConsts = [[f32; 4]; 15];

struct Common {
    consts: GlassConsts,
    ior: f32,
    refr_sign: f32,
    dispersion: f32,
    zoom: f32,
    z_r: f32,
    scale: f32,
}

fn common(quad: &ShaderQuad, backdrop_rect: [f32; 4]) -> Common {
    let p = &quad.params;
    let scale = quad.scale_factor.max(1e-4);
    let log_w = (quad.bounds.size.width.0 / scale).max(1.0);
    let log_h = (quad.bounds.size.height.0 / scale).max(1.0);
    let ior = p[2].max(1.05);
    let refr = p[3];
    let dispersion = p[4];
    let raw_mag = p[12];
    let mag = if raw_mag > 0.01 { raw_mag.clamp(0.5, 2.5) } else { 1.0 };
    let zoom = 1.0 - 1.0 / mag;
    let z_r = p[1].max(4.0);
    let refr_sign = if refr >= 0.0 { 1.0 } else { -1.0 };
    let edge_amount = (z_r * 1.25).min(20.0) * refr;
    let inv_scale = 1.0 / scale;
    let radii = quad.corner_radii;

    let mut c = [[0.0f32; 4]; 15];
    c[0] = [p[0], p[1], ior, refr];
    c[1] = [dispersion, p[5], p[6], p[7]];
    c[2] = [p[8], p[9], p[10].clamp(0.0, 1.0), p[11].clamp(0.0, 1.0)];
    c[3] = [1.0 - zoom, 1.0 / z_r, 1.0 / log_w, 1.0 / log_h];
    c[4] = quad.colors[0];
    c[9] = [log_w, log_h, scale, quad.opacity];
    c[10] = [
        radii.top_left.0 * inv_scale,
        radii.top_right.0 * inv_scale,
        radii.bottom_right.0 * inv_scale,
        radii.bottom_left.0 * inv_scale,
    ];
    c[11] = backdrop_rect;
    c[12] = [edge_amount, zoom, refr_sign, z_r];
    Common {
        consts: c,
        ior,
        refr_sign,
        dispersion,
        zoom,
        z_r,
        scale,
    }
}

/// Constants for `build_ps_liquid_glass_sm30`.
pub(crate) fn pack_liquid_glass_sm30(quad: &ShaderQuad, backdrop_rect: [f32; 4]) -> GlassConsts {
    let m = common(quad, backdrop_rect);
    let mut c = m.consts;
    c[13] = [
        m.refr_sign * 3.8 * m.dispersion,
        m.zoom * 0.08 * m.dispersion,
        1.0 / m.ior,
        m.scale / 1.6,
    ];
    c
}

fn exact_disp(u_smooth: f32, ior: f32) -> f32 {
    let sin_i = u_smooth * 0.86;
    let theta_i = sin_i.asin();
    let theta_t = (sin_i / ior).clamp(-0.999, 0.999).asin();
    (theta_i - theta_t).tan() * 1.32
}

/// Constants for `build_ps_liquid_glass_sm20` (two-term fit of the exact Snell curve).
pub(crate) fn pack_liquid_glass_sm20(quad: &ShaderQuad, backdrop_rect: [f32; 4]) -> GlassConsts {
    let m = common(quad, backdrop_rect);
    let mut c = m.consts;
    if c[0][0] <= 0.0 {
        c[0][0] = c[10].iter().copied().fold(0.0, f32::max);
    }
    c[13] = [0.0, m.refr_sign * 3.8 * m.dispersion, 0.0, m.scale / 1.6];
    let d1 = exact_disp(1.0, m.ior);
    let dh = exact_disp(0.5, m.ior);
    let k2 = 2.0 * (d1 - 2.0 * dh);
    let k1 = d1 - k2;
    c[14] = [k1, k2, 0.0, 0.0];
    let _ = (m.zoom, m.z_r);
    c
}
