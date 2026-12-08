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
use super::color::{blend_bgra_over, blend_subpixel_bgra, hsla_to_rgba};
use super::primitives::{ClipRect, rounded_rect_sdf};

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
    let Some((inv_rs, inv_t)) = invert_matrix(sprite.transformation) else {
        return;
    };
    let bx = sprite.bounds.origin.x.0;
    let by = sprite.bounds.origin.y.0;
    let bw = sprite.bounds.size.width.0;
    let bh = sprite.bounds.size.height.0;
    if bw <= 0.0 || bh <= 0.0 {
        return;
    }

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
    let tx0 = sprite.tile.bounds.origin.x.0 as f32;
    let ty0 = sprite.tile.bounds.origin.y.0 as f32;
    let tw = sprite.tile.bounds.size.width.0 as f32;
    let th = sprite.tile.bounds.size.height.0 as f32;
    let pw = page.width as usize;
    let ph = page.height as usize;
    let stride = (fb_w as usize) * 4;
    let is_unit = sprite.transformation == TransformationMatrix::unit();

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
            let u = (lx - bx) / bw;
            let v = (ly - by) / bh;
            if !(0.0..1.0).contains(&u) || !(0.0..1.0).contains(&v) {
                continue;
            }
            let sx = ((tx0 + u * tw) as usize).min(pw.saturating_sub(1));
            let sy = ((ty0 + v * th) as usize).min(ph.saturating_sub(1));
            let cov = page.pixels[sy * pw + sx] as f32 * (1.0 / 255.0);
            if cov > 0.001 {
                let dst = &mut fb[row_off + (x as usize) * 4..row_off + (x as usize) * 4 + 4];
                blend_bgra_over(dst, rgba[0], rgba[1], rgba[2], rgba[3] * cov);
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
    let Some((inv_rs, inv_t)) = invert_matrix(sprite.transformation) else {
        return;
    };
    let bx = sprite.bounds.origin.x.0;
    let by = sprite.bounds.origin.y.0;
    let bw = sprite.bounds.size.width.0;
    let bh = sprite.bounds.size.height.0;
    if bw <= 0.0 || bh <= 0.0 {
        return;
    }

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
    let tx0 = sprite.tile.bounds.origin.x.0 as f32;
    let ty0 = sprite.tile.bounds.origin.y.0 as f32;
    let tw = sprite.tile.bounds.size.width.0 as f32;
    let th = sprite.tile.bounds.size.height.0 as f32;
    let pw = page.width as usize;
    let ph = page.height as usize;
    let stride = (fb_w as usize) * 4;
    let is_unit = sprite.transformation == TransformationMatrix::unit();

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
            let u = (lx - bx) / bw;
            let v = (ly - by) / bh;
            if !(0.0..1.0).contains(&u) || !(0.0..1.0).contains(&v) {
                continue;
            }
            let sx = ((tx0 + u * tw) as usize).min(pw.saturating_sub(1));
            let sy = ((ty0 + v * th) as usize).min(ph.saturating_sub(1));
            let idx = (sy * pw + sx) * 4;
            let mb = page.pixels[idx] as f32 * (1.0 / 255.0);
            let mg = page.pixels[idx + 1] as f32 * (1.0 / 255.0);
            let mr = page.pixels[idx + 2] as f32 * (1.0 / 255.0);
            let dst = &mut fb[row_off + (x as usize) * 4..row_off + (x as usize) * 4 + 4];
            blend_subpixel_bgra(dst, rgba[0], rgba[1], rgba[2], rgba[3], mb, mg, mr);
        }
    }
}

#[inline]
fn sample_bgra_bilinear(page: &AtlasPage, fx: f32, fy: f32, min_x: i32, min_y: i32, max_x: i32, max_y: i32) -> [f32; 4] {
    let x0 = (fx.floor() as i32).clamp(min_x, max_x);
    let y0 = (fy.floor() as i32).clamp(min_y, max_y);
    let x1 = (x0 + 1).clamp(min_x, max_x);
    let y1 = (y0 + 1).clamp(min_y, max_y);
    let tx = (fx - x0 as f32).clamp(0.0, 1.0);
    let ty = (fy - y0 as f32).clamp(0.0, 1.0);

    let pw = page.width as usize;
    let fetch = |x: i32, y: i32| -> [f32; 4] {
        let i = (y as usize * pw + x as usize) * 4;
        [
            page.pixels[i] as f32 * (1.0 / 255.0),
            page.pixels[i + 1] as f32 * (1.0 / 255.0),
            page.pixels[i + 2] as f32 * (1.0 / 255.0),
            page.pixels[i + 3] as f32 * (1.0 / 255.0),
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
    let has_radii = sprite.corner_radii.top_left.0 > 0.0
        || sprite.corner_radii.top_right.0 > 0.0
        || sprite.corner_radii.bottom_right.0 > 0.0
        || sprite.corner_radii.bottom_left.0 > 0.0;
    let stride = (fb_w as usize) * 4;
    let pw = page.width as usize;

    for y in clip.y0..clip.y1 {
        let py = y as f32 + 0.5;
        let row_off = ((y - band_y0) as usize) * stride;
        let v = (py - by) / bh;
        for x in clip.x0..clip.x1 {
            let px = x as f32 + 0.5;
            let corner_cov = if has_radii {
                let d = rounded_rect_sdf(px - cx, py - cy, hw, hh, sprite.corner_radii, 0.0);
                (0.5 - d).clamp(0.0, 1.0)
            } else {
                1.0
            };
            if corner_cov <= 0.001 {
                continue;
            }
            let u = (px - bx) / bw;
            let bgra = if nearest {
                let sx = (tx0 + (u * tw as f32) as i32).clamp(tx0, max_tx) as usize;
                let sy = (ty0 + (v * th as f32) as i32).clamp(ty0, max_ty) as usize;
                let idx = (sy * pw + sx) * 4;
                [
                    page.pixels[idx] as f32 * (1.0 / 255.0),
                    page.pixels[idx + 1] as f32 * (1.0 / 255.0),
                    page.pixels[idx + 2] as f32 * (1.0 / 255.0),
                    page.pixels[idx + 3] as f32 * (1.0 / 255.0),
                ]
            } else {
                let fx = tx0 as f32 + u * tw as f32 - 0.5;
                let fy = ty0 as f32 + v * th as f32 - 0.5;
                sample_bgra_bilinear(page, fx, fy, tx0, ty0, max_tx, max_ty)
            };

            let (mut r, mut g, mut b) = (bgra[2], bgra[1], bgra[0]);
            if grayscale {
                let luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
                r = luma;
                g = luma;
                b = luma;
            }
            let alpha = bgra[3] * sprite.opacity * corner_cov;
            let dst = &mut fb[row_off + (x as usize) * 4..row_off + (x as usize) * 4 + 4];
            blend_bgra_over(dst, r, g, b, alpha);
        }
    }
}
