/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

use gpui::{BorderStyle, Bounds, Path, Quad, ScaledPixels, Shadow, Underline};

use super::color::{
    PreparedBackground, blend_bgra_over, blend_bgra_u8, decode_background, div255_round,
    hsla_to_rgba, u8_from_norm,
};
use super::flush::fill_bgra_words;
use super::sdf::{
    QuadCornerShapes, fast_erf, quarter_ellipse_inner_sdf, rounded_rect_interior_span,
    rounded_rect_sdf_prepared, superellipse_sdf,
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

pub(crate) fn rasterize_quad(quad: &Quad, fb: &mut [u8], fb_w: i32, band_y0: i32, band_y1: i32) {
    let Some(clip) =
        ClipRect::from_bounds(&quad.bounds, &quad.content_mask.bounds, fb_w, band_y0, band_y1)
    else {
        return;
    };

    let bg = decode_background(quad.background);
    let has_fill = !quad.background.is_transparent();
    let bw = quad.border_widths;
    let max_bw = bw.left.0.max(bw.right.0).max(bw.top.0).max(bw.bottom.0);
    let has_border = !quad.border_color.is_transparent() && max_bw > 0.0;
    if !has_fill && !has_border {
        return;
    }

    let border_rgba = hsla_to_rgba(quad.border_color);
    let border_u8 = [
        u8_from_norm(border_rgba[0]),
        u8_from_norm(border_rgba[1]),
        u8_from_norm(border_rgba[2]),
        u8_from_norm(border_rgba[3]),
    ];
    let (x0, y0, w, h) = (
        quad.bounds.origin.x.0,
        quad.bounds.origin.y.0,
        quad.bounds.size.width.0,
        quad.bounds.size.height.0,
    );
    let prepared = PreparedBackground::new(bg, x0, y0, w, h);
    let solid_rgba8 = match prepared {
        PreparedBackground::Solid(c) => Some([
            u8_from_norm(c[0]),
            u8_from_norm(c[1]),
            u8_from_norm(c[2]),
            u8_from_norm(c[3]),
        ]),
        _ => None,
    };
    let solid_opaque = solid_rgba8.and_then(|c| (c[3] == 255).then_some([c[2], c[1], c[0], 255]));
    let (half_w, half_h) = (w * 0.5, h * 0.5);
    let (cx, cy) = (x0 + half_w, y0 + half_h);
    let shapes = QuadCornerShapes::new(quad.corner_radii, quad.corner_smoothing, half_w, half_h);
    let interior_margin = if has_border { max_bw + 0.501 } else { 0.501 };
    let dashed = quad.border_style == BorderStyle::Dashed;
    let stride = (fb_w as usize) * 4;

    let blend_fill = |dst: &mut [u8], px: f32, py: f32, cov: f32| {
        if let Some(c) = solid_rgba8 {
            let a = if cov >= 0.999 {
                c[3]
            } else {
                div255_round(c[3] as u32 * u8_from_norm(cov) as u32)
            };
            blend_bgra_u8(dst, c[0], c[1], c[2], a);
        } else {
            let fill = prepared.eval(px, py, x0, y0, w, h);
            blend_bgra_over(dst, fill[0], fill[1], fill[2], fill[3] * cov);
        }
    };

    let shade_edge = |x: i32, py: f32, row: &mut [u8]| {
        let px = x as f32 + 0.5;
        let lx = px - cx;
        let ly = py - cy;
        let corner_to_x = lx.abs() - half_w;
        let corner_to_y = ly.abs() - half_h;
        let dst = &mut row[(x as usize) * 4..(x as usize) * 4 + 4];

        let (outer_dist, shape, ccx, ccy, in_corner) = if shapes.unrounded {
            (corner_to_x.max(corner_to_y), shapes.corners[0], 0.0, 0.0, false)
        } else {
            let shape = shapes.pick(lx, ly);
            if shape.extent <= 1e-4 {
                (corner_to_x.max(corner_to_y), shape, 0.0, 0.0, false)
            } else {
                let ccx = corner_to_x + shape.extent;
                let ccy = corner_to_y + shape.extent;
                if ccx <= 0.0 || ccy <= 0.0 {
                    (ccx.max(ccy) - shape.extent, shape, ccx, ccy, false)
                } else {
                    if ccx >= shape.extent + 0.501 || ccy >= shape.extent + 0.501 {
                        return;
                    }
                    let local_bw = if has_border {
                        let bx = if lx < 0.0 { bw.left.0 } else { bw.right.0 };
                        let by = if ly < 0.0 { bw.top.0 } else { bw.bottom.0 };
                        bx.max(by)
                    } else {
                        0.0
                    };
                    let in_r = shape.extent - (local_bw + 0.501);
                    if in_r > 0.0 && ccx * ccx + ccy * ccy <= in_r * in_r {
                        if has_fill {
                            blend_fill(dst, px, py, 1.0);
                        }
                        return;
                    }
                    (superellipse_sdf(ccx, ccy, shape), shape, ccx, ccy, true)
                }
            }
        };

        let outer_cov = (0.5 - outer_dist).clamp(0.0, 1.0);
        if outer_cov <= 0.001 {
            return;
        }
        if has_fill {
            blend_fill(dst, px, py, outer_cov);
        }
        if has_border {
            let b_x = if lx < 0.0 { bw.left.0 } else { bw.right.0 };
            let b_y = if ly < 0.0 { bw.top.0 } else { bw.bottom.0 };
            let red_x = if b_x == 0.0 { -0.5 } else { b_x };
            let red_y = if b_y == 0.0 { -0.5 } else { b_y };
            let sbx = corner_to_x + red_x;
            let sby = corner_to_y + red_y;
            let inner_sdf = if !in_corner {
                -sbx.max(sby)
            } else if sbx > 0.0 || sby > 0.0 {
                -1.0
            } else if (red_x - red_y).abs() <= 1e-4 || !shape.is_circular {
                -(outer_dist + red_x.max(red_y))
            } else {
                quarter_ellipse_inner_sdf(
                    ccx,
                    ccy,
                    (shape.extent - red_x).max(0.0),
                    (shape.extent - red_y).max(0.0),
                )
            };
            let border_sdf = inner_sdf.max(outer_dist);
            let mut border_cov = (0.5 - border_sdf).clamp(0.0, 1.0);
            if dashed && border_cov > 0.001 && ((px - x0) + (py - y0)).rem_euclid(10.0) > 6.0 {
                border_cov = 0.0;
            }
            if border_cov > 0.001 {
                let ba = if border_cov >= 0.999 {
                    border_u8[3]
                } else {
                    div255_round(border_u8[3] as u32 * u8_from_norm(border_cov) as u32)
                };
                blend_bgra_u8(dst, border_u8[0], border_u8[1], border_u8[2], ba);
            }
        }
    };

    for y in clip.y0..clip.y1 {
        let py = y as f32 + 0.5;
        let row_off = ((y - band_y0) as usize) * stride;
        let row = &mut fb[row_off..row_off + stride];
        let (in_x0, in_x1) = rounded_rect_interior_span(
            py, cx, cy, half_w, half_h, shapes.max_extent, interior_margin, clip.x0, clip.x1,
        );
        for x in clip.x0..in_x0 {
            shade_edge(x, py, row);
        }
        if has_fill && in_x0 < in_x1 {
            if let Some(bgra) = solid_opaque {
                fill_bgra_words(&mut row[(in_x0 as usize) * 4..(in_x1 as usize) * 4], bgra);
            } else if let Some(c) = solid_rgba8 {
                for px_dst in row[(in_x0 as usize) * 4..(in_x1 as usize) * 4].chunks_exact_mut(4) {
                    blend_bgra_u8(px_dst, c[0], c[1], c[2], c[3]);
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
    let Some(clip) =
        ClipRect::from_bounds(&expanded, &shadow.content_mask.bounds, fb_w, band_y0, band_y1)
    else {
        return;
    };

    let rgba = hsla_to_rgba(shadow.color);
    let sr = u8_from_norm(rgba[0]);
    let sg = u8_from_norm(rgba[1]);
    let sb = u8_from_norm(rgba[2]);
    let sa = u8_from_norm(rgba[3]);
    if sa == 0 {
        return;
    }

    let scx = shadow.bounds.origin.x.0 + shadow.bounds.size.width.0 * 0.5;
    let scy = shadow.bounds.origin.y.0 + shadow.bounds.size.height.0 * 0.5;
    let shw = shadow.bounds.size.width.0 * 0.5;
    let shh = shadow.bounds.size.height.0 * 0.5;
    let shadow_shapes =
        QuadCornerShapes::new(shadow.corner_radii, shadow.element_corner_smoothing, shw, shh);

    let has_elem =
        shadow.element_bounds.size.width.0 > 0.0 && shadow.element_bounds.size.height.0 > 0.0;
    let ecx = shadow.element_bounds.origin.x.0 + shadow.element_bounds.size.width.0 * 0.5;
    let ecy = shadow.element_bounds.origin.y.0 + shadow.element_bounds.size.height.0 * 0.5;
    let ehw = shadow.element_bounds.size.width.0 * 0.5;
    let ehh = shadow.element_bounds.size.height.0 * 0.5;
    let elem_shapes = QuadCornerShapes::new(
        shadow.element_corner_radii,
        shadow.element_corner_smoothing,
        ehw,
        ehh,
    );
    let same_geom = has_elem
        && shadow.bounds == shadow.element_bounds
        && shadow.corner_radii == shadow.element_corner_radii;
    let inv_sqrt2_sigma = 1.0 / (std::f32::consts::SQRT_2 * sigma);
    let cutoff = sigma * 3.2;
    let stride = (fb_w as usize) * 4;

    for y in clip.y0..clip.y1 {
        let py = y as f32 + 0.5;
        let row_off = ((y - band_y0) as usize) * stride;
        let (skip_x0, skip_x1) = if shadow.inset == 0 && has_elem {
            rounded_rect_interior_span(
                py, ecx, ecy, ehw, ehh, elem_shapes.max_extent, 0.501, clip.x0, clip.x1,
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
            let px = x as f32 + 0.5;
            let dist = rounded_rect_sdf_prepared(px - scx, py - scy, shw, shh, &shadow_shapes);
            if shadow.inset == 0 && dist > cutoff {
                x += 1;
                continue;
            }
            let mut alpha = 0.5 * (1.0 - fast_erf(dist * inv_sqrt2_sigma));
            if shadow.inset != 0 {
                alpha = 1.0 - alpha;
            }
            if has_elem {
                let elem_dist = if same_geom {
                    dist
                } else {
                    rounded_rect_sdf_prepared(px - ecx, py - ecy, ehw, ehh, &elem_shapes)
                };
                let elem_clip = if shadow.inset != 0 {
                    (0.5 - elem_dist).clamp(0.0, 1.0)
                } else {
                    (0.5 + elem_dist).clamp(0.0, 1.0)
                };
                alpha *= elem_clip;
            }
            if alpha > 0.002 {
                let a = div255_round(sa as u32 * u8_from_norm(alpha) as u32);
                let dst = &mut fb[row_off + (x as usize) * 4..row_off + (x as usize) * 4 + 4];
                blend_bgra_u8(dst, sr, sg, sb, a);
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
    let sr = u8_from_norm(rgba[0]);
    let sg = u8_from_norm(rgba[1]);
    let sb = u8_from_norm(rgba[2]);
    let sa = u8_from_norm(rgba[3]);
    let y0 = underline.bounds.origin.y.0;
    let h = underline.bounds.size.height.0.max(1.0);
    let half_thick = (underline.thickness.0.max(1.0)) * 0.5;
    let is_wavy = underline.wavy != gpui::PaddedBool32::from(false);
    let stride = (fb_w as usize) * 4;

    for y in clip.y0..clip.y1 {
        let py = y as f32 + 0.5;
        let row_off = ((y - band_y0) as usize) * stride;
        if !is_wavy {
            let cy = y0 + h * 0.5;
            let cov = (0.5 - ((py - cy).abs() - half_thick)).clamp(0.0, 1.0);
            if cov > 0.001 {
                let a = div255_round(sa as u32 * u8_from_norm(cov) as u32);
                let row = &mut fb[row_off + (clip.x0 as usize) * 4..row_off + (clip.x1 as usize) * 4];
                for dst in row.chunks_exact_mut(4) {
                    blend_bgra_u8(dst, sr, sg, sb, a);
                }
            }
            continue;
        }
        for x in clip.x0..clip.x1 {
            let px = x as f32 + 0.5;
            let wave_cy = y0 + h * 0.5 + (px * 0.6).sin() * (h * 0.35);
            let d = (py - wave_cy).abs() - half_thick;
            let cov = (0.5 - d).clamp(0.0, 1.0);
            if cov > 0.001 {
                let a = div255_round(sa as u32 * u8_from_norm(cov) as u32);
                let dst = &mut fb[row_off + (x as usize) * 4..row_off + (x as usize) * 4 + 4];
                blend_bgra_u8(dst, sr, sg, sb, a);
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
    let Some(clip) =
        ClipRect::from_bounds(&path.bounds, &path.content_mask.bounds, fb_w, band_y0, band_y1)
    else {
        return;
    };

    let bg = decode_background(path.color);
    let bx = path.bounds.origin.x.0;
    let by = path.bounds.origin.y.0;
    let bw = path.bounds.size.width.0;
    let bh = path.bounds.size.height.0;
    let prepared = PreparedBackground::new(bg, bx, by, bw, bh);
    let solid_u8 = match prepared {
        PreparedBackground::Solid(c) => Some([
            u8_from_norm(c[0]),
            u8_from_norm(c[1]),
            u8_from_norm(c[2]),
            u8_from_norm(c[3]),
        ]),
        _ => None,
    };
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
                let dst = &mut fb[row_off + (x as usize) * 4..row_off + (x as usize) * 4 + 4];
                if let Some(c) = solid_u8 {
                    blend_bgra_u8(dst, c[0], c[1], c[2], c[3]);
                } else {
                    let color = prepared.eval(px, py, bx, by, bw, bh);
                    blend_bgra_over(dst, color[0], color[1], color[2], color[3]);
                }
            }
        }
    }
}
