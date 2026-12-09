/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Exact canonical GPUI continuous-corner (`corner_shape` / `superellipse_sdf`)
//! geometry, horizontal interior span skip, and polynomial `erf` matching
//! `gpui_wgpu/src/shaders.wgsl` and `gpui_apple/src/shaders.metal`.

use gpui::{Corners, ScaledPixels};

/// Exact `SQUIRCLE_REACH` constant shared with `gpui/src/window.rs`,
/// `gpui_apple/src/shaders.metal`, and `gpui_wgpu/src/shaders.wgsl`.
pub(crate) const SQUIRCLE_REACH: f32 = 0.528_665;

/// Precomputed per-corner geometry so `log2()` and reciprocal exponents are
/// evaluated once per primitive rather than once per pixel.
#[derive(Clone, Copy)]
pub(crate) struct CornerShape {
    pub(crate) extent: f32,
    pub(crate) exponent: f32,
    pub(crate) inv_exponent: f32,
    pub(crate) exp_minus_one: f32,
    pub(crate) is_circular: bool,
}

impl CornerShape {
    /// Mirrors `corner_shape(radius, smoothing, half_size)` in canonical GPUI shaders.
    #[inline]
    pub(crate) fn new(raw_radius: f32, smoothing: f32, half_w: f32, half_h: f32) -> Self {
        let room = half_w.min(half_h).max(0.0);
        let r = raw_radius.clamp(0.0, room);
        let smooth = smoothing.clamp(0.0, 1.0);
        if smooth <= 1e-4 || r <= 1e-4 {
            return Self {
                extent: r,
                exponent: 2.0,
                inv_exponent: 0.5,
                exp_minus_one: 1.0,
                is_circular: true,
            };
        }
        let extent = r.max((r * (1.0 + SQUIRCLE_REACH * smooth)).min(room));
        let inset = (1.0 - std::f32::consts::FRAC_1_SQRT_2) * r / extent;
        let denom = (1.0 - inset).max(1e-5).log2();
        let exponent = if denom < -1e-5 {
            (-1.0 / denom).max(2.0)
        } else {
            2.0
        };
        let is_circular = (exponent - 2.0).abs() <= 1e-3;
        Self {
            extent,
            exponent,
            inv_exponent: 1.0 / exponent,
            exp_minus_one: exponent - 1.0,
            is_circular,
        }
    }
}

/// Precomputed corner shapes for all 4 quadrants of a rounded rectangle.
#[derive(Clone, Copy)]
pub(crate) struct QuadCornerShapes {
    /// `[top_left, top_right, bottom_right, bottom_left]`
    pub(crate) corners: [CornerShape; 4],
    pub(crate) max_extent: f32,
    pub(crate) unrounded: bool,
}

impl QuadCornerShapes {
    #[inline]
    pub(crate) fn new(
        radii: Corners<ScaledPixels>,
        smoothing: f32,
        half_w: f32,
        half_h: f32,
    ) -> Self {
        let tl = CornerShape::new(radii.top_left.0, smoothing, half_w, half_h);
        let tr = CornerShape::new(radii.top_right.0, smoothing, half_w, half_h);
        let br = CornerShape::new(radii.bottom_right.0, smoothing, half_w, half_h);
        let bl = CornerShape::new(radii.bottom_left.0, smoothing, half_w, half_h);
        let max_extent = tl.extent.max(tr.extent).max(br.extent).max(bl.extent);
        Self {
            corners: [tl, tr, br, bl],
            max_extent,
            unrounded: max_extent <= 1e-4,
        }
    }

    #[inline(always)]
    pub(crate) fn pick(&self, px: f32, py: f32) -> CornerShape {
        if px < 0.0 {
            if py < 0.0 {
                self.corners[0]
            } else {
                self.corners[3]
            }
        } else if py < 0.0 {
            self.corners[1]
        } else {
            self.corners[2]
        }
    }
}

