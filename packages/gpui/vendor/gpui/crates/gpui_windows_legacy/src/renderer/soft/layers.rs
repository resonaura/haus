/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Offscreen `LayerEffect` stack for `gpui_soft` supporting blur, rounded-corner
//! clipping (`clip_radii` + `clip_smoothing`), edge fade masks, and 2D affine transforms.

use gpui::{Bounds, LayerEffect, ScaledPixels};
#[cfg(not(feature = "target-win95"))]
use rayon::prelude::*;

use super::blur::blur_bgra_in_place;
use super::color::{div255_round, u8_from_norm};
use super::sdf::{QuadCornerShapes, rounded_rect_interior_span, rounded_rect_sdf_prepared};

/// Reusable pool of full-frame transparent BGRA8 buffers for nested `LayerEffect`s.
pub(crate) struct LayerPool {
    buffers: Vec<Vec<u8>>,
}

impl LayerPool {
    pub(crate) fn new() -> Self {
        Self {
            buffers: Vec::new(),
        }
    }

    pub(crate) fn acquire(&mut self, byte_len: usize) -> Vec<u8> {
        let mut buf = self.buffers.pop().unwrap_or_default();
        buf.resize(byte_len, 0);
        buf.fill(0);
        buf
    }

    pub(crate) fn release(&mut self, buf: Vec<u8>) {
        if self.buffers.len() < 4 {
            self.buffers.push(buf);
        }
    }
}

/// Bilinearly samples a premultiplied or straight BGRA8 layer buffer at `(fx, fy)`.
#[inline]
fn sample_layer_bilinear(src: &[u8], w: i32, h: i32, px: f32, py: f32) -> [f32; 4] {
    let fx = px - 0.5;
    let fy = py - 0.5;
    if fx < -0.5 || fy < -0.5 || fx > w as f32 - 0.5 || fy > h as f32 - 0.5 {
        return [0.0; 4];
    }
    let x0 = (fx.floor() as i32).clamp(0, w - 1);
    let y0 = (fy.floor() as i32).clamp(0, h - 1);
    let x1 = (x0 + 1).min(w - 1);
    let y1 = (y0 + 1).min(h - 1);
    let tx = (fx - x0 as f32).clamp(0.0, 1.0);
    let ty = (fy - y0 as f32).clamp(0.0, 1.0);
    let stride = w as usize;
    let inv255 = 1.0 / 255.0;
    let fetch = |x: i32, y: i32| -> [f32; 4] {
        let i = ((y as usize) * stride + (x as usize)) * 4;
        [
            src[i + 2] as f32 * inv255,
            src[i + 1] as f32 * inv255,
            src[i] as f32 * inv255,
            src[i + 3] as f32 * inv255,
        ]
    };
    let c00 = fetch(x0, y0);
    let c10 = fetch(x1, y0);
    let c01 = fetch(x0, y1);
    let c11 = fetch(x1, y1);
    let w00 = (1.0 - tx) * (1.0 - ty);
    let w10 = tx * (1.0 - ty);
    let w01 = (1.0 - tx) * ty;
    let w11 = tx * ty;
    [
        c00[0] * w00 + c10[0] * w10 + c01[0] * w01 + c11[0] * w11,
        c00[1] * w00 + c10[1] * w10 + c01[1] * w01 + c11[1] * w11,
        c00[2] * w00 + c10[2] * w10 + c01[2] * w01 + c11[2] * w11,
        c00[3] * w00 + c10[3] * w10 + c01[3] * w01 + c11[3] * w11,
    ]
}

