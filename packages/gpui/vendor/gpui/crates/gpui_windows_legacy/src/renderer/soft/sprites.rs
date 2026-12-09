/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

use gpui::{
    MonochromeSprite, PaddedBool32, PolychromeSprite, SubpixelSprite, TransformationMatrix,
};

use super::atlas::AtlasPage;
use super::color::{
    blend_bgra_over, blend_bgra_u8, blend_subpixel_u8, div255_round, hsla_to_rgba, u8_from_norm,
};
use super::primitives::ClipRect;
use super::sdf::{QuadCornerShapes, rounded_rect_interior_span, rounded_rect_sdf_prepared};

#[inline]
fn invert_matrix(m: TransformationMatrix) -> Option<([[f32; 2]; 2], [f32; 2])> {
    if m == TransformationMatrix::unit() {
        return Some(([[1.0, 0.0], [0.0, 1.0]], [0.0, 0.0]));
    }
    let a = m.rotation_scale[0][0];
    let b = m.rotation_scale[0][1];
    let c = m.rotation_scale[1][0];
    let d = m.rotation_scale[1][1];
    let det = a * d - b * c;
    if det.abs() < 1e-6 {
        return None;
    }
    let inv = 1.0 / det;
    let inv_rs = [[d * inv, -b * inv], [-c * inv, a * inv]];
    let tx = m.translation[0];
    let ty = m.translation[1];
    let inv_t = [
        -(inv_rs[0][0] * tx + inv_rs[0][1] * ty),
        -(inv_rs[1][0] * tx + inv_rs[1][1] * ty),
    ];
    Some((inv_rs, inv_t))
}

#[inline]
fn transformed_bounds(
    x0: f32,
    y0: f32,
    w: f32,
    h: f32,
    m: TransformationMatrix,
) -> (f32, f32, f32, f32) {
    if m == TransformationMatrix::unit() {
        return (x0, y0, x0 + w, y0 + h);
    }
    let corners = [(x0, y0), (x0 + w, y0), (x0, y0 + h), (x0 + w, y0 + h)];
    let mut min_x = f32::INFINITY;
    let mut min_y = f32::INFINITY;
    let mut max_x = f32::NEG_INFINITY;
    let mut max_y = f32::NEG_INFINITY;
    for (cx, cy) in corners {
        let tx = m.rotation_scale[0][0] * cx + m.rotation_scale[0][1] * cy + m.translation[0];
        let ty = m.rotation_scale[1][0] * cx + m.rotation_scale[1][1] * cy + m.translation[1];
        min_x = min_x.min(tx);
        min_y = min_y.min(ty);
        max_x = max_x.max(tx);
        max_y = max_y.max(ty);
    }
    (min_x, min_y, max_x, max_y)
}

