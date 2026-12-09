/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Exact CPU shader kernels for `haus.liquid-glass.v1` and `haus.progressive-blur.v1`.

use gpui::ShaderQuad;

use crate::renderer::soft::blur::BlurredBackdrop;

use super::{
    apply_saturation, haus_glass_rim, haus_glass_rim_composite, haus_glass_shape, hypot2,
    interleaved_noise, mix3, smoothstep,
};

const ROOK_OFFSETS: [[f32; 2]; 8] = [
    [-0.4375, -0.1875],
    [-0.3125, 0.3125],
    [-0.1875, -0.4375],
    [-0.0625, 0.0625],
    [0.0625, -0.3125],
    [0.1875, 0.4375],
    [0.3125, -0.0625],
    [0.4375, 0.1875],
];

const BEVEL_LUT_STEPS: usize = 128;

#[inline]
fn haus_bevel_disp_exact(inside_px: f32, z_r: f32, ior: f32) -> f32 {
    let u = (1.0 - (inside_px / z_r)).clamp(0.0, 1.0);
    let u_smooth = u * u * (3.0 - 2.0 * u);
    let meniscus = smoothstep(0.0, 2.8, inside_px);
    let sin_i = u_smooth * 0.86;
    let theta_i = sin_i.asin();
    let theta_t = (sin_i / ior).clamp(-0.999, 0.999).asin();
    (theta_i - theta_t).tan() * 1.32 * meniscus
}

/// Precomputed per-quad constants and 129-entry Snell bevel LUT for `haus.liquid-glass.v1`,
/// eliminating all `asin()` / `tan()` transcendental calls from the 8-Rooks pixel loop.
pub(super) struct LiquidGlassPrep {
    bevel_lut: [f32; BEVEL_LUT_STEPS + 1],
    z_r: f32,
    inv_z_r_steps: f32,
    refraction_dial: f32,
    dispersion: f32,
    saturation: f32,
    specular_dial: f32,
    edge_highlight: f32,
    darkened_edge: f32,
    native_rim: bool,
    tint: [f32; 3],
    tint_opacity: f32,
    is_dark: f32,
    zoom_factor: f32,
    edge_amount: f32,
    refr_sign: f32,
    aa: f32,
    pub(super) flat_margin_log: f32,
    pub(super) can_skip_interior_sdf: bool,
}

impl LiquidGlassPrep {
    pub(super) fn new(quad: &ShaderQuad, scale_factor: f32) -> Self {
        let z_r = quad.params[1].max(4.0);
        let ior = quad.params[2].max(1.05);
        let refraction_dial = quad.params[3];
        let dispersion = quad.params[4];
        let saturation = quad.params[5];
        let specular_dial = quad.params[6];
        let edge_highlight = quad.params[7];
        let darkened_edge = quad.params[8];
        let native_rim = quad.params[9] > 0.5;
        let tint_opacity = quad.params[10].clamp(0.0, 1.0);
        let is_dark = quad.params[11].clamp(0.0, 1.0);
        let raw_mag = quad.params[12];
        let magnification = if raw_mag > 0.01 {
            raw_mag.clamp(0.5, 2.5)
        } else {
            1.0
        };
        let zoom_factor = 1.0 - (1.0 / magnification);
        let edge_amount = (z_r * 1.25).min(20.0) * refraction_dial;
        let refr_sign = if refraction_dial >= 0.0 { 1.0 } else { -1.0 };

        let mut bevel_lut = [0.0f32; BEVEL_LUT_STEPS + 1];
        for (i, slot) in bevel_lut.iter_mut().enumerate() {
            let inside_px = (i as f32 / BEVEL_LUT_STEPS as f32) * z_r;
            *slot = haus_bevel_disp_exact(inside_px, z_r, ior);
        }

        Self {
            bevel_lut,
            z_r,
            inv_z_r_steps: BEVEL_LUT_STEPS as f32 / z_r,
            refraction_dial,
            dispersion,
            saturation,
            specular_dial,
            edge_highlight,
            darkened_edge,
            native_rim,
            tint: [quad.colors[0][0], quad.colors[0][1], quad.colors[0][2]],
            tint_opacity,
            is_dark,
            zoom_factor,
            edge_amount,
            refr_sign,
            aa: 1.0 / scale_factor.max(1.0),
            flat_margin_log: (z_r + 1.0).max(10.0) + 1.0,
            can_skip_interior_sdf: zoom_factor.abs() <= 1e-4,
        }
    }

