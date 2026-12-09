/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

use gpui::{BorderStyle, Bounds, Corners, Path, Quad, ScaledPixels, Shadow, Underline};

use super::color::{
    PreparedBackground, blend_bgra_over, decode_background, hsla_to_rgba, u8_from_norm,
};

/// Intersected integer pixel rectangle `[x0, x1) x [y0, y1)` within a tile band.
#[derive(Clone, Copy)]
pub(crate) struct ClipRect {
    pub(crate) x0: i32,
    pub(crate) y0: i32,
    pub(crate) x1: i32,
    pub(crate) y1: i32,
}

impl ClipRect {
    #[inline]
    pub(crate) fn from_bounds(
        prim: &Bounds<ScaledPixels>,
        mask: &Bounds<ScaledPixels>,
        fb_w: i32,
        band_y0: i32,
        band_y1: i32,
    ) -> Option<Self> {
        let x0 = prim.origin.x.0.max(mask.origin.x.0).floor() as i32;
        let y0 = prim.origin.y.0.max(mask.origin.y.0).floor() as i32;
        let x1 = (prim.origin.x.0 + prim.size.width.0)
            .min(mask.origin.x.0 + mask.size.width.0)
            .ceil() as i32;
        let y1 = (prim.origin.y.0 + prim.size.height.0)
            .min(mask.origin.y.0 + mask.size.height.0)
            .ceil() as i32;

        let x0 = x0.max(0);
        let y0 = y0.max(band_y0);
        let x1 = x1.min(fb_w);
        let y1 = y1.min(band_y1);
        if x0 >= x1 || y0 >= y1 {
            None
        } else {
            Some(Self { x0, y0, x1, y1 })
        }
    }
}

/// Evaluates the signed distance to a rounded rectangle (with optional continuous
/// superellipse corner smoothing in `0.0..=1.0`) centered at the origin.
#[inline]
pub(crate) fn rounded_rect_sdf(
    px: f32,
    py: f32,
    half_w: f32,
    half_h: f32,
    radii: Corners<ScaledPixels>,
    corner_smoothing: f32,
) -> f32 {
    let raw_r = if px < 0.0 {
        if py < 0.0 {
            radii.top_left.0
        } else {
            radii.bottom_left.0
        }
    } else if py < 0.0 {
        radii.top_right.0
    } else {
        radii.bottom_right.0
    };
    let r = raw_r.clamp(0.0, half_w.min(half_h));
    let qx = px.abs() - half_w + r;
    let qy = py.abs() - half_h + r;

    if corner_smoothing > 0.01 && r > 0.5 && qx > 0.0 && qy > 0.0 {
        // Superellipse exponent n = 2.0 (circular) .. 4.0 (Apple squircle)
        let n = 2.0 + corner_smoothing.clamp(0.0, 1.0) * 2.0;
        let nx = (qx / r).powf(n);
        let ny = (qy / r).powf(n);
        ((nx + ny).powf(1.0 / n) - 1.0) * r
    } else {
        let out_x = qx.max(0.0);
        let out_y = qy.max(0.0);
        (out_x * out_x + out_y * out_y).sqrt() + qx.max(qy).min(0.0) - r
    }
}

/// Computes an integer horizontal span `[x0, x1)` within `[clip_x0, clip_x1)` where
/// `rounded_rect_sdf` is guaranteed `<= -0.501` (exact full interior coverage, zero border).
#[inline]
#[allow(clippy::too_many_arguments)]
pub(crate) fn rounded_rect_interior_span(
    py: f32, cx: f32, cy: f32, hw: f32, hh: f32, max_r: f32, clip_x0: i32, clip_x1: i32,
) -> (i32, i32) {
    let ay = (py - cy).abs();
    if ay > hh - 0.501 {
        return (clip_x1, clip_x1);
    }
    let r_lim = max_r.min(hw.min(hh)).max(0.501);
    let span_half = hw - if ay <= hh - r_lim { 0.501 } else { r_lim };
    if span_half <= 0.0 {
        return (clip_x1, clip_x1);
    }
    let x0 = ((cx - span_half - 0.5).ceil() as i32).clamp(clip_x0, clip_x1);
    let x1 = (((cx + span_half - 0.5).floor() as i32) + 1).clamp(x0, clip_x1);
    (x0, x1)
}