pub(crate) fn rasterize_monochrome_sprite(
    sprite: &MonochromeSprite,
    page: &AtlasPage,
    fb: &mut [u8],
    fb_w: i32,
    band_y0: i32,
    band_y1: i32,
) {
    if sprite.color.is_transparent() {
        return;
    }
    let bx = sprite.bounds.origin.x.0;
    let by = sprite.bounds.origin.y.0;
    let bw = sprite.bounds.size.width.0;
    let bh = sprite.bounds.size.height.0;
    if bw <= 0.0 || bh <= 0.0 {
        return;
    }
    let is_unit = sprite.transformation == TransformationMatrix::unit();
    let (min_x, min_y, max_x, max_y) = transformed_bounds(bx, by, bw, bh, sprite.transformation);
    let mask = &sprite.content_mask.bounds;
    let x0 = (min_x.max(mask.origin.x.0).floor() as i32).max(0);
    let y0 = (min_y.max(mask.origin.y.0).floor() as i32).max(band_y0);
    let x1 = (max_x.min(mask.origin.x.0 + mask.size.width.0).ceil() as i32).min(fb_w);
    let y1 = (max_y.min(mask.origin.y.0 + mask.size.height.0).ceil() as i32).min(band_y1);
    if x0 >= x1 || y0 >= y1 {
        return;
    }

    let rgba = hsla_to_rgba(sprite.color);
    let sr = u8_from_norm(rgba[0]);
    let sg = u8_from_norm(rgba[1]);
    let sb = u8_from_norm(rgba[2]);
    let sa = u8_from_norm(rgba[3]);
    if sa == 0 {
        return;
    }

    let tx0_i = sprite.tile.bounds.origin.x.0;
    let ty0_i = sprite.tile.bounds.origin.y.0;
    let tw_i = sprite.tile.bounds.size.width.0;
    let th_i = sprite.tile.bounds.size.height.0;
    let pw = page.width as usize;
    let ph = page.height as usize;
    let stride = (fb_w as usize) * 4;

    // Pure-integer fast path for 1:1 axis-aligned glyphs (99.9% of UI text/icons):
    // zero floats, zero divisions, zero x87 fldcw stalls per pixel.
    if is_unit
        && (bw - tw_i as f32).abs() < 0.01
        && (bh - th_i as f32).abs() < 0.01
        && (bx - bx.round()).abs() < 0.01
        && (by - by.round()).abs() < 0.01
    {
        let ox = bx.round() as i32;
        let oy = by.round() as i32;
        let gx0 = x0.max(ox);
        let gy0 = y0.max(oy);
        let gx1 = x1.min(ox + tw_i).min(fb_w);
        let gy1 = y1.min(oy + th_i).min(band_y1);
        for y in gy0..gy1 {
            let sy = (ty0_i + (y - oy)).clamp(0, ph as i32 - 1) as usize;
            let src_row = &page.pixels[sy * pw..];
            let row_off = ((y - band_y0) as usize) * stride;
            let dst_row = &mut fb[row_off..row_off + stride];
            let mut sx = (tx0_i + (gx0 - ox)).max(0) as usize;
            for x in gx0..gx1 {
                let cov = src_row[sx.min(pw - 1)];
                sx += 1;
                if cov != 0 {
                    let a = if sa == 255 {
                        cov
                    } else {
                        div255_round(cov as u32 * sa as u32)
                    };
                    let di = (x as usize) * 4;
                    blend_bgra_u8(&mut dst_row[di..di + 4], sr, sg, sb, a);
                }
            }
        }
        return;
    }

    let Some((inv_rs, inv_t)) = invert_matrix(sprite.transformation) else {
        return;
    };
    let tx0 = tx0_i as f32;
    let ty0 = ty0_i as f32;
    let tw = tw_i as f32;
    let th = th_i as f32;
    let inv_bw = 1.0 / bw;
    let inv_bh = 1.0 / bh;

    for y in y0..y1 {
        let py = y as f32 + 0.5;
        let row_off = ((y - band_y0) as usize) * stride;
        for x in x0..x1 {
            let px = x as f32 + 0.5;
            let (lx, ly) = if is_unit {
                (px, py)
            } else {
                (
                    inv_rs[0][0] * px + inv_rs[0][1] * py + inv_t[0],
                    inv_rs[1][0] * px + inv_rs[1][1] * py + inv_t[1],
                )
            };
            let u = (lx - bx) * inv_bw;
            let v = (ly - by) * inv_bh;
            if !(0.0..1.0).contains(&u) || !(0.0..1.0).contains(&v) {
                continue;
            }
            let sx = ((tx0 + u * tw) as usize).min(pw.saturating_sub(1));
            let sy = ((ty0 + v * th) as usize).min(ph.saturating_sub(1));
            let cov = page.pixels[sy * pw + sx];
            if cov != 0 {
                let a = if sa == 255 {
                    cov
                } else {
                    div255_round(cov as u32 * sa as u32)
                };
                let dst = &mut fb[row_off + (x as usize) * 4..row_off + (x as usize) * 4 + 4];
                blend_bgra_u8(dst, sr, sg, sb, a);
            }
        }
    }
}