    #[inline(always)]
    fn bevel_disp(&self, inside_px: f32) -> f32 {
        if inside_px <= 0.0 || inside_px >= self.z_r {
            return 0.0;
        }
        let scaled = inside_px * self.inv_z_r_steps;
        let idx = (scaled as usize).min(BEVEL_LUT_STEPS - 1);
        let frac = scaled - idx as f32;
        let lo = self.bevel_lut[idx];
        lo + (self.bevel_lut[idx + 1] - lo) * frac
    }
}

#[inline]
fn sample_backdrop_elem_uv(
    quad: &ShaderQuad,
    backdrop: Option<&BlurredBackdrop>,
    uv_x: f32,
    uv_y: f32,
) -> [f32; 4] {
    let Some(bg) = backdrop else {
        return [0.0, 0.0, 0.0, 1.0];
    };
    let sx = quad.bounds.origin.x.0 + uv_x.clamp(0.0, 1.0) * quad.bounds.size.width.0;
    let sy = quad.bounds.origin.y.0 + uv_y.clamp(0.0, 1.0) * quad.bounds.size.height.0;
    bg.sample_screen_rgba(sx, sy)
}

/// Exact flat-interior fast path when guaranteed `inside >= max(z_r + 1, 10)` and `magnification == 1`:
/// skips `haus_glass_shape` and rim/bevel logic completely with bit-identical output.
#[inline]
pub(super) fn shade_liquid_glass_interior(
    quad: &ShaderQuad,
    prep: &LiquidGlassPrep,
    backdrop: Option<&BlurredBackdrop>,
    uv_x: f32,
    uv_y: f32,
    frag_x: f32,
    frag_y: f32,
) -> [f32; 4] {
    let s = sample_backdrop_elem_uv(quad, backdrop, uv_x, uv_y);
    let mut col = apply_saturation([s[0], s[1], s[2]], prep.saturation);
    col = mix3(col, prep.tint, prep.tint_opacity);
    let noise = (interleaved_noise(frag_x, frag_y) - 0.5) / 255.0;
    [
        (col[0] + noise).clamp(0.0, 1.0),
        (col[1] + noise).clamp(0.0, 1.0),
        (col[2] + noise).clamp(0.0, 1.0),
        1.0,
    ]
}