#[inline]
fn max_corner_radius(r: Corners<ScaledPixels>) -> f32 {
    r.top_left.0.max(r.top_right.0).max(r.bottom_right.0).max(r.bottom_left.0)
}

pub(crate) fn rasterize_quad(quad: &Quad, fb: &mut [u8], fb_w: i32, band_y0: i32, band_y1: i32) {
    let Some(clip) = ClipRect::from_bounds(&quad.bounds, &quad.content_mask.bounds, fb_w, band_y0, band_y1) else {
        return;
    };

    let bg = decode_background(quad.background);
    let has_fill = !quad.background.is_transparent();
    let bw = quad.border_widths;
    let has_border = !quad.border_color.is_transparent()
        && (bw.top.0 > 0.0 || bw.right.0 > 0.0 || bw.bottom.0 > 0.0 || bw.left.0 > 0.0);
    if !has_fill && !has_border {
        return;
    }

    let border_rgba = hsla_to_rgba(quad.border_color);
    let (x0, y0, w, h) = (
        quad.bounds.origin.x.0,
        quad.bounds.origin.y.0,
        quad.bounds.size.width.0,
        quad.bounds.size.height.0,
    );
    let prepared = PreparedBackground::new(bg, x0, y0, w, h);
    let solid_opaque = match prepared {
        PreparedBackground::Solid(c) if c[3] >= 0.999 => {
            Some([u8_from_norm(c[2]), u8_from_norm(c[1]), u8_from_norm(c[0]), 255])
        }
        _ => None,
    };
    let (half_w, half_h) = (w * 0.5, h * 0.5);
    let (cx, cy) = (x0 + half_w, y0 + half_h);
    let max_r = max_corner_radius(quad.corner_radii);
    let inner_hw = ((w - bw.left.0 - bw.right.0) * 0.5).max(0.0);
    let inner_hh = ((h - bw.top.0 - bw.bottom.0) * 0.5).max(0.0);
    let (inner_cx, inner_cy) = (x0 + bw.left.0 + inner_hw, y0 + bw.top.0 + inner_hh);
    let inner_radii = Corners {
        top_left: ScaledPixels((quad.corner_radii.top_left.0 - bw.left.0.max(bw.top.0)).max(0.0)),
        top_right: ScaledPixels((quad.corner_radii.top_right.0 - bw.right.0.max(bw.top.0)).max(0.0)),
        bottom_right: ScaledPixels((quad.corner_radii.bottom_right.0 - bw.right.0.max(bw.bottom.0)).max(0.0)),
        bottom_left: ScaledPixels((quad.corner_radii.bottom_left.0 - bw.left.0.max(bw.bottom.0)).max(0.0)),
    };
    let inner_max_r = max_corner_radius(inner_radii);
    let dashed = quad.border_style == BorderStyle::Dashed;
    let stride = (fb_w as usize) * 4;

    let shade_edge = |x: i32, py: f32, row: &mut [u8]| {
        let px = x as f32 + 0.5;
        let dist = rounded_rect_sdf(px - cx, py - cy, half_w, half_h, quad.corner_radii, quad.corner_smoothing);
        let outer_cov = (0.5 - dist).clamp(0.0, 1.0);
        if outer_cov <= 0.001 {
            return;
        }
        let dst = &mut row[(x as usize) * 4..(x as usize) * 4 + 4];
        if has_fill {
            let fill = prepared.eval(px, py, x0, y0, w, h);
            blend_bgra_over(dst, fill[0], fill[1], fill[2], fill[3] * outer_cov);
        }
        if has_border {
            let inner_dist = rounded_rect_sdf(
                px - inner_cx, py - inner_cy, inner_hw, inner_hh, inner_radii, quad.corner_smoothing,
            );
            let mut border_cov = outer_cov * (0.5 + inner_dist).clamp(0.0, 1.0);
            if dashed && border_cov > 0.001 && ((px - x0) + (py - y0)).rem_euclid(10.0) > 6.0 {
                border_cov = 0.0;
            }
            if border_cov > 0.001 {
                blend_bgra_over(dst, border_rgba[0], border_rgba[1], border_rgba[2], border_rgba[3] * border_cov);
            }
        }
    };

    for y in clip.y0..clip.y1 {
        let py = y as f32 + 0.5;
        let row_off = ((y - band_y0) as usize) * stride;
        let row = &mut fb[row_off..row_off + stride];
        let (mut in_x0, mut in_x1) =
            rounded_rect_interior_span(py, cx, cy, half_w, half_h, max_r, clip.x0, clip.x1);
        if has_border && in_x0 < in_x1 {
            (in_x0, in_x1) = rounded_rect_interior_span(
                py, inner_cx, inner_cy, inner_hw, inner_hh, inner_max_r, in_x0, in_x1,
            );
        }
        for x in clip.x0..in_x0 {
            shade_edge(x, py, row);
        }
        if has_fill && in_x0 < in_x1 {
            if let Some(bgra) = solid_opaque {
                for px in row[(in_x0 as usize) * 4..(in_x1 as usize) * 4].chunks_exact_mut(4) {
                    px.copy_from_slice(&bgra);
                }
            } else {
                for x in in_x0..in_x1 {
                    let fill = prepared.eval(x as f32 + 0.5, py, x0, y0, w, h);
                    let dst = &mut row[(x as usize) * 4..(x as usize) * 4 + 4];
                    blend_bgra_over(dst, fill[0], fill[1], fill[2], fill[3]);
                }
            }
        }
        for x in in_x1..clip.x1 {
            shade_edge(x, py, row);
        }
    }
}