pub(crate) fn rasterize_subpixel_sprite(
    sprite: &SubpixelSprite,
    page: &AtlasPage,
    fb: &mut [u8],
    fb_w: i32,
    band_y0: i32,
    band_y1: i32,
) {
    if sprite.color.is_transparent() {
        return;
    }
    let bx = sprite.bounds.origin.x.0;
    let by = sprite.bounds.origin.y.0;
    let bw = sprite.bounds.size.width.0;
    let bh = sprite.bounds.size.height.0;
    if bw <= 0.0 || bh <= 0.0 {
        return;
    }
    let is_unit = sprite.transformation == TransformationMatrix::unit();
    let (min_x, min_y, max_x, max_y) = transformed_bounds(bx, by, bw, bh, sprite.transformation);
    let mask = &sprite.content_mask.bounds;
    let x0 = (min_x.max(mask.origin.x.0).floor() as i32).max(0);
    let y0 = (min_y.max(mask.origin.y.0).floor() as i32).max(band_y0);
    let x1 = (max_x.min(mask.origin.x.0 + mask.size.width.0).ceil() as i32).min(fb_w);
    let y1 = (max_y.min(mask.origin.y.0 + mask.size.height.0).ceil() as i32).min(band_y1);
    if x0 >= x1 || y0 >= y1 {
        return;
    }

    let rgba = hsla_to_rgba(sprite.color);
    let sr = u8_from_norm(rgba[0]);
    let sg = u8_from_norm(rgba[1]);
    let sb = u8_from_norm(rgba[2]);
    let sa = u8_from_norm(rgba[3]);
    if sa == 0 {
        return;
    }

    let tx0_i = sprite.tile.bounds.origin.x.0;
    let ty0_i = sprite.tile.bounds.origin.y.0;
    let tw_i = sprite.tile.bounds.size.width.0;
    let th_i = sprite.tile.bounds.size.height.0;
    let pw = page.width as usize;
    let ph = page.height as usize;
    let stride = (fb_w as usize) * 4;

    if is_unit
        && (bw - tw_i as f32).abs() < 0.01
        && (bh - th_i as f32).abs() < 0.01
        && (bx - bx.round()).abs() < 0.01
        && (by - by.round()).abs() < 0.01
    {
        let ox = bx.round() as i32;
        let oy = by.round() as i32;
        let gx0 = x0.max(ox);
        let gy0 = y0.max(oy);
        let gx1 = x1.min(ox + tw_i).min(fb_w);
        let gy1 = y1.min(oy + th_i).min(band_y1);
        for y in gy0..gy1 {
            let sy = (ty0_i + (y - oy)).clamp(0, ph as i32 - 1) as usize;
            let row_off = ((y - band_y0) as usize) * stride;
            let dst_row = &mut fb[row_off..row_off + stride];
            let mut sx = (tx0_i + (gx0 - ox)).max(0) as usize;
            for x in gx0..gx1 {
                let idx = (sy * pw + sx.min(pw - 1)) * 4;
                sx += 1;
                let mb = page.pixels[idx];
                let mg = page.pixels[idx + 1];
                let mr = page.pixels[idx + 2];
                if (mb | mg | mr) != 0 {
                    let di = (x as usize) * 4;
                    blend_subpixel_u8(&mut dst_row[di..di + 4], sr, sg, sb, sa, mb, mg, mr);
                }
            }
        }
        return;
    }

    let Some((inv_rs, inv_t)) = invert_matrix(sprite.transformation) else {
        return;
    };
    let tx0 = tx0_i as f32;
    let ty0 = ty0_i as f32;
    let tw = tw_i as f32;
    let th = th_i as f32;
    let inv_bw = 1.0 / bw;
    let inv_bh = 1.0 / bh;

    for y in y0..y1 {
        let py = y as f32 + 0.5;
        let row_off = ((y - band_y0) as usize) * stride;
        for x in x0..x1 {
            let px = x as f32 + 0.5;
            let (lx, ly) = if is_unit {
                (px, py)
            } else {
                (
                    inv_rs[0][0] * px + inv_rs[0][1] * py + inv_t[0],
                    inv_rs[1][0] * px + inv_rs[1][1] * py + inv_t[1],
                )
            };
            let u = (lx - bx) * inv_bw;
            let v = (ly - by) * inv_bh;
            if !(0.0..1.0).contains(&u) || !(0.0..1.0).contains(&v) {
                continue;
            }
            let sx = ((tx0 + u * tw) as usize).min(pw.saturating_sub(1));
            let sy = ((ty0 + v * th) as usize).min(ph.saturating_sub(1));
            let idx = (sy * pw + sx) * 4;
            let dst = &mut fb[row_off + (x as usize) * 4..row_off + (x as usize) * 4 + 4];
            blend_subpixel_u8(
                dst,
                sr,
                sg,
                sb,
                sa,
                page.pixels[idx],
                page.pixels[idx + 1],
                page.pixels[idx + 2],
            );
        }
    }
}

#[inline]
fn sample_bgra_bilinear(
    page: &AtlasPage,
    fx: f32,
    fy: f32,
    min_x: i32,
    min_y: i32,
    max_x: i32,
    max_y: i32,
) -> [f32; 4] {
    let x0 = (fx.floor() as i32).clamp(min_x, max_x);
    let y0 = (fy.floor() as i32).clamp(min_y, max_y);
    let x1 = (x0 + 1).clamp(min_x, max_x);
    let y1 = (y0 + 1).clamp(min_y, max_y);
    let tx = (fx - x0 as f32).clamp(0.0, 1.0);
    let ty = (fy - y0 as f32).clamp(0.0, 1.0);

    let pw = page.width as usize;
    let inv255 = 1.0 / 255.0;
    let fetch = |x: i32, y: i32| -> [f32; 4] {
        let i = (y as usize * pw + x as usize) * 4;
        [
            page.pixels[i] as f32 * inv255,
            page.pixels[i + 1] as f32 * inv255,
            page.pixels[i + 2] as f32 * inv255,
            page.pixels[i + 3] as f32 * inv255,
        ]
    };
    let c00 = fetch(x0, y0);
    let c10 = fetch(x1, y0);
    let c01 = fetch(x0, y1);
    let c11 = fetch(x1, y1);
    let mut out = [0.0f32; 4];
    for c in 0..4 {
        let top = c00[c] + (c10[c] - c00[c]) * tx;
        let bot = c01[c] + (c11[c] - c01[c]) * tx;
        out[c] = top + (bot - top) * ty;
    }
    out
}