/// Composites a completed offscreen `layer_buf` back onto `dst_buf`, applying
/// `layer.filter` (blur, corner clip, edge fade, 2D affine transform).
pub(crate) fn composite_layer(
    layer: LayerEffect,
    clip: Bounds<ScaledPixels>,
    layer_buf: &mut [u8],
    dst_buf: &mut [u8],
    fb_w: u32,
    fb_h: u32,
) {
    let w = fb_w as i32;
    let h = fb_h as i32;
    if w <= 0 || h <= 0 {
        return;
    }

    if layer.filter.blurs() {
        let blur_bounds = layer.blur_bounds(clip);
        let bx0 = (blur_bounds.origin.x.0.floor() as i32).clamp(0, w);
        let by0 = (blur_bounds.origin.y.0.floor() as i32).clamp(0, h);
        let bx1 = ((blur_bounds.origin.x.0 + blur_bounds.size.width.0).ceil() as i32).clamp(bx0, w);
        let by1 =
            ((blur_bounds.origin.y.0 + blur_bounds.size.height.0).ceil() as i32).clamp(by0, h);
        let rw = (bx1 - bx0) as usize;
        let rh = (by1 - by0) as usize;
        if rw > 0 && rh > 0 {
            let stride = (fb_w as usize) * 4;
            let mut region = vec![0u8; rw * rh * 4];
            for y in 0..rh {
                let src_off = (by0 as usize + y) * stride + (bx0 as usize) * 4;
                region[y * rw * 4..(y + 1) * rw * 4]
                    .copy_from_slice(&layer_buf[src_off..src_off + rw * 4]);
            }
            blur_bgra_in_place(&mut region, rw, rh, layer.filter.blur);
            for y in 0..rh {
                let dst_off = (by0 as usize + y) * stride + (bx0 as usize) * 4;
                layer_buf[dst_off..dst_off + rw * 4]
                    .copy_from_slice(&region[y * rw * 4..(y + 1) * rw * 4]);
            }
        }
    }

    let scissor = layer.destination_scissor_bounds(clip);
    let x0 = (scissor.origin.x.0.floor() as i32).clamp(0, w);
    let y0 = (scissor.origin.y.0.floor() as i32).clamp(0, h);
    let x1 = ((scissor.origin.x.0 + scissor.size.width.0).ceil() as i32).clamp(x0, w);
    let y1 = ((scissor.origin.y.0 + scissor.size.height.0).ceil() as i32).clamp(y0, h);
    if x0 >= x1 || y0 >= y1 {
        return;
    }

    let filter = layer.filter;
    let transforms = filter.transforms();
    let inv_mat = if transforms {
        filter.inverse_matrix()
    } else {
        [[1.0, 0.0], [0.0, 1.0]]
    };
    let origin_x = layer.transform_origin.x.0;
    let origin_y = layer.transform_origin.y.0;
    let tx = filter.translate.x.0;
    let ty = filter.translate.y.0;

    let clip_box = layer.clip_bounds;
    let cb_x0 = clip_box.origin.x.0;
    let cb_y0 = clip_box.origin.y.0;
    let cb_w = clip_box.size.width.0;
    let cb_h = clip_box.size.height.0;
    let cb_cx = cb_x0 + cb_w * 0.5;
    let cb_cy = cb_y0 + cb_h * 0.5;
    let cb_hw = cb_w * 0.5;
    let cb_hh = cb_h * 0.5;
    let clips_corners = filter.clips_corners();
    let clip_shapes = QuadCornerShapes::new(filter.clip_radii, filter.clip_smoothing, cb_hw, cb_hh);
    let fades = filter.fades();

    let stride = (fb_w as usize) * 4;
    let src_ref: &[u8] = layer_buf;
    let dst_slice = &mut dst_buf[(y0 as usize) * stride..(y1 as usize) * stride];

    let composite_row = |(rel_y, dst_row): (usize, &mut [u8])| {
        let y = y0 + rel_y as i32;
        let py = y as f32 + 0.5;
        let (in_x0, in_x1) = if clips_corners && !transforms {
            rounded_rect_interior_span(
                py,
                cb_cx,
                cb_cy,
                cb_hw,
                cb_hh,
                clip_shapes.max_extent,
                0.501,
                x0,
                x1,
            )
        } else {
            (x1, x1)
        };
        let src_row_off = (y as usize) * stride;
        for x in x0..x1 {
            let di = (x as usize) * 4;
            if !transforms && src_ref[src_row_off + di + 3] == 0 {
                continue;
            }
            let px = x as f32 + 0.5;
            let (sx, sy) = if transforms {
                let dx = px - tx - origin_x;
                let dy = py - ty - origin_y;
                (
                    inv_mat[0][0] * dx + inv_mat[0][1] * dy + origin_x,
                    inv_mat[1][0] * dx + inv_mat[1][1] * dy + origin_y,
                )
            } else {
                (px, py)
            };

            let mut mask = 1.0f32;
            if clips_corners && (transforms || x < in_x0 || x >= in_x1) {
                let d = rounded_rect_sdf_prepared(sx - cb_cx, sy - cb_cy, cb_hw, cb_hh, &clip_shapes);
                mask *= (0.5 - d).clamp(0.0, 1.0);
                if mask <= 0.001 {
                    continue;
                }
            }
            if fades {
                if filter.fade_top > 0.0 {
                    mask *= ((sy - cb_y0) / filter.fade_top).clamp(0.0, 1.0);
                }
                if filter.fade_bottom > 0.0 {
                    mask *= ((cb_y0 + cb_h - sy) / filter.fade_bottom).clamp(0.0, 1.0);
                }
                if filter.fade_left > 0.0 {
                    mask *= ((sx - cb_x0) / filter.fade_left).clamp(0.0, 1.0);
                }
                if filter.fade_right > 0.0 {
                    mask *= ((cb_x0 + cb_w - sx) / filter.fade_right).clamp(0.0, 1.0);
                }
                if mask <= 0.001 {
                    continue;
                }
            }

            // Pure-integer fast path for untransformed layers (clip + fade + premultiplied over).
            if !transforms {
                let si = src_row_off + di;
                let m = if mask >= 0.999 { 255u32 } else { u8_from_norm(mask) as u32 };
                if m == 0 {
                    continue;
                }
                let sa = if m == 255 {
                    src_ref[si + 3] as u32
                } else {
                    div255_round(src_ref[si + 3] as u32 * m) as u32
                };
                if sa == 0 {
                    continue;
                }
                let inv = 255 - sa;
                let sb = if m == 255 { src_ref[si] as u32 } else { div255_round(src_ref[si] as u32 * m) as u32 };
                let sg = if m == 255 { src_ref[si + 1] as u32 } else { div255_round(src_ref[si + 1] as u32 * m) as u32 };
                let sr = if m == 255 { src_ref[si + 2] as u32 } else { div255_round(src_ref[si + 2] as u32 * m) as u32 };
                dst_row[di] = (sb + div255_round(dst_row[di] as u32 * inv) as u32).min(255) as u8;
                dst_row[di + 1] = (sg + div255_round(dst_row[di + 1] as u32 * inv) as u32).min(255) as u8;
                dst_row[di + 2] = (sr + div255_round(dst_row[di + 2] as u32 * inv) as u32).min(255) as u8;
                dst_row[di + 3] = (sa + div255_round(dst_row[di + 3] as u32 * inv) as u32).min(255) as u8;
                continue;
            }

            let sample = sample_layer_bilinear(src_ref, w, h, sx, sy);
            let alpha = (sample[3] * mask).clamp(0.0, 1.0);
            if alpha <= 0.001 {
                continue;
            }
            let inv = 1.0 - alpha;
            let inv255 = 1.0 / 255.0;
            let db = dst_row[di] as f32 * inv255;
            let dg = dst_row[di + 1] as f32 * inv255;
            let dr = dst_row[di + 2] as f32 * inv255;
            let da = dst_row[di + 3] as f32 * inv255;

            // Layer content was blended into a transparent buffer as straight-over-0 (premultiplied rgb).
            let out_r = (sample[0] * mask + dr * inv).clamp(0.0, 1.0);
            let out_g = (sample[1] * mask + dg * inv).clamp(0.0, 1.0);
            let out_b = (sample[2] * mask + db * inv).clamp(0.0, 1.0);
            let out_a = (alpha + da * inv).clamp(0.0, 1.0);
            dst_row[di] = u8_from_norm(out_b);
            dst_row[di + 1] = u8_from_norm(out_g);
            dst_row[di + 2] = u8_from_norm(out_r);
            dst_row[di + 3] = u8_from_norm(out_a);
        }
    };

    #[cfg(not(feature = "target-win95"))]
    if super::flush::use_parallel_tiles() && (y1 - y0) >= 64 {
        dst_slice
            .par_chunks_exact_mut(stride)
            .enumerate()
            .for_each(composite_row);
        return;
    }
    dst_slice
        .chunks_exact_mut(stride)
        .enumerate()
        .for_each(composite_row);
}