/// Fast Abramowitz & Stegun approximation of `erf(x)` (max error < 1.5e-7).
#[inline]
fn erf_approx(x: f32) -> f32 {
    let sign = x.signum();
    let ax = x.abs();
    let t = 1.0 / (1.0 + 0.3275911 * ax);
    let y = 1.0
        - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t
            + 0.254829592)
            * t
            * (-ax * ax).exp();
    sign * y
}

/// Analytical blurred rounded-box shadow (drop `inset == 0` and inset `inset == 1`).
pub(crate) fn rasterize_shadow(
    shadow: &Shadow,
    fb: &mut [u8],
    fb_w: i32,
    band_y0: i32,
    band_y1: i32,
) {
    if shadow.color.is_transparent() {
        return;
    }
    let sigma = shadow.blur_radius.0.max(0.5);
    let margin = (sigma * 3.0).ceil();
    let expanded = Bounds {
        origin: gpui::point(
            ScaledPixels(shadow.bounds.origin.x.0 - margin),
            ScaledPixels(shadow.bounds.origin.y.0 - margin),
        ),
        size: gpui::size(
            ScaledPixels(shadow.bounds.size.width.0 + margin * 2.0),
            ScaledPixels(shadow.bounds.size.height.0 + margin * 2.0),
        ),
    };
    let Some(clip) = ClipRect::from_bounds(
        &expanded,
        &shadow.content_mask.bounds,
        fb_w,
        band_y0,
        band_y1,
    ) else {
        return;
    };

    let rgba = hsla_to_rgba(shadow.color);
    let scx = shadow.bounds.origin.x.0 + shadow.bounds.size.width.0 * 0.5;
    let scy = shadow.bounds.origin.y.0 + shadow.bounds.size.height.0 * 0.5;
    let shw = shadow.bounds.size.width.0 * 0.5;
    let shh = shadow.bounds.size.height.0 * 0.5;

    let has_elem = shadow.element_bounds.size.width.0 > 0.0 && shadow.element_bounds.size.height.0 > 0.0;
    let ecx = shadow.element_bounds.origin.x.0 + shadow.element_bounds.size.width.0 * 0.5;
    let ecy = shadow.element_bounds.origin.y.0 + shadow.element_bounds.size.height.0 * 0.5;
    let ehw = shadow.element_bounds.size.width.0 * 0.5;
    let ehh = shadow.element_bounds.size.height.0 * 0.5;
    let inv_sqrt2_sigma = 1.0 / (std::f32::consts::SQRT_2 * sigma);
    let elem_max_r = max_corner_radius(shadow.element_corner_radii);
    let stride = (fb_w as usize) * 4;

    for y in clip.y0..clip.y1 {
        let py = y as f32 + 0.5;
        let row_off = ((y - band_y0) as usize) * stride;
        let (skip_x0, skip_x1) = if shadow.inset == 0 && has_elem {
            rounded_rect_interior_span(py, ecx, ecy, ehw, ehh, elem_max_r, clip.x0, clip.x1)
        } else {
            (clip.x1, clip.x1)
        };
        let mut x = clip.x0;
        while x < clip.x1 {
            if x == skip_x0 && skip_x0 < skip_x1 {
                x = skip_x1;
                continue;
            }
            let px = x as f32 + 0.5;
            let dist = rounded_rect_sdf(
                px - scx,
                py - scy,
                shw,
                shh,
                shadow.corner_radii,
                shadow.element_corner_smoothing,
            );
            let mut alpha = 0.5 * (1.0 - erf_approx(dist * inv_sqrt2_sigma));
            if shadow.inset != 0 {
                alpha = 1.0 - alpha;
            }
            if has_elem {
                let elem_dist = rounded_rect_sdf(
                    px - ecx,
                    py - ecy,
                    ehw,
                    ehh,
                    shadow.element_corner_radii,
                    shadow.element_corner_smoothing,
                );
                let elem_clip = if shadow.inset != 0 {
                    (0.5 - elem_dist).clamp(0.0, 1.0)
                } else {
                    (0.5 + elem_dist).clamp(0.0, 1.0)
                };
                alpha *= elem_clip;
            }
            if alpha > 0.002 {
                let dst = &mut fb[row_off + (x as usize) * 4..row_off + (x as usize) * 4 + 4];
                blend_bgra_over(dst, rgba[0], rgba[1], rgba[2], rgba[3] * alpha);
            }
            x += 1;
        }
    }
}

