/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Exact CPU shader kernels for `haus.gradient.v1`, `haus.glass-rim.v1`,
//! and the safe fallback for unrecognized future custom shaders.

use gpui::ShaderQuad;

use crate::renderer::shaders::GlassRimMotion;
use crate::renderer::soft::color::{oklab_to_srgb, srgb_to_oklab};

use super::{
    apply_saturation, dither_rgb, fract, haus_glass_rim, haus_glass_rim_composite,
    haus_glass_shape, hypot2, mix, mix3, smoothstep,
};

/// Precomputed per-quad constants for `haus.gradient.v1` eliminating per-pixel
/// `sin`/`cos`, `powf(2.4)`, and `cbrt()` stop conversions.
#[derive(Clone, Copy)]
pub(super) struct GradientPrep {
    dx: f32,
    dy: f32,
    inv_denom: f32,
    use_oklab: bool,
    oklab_stops: [[f32; 3]; 4],
}

impl GradientPrep {
    pub(super) fn new(quad: &ShaderQuad) -> Self {
        let angle_rad = quad.params[5];
        let dx = angle_rad.sin();
        let dy = -angle_rad.cos();
        let inv_denom = 1.0 / (dx.abs() + dy.abs()).max(1e-4);
        let use_oklab = quad.params[7] > 0.5;
        let oklab_stops = if use_oklab {
            [
                srgb_to_oklab([quad.colors[0][0], quad.colors[0][1], quad.colors[0][2]]),
                srgb_to_oklab([quad.colors[1][0], quad.colors[1][1], quad.colors[1][2]]),
                srgb_to_oklab([quad.colors[2][0], quad.colors[2][1], quad.colors[2][2]]),
                srgb_to_oklab([quad.colors[3][0], quad.colors[3][1], quad.colors[3][2]]),
            ]
        } else {
            [[0.0; 3]; 4]
        };
        Self {
            dx,
            dy,
            inv_denom,
            use_oklab,
            oklab_stops,
        }
    }