pub(crate) fn rasterize_polychrome_sprite(
    sprite: &PolychromeSprite,
    page: &AtlasPage,
    fb: &mut [u8],
    fb_w: i32,
    band_y0: i32,
    band_y1: i32,
) {
    if sprite.opacity <= 0.001 {
        return;
    }
    let Some(clip) = ClipRect::from_bounds(
        &sprite.bounds,
        &sprite.content_mask.bounds,
        fb_w,
        band_y0,
        band_y1,
    ) else {
        return;
    };

    let bx = sprite.bounds.origin.x.0;
    let by = sprite.bounds.origin.y.0;
    let bw = sprite.bounds.size.width.0;
    let bh = sprite.bounds.size.height.0;
    if bw <= 0.0 || bh <= 0.0 {
        return;
    }

    let cx = bx + bw * 0.5;
    let cy = by + bh * 0.5;
    let hw = bw * 0.5;
    let hh = bh * 0.5;
    let tx0 = sprite.tile.bounds.origin.x.0;
    let ty0 = sprite.tile.bounds.origin.y.0;
    let tw = sprite.tile.bounds.size.width.0;
    let th = sprite.tile.bounds.size.height.0;
    let max_tx = (tx0 + tw - 1).min(page.width as i32 - 1).max(tx0);
    let max_ty = (ty0 + th - 1).min(page.height as i32 - 1).max(ty0);
    let nearest = sprite.nearest_neighbor != PaddedBool32::from(false);
    let grayscale = sprite.grayscale != PaddedBool32::from(false);
    let shapes = QuadCornerShapes::new(sprite.corner_radii, 0.0, hw, hh);
    let has_radii = !shapes.unrounded;
    let stride = (fb_w as usize) * 4;
    let pw = page.width as usize;
    let op_u8 = u8_from_norm(sprite.opacity);
    let inv_bw = 1.0 / bw;
    let inv_bh = 1.0 / bh;

    for y in clip.y0..clip.y1 {
        let py = y as f32 + 0.5;
        let row_off = ((y - band_y0) as usize) * stride;
        let v = (py - by) * inv_bh;
        let (in_x0, in_x1) = if has_radii {
            rounded_rect_interior_span(py, cx, cy, hw, hh, shapes.max_extent, 0.501, clip.x0, clip.x1)
        } else {
            (clip.x0, clip.x1)
        };
        for x in clip.x0..clip.x1 {
            let px = x as f32 + 0.5;
            let corner_cov = if has_radii && (x < in_x0 || x >= in_x1) {
                let d = rounded_rect_sdf_prepared(px - cx, py - cy, hw, hh, &shapes);
                (0.5 - d).clamp(0.0, 1.0)
            } else {
                1.0
            };
            if corner_cov <= 0.001 {
                continue;
            }
            let u = (px - bx) * inv_bw;
            let dst = &mut fb[row_off + (x as usize) * 4..row_off + (x as usize) * 4 + 4];
            if nearest {
                let sx = (tx0 + (u * tw as f32) as i32).clamp(tx0, max_tx) as usize;
                let sy = (ty0 + (v * th as f32) as i32).clamp(ty0, max_ty) as usize;
                let idx = (sy * pw + sx) * 4;
                let (mut r, mut g, mut b) =
                    (page.pixels[idx + 2], page.pixels[idx + 1], page.pixels[idx]);
                if grayscale {
                    let luma = ((54 * r as u32 + 183 * g as u32 + 19 * b as u32 + 128) >> 8) as u8;
                    r = luma;
                    g = luma;
                    b = luma;
                }
                let mut a = div255_round(page.pixels[idx + 3] as u32 * op_u8 as u32);
                if corner_cov < 0.999 {
                    a = div255_round(a as u32 * u8_from_norm(corner_cov) as u32);
                }
                blend_bgra_u8(dst, r, g, b, a);
            } else {
                let fx = tx0 as f32 + u * tw as f32 - 0.5;
                let fy = ty0 as f32 + v * th as f32 - 0.5;
                let bgra = sample_bgra_bilinear(page, fx, fy, tx0, ty0, max_tx, max_ty);
                let (mut r, mut g, mut b) = (bgra[2], bgra[1], bgra[0]);
                if grayscale {
                    let luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
                    r = luma;
                    g = luma;
                    b = luma;
                }
                let alpha = bgra[3] * sprite.opacity * corner_cov;
                blend_bgra_over(dst, r, g, b, alpha);
            }
        }
    }
}