pub(crate) fn rasterize_underline(
    underline: &Underline,
    fb: &mut [u8],
    fb_w: i32,
    band_y0: i32,
    band_y1: i32,
) {
    if underline.color.is_transparent() {
        return;
    }
    let Some(clip) = ClipRect::from_bounds(
        &underline.bounds,
        &underline.content_mask.bounds,
        fb_w,
        band_y0,
        band_y1,
    ) else {
        return;
    };

    let rgba = hsla_to_rgba(underline.color);
    let y0 = underline.bounds.origin.y.0;
    let h = underline.bounds.size.height.0.max(1.0);
    let half_thick = (underline.thickness.0.max(1.0)) * 0.5;
    let is_wavy = underline.wavy != gpui::PaddedBool32::from(false);
    let stride = (fb_w as usize) * 4;

    for y in clip.y0..clip.y1 {
        let py = y as f32 + 0.5;
        let row_off = ((y - band_y0) as usize) * stride;
        for x in clip.x0..clip.x1 {
            let px = x as f32 + 0.5;
            let cov = if is_wavy {
                let wave_cy = y0 + h * 0.5 + (px * 0.6).sin() * (h * 0.35);
                let d = (py - wave_cy).abs() - half_thick;
                (0.5 - d).clamp(0.0, 1.0)
            } else {
                let cy = y0 + h * 0.5;
                let d = (py - cy).abs() - half_thick;
                (0.5 - d).clamp(0.0, 1.0)
            };
            if cov > 0.001 {
                let dst = &mut fb[row_off + (x as usize) * 4..row_off + (x as usize) * 4 + 4];
                blend_bgra_over(dst, rgba[0], rgba[1], rgba[2], rgba[3] * cov);
            }
        }
    }
}

