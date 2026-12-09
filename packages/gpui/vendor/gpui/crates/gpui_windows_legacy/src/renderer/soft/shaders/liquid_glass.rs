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
    apply_saturation, haus_glass_rim, haus_glass_rim_composite, haus_glass_shape,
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

#[inline]
fn haus_bevel_disp(inside_px: f32, z_r: f32, ior: f32) -> f32 {
    let u = (1.0 - (inside_px / z_r)).clamp(0.0, 1.0);
    let u_smooth = u * u * (3.0 - 2.0 * u);
    let meniscus = smoothstep(0.0, 2.8, inside_px);
    let sin_i = u_smooth * 0.86;
    let theta_i = sin_i.asin();
    let theta_t = (sin_i / ior).clamp(-0.999, 0.999).asin();
    (theta_i - theta_t).tan() * 1.32 * meniscus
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

#[allow(clippy::too_many_arguments)]
pub(super) fn shade_liquid_glass(
    quad: &ShaderQuad,
    backdrop: Option<&BlurredBackdrop>,
    uv_x: f32,
    uv_y: f32,
    frag_x: f32,
    frag_y: f32,
    log_w: f32,
    log_h: f32,
    scale_factor: f32,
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
    let aa = 1.0 / scale_factor.max(1.0);
    let aa_mask = 1.0 - smoothstep(-aa * 0.8, aa * 0.8, sdf);
    if aa_mask <= 0.001 {
        return [0.0; 4];
    }

    let bevel_width = quad.params[1];
    let ior = quad.params[2].max(1.05);
    let refraction_dial = quad.params[3];
    let dispersion = quad.params[4];
    let saturation = quad.params[5];
    let specular_dial = quad.params[6];
    let edge_highlight = quad.params[7];
    let darkened_edge = quad.params[8];
    let native_rim = quad.params[9];
    let tint_opacity = quad.params[10].clamp(0.0, 1.0);
    let is_dark = quad.params[11].clamp(0.0, 1.0);
    let raw_mag = quad.params[12];
    let magnification = if raw_mag > 0.01 {
        raw_mag.clamp(0.5, 2.5)
    } else {
        1.0
    };

    let z_r = bevel_width.max(4.0);
    let in_bevel = inside < z_r + 1.0;

    // Flat-interior early-out avoids 4x finite-diff SDF + 8-Rooks on >80% of glass card area.
    let need_normals = in_bevel
        || (inside < 10.0
            && (native_rim > 0.5 || specular_dial > 0.001 || edge_highlight > 0.001));
    let (n_edge, n_out) = if need_normals {
        let grad_eps = 0.75;
        let sdf_dx = haus_glass_shape(px + grad_eps, py, hw, hh, corner_r)[0]
            - haus_glass_shape(px - grad_eps, py, hw, hh, corner_r)[0];
        let sdf_dy = haus_glass_shape(px, py + grad_eps, hw, hh, corner_r)[0]
            - haus_glass_shape(px, py - grad_eps, hw, hh, corner_r)[0];
        let grad_len = sdf_dx.hypot(sdf_dy);
        let n_edge = if grad_len > 0.0001 {
            [sdf_dx / grad_len, sdf_dy / grad_len]
        } else {
            let sx = shape[1] + 0.0001;
            let sy = shape[2] + 0.0001;
            let l = sx.hypot(sy).max(1e-5);
            [sx / l, sy / l]
        };
        let npx = (px / hw.max(1.0)).clamp(-1.0, 1.0) + 0.0001;
        let npy = (py / hh.max(1.0)).clamp(-1.0, 1.0) + 0.0001;
        let ncl = npx.hypot(npy).max(1e-5);
        let ox = n_edge[0] * 0.88 + (npx / ncl) * 0.12;
        let oy = n_edge[1] * 0.88 + (npy / ncl) * 0.12;
        let ol = ox.hypot(oy).max(1e-5);
        (n_edge, [ox / ol, oy / ol])
    } else {
        ([shape[1], shape[2]], [shape[1], shape[2]])
    };

    let zoom_factor = 1.0 - (1.0 / magnification);
    let edge_amount = (z_r * 1.25).min(20.0) * refraction_dial;
    let refr_sign = if refraction_dial >= 0.0 { 1.0 } else { -1.0 };

    let frosted = if in_bevel && refraction_dial.abs() > 0.001 {
        let mut acc = [0.0f32; 3];
        for sub in ROOK_OFFSETS {
            let psx = px + sub[0];
            let psy = py + sub[1];
            let inside_sub = (inside - (sub[0] * n_edge[0] + sub[1] * n_edge[1])).max(0.0);
            let disp_sub = haus_bevel_disp(inside_sub, z_r, ior);
            let refr_x = -psx * zoom_factor - n_out[0] * (disp_sub * edge_amount);
            let refr_y = -psy * zoom_factor - n_out[1] * (disp_sub * edge_amount);
            let chroma_x = -n_out[0] * (refr_sign * disp_sub * 3.8 * dispersion)
                - psx * (zoom_factor * 0.08 * dispersion);
            let chroma_y = -n_out[1] * (refr_sign * disp_sub * 3.8 * dispersion)
                - psy * (zoom_factor * 0.08 * dispersion);
            let base_x = psx + hw + refr_x;
            let base_y = psy + hh + refr_y;
            if dispersion.abs() <= 1e-4 {
                let s = sample_backdrop_elem_uv(quad, backdrop, base_x / sz_x, base_y / sz_y);
                acc[0] += s[0];
                acc[1] += s[1];
                acc[2] += s[2];
            } else {
                let r = sample_backdrop_elem_uv(
                    quad,
                    backdrop,
                    (base_x + chroma_x) / sz_x,
                    (base_y + chroma_y) / sz_y,
                )[0];
                let g = sample_backdrop_elem_uv(quad, backdrop, base_x / sz_x, base_y / sz_y)[1];
                let b = sample_backdrop_elem_uv(
                    quad,
                    backdrop,
                    (base_x - chroma_x) / sz_x,
                    (base_y - chroma_y) / sz_y,
                )[2];
                acc[0] += r;
                acc[1] += g;
                acc[2] += b;
            }
        }
        [acc[0] * 0.125, acc[1] * 0.125, acc[2] * 0.125]
    } else if !in_bevel && zoom_factor.abs() <= 1e-4 {
        // Pure flat-interior fast path: single bilinear fetch!
        let s = sample_backdrop_elem_uv(quad, backdrop, uv_x, uv_y);
        [s[0], s[1], s[2]]
    } else {
        let disp_edge = if in_bevel {
            haus_bevel_disp(inside, z_r, ior)
        } else {
            0.0
        };
        let refr_x = -px * zoom_factor - n_out[0] * (disp_edge * edge_amount);
        let refr_y = -py * zoom_factor - n_out[1] * (disp_edge * edge_amount);
        let chroma_x = -n_out[0] * (refr_sign * disp_edge * 3.8 * dispersion)
            - px * (zoom_factor * 0.08 * dispersion);
        let chroma_y = -n_out[1] * (refr_sign * disp_edge * 3.8 * dispersion)
            - py * (zoom_factor * 0.08 * dispersion);
        let base_x = px + hw + refr_x;
        let base_y = py + hh + refr_y;
        let r = sample_backdrop_elem_uv(
            quad,
            backdrop,
            (base_x + chroma_x) / sz_x,
            (base_y + chroma_y) / sz_y,
        )[0];
        let g = sample_backdrop_elem_uv(quad, backdrop, base_x / sz_x, base_y / sz_y)[1];
        let b = sample_backdrop_elem_uv(
            quad,
            backdrop,
            (base_x - chroma_x) / sz_x,
            (base_y - chroma_y) / sz_y,
        )[2];
        [r, g, b]
    };

    let mut col = apply_saturation(frosted, saturation);
    let tint = [quad.colors[0][0], quad.colors[0][1], quad.colors[0][2]];
    col = mix3(col, tint, tint_opacity);

    let edge_dist = inside.max(0.0);
    let mut fin = if edge_dist < 10.0 {
        let a_key = ((-n_out[0] * 0.7071 - n_out[1] * 0.7071) + 0.35).clamp(0.0, 1.0);
        let a_fill = ((n_out[0] * 0.7071 + n_out[1] * 0.7071) + 0.15).clamp(0.0, 1.0) * 0.25;
        let hairline_d = (edge_dist - 0.45) / 0.35;
        let hairline = (-(hairline_d * hairline_d)).exp();
        let total_hl = hairline * (a_key * 0.42 + a_fill * 0.15) * specular_dial;
        let rim_d = (edge_dist - 0.65) / 1.1;
        let edge_rim =
            (-(rim_d * rim_d)).exp() * (a_key * 0.65 + a_fill * 0.25 + 0.18) * edge_highlight;
        let dark_d = (edge_dist - 0.85) / 1.4;
        let dark_rim = (-(dark_d * dark_d)).exp() * darkened_edge;

        let base = [
            col[0] * (1.0 - dark_rim),
            col[1] * (1.0 - dark_rim),
            col[2] * (1.0 - dark_rim),
        ];
        if native_rim > 0.5 {
            let rim_light = haus_glass_rim(edge_dist, n_edge[1], aa);
            haus_glass_rim_composite(base, rim_light, is_dark)
        } else {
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