    #[inline]
    fn mix_stops(&self, quad: &ShaderQuad, i0: usize, i1: usize, t: f32) -> [f32; 4] {
        let t = t.clamp(0.0, 1.0);
        let a = quad.colors[i0];
        let b = quad.colors[i1];
        let alpha = a[3] + (b[3] - a[3]) * t;
        if self.use_oklab {
            let la = self.oklab_stops[i0];
            let lb = self.oklab_stops[i1];
            let rgb = oklab_to_srgb([
                la[0] + (lb[0] - la[0]) * t,
                la[1] + (lb[1] - la[1]) * t,
                la[2] + (lb[2] - la[2]) * t,
            ]);
            [rgb[0], rgb[1], rgb[2], alpha]
        } else {
            [
                a[0] + (b[0] - a[0]) * t,
                a[1] + (b[1] - a[1]) * t,
                a[2] + (b[2] - a[2]) * t,
                alpha,
            ]
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn shade_gradient(
    quad: &ShaderQuad,
    prep: &GradientPrep,
    uv_x: f32,
    uv_y: f32,
    frag_x: f32,
    frag_y: f32,
    logical_dist: f32,
    scale_factor: f32,
) -> [f32; 4] {
    let mode = quad.params[4];
    let angle_rad = quad.params[5];
    let stop_count = quad.params[6];
    let cx = quad.params[8];
    let cy = quad.params[9];
    let rx = quad.params[10].max(1e-4);
    let ry = quad.params[11].max(1e-4);

    let t = if mode < 0.5 {
        (((uv_x - 0.5) * prep.dx + (uv_y - 0.5) * prep.dy) * prep.inv_denom + 0.5).clamp(0.0, 1.0)
    } else if mode < 1.5 {
        hypot2((uv_x - cx) / rx, (uv_y - cy) / ry).clamp(0.0, 1.0)
    } else {
        let angle = (uv_x - cx).atan2(-(uv_y - cy)) - angle_rad;
        fract(angle / std::f32::consts::TAU)
    };

    let p0 = quad.params[0];
    let p1 = quad.params[1];
    let p2 = quad.params[2];
    let p3 = quad.params[3];

    let color = if stop_count <= 1.5 {
        quad.colors[0]
    } else if t <= p0 {
        quad.colors[0]
    } else if t <= p1 {
        let local = ((t - p0) / (p1 - p0).max(1e-4)).clamp(0.0, 1.0);
        prep.mix_stops(quad, 0, 1, local)
    } else if stop_count > 2.5 && t <= p2 {
        let local = ((t - p1) / (p2 - p1).max(1e-4)).clamp(0.0, 1.0);
        prep.mix_stops(quad, 1, 2, local)
    } else if stop_count > 3.5 && t <= p3 {
        let local = ((t - p2) / (p3 - p2).max(1e-4)).clamp(0.0, 1.0);
        prep.mix_stops(quad, 2, 3, local)
    } else if stop_count > 3.5 {
        quad.colors[3]
    } else if stop_count > 2.5 {
        quad.colors[2]
    } else {
        quad.colors[1]
    };

    let rgb = dither_rgb([color[0], color[1], color[2]], frag_x, frag_y);
    let aa_mask = (0.5 - logical_dist * scale_factor).clamp(0.0, 1.0);
    [rgb[0], rgb[1], rgb[2], color[3].clamp(0.0, 1.0) * aa_mask]
}

/// Precomputed per-quad constants for `haus.glass-rim.v1` eliminating per-pixel
/// `sin`/`cos` calls in `linear_pos` and `adjust_color` plus redundant stop mixes.
#[derive(Clone, Copy)]
pub(super) struct GlassRimPrep {
    radius: f32,
    is_dark: f32,
    strength: f32,
    opacity: f32,
    ref_plate: f32,
    inv_headroom: f32,
    dark_edge_scale: f32,
    mode: i32,
    is_panel: bool,
    circular: bool,
    continuous: bool,
    lin_dx: f32,
    lin_dy: f32,
    lin_inv_denom: f32,
    hue_sin: f32,
    hue_cos: f32,
    has_hue: bool,
    has_sat: bool,
    motion: GlassRimMotion,
    s0: [f32; 3],
    s1: [f32; 3],
    s2: [f32; 3],
    r0: [f32; 3],
    r1: [f32; 3],
    c1_rad: [f32; 3],
    c2_rad: [f32; 3],
    c3_rad: [f32; 3],
}

impl GlassRimPrep {
    pub(super) fn new(quad: &ShaderQuad, motion: GlassRimMotion) -> Self {
        let is_dark = quad.params[1].clamp(0.0, 1.0);
        let strength = quad.params[2];
        let ref_plate = quad.params[4];
        let mode = quad.params[5].round() as i32;
        let is_panel = quad.params[7].round() as i32 == 1;
        let angle_deg: f32 = if mode == 1 {
            if is_panel { 165.0 } else { 155.0 }
        } else if is_panel {
            160.0
        } else {
            145.0
        };
        let rad = angle_deg.to_radians();
        let lin_dx = rad.sin();
        let lin_dy = -rad.cos();
        let lin_inv_denom = 1.0 / (lin_dx.abs() + lin_dy.abs()).max(1e-4);

        let has_hue = motion.hue_deg.abs() > 1e-4;
        let (hue_sin, hue_cos) = if has_hue {
            motion.hue_deg.to_radians().sin_cos()
        } else {
            (0.0, 1.0)
        };

        let c1 = [quad.colors[0][0], quad.colors[0][1], quad.colors[0][2]];
        let c2 = [quad.colors[1][0], quad.colors[1][1], quad.colors[1][2]];
        let c3 = [quad.colors[2][0], quad.colors[2][1], quad.colors[2][2]];
        let (s0, s1, s2) = if mode == 1 {
            (
                mix3(c1, [1.0; 3], if is_panel { 0.38 } else { 0.34 }),
                mix3(c1, [1.0; 3], if is_panel { 0.64 } else { 0.60 }),
                mix3(c1, [1.0; 3], if is_panel { 0.48 } else { 0.44 }),
            )
        } else {
            (
                mix3(c1, [1.0; 3], if is_panel { 0.34 } else { 0.30 }),
                mix3(c2, [1.0; 3], if is_panel { 0.44 } else { 0.38 }),
                mix3(c3, [1.0; 3], if is_panel { 0.36 } else { 0.32 }),
            )
        };
        Self {
            radius: quad.params[0],
            is_dark,
            strength,
            opacity: quad.params[3],
            ref_plate,
            inv_headroom: 1.0 / (1.0 - ref_plate).max(0.08),
            dark_edge_scale: mix(0.095, 0.08, is_dark) * strength,
            mode,
            is_panel,
            circular: quad.params[8] > 0.5,
            continuous: quad.params[10] > 0.5,
            lin_dx,
            lin_dy,
            lin_inv_denom,
            hue_sin,
            hue_cos,
            has_hue,
            has_sat: (motion.sat - 1.0).abs() > 1e-4,
            motion,
            s0,
            s1,
            s2,
            r0: mix3(c1, [1.0; 3], if is_panel { 0.28 } else { 0.24 }),
            r1: mix3(c1, [1.0; 3], if is_panel { 0.56 } else { 0.48 }),
            c1_rad: mix3(c1, [1.0; 3], if is_panel { 0.22 } else { 0.18 }),
            c2_rad: mix3(c2, [1.0; 3], if is_panel { 0.26 } else { 0.24 }),
            c3_rad: mix3(c3, [1.0; 3], if is_panel { 0.28 } else { 0.22 }),
        }
    }

    #[inline(always)]
    fn linear_pos(&self, uv_x: f32, uv_y: f32) -> f32 {
        (((uv_x - 0.5) * self.lin_dx + (uv_y - 0.5) * self.lin_dy) * self.lin_inv_denom + 0.5)
            .clamp(0.0, 1.0)
    }

    #[inline]
    fn adjust_color(&self, col: [f32; 3]) -> [f32; 3] {
        let mut out = if self.has_hue {
            let s = self.hue_sin;
            let c = self.hue_cos;
            const K: f32 = 0.577350269;
            let k_dot = (col[0] + col[1] + col[2]) * K;
            let cross = [
                K * (col[2] - col[1]),
                K * (col[0] - col[2]),
                K * (col[1] - col[0]),
            ];
            let one_minus_c = 1.0 - c;
            [
                (col[0] * c + cross[0] * s + K * k_dot * one_minus_c).clamp(0.0, 1.0),
                (col[1] * c + cross[1] * s + K * k_dot * one_minus_c).clamp(0.0, 1.0),
                (col[2] * c + cross[2] * s + K * k_dot * one_minus_c).clamp(0.0, 1.0),
            ]
        } else {
            col
        };
        if self.has_sat {
            out = apply_saturation(out, self.motion.sat);
        }
        [
            (out[0] * self.motion.bright).clamp(0.0, 1.0),
            (out[1] * self.motion.bright).clamp(0.0, 1.0),
            (out[2] * self.motion.bright).clamp(0.0, 1.0),
        ]
    }
}

#[inline]
fn rim_round_rect_normal(px: f32, py: f32, hw: f32, hh: f32, radii: [f32; 4]) -> [f32; 2] {
    let rad = if px < 0.0 {
        if py < 0.0 { radii[0] } else { radii[3] }
    } else if py < 0.0 {
        radii[1]
    } else {
        radii[2]
    };
    let cx = px.abs() - hw + rad;
    let cy = py.abs() - hh + rad;
    let nrx = cx.max(0.0);
    let nry = cy.max(0.0);
    let nlen = hypot2(nrx, nry);
    let (dx, dy) = if nlen > 0.0 {
        let inv = 1.0 / nlen.max(0.0001);
        (nrx * inv, nry * inv)
    } else if cx > cy {
        (1.0, 0.0)
    } else {
        (0.0, 1.0)
    };
    [
        dx * if px >= 0.0 { 1.0 } else { -1.0 },
        dy * if py >= 0.0 { 1.0 } else { -1.0 },
    ]
}

#[inline]
fn radial_t(uv_x: f32, uv_y: f32, cx: f32, cy: f32, stop_frac: f32) -> f32 {
    let sf = stop_frac.max(0.05);
    let far_x = cx.max(1.0 - cx) * sf;
    let far_y = cy.max(1.0 - cy) * sf;
    hypot2((uv_x - cx) / far_x, (uv_y - cy) / far_y).clamp(0.0, 1.0)
}

#[allow(clippy::too_many_arguments)]
pub(super) fn shade_glass_rim(
    prep: &GlassRimPrep,
    uv_x: f32,
    uv_y: f32,
    frag_x: f32,
    frag_y: f32,
    log_w: f32,
    log_h: f32,
    scale_factor: f32,
    logical_dist: f32,
    logical_radii: [f32; 4],
) -> [f32; 4] {
    let sz_x = log_w.max(1.0);
    let sz_y = log_h.max(1.0);
    let hw = sz_x * 0.5;
    let hh = sz_y * 0.5;
    let px = (uv_x - 0.5) * sz_x;
    let py = (uv_y - 0.5) * sz_y;

    let (sdf, n_edge) = if prep.circular {
        let rad = prep.radius.abs().min(hw.min(hh)).max(0.001);
        let lp = hypot2(px, py);
        let n = if lp > 1e-4 {
            let inv = 1.0 / lp;
            [px * inv, py * inv]
        } else {
            [0.0, 1.0]
        };
        (lp - rad, n)
    } else if prep.continuous {
        let s = haus_glass_shape(px, py, hw, hh, prep.radius);
        (s[0], [s[1], s[2]])
    } else {
        (logical_dist, rim_round_rect_normal(px, py, hw, hh, logical_radii))
    };

    let aa = 1.0 / scale_factor.max(1.0);
    let aa_mask = 1.0 - smoothstep(-aa * 0.5, aa * 0.5, sdf);
    let dist_in = -sdf;
    if aa_mask <= 0.001 || dist_in > 9.5 {
        return [0.0; 4];
    }

    let rim = haus_glass_rim(dist_in.max(0.0), n_edge[1], aa);
    let light_a = if rim > 0.0 {
        let comp = haus_glass_rim_composite([prep.ref_plate; 3], rim, prep.is_dark);
        let lum = (comp[0] + comp[1] + comp[2]) * (1.0 / 3.0);
        ((lum - prep.ref_plate).max(0.0) * prep.inv_headroom * prep.strength).clamp(0.0, 1.0)
    } else {
        0.0
    };

    let dark_a = if (0.0..=1.1).contains(&dist_in) && n_edge[0].abs() > 0.78 {
        (1.0 - dist_in * (1.0 / 1.1)).clamp(0.0, 1.0)
            * ((n_edge[0].abs() - 0.78) * (1.0 / 0.22))
            * prep.dark_edge_scale
    } else {
        0.0
    };

    let mask_a = (light_a + dark_a * (1.0 - light_a)).clamp(0.0, 1.0);
    if mask_a <= 0.001 {
        return [0.0; 4];
    }

    let neutral = (light_a / mask_a).clamp(0.0, 1.0);
    let mut rgb = [neutral; 3];
    let mut fx_op = 1.0f32;
    let is_panel = prep.is_panel;

    if prep.mode == 1 {
        let lt = prep.linear_pos(uv_x, uv_y);
        let lin = if lt <= 0.52 {
            mix3(prep.s0, prep.s1, (lt * (1.0 / 0.52)).clamp(0.0, 1.0))
        } else {
            mix3(prep.s1, prep.s2, ((lt - 0.52) * (1.0 / 0.48)).clamp(0.0, 1.0))
        };
        let (rcx, rcy) = if is_panel { (0.50, 0.00) } else { (0.12, 0.10) };
        let rt = radial_t(uv_x, uv_y, rcx, rcy, 0.78);
        let rad_col = if rt <= 0.59 {
            mix3(prep.r0, prep.r1, (rt * (1.0 / 0.59)).clamp(0.0, 1.0))
        } else {
            prep.r1
        };
        let rad_a = if rt <= 0.59 {
            1.0
        } else {
            (1.0 - (rt - 0.59) * (1.0 / 0.41)).clamp(0.0, 1.0)
        };
        rgb = mix3(lin, rad_col, rad_a);
    } else if prep.mode == 2 {
        let lt = prep.linear_pos(uv_x, uv_y);
        let mut col = if lt <= 0.5 {
            mix3(prep.s0, prep.s1, lt * 2.0)
        } else {
            mix3(prep.s1, prep.s2, (lt - 0.5) * 2.0)
        };
        let d3 = radial_t(
            uv_x,
            uv_y,
            if is_panel { 0.50 } else { 0.52 },
            if is_panel { 0.96 } else { 0.94 },
            0.66,
        );
        col = mix3(col, prep.c3_rad, 1.0 - d3);
        let d2 = radial_t(
            uv_x,
            uv_y,
            if is_panel { 0.78 } else { 0.86 },
            if is_panel { 0.14 } else { 0.24 },
            if is_panel { 0.60 } else { 0.62 },
        );
        col = mix3(col, prep.c2_rad, 1.0 - d2);
        let d1 = radial_t(
            uv_x,
            uv_y,
            if is_panel { 0.24 } else { 0.14 },
            if is_panel { 0.06 } else { 0.12 },
            if is_panel { 0.58 } else { 0.60 },
        );
        rgb = mix3(col, prep.c1_rad, 1.0 - d1);
        fx_op = prep.motion.fx_op;
        rgb = prep.adjust_color(rgb);
    }

    if prep.mode > 0 && prep.is_dark > 0.5 {
        rgb = mix3(rgb, [1.0; 3], light_a * 0.14);
    }
    let rgb = dither_rgb(rgb, frag_x, frag_y);
    let final_a = (mask_a * prep.opacity * fx_op * aa_mask).clamp(0.0, 1.0);
    [rgb[0], rgb[1], rgb[2], final_a]
}

/// Safe fallback for any unrecognized future custom shader: renders base tint & subtle 1px border.
pub(super) fn shade_unknown_fallback(quad: &ShaderQuad, dev_dist: f32) -> [f32; 4] {
    let c = quad.colors[0];
    let base_a = if c[3] > 0.01 { c[3] * 0.35 } else { 0.14 };
    let border = if dev_dist > -1.2 && dev_dist <= 0.5 {
        0.22
    } else {
        0.0
    };
    let a = (base_a + border).clamp(0.0, 1.0);
    [
        c[0].clamp(0.0, 1.0),
        c[1].clamp(0.0, 1.0),
        c[2].clamp(0.0, 1.0),
        a,
    ]
}