/// Rasterizes a tessellated GPUI `Path<ScaledPixels>` using barycentric triangle
/// coverage and Loop-Blinn quadratic Bezier evaluation (`s*s - t <= 0`).
pub(crate) fn rasterize_path(
    path: &Path<ScaledPixels>,
    fb: &mut [u8],
    fb_w: i32,
    band_y0: i32,
    band_y1: i32,
) {
    if path.color.is_transparent() || path.vertices.len() < 3 {
        return;
    }
    let Some(clip) = ClipRect::from_bounds(
        &path.bounds,
        &path.content_mask.bounds,
        fb_w,
        band_y0,
        band_y1,
    ) else {
        return;
    };

    let bg = decode_background(path.color);
    let bx = path.bounds.origin.x.0;
    let by = path.bounds.origin.y.0;
    let bw = path.bounds.size.width.0;
    let bh = path.bounds.size.height.0;
    let prepared = PreparedBackground::new(bg, bx, by, bw, bh);
    let stride = (fb_w as usize) * 4;

    for tri in path.vertices.chunks_exact(3) {
        let p0 = tri[0].xy_position;
        let p1 = tri[1].xy_position;
        let p2 = tri[2].xy_position;
        let s0 = tri[0].st_position;
        let s1 = tri[1].st_position;
        let s2 = tri[2].st_position;

        let min_x = (p0.x.0.min(p1.x.0).min(p2.x.0).floor() as i32).max(clip.x0);
        let max_x = (p0.x.0.max(p1.x.0).max(p2.x.0).ceil() as i32).min(clip.x1);
        let min_y = (p0.y.0.min(p1.y.0).min(p2.y.0).floor() as i32).max(clip.y0);
        let max_y = (p0.y.0.max(p1.y.0).max(p2.y.0).ceil() as i32).min(clip.y1);
        if min_x >= max_x || min_y >= max_y {
            continue;
        }

        let area = (p1.x.0 - p0.x.0) * (p2.y.0 - p0.y.0) - (p2.x.0 - p0.x.0) * (p1.y.0 - p0.y.0);
        if area.abs() < 1e-5 {
            continue;
        }
        let inv_area = 1.0 / area;

        for y in min_y..max_y {
            let py = y as f32 + 0.5;
            let row_off = ((y - band_y0) as usize) * stride;
            for x in min_x..max_x {
                let px = x as f32 + 0.5;
                let w0 =
                    ((p1.x.0 - px) * (p2.y.0 - py) - (p2.x.0 - px) * (p1.y.0 - py)) * inv_area;
                let w1 =
                    ((p2.x.0 - px) * (p0.y.0 - py) - (p0.x.0 - px) * (p2.y.0 - py)) * inv_area;
                let w2 = 1.0 - w0 - w1;
                if w0 < -1e-4 || w1 < -1e-4 || w2 < -1e-4 {
                    continue;
                }
                let st_x = w0 * s0.x + w1 * s1.x + w2 * s2.x;
                let st_y = w0 * s0.y + w1 * s1.y + w2 * s2.y;
                if st_x * st_x - st_y > 0.0 {
                    continue;
                }
                let color = prepared.eval(px, py, bx, by, bw, bh);
                let dst = &mut fb[row_off + (x as usize) * 4..row_off + (x as usize) * 4 + 4];
                blend_bgra_over(dst, color[0], color[1], color[2], color[3]);
            }
        }
    }
}
