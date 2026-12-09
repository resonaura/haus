/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Exact CPU shader kernels mirroring GPUI's `prelude.wgsl` and all 4 canonical
//! Haus shaders (`haus.liquid-glass.v1`, `haus.gradient.v1`, `haus.glass-rim.v1`,
//! `haus.progressive-blur.v1`).

mod liquid_glass;
mod rim_gradient;

use std::sync::Mutex;

use collections::FxHashSet;
use gpui::{ShaderId, ShaderQuad};
#[cfg(not(feature = "target-win95"))]
use rayon::prelude::*;

use crate::renderer::shaders::{ClassifiedShader, HausShaderKind, eval_glass_rim_motion};

use super::blur::BlurredBackdrop;
use super::color::blend_bgra_over;
use super::primitives::ClipRect;
use super::sdf::{QuadCornerShapes, rounded_rect_interior_span, rounded_rect_sdf_prepared};

static WARNED_UNKNOWN_SHADERS: std::sync::OnceLock<Mutex<FxHashSet<ShaderId>>> =
    std::sync::OnceLock::new();

/// Inline Euclidean length `(a*a + b*b).sqrt()` — emits a single `fsqrt` on x87/i586
/// instead of calling IEEE-754 libm `hypotf` (10x+ faster under QEMU TCG).
#[inline(always)]
pub(super) fn hypot2(a: f32, b: f32) -> f32 {
    (a * a + b * b).sqrt()
}

#[inline(always)]
pub(super) fn mix(a: f32, b: f32, t: f32) -> f32 {
    a + (b - a) * t
}

#[inline(always)]
pub(super) fn mix3(a: [f32; 3], b: [f32; 3], t: f32) -> [f32; 3] {
    [
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
        a[2] + (b[2] - a[2]) * t,
    ]
}