#[allow(clippy::too_many_arguments)]
pub(super) fn shade_liquid_glass(
    quad: &ShaderQuad,
    prep: &LiquidGlassPrep,
    backdrop: Option<&BlurredBackdrop>,
    uv_x: f32,
    uv_y: f32,
    frag_x: f32,
    frag_y: f32,
    log_w: f32,
    log_h: f32,
    logical_radii: [f32; 4],
) -> [f32; 4] {
    let sz_x = log_w.max(1.0);
    let sz_y = log_h.max(1.0);
    let hw = sz_x * 0.5;
    let hh = sz_y * 0.5;
    let px = (uv_x - 0.5) * sz_x;
    let py = (uv_y - 0.5) * sz_y;

    let quad_radius = if px < 0.0 {
        if py < 0.0 {
            logical_radii[0]
        } else {
            logical_radii[3]
        }
    } else if py < 0.0 {
        logical_radii[1]
    } else {
        logical_radii[2]
    };
    let explicit_radius = quad.params[0];
    let corner_r = if explicit_radius > 0.0 {
        explicit_radius
    } else {
        quad_radius
    };

    let shape = haus_glass_shape(px, py, hw, hh, corner_r);
    let sdf = shape[0];
    let inside = -sdf;
    let aa = prep.aa;
    let aa_mask = 1.0 - smoothstep(-aa * 0.8, aa * 0.8, sdf);
    if aa_mask <= 0.001 {
        return [0.0; 4];
    }

    let z_r = prep.z_r;
    let in_bevel = inside < z_r + 1.0;

    // Flat-interior early-out avoids 4x finite-diff SDF + 8-Rooks on >80% of glass card area.
    let need_normals = in_bevel
        || (inside < 10.0
            && (prep.native_rim || prep.specular_dial > 0.001 || prep.edge_highlight > 0.001));
    let (n_edge, n_out) = if need_normals {
        let grad_eps = 0.75;
        let sdf_dx = haus_glass_shape(px + grad_eps, py, hw, hh, corner_r)[0]
            - haus_glass_shape(px - grad_eps, py, hw, hh, corner_r)[0];
        let sdf_dy = haus_glass_shape(px, py + grad_eps, hw, hh, corner_r)[0]
            - haus_glass_shape(px, py - grad_eps, hw, hh, corner_r)[0];
        let grad_len = hypot2(sdf_dx, sdf_dy);
        let n_edge = if grad_len > 0.0001 {
            let inv = 1.0 / grad_len;
            [sdf_dx * inv, sdf_dy * inv]
        } else {
            let sx = shape[1] + 0.0001;
            let sy = shape[2] + 0.0001;
            let inv = 1.0 / hypot2(sx, sy).max(1e-5);
            [sx * inv, sy * inv]
        };
        let npx = (px / hw.max(1.0)).clamp(-1.0, 1.0) + 0.0001;
        let npy = (py / hh.max(1.0)).clamp(-1.0, 1.0) + 0.0001;
        let inv_ncl = 1.0 / hypot2(npx, npy).max(1e-5);
        let ox = n_edge[0] * 0.88 + npx * inv_ncl * 0.12;
        let oy = n_edge[1] * 0.88 + npy * inv_ncl * 0.12;
        let inv_ol = 1.0 / hypot2(ox, oy).max(1e-5);
        (n_edge, [ox * inv_ol, oy * inv_ol])
    } else {
        ([shape[1], shape[2]], [shape[1], shape[2]])
    };

    let zoom_factor = prep.zoom_factor;
    let edge_amount = prep.edge_amount;
    let refr_sign = prep.refr_sign;
    let dispersion = prep.dispersion;
    let inv_sz_x = 1.0 / sz_x;
    let inv_sz_y = 1.0 / sz_y;

    let frosted = if in_bevel && prep.refraction_dial.abs() > 0.001 {
        let mut acc = [0.0f32; 3];
        let no_disp = dispersion.abs() <= 1e-4;
        for sub in ROOK_OFFSETS {
            let psx = px + sub[0];
            let psy = py + sub[1];
            let inside_sub = (inside - (sub[0] * n_edge[0] + sub[1] * n_edge[1])).max(0.0);
            let disp_sub = prep.bevel_disp(inside_sub);
            let refr_x = -psx * zoom_factor - n_out[0] * (disp_sub * edge_amount);
            let refr_y = -psy * zoom_factor - n_out[1] * (disp_sub * edge_amount);
            let base_x = psx + hw + refr_x;
            let base_y = psy + hh + refr_y;
            if no_disp {
                let s = sample_backdrop_elem_uv(quad, backdrop, base_x * inv_sz_x, base_y * inv_sz_y);
                acc[0] += s[0];
                acc[1] += s[1];
                acc[2] += s[2];
            } else {
                let chroma_x = -n_out[0] * (refr_sign * disp_sub * 3.8 * dispersion)
                    - psx * (zoom_factor * 0.08 * dispersion);
                let chroma_y = -n_out[1] * (refr_sign * disp_sub * 3.8 * dispersion)
                    - psy * (zoom_factor * 0.08 * dispersion);
                let r = sample_backdrop_elem_uv(
                    quad,
                    backdrop,
                    (base_x + chroma_x) * inv_sz_x,
                    (base_y + chroma_y) * inv_sz_y,
                )[0];
                let g = sample_backdrop_elem_uv(quad, backdrop, base_x * inv_sz_x, base_y * inv_sz_y)[1];
                let b = sample_backdrop_elem_uv(
                    quad,
                    backdrop,
                    (base_x - chroma_x) * inv_sz_x,
                    (base_y - chroma_y) * inv_sz_y,
                )[2];
                acc[0] += r;
                acc[1] += g;
                acc[2] += b;
            }
        }
        [acc[0] * 0.125, acc[1] * 0.125, acc[2] * 0.125]
    } else if !in_bevel && zoom_factor.abs() <= 1e-4 {
        let s = sample_backdrop_elem_uv(quad, backdrop, uv_x, uv_y);
        [s[0], s[1], s[2]]
    } else {
        let disp_edge = if in_bevel {
            prep.bevel_disp(inside)
        } else {
            0.0
        };
        let refr_x = -px * zoom_factor - n_out[0] * (disp_edge * edge_amount);
        let refr_y = -py * zoom_factor - n_out[1] * (disp_edge * edge_amount);
        let base_x = px + hw + refr_x;
        let base_y = py + hh + refr_y;
        if dispersion.abs() <= 1e-4 {
            let s = sample_backdrop_elem_uv(quad, backdrop, base_x * inv_sz_x, base_y * inv_sz_y);
            [s[0], s[1], s[2]]
        } else {
            let chroma_x = -n_out[0] * (refr_sign * disp_edge * 3.8 * dispersion)
                - px * (zoom_factor * 0.08 * dispersion);
            let chroma_y = -n_out[1] * (refr_sign * disp_edge * 3.8 * dispersion)
                - py * (zoom_factor * 0.08 * dispersion);
            let r = sample_backdrop_elem_uv(
                quad,
                backdrop,
                (base_x + chroma_x) * inv_sz_x,
                (base_y + chroma_y) * inv_sz_y,
            )[0];
            let g = sample_backdrop_elem_uv(quad, backdrop, base_x * inv_sz_x, base_y * inv_sz_y)[1];
            let b = sample_backdrop_elem_uv(
                quad,
                backdrop,
                (base_x - chroma_x) * inv_sz_x,
                (base_y - chroma_y) * inv_sz_y,
            )[2];
            [r, g, b]
        }
    };

    let mut col = apply_saturation(frosted, prep.saturation);
    col = mix3(col, prep.tint, prep.tint_opacity);

    let edge_dist = inside.max(0.0);
    let mut fin = if edge_dist < 10.0 {
        let base = if prep.darkened_edge > 0.001 {
            let dark_d = (edge_dist - 0.85) * (1.0 / 1.4);
            let dark_rim = (-(dark_d * dark_d)).exp() * prep.darkened_edge;
            let k = 1.0 - dark_rim;
            [col[0] * k, col[1] * k, col[2] * k]
        } else {
            col
        };
        if prep.native_rim {
            let rim_light = haus_glass_rim(edge_dist, n_edge[1], aa);
            haus_glass_rim_composite(base, rim_light, prep.is_dark)
        } else {
            let a_key = ((-n_out[0] * 0.7071 - n_out[1] * 0.7071) + 0.35).clamp(0.0, 1.0);
            let a_fill = ((n_out[0] * 0.7071 + n_out[1] * 0.7071) + 0.15).clamp(0.0, 1.0) * 0.25;
            let total_hl = if prep.specular_dial > 0.001 && edge_dist < 2.5 {
                let hairline_d = (edge_dist - 0.45) * (1.0 / 0.35);
                (-(hairline_d * hairline_d)).exp() * (a_key * 0.42 + a_fill * 0.15) * prep.specular_dial
            } else {
                0.0
            };
            let edge_rim = if prep.edge_highlight > 0.001 && edge_dist < 5.5 {
                let rim_d = (edge_dist - 0.65) * (1.0 / 1.1);
                (-(rim_d * rim_d)).exp() * (a_key * 0.65 + a_fill * 0.25 + 0.18) * prep.edge_highlight
            } else {
                0.0
            };
            let hl = (total_hl + edge_rim).min(0.95);
            [
                base[0] + (1.0 - col[0]) * hl,
                base[1] + (1.0 - col[1]) * hl,
                base[2] + (1.0 - col[2]) * hl,
            ]
        }
    } else {
        col
    };

    let noise = (interleaved_noise(frag_x, frag_y) - 0.5) / 255.0;
    fin[0] = (fin[0] + noise).clamp(0.0, 1.0);
    fin[1] = (fin[1] + noise).clamp(0.0, 1.0);
    fin[2] = (fin[2] + noise).clamp(0.0, 1.0);
    [fin[0], fin[1], fin[2], aa_mask]
}

pub(super) fn shade_progressive_blur(
    quad: &ShaderQuad,
    backdrop: Option<&BlurredBackdrop>,
    uv_x: f32,
    uv_y: f32,
) -> [f32; 4] {
    let coord = if quad.params[1] > 0.5 {
        1.0 - uv_y
    } else {
        uv_y
    };
    let plateau = if quad.params[2] > 0.001 {
        quad.params[2]
    } else {
        1.0
    };
    let strength = smoothstep(quad.params[0], plateau.max(quad.params[0] + 0.001), coord);
    if strength <= 0.001 {
        return [0.0; 4];
    }
    let blurred = sample_backdrop_elem_uv(quad, backdrop, uv_x, uv_y);
    [blurred[0], blurred[1], blurred[2], strength]
}