/// Evaluates canonical GPUI `superellipse_sdf` for `ox > 0 && oy > 0` with gradient
/// slope normalization so antialiasing width matches Metal / wgpu 1:1.
#[inline]
pub(crate) fn superellipse_sdf(ox: f32, oy: f32, shape: CornerShape) -> f32 {
    if shape.is_circular {
        return (ox * ox + oy * oy).sqrt() - shape.extent;
    }
    let norm = (ox.powf(shape.exponent) + oy.powf(shape.exponent)).powf(shape.inv_exponent);
    if norm <= 1e-6 {
        return -shape.extent;
    }
    let inv_norm = 1.0 / norm;
    let sx = (ox * inv_norm).powf(shape.exp_minus_one);
    let sy = (oy * inv_norm).powf(shape.exp_minus_one);
    let slope = (sx * sx + sy * sy).sqrt().max(1e-5);
    (norm - shape.extent) / slope
}

/// Evaluates the signed distance from `(px, py)` (relative to rect center) to a
/// rounded / continuous-superellipse rectangle using precomputed [`QuadCornerShapes`].
#[inline]
pub(crate) fn rounded_rect_sdf_prepared(
    px: f32,
    py: f32,
    half_w: f32,
    half_h: f32,
    shapes: &QuadCornerShapes,
) -> f32 {
    let corner_to_x = px.abs() - half_w;
    let corner_to_y = py.abs() - half_h;
    if shapes.unrounded {
        return corner_to_x.max(corner_to_y);
    }
    let shape = shapes.pick(px, py);
    if shape.extent <= 1e-4 {
        return corner_to_x.max(corner_to_y);
    }
    let cx = corner_to_x + shape.extent;
    let cy = corner_to_y + shape.extent;
    if cx <= 0.0 || cy <= 0.0 {
        return cx.max(cy) - shape.extent;
    }
    superellipse_sdf(cx, cy, shape)
}

/// Computes an integer horizontal span `[x0, x1)` within `[clip_x0, clip_x1)` where
/// `rounded_rect_sdf` is guaranteed `<= -margin` (exact full interior coverage).
/// `max_extent` MUST be the maximum corner extent (accounting for `SQUIRCLE_REACH`
/// when `corner_smoothing > 0`) so smoothed corner transitions are never clipped.
#[inline]
#[allow(clippy::too_many_arguments)]
pub(crate) fn rounded_rect_interior_span(
    py: f32,
    cx: f32,
    cy: f32,
    hw: f32,
    hh: f32,
    max_extent: f32,
    margin: f32,
    clip_x0: i32,
    clip_x1: i32,
) -> (i32, i32) {
    let ay = (py - cy).abs();
    if ay > hh - margin {
        return (clip_x1, clip_x1);
    }
    let r_lim = max_extent.min(hw.min(hh)).max(margin);
    let span_half = hw - if ay <= hh - r_lim { margin } else { r_lim };
    if span_half <= 0.0 {
        return (clip_x1, clip_x1);
    }
    let x0 = ((cx - span_half - 0.5).ceil() as i32).clamp(clip_x0, clip_x1);
    let x1 = (((cx + span_half - 0.5).floor() as i32) + 1).clamp(x0, clip_x1);
    (x0, x1)
}

/// Canonical GPUI rational-polynomial approximation of `erf(x)` (Abramowitz & Stegun 7.1.27,
/// max error < 5e-4, identical to `gpui_wgpu/src/shaders.wgsl:347` — zero `exp()` calls).
#[inline(always)]
pub(crate) fn fast_erf(x: f32) -> f32 {
    let s = x.signum();
    let a = x.abs();
    let r1 = 1.0 + (0.278_393 + (0.230_389 + (0.000_972 + 0.078_108 * a) * a) * a) * a;
    let r2 = r1 * r1;
    s - s / (r2 * r2)
}

/// Approximate signed distance to the inner edge of a circular corner with unequal
/// horizontal/vertical border widths (positive inside, negative within border).
#[inline]
pub(crate) fn quarter_ellipse_inner_sdf(ccx: f32, ccy: f32, rx: f32, ry: f32) -> f32 {
    if rx <= 1e-4 || ry <= 1e-4 {
        return -1.0;
    }
    let ux = ccx / rx;
    let uy = ccy / ry;
    let k0 = (ux * ux + uy * uy).sqrt();
    if k0 <= 1e-5 {
        return rx.min(ry);
    }
    let gx = ux / rx;
    let gy = uy / ry;
    let k1 = (gx * gx + gy * gy).sqrt().max(1e-5);
    -(k0 * (k0 - 1.0) / k1)
}