#[inline(always)]
pub(super) fn smoothstep(edge0: f32, edge1: f32, x: f32) -> f32 {
    let t = ((x - edge0) / (edge1 - edge0).max(1e-6)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

#[inline(always)]
pub(super) fn fract(x: f32) -> f32 {
    x - x.floor()
}

#[inline(always)]
pub(super) fn dot3(a: [f32; 3], b: [f32; 3]) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

#[inline(always)]
pub(super) fn interleaved_noise(fx: f32, fy: f32) -> f32 {
    let d = fx.floor() * 0.06711056 + fy.floor() * 0.00583715;
    fract(52.9829189 * fract(d))
}

#[inline(always)]
pub(super) fn dither_rgb(rgb: [f32; 3], fx: f32, fy: f32) -> [f32; 3] {
    let a = interleaved_noise(fx, fy);
    let b = interleaved_noise(fx + 113.0, fy + 71.0);
    let delta = (a + b - 1.0) * (1.0 / 255.0);
    [
        (rgb[0] + delta).clamp(0.0, 1.0),
        (rgb[1] + delta).clamp(0.0, 1.0),
        (rgb[2] + delta).clamp(0.0, 1.0),
    ]
}

#[inline]
pub(super) fn sd_rounded_rect(px: f32, py: f32, hw: f32, hh: f32, radii: [f32; 4]) -> f32 {
    let raw_r = if px < 0.0 {
        if py < 0.0 { radii[0] } else { radii[3] }
    } else if py < 0.0 {
        radii[1]
    } else {
        radii[2]
    };
    let r = raw_r.clamp(0.0, hw.min(hh));
    let cx = px.abs() - hw + r;
    let cy = py.abs() - hh + r;
    hypot2(cx.max(0.0), cy.max(0.0)) + cx.max(cy).min(0.0) - r
}

/// Exact port of `haus_glass_shape` / `rim_shape_sdf` continuous superellipse SDF + outward normal.
#[inline]
pub(super) fn haus_glass_shape(px: f32, py: f32, hw: f32, hh: f32, radius: f32) -> [f32; 3] {
    let r = radius.abs().min(hw.min(hh)).max(0.001);
    let extent = r * 1.5286649465560913;
    let ax = px.abs();
    let ay = py.abs();
    // Exact zero-error straight-edge fast path (skips 3x sqrt + polynomial on ~80% of rim/bevel pixels).
    if ax <= hw - extent && ay >= hh - r {
        return [ay - hh, 0.0, if py >= 0.0 { 1.0 } else { -1.0 }];
    }
    if ay <= hh - extent && ax >= hw - r {
        return [ax - hw, if px >= 0.0 { 1.0 } else { -1.0 }, 0.0];
    }
    let inv_r = 1.0 / r;
    let bx = ((hw * inv_r - 1.52866) * (-1.0 / 0.52866)).clamp(0.0, 1.0);
    let by = ((hh * inv_r - 1.52866) * (-1.0 / 0.52866)).clamp(0.0, 1.0);
    let normal_extent = mix(extent, r, bx.max(by));
    let corner_x = ax - hw + normal_extent;
    let corner_y = ay - hh + normal_extent;
    let inv_extent = 1.0 / extent;
    let qx = ((ax - hw + extent) * inv_extent).max(0.0);
    let qy = ((ay - hh + extent) * inv_extent).max(0.0);
    let major = qx.max(qy);
    let minor = qx.min(qy);
    let t = if major > 0.0 {
        (minor / major).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let poly = (((3.1560099124908447 - t * 0.9260540008544922) * t - 3.6412200927734375) * t
        + 1.268030047416687)
        * t
        + 0.2685309946537018;
    let mag = hypot2(qx, qy);
    let denom = 1.0 - t * t * mag.clamp(0.0, 1.0) * poly;
    let continuous = mag + 1.0 - 1.0 / denom.max(1e-5);
    let cx = (qx * 1.5286649465560913 - 0.5286650061607361).max(0.0);
    let cy = (qy * 1.5286649465560913 - 0.5286650061607361).max(0.0);
    let circular = hypot2(cx, cy) * 0.6541655659675598 + 0.3458344340324402;
    let orientation = if qy > qx { 1.0 } else { -1.0 };
    let weight = (0.5 - orientation + orientation * t).clamp(0.0, 1.0);
    let dx = mix(continuous, circular, bx);
    let dy = mix(continuous, circular, by);
    let dist = (mix(dx, dy, weight) - 1.0) * extent + corner_x.max(corner_y).min(0.0);

    let nrx = corner_x.max(0.0);
    let nry = corner_y.max(0.0);
    let nlen = hypot2(nrx, nry);
    let (ndx, ndy) = if nlen > 0.0 {
        let inv = 1.0 / nlen.max(0.0001);
        (nrx * inv, nry * inv)
    } else if corner_x > corner_y {
        (1.0, 0.0)
    } else {
        (0.0, 1.0)
    };
    let sx = if px >= 0.0 { 1.0 } else { -1.0 };
    let sy = if py >= 0.0 { 1.0 } else { -1.0 };
    [dist, ndx * sx, ndy * sy]
}

#[inline]
pub(super) fn haus_rim_band(
    dist_in: f32,
    height: f32,
    curvature: f32,
    angular: f32,
    amount: f32,
    aa: f32,
) -> f32 {
    let x = (dist_in / height).clamp(0.0, 1.0);
    let step_falloff = if x < 1.0 { 1.0 } else { 0.0 };
    let falloff = mix(step_falloff, 1.0 - x, curvature);
    let inv_aa = 1.0 / aa;
    let cov = (dist_in * inv_aa + 0.5).clamp(0.0, 1.0) * ((height - dist_in) * inv_aa + 0.5).clamp(0.0, 1.0);
    let a = falloff * cov * angular;
    let bias = 1.0 / amount.max(0.001) - 2.0;
    a / (1.0 + bias * (1.0 - a)).max(0.0001)
}

#[inline]
pub(super) fn haus_glass_rim(dist_in: f32, normal_y: f32, aa: f32) -> f32 {
    const SPREAD: f32 = 0.047251903; // cos(1.523526992886717)
    const DIFF_SPREAD: f32 = 0.5484452; // cos(0.9902925090802006)
    let facing = normal_y.abs();
    let angular = ((facing - SPREAD) * (1.0 / (1.0 - SPREAD))).clamp(0.0, 1.0);
    let diff_angular = ((facing - DIFF_SPREAD) * (1.0 / (1.0 - DIFF_SPREAD))).clamp(0.0, 1.0);
    let aa = aa.max(0.0001);
    haus_rim_band(dist_in, 1.0, 0.75, angular, 0.5, aa)
        + haus_rim_band(dist_in, 8.0, 1.0, diff_angular, 0.07500000298023224, aa)
}

#[inline]
pub(super) fn haus_glass_rim_composite(mat: [f32; 3], intensity: f32, is_dark: f32) -> [f32; 3] {
    let dark_l = [
        dot3(mat, [1.09375, -0.357666015625, -0.0360107421875]) + 0.25,
        dot3(mat, [-0.1063232421875, 0.84228515625, -0.036102294921875]) + 0.25,
        dot3(mat, [-0.10638427734375, -0.357421875, 1.1640625]) + 0.25,
    ];
    let light_l = [
        dot3(mat, [1.2626953125, -0.238525390625, -0.0240020751953125]) + 0.199951171875,
        dot3(mat, [-0.07080078125, 1.0947265625, -0.0240936279296875]) + 0.199951171875,
        dot3(mat, [-0.0709228515625, -0.23828125, 1.3095703125]) + 0.199951171875,
    ];
    let light = [
        mix(light_l[0], dark_l[0], is_dark).clamp(-0.75, 1.0),
        mix(light_l[1], dark_l[1], is_dark).clamp(-0.75, 1.0),
        mix(light_l[2], dark_l[2], is_dark).clamp(-0.75, 1.0),
    ];
    mix3(mat, light, intensity)
}

#[inline(always)]
pub(super) fn apply_saturation(col: [f32; 3], sat: f32) -> [f32; 3] {
    let luma = dot3(col, [0.2126, 0.7152, 0.0722]);
    [
        mix(luma, col[0], sat),
        mix(luma, col[1], sat),
        mix(luma, col[2], sat),
    ]
}

/// Rasterizes a single `ShaderQuad` across rows in parallel using its canonical Haus shader kernel.
pub(crate) fn rasterize_shader_quad(
    quad: &ShaderQuad,
    classified: ClassifiedShader,
    backdrop: Option<&BlurredBackdrop>,
    fb: &mut [u8],
    fb_w: i32,
    fb_h: i32,
) {
    if quad.opacity <= 0.001 {
        return;
    }
    let Some(clip) =
        ClipRect::from_bounds(&quad.bounds, &quad.content_mask.bounds, fb_w, 0, fb_h)
    else {
        return;
    };

    if classified.kind == HausShaderKind::Unknown {
        let set = WARNED_UNKNOWN_SHADERS.get_or_init(|| Mutex::new(FxHashSet::default()));
        if set.lock().unwrap().insert(quad.shader) {
            let label = gpui::shader_program(quad.shader)
                .map(|p| p.label.to_string())
                .unwrap_or_else(|| format!("#{}", quad.shader.0));
            log::warn!(
                "gpui_soft: unsupported custom WGSL shader `{label}`; rendering safe surface fallback"
            );
        }
    }

    let bx = quad.bounds.origin.x.0;
    let by = quad.bounds.origin.y.0;
    let bw = quad.bounds.size.width.0.max(1e-4);
    let bh = quad.bounds.size.height.0.max(1e-4);
    let hw_dev = bw * 0.5;
    let hh_dev = bh * 0.5;
    let cx_dev = bx + hw_dev;
    let cy_dev = by + hh_dev;
    let inv_bw = 1.0 / bw;
    let inv_bh = 1.0 / bh;
    let scale = quad.scale_factor.max(1e-4);
    let inv_scale = 1.0 / scale;
    let dev_radii = [
        quad.corner_radii.top_left.0,
        quad.corner_radii.top_right.0,
        quad.corner_radii.bottom_right.0,
        quad.corner_radii.bottom_left.0,
    ];
    let logical_radii = [
        dev_radii[0] * inv_scale,
        dev_radii[1] * inv_scale,
        dev_radii[2] * inv_scale,
        dev_radii[3] * inv_scale,
    ];
    let log_w = bw * inv_scale;
    let log_h = bh * inv_scale;

    let rim_prep = (classified.kind == HausShaderKind::GlassRim)
        .then(|| rim_gradient::GlassRimPrep::new(quad, eval_glass_rim_motion(quad)));
    let grad_prep = (classified.kind == HausShaderKind::Gradient)
        .then(|| rim_gradient::GradientPrep::new(quad));
    let glass_prep = (classified.kind == HausShaderKind::LiquidGlass)
        .then(|| liquid_glass::LiquidGlassPrep::new(quad, scale));

    let custom_alpha = classified.custom_shape_alpha;
    let need_dev_dist = !custom_alpha
        || matches!(classified.kind, HausShaderKind::Gradient | HausShaderKind::Unknown)
        || (classified.kind == HausShaderKind::GlassRim
            && quad.params[8] <= 0.5
            && quad.params[10] <= 0.5);
    let dev_shapes = (need_dev_dist && quad.corner_smoothing > 0.01)
        .then(|| QuadCornerShapes::new(quad.corner_radii, quad.corner_smoothing, hw_dev, hh_dev));
    let grad_max_extent = dev_shapes
        .map(|s| s.max_extent)
        .unwrap_or_else(|| dev_radii.iter().copied().fold(0.0f32, f32::max));

    // GlassRim returns alpha=0 whenever dist_in > 9.5 logical px; skip interior span bit-identically.
    let rim_skip_geom = if classified.kind == HausShaderKind::GlassRim && quad.params[8] <= 0.5 {
        let hw = log_w.max(1.0) * 0.5;
        let hh = log_h.max(1.0) * 0.5;
        let r_eff = if quad.params[10] > 0.5 {
            quad.params[0].abs().min(hw.min(hh)).max(0.001) * 1.528665
        } else {
            dev_shapes
                .map(|s| s.max_extent * inv_scale)
                .unwrap_or_else(|| logical_radii.iter().copied().fold(0.0f32, f32::max))
                .min(hw.min(hh))
        };
        Some((hw, hh, r_eff.max(10.0)))
    } else {
        None
    };

    // LiquidGlass flat-interior span: skips `haus_glass_shape` on >65% of card area bit-identically.
    let glass_flat_geom = glass_prep.as_ref().and_then(|gp| {
        if !gp.can_skip_interior_sdf {
            return None;
        }
        let max_log_r = if quad.params[0] > 0.0 {
            quad.params[0]
        } else {
            logical_radii.iter().copied().fold(0.0f32, f32::max)
        };
        let max_ext_dev = (max_log_r * 1.528665 * scale).min(hw_dev.min(hh_dev));
        let margin_dev = gp.flat_margin_log * scale;
        Some((max_ext_dev, margin_dev))
    });

    let opacity = quad.opacity.clamp(0.0, 1.0);
    let stride = (fb_w as usize) * 4;
    let y0 = clip.y0 as usize;
    let y1 = clip.y1 as usize;
    let slice = &mut fb[y0 * stride..y1 * stride];

    let shade_row = |(rel_y, row): (usize, &mut [u8])| {
        let y = (y0 + rel_y) as i32;
        let fy = y as f32 + 0.5;
        let dy = fy - by;
        let uv_y = dy * inv_bh;

        let (skip_x0, skip_x1) = if let Some((hw, hh, r_lim)) = rim_skip_geom {
            let ay = ((uv_y - 0.5) * log_h.max(1.0)).abs();
            if ay <= hh - 10.0 {
                let x_margin = if ay <= hh - r_lim { 10.0 } else { r_lim };
                let span_half = (hw - x_margin) * scale;
                if span_half > 0.0 {
                    let sx0 = ((cx_dev - span_half - 0.5).ceil() as i32).clamp(clip.x0, clip.x1);
                    let sx1 =
                        (((cx_dev + span_half - 0.5).floor() as i32) + 1).clamp(sx0, clip.x1);
                    (sx0, sx1)
                } else {
                    (clip.x1, clip.x1)
                }
            } else {
                (clip.x1, clip.x1)
            }
        } else {
            (clip.x1, clip.x1)
        };

        let (grad_in_x0, grad_in_x1) = if classified.kind == HausShaderKind::Gradient {
            rounded_rect_interior_span(
                fy, cx_dev, cy_dev, hw_dev, hh_dev, grad_max_extent, 0.501, clip.x0, clip.x1,
            )
        } else {
            (clip.x1, clip.x1)
        };

        let (flat_x0, flat_x1) = if let Some((max_ext_dev, margin_dev)) = glass_flat_geom {
            rounded_rect_interior_span(
                fy, cx_dev, cy_dev, hw_dev, hh_dev, max_ext_dev.max(margin_dev), margin_dev,
                clip.x0, clip.x1,
            )
        } else {
            (clip.x1, clip.x1)
        };

        let mut x = clip.x0;
        while x < clip.x1 {
            if x == skip_x0 && skip_x0 < skip_x1 {
                x = skip_x1;
                continue;
            }
            let fx = x as f32 + 0.5;
            let dx = fx - bx;
            let uv_x = dx * inv_bw;

            if classified.kind == HausShaderKind::LiquidGlass && x >= flat_x0 && x < flat_x1 {
                let gp = glass_prep.as_ref().expect("glass_prep initialized");
                let out = liquid_glass::shade_liquid_glass_interior(
                    quad, gp, backdrop, uv_x, uv_y, fx, fy,
                );
                let alpha = out[3] * opacity;
                if alpha > 0.001 {
                    let dst = &mut row[(x as usize) * 4..(x as usize) * 4 + 4];
                    blend_bgra_over(dst, out[0], out[1], out[2], alpha);
                }
                x += 1;
                continue;
            }

            let dev_dist = if !need_dev_dist {
                0.0
            } else if classified.kind == HausShaderKind::Gradient && x >= grad_in_x0 && x < grad_in_x1 {
                -10.0
            } else if let Some(ref shapes) = dev_shapes {
                rounded_rect_sdf_prepared(dx - hw_dev, dy - hh_dev, hw_dev, hh_dev, shapes)
            } else {
                sd_rounded_rect(dx - hw_dev, dy - hh_dev, hw_dev, hh_dev, dev_radii)
            };
            let shape_mask = if custom_alpha {
                1.0
            } else {
                (0.5 - dev_dist).clamp(0.0, 1.0)
            };
            if !custom_alpha && shape_mask <= 0.001 {
                x += 1;
                continue;
            }

            let out = match classified.kind {
                HausShaderKind::LiquidGlass => liquid_glass::shade_liquid_glass(
                    quad,
                    glass_prep.as_ref().expect("glass_prep initialized"),
                    backdrop,
                    uv_x,
                    uv_y,
                    fx,
                    fy,
                    log_w,
                    log_h,
                    logical_radii,
                ),
                HausShaderKind::ProgressiveBlur => {
                    liquid_glass::shade_progressive_blur(quad, backdrop, uv_x, uv_y)
                }
                HausShaderKind::Gradient => rim_gradient::shade_gradient(
                    quad,
                    grad_prep.as_ref().expect("grad_prep initialized for Gradient"),
                    uv_x,
                    uv_y,
                    fx,
                    fy,
                    dev_dist * inv_scale,
                    scale,
                ),
                HausShaderKind::GlassRim => rim_gradient::shade_glass_rim(
                    rim_prep.as_ref().expect("rim_prep initialized for GlassRim"),
                    uv_x,
                    uv_y,
                    fx,
                    fy,
                    log_w,
                    log_h,
                    scale,
                    dev_dist * inv_scale,
                    logical_radii,
                ),
                HausShaderKind::Unknown => rim_gradient::shade_unknown_fallback(quad, dev_dist),
            };

            let alpha = out[3].clamp(0.0, 1.0) * shape_mask * opacity;
            if alpha > 0.001 {
                let dst = &mut row[(x as usize) * 4..(x as usize) * 4 + 4];
                blend_bgra_over(
                    dst,
                    out[0].clamp(0.0, 1.0),
                    out[1].clamp(0.0, 1.0),
                    out[2].clamp(0.0, 1.0),
                    alpha,
                );
            }
            x += 1;
        }
    };

    #[cfg(not(feature = "target-win95"))]
    if super::flush::use_parallel_tiles() && y1 - y0 >= 32 {
        slice.par_chunks_exact_mut(stride).enumerate().for_each(shade_row);
        return;
    }
    slice.chunks_exact_mut(stride).enumerate().for_each(shade_row);
}
