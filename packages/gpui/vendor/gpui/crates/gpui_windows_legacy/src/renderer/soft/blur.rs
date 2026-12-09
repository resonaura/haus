/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Region-clipped 3-pass sliding-window box-Gaussian blur and content-addressed
//! `SoftBackdropCache` keyed by `Scene::backdrop_underneath_digest_*`.

use std::sync::Arc;

use collections::FxHashMap;
use gpui::{Backdrop, Bounds, ScaledPixels};
#[cfg(not(feature = "target-win95"))]
use rayon::prelude::*;

use crate::renderer::shaders::BackdropCacheKey;

use super::color::{blend_bgra_over, blend_bgra_u8, div255_round, u8_from_norm};
use super::primitives::ClipRect;
use super::sdf::{QuadCornerShapes, rounded_rect_interior_span, rounded_rect_sdf_prepared};

const MAX_CACHE_ENTRIES: usize = 32;
const MAX_CACHE_BYTES: usize = 32 * 1024 * 1024;
const HALF_RES_SIGMA_THRESHOLD: f32 = 4.0;

/// A captured (and optionally blurred) region of the framebuffer in BGRA8 format.
pub(crate) struct BlurredBackdrop {
    /// Top-left origin of the captured region in framebuffer device pixels.
    pub(crate) origin_x: i32,
    pub(crate) origin_y: i32,
    /// Dimensions of `pixels` (already divided by `scale_div`).
    pub(crate) width: u32,
    pub(crate) height: u32,
    /// `1` for full resolution, `2` for half-resolution blurred backdrops.
    pub(crate) scale_div: u32,
    pub(crate) pixels: Vec<u8>,
}

impl BlurredBackdrop {
    /// Bilinearly samples the captured backdrop at framebuffer device pixel `(screen_x, screen_y)`,
    /// returning straight `[r, g, b, a]` in `0.0..=1.0`.
    #[inline]
    pub(crate) fn sample_screen_rgba(&self, screen_x: f32, screen_y: f32) -> [f32; 4] {
        if self.width == 0 || self.height == 0 {
            return [0.0, 0.0, 0.0, 1.0];
        }
        let inv_scale = 1.0 / (self.scale_div as f32);
        let fx = (screen_x - self.origin_x as f32) * inv_scale - 0.5;
        let fy = (screen_y - self.origin_y as f32) * inv_scale - 0.5;
        let max_x = (self.width as i32) - 1;
        let max_y = (self.height as i32) - 1;

        let x0 = (fx.floor() as i32).clamp(0, max_x);
        let y0 = (fy.floor() as i32).clamp(0, max_y);
        let tx = (fx - x0 as f32).clamp(0.0, 1.0);
        let ty = (fy - y0 as f32).clamp(0.0, 1.0);
        let w = self.width as usize;
        let inv255 = 1.0 / 255.0;

        // Fast 1-tap direct fetch when pixel-aligned (unrefracted Backdrop/LiquidGlass interior).
        if tx <= 1e-4 && ty <= 1e-4 {
            let i = ((y0 as usize) * w + (x0 as usize)) * 4;
            return [
                self.pixels[i + 2] as f32 * inv255,
                self.pixels[i + 1] as f32 * inv255,
                self.pixels[i] as f32 * inv255,
                self.pixels[i + 3] as f32 * inv255,
            ];
        }

        let x1 = (x0 + 1).min(max_x);
        let y1 = (y0 + 1).min(max_y);
        let fetch = |x: i32, y: i32| -> [f32; 4] {
            let i = ((y as usize) * w + (x as usize)) * 4;
            [
                self.pixels[i + 2] as f32 * inv255, // R
                self.pixels[i + 1] as f32 * inv255, // G
                self.pixels[i] as f32 * inv255,     // B
                self.pixels[i + 3] as f32 * inv255, // A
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
}

struct CacheEntry {
    backdrop: Arc<BlurredBackdrop>,
    last_used_seq: u64,
    bytes: usize,
}

/// Content-addressed LRU cache of blurred backdrop regions for `gpui_soft`.
pub(crate) struct SoftBackdropCache {
    frame_size: (u32, u32),
    entries: FxHashMap<BackdropCacheKey, CacheEntry>,
    total_bytes: usize,
    pub(crate) hits: u64,
    pub(crate) misses: u64,
}

impl SoftBackdropCache {
    pub(crate) fn new() -> Self {
        Self {
            frame_size: (0, 0),
            entries: FxHashMap::default(),
            total_bytes: 0,
            hits: 0,
            misses: 0,
        }
    }

    pub(crate) fn sync_frame_size(&mut self, frame_size: (u32, u32)) {
        if self.frame_size != frame_size {
            self.frame_size = frame_size;
            self.entries.clear();
            self.total_bytes = 0;
        }
    }

    pub(crate) fn get(&mut self, key: &BackdropCacheKey, frame_seq: u64) -> Option<Arc<BlurredBackdrop>> {
        if let Some(entry) = self.entries.get_mut(key) {
            entry.last_used_seq = frame_seq;
            self.hits = self.hits.wrapping_add(1);
            gpui::record_backdrop_cache_hit();
            return Some(Arc::clone(&entry.backdrop));
        }
        None
    }

    pub(crate) fn insert(
        &mut self,
        key: BackdropCacheKey,
        backdrop: Arc<BlurredBackdrop>,
        frame_seq: u64,
    ) {
        self.misses = self.misses.wrapping_add(1);
        let bytes = backdrop.pixels.len();
        if bytes > MAX_CACHE_BYTES {
            return;
        }
        if let Some(old) = self.entries.remove(&key) {
            self.total_bytes = self.total_bytes.saturating_sub(old.bytes);
        }
        while (self.entries.len() >= MAX_CACHE_ENTRIES || self.total_bytes + bytes > MAX_CACHE_BYTES)
            && !self.entries.is_empty()
        {
            if let Some(oldest_key) = self
                .entries
                .iter()
                .min_by_key(|(_, e)| e.last_used_seq)
                .map(|(k, _)| *k)
            {
                if let Some(removed) = self.entries.remove(&oldest_key) {
                    self.total_bytes = self.total_bytes.saturating_sub(removed.bytes);
                }
            } else {
                break;
            }
        }
        self.total_bytes += bytes;
        self.entries.insert(
            key,
            CacheEntry {
                backdrop,
                last_used_seq: frame_seq,
                bytes,
            },
        );
    }
}

/// Computes the 3 ideal integer box-blur radii whose 3-pass convolution matches a
/// Gaussian kernel of standard deviation `sigma` (Peter Kovesi / Ivan Kutskir formula).
fn ideal_box_radii(sigma: f32) -> [usize; 3] {
    if sigma <= 0.1 {
        return [0, 0, 0];
    }
    let w_ideal = ((12.0 * sigma * sigma / 3.0) + 1.0).sqrt();
    let mut wl = w_ideal.floor() as i32;
    if wl % 2 == 0 {
        wl -= 1;
    }
    let wl = wl.max(1);
    let wu = wl + 2;
    let m_ideal = (12.0 * sigma * sigma
        - 3.0 * (wl * wl) as f32
        - 12.0 * wl as f32
        - 9.0)
        / (-4.0 * wl as f32 - 4.0);
    let m = (m_ideal.round() as i32).clamp(0, 3);
    let mut radii = [0usize; 3];
    for (i, slot) in radii.iter_mut().enumerate() {
        let width = if (i as i32) < m { wl } else { wu };
        *slot = ((width - 1) / 2).max(0) as usize;
    }
    radii
}

/// Captures `source_clip` from `fb` (dimensions `fb_w x fb_h`, BGRA8) and applies a
/// fast O(1)/pixel 3-pass sliding-window separable box-Gaussian blur with std-dev `sigma`.
pub(crate) fn capture_and_blur_bgra(
    fb: &[u8],
    fb_w: u32,
    fb_h: u32,
    source_clip: Option<Bounds<ScaledPixels>>,
    sigma: f32,
) -> Arc<BlurredBackdrop> {
    gpui::record_backdrop_pass();
    let (rx0, ry0, rx1, ry1) = if let Some(b) = source_clip {
        let x0 = (b.origin.x.0.floor() as i32).clamp(0, fb_w as i32);
        let y0 = (b.origin.y.0.floor() as i32).clamp(0, fb_h as i32);
        let x1 = ((b.origin.x.0 + b.size.width.0).ceil() as i32).clamp(x0, fb_w as i32);
        let y1 = ((b.origin.y.0 + b.size.height.0).ceil() as i32).clamp(y0, fb_h as i32);
        (x0, y0, x1, y1)
    } else {
        (0, 0, fb_w as i32, fb_h as i32)
    };

    let full_w = (rx1 - rx0).max(1) as usize;
    let full_h = (ry1 - ry0).max(1) as usize;
    let use_half = sigma > HALF_RES_SIGMA_THRESHOLD && full_w >= 4 && full_h >= 4;
    let scale_div: u32 = if use_half { 2 } else { 1 };
    let w = if use_half { full_w.div_ceil(2) } else { full_w };
    let h = if use_half { full_h.div_ceil(2) } else { full_h };
    let fb_stride = (fb_w as usize) * 4;

    let mut buf = vec![0u8; w * h * 4];
    if use_half {
        for y in 0..h {
            let sy0 = (ry0 as usize + y * 2).min(fb_h as usize - 1);
            let sy1 = (sy0 + 1).min(fb_h as usize - 1);
            let row0 = sy0 * fb_stride;
            let row1 = sy1 * fb_stride;
            let dst_row = y * w * 4;
            for x in 0..w {
                let sx0 = (rx0 as usize + x * 2).min(fb_w as usize - 1);
                let sx1 = (sx0 + 1).min(fb_w as usize - 1);
                let p00 = row0 + sx0 * 4;
                let p10 = row0 + sx1 * 4;
                let p01 = row1 + sx0 * 4;
                let p11 = row1 + sx1 * 4;
                let di = dst_row + x * 4;
                for c in 0..4 {
                    let sum = fb[p00 + c] as u32
                        + fb[p10 + c] as u32
                        + fb[p01 + c] as u32
                        + fb[p11 + c] as u32
                        + 2;
                    buf[di + c] = (sum >> 2) as u8;
                }
            }
        }
    } else {
        for y in 0..h {
            let sy = (ry0 as usize + y).min(fb_h as usize - 1);
            let src_start = sy * fb_stride + (rx0 as usize) * 4;
            let dst_start = y * w * 4;
            let copy_len = (w * 4).min(fb.len().saturating_sub(src_start));
            buf[dst_start..dst_start + copy_len]
                .copy_from_slice(&fb[src_start..src_start + copy_len]);
        }
    }

    if sigma > 0.25 {
        let eff_sigma = sigma / (scale_div as f32);
        let radii = ideal_box_radii(eff_sigma);
        let mut scratch = vec![0u8; buf.len()];
        for r in radii {
            if r > 0 {
                box_blur_horizontal(&buf, &mut scratch, w, h, r);
                box_blur_vertical(&scratch, &mut buf, w, h, r);
            }
        }
    }

    Arc::new(BlurredBackdrop {
        origin_x: rx0,
        origin_y: ry0,
        width: w as u32,
        height: h as u32,
        scale_div,
        pixels: buf,
    })
}

/// Applies in-place 3-pass sliding-window Gaussian blur to an entire BGRA8 buffer.
pub(crate) fn blur_bgra_in_place(buf: &mut [u8], w: usize, h: usize, sigma: f32) {
    if sigma <= 0.25 || w == 0 || h == 0 {
        return;
    }
    let radii = ideal_box_radii(sigma);
    let mut scratch = vec![0u8; buf.len()];
    for r in radii {
        if r > 0 {
            box_blur_horizontal(buf, &mut scratch, w, h, r);
            box_blur_vertical(&scratch, buf, w, h, r);
        }
    }
}

fn box_blur_horizontal(src: &[u8], dst: &mut [u8], w: usize, h: usize, radius: usize) {
    let _ = h;
    let win = (radius * 2 + 1) as u32;
    let inv_win = (((1u64 << 20) + (win as u64 / 2)) / win as u64) as u32;
    let stride = w * 4;
    let max_x = w - 1;

    let process_row = |(y, dst_row): (usize, &mut [u8])| {
        let src_row = &src[y * stride..(y + 1) * stride];
        let mut acc = [0u32; 4];
        for c in 0..4 {
            acc[c] = src_row[c] as u32 * (radius as u32 + 1);
        }
        for i in 1..=radius {
            let sx = i.min(max_x) * 4;
            for c in 0..4 {
                acc[c] += src_row[sx + c] as u32;
            }
        }
        for x in 0..w {
            let di = x * 4;
            for c in 0..4 {
                dst_row[di + c] = (((acc[c] as u64 * inv_win as u64 + (1 << 19)) >> 20).min(255)) as u8;
            }
            let add_x = (x + radius + 1).min(max_x) * 4;
            let sub_x = x.saturating_sub(radius) * 4;
            for c in 0..4 {
                acc[c] = acc[c] + src_row[add_x + c] as u32 - src_row[sub_x + c] as u32;
            }
        }
    };

    #[cfg(not(feature = "target-win95"))]
    if super::flush::use_parallel_tiles() && h >= 64 {
        dst.par_chunks_exact_mut(stride)
            .enumerate()
            .for_each(process_row);
        return;
    }
    dst.chunks_exact_mut(stride)
        .enumerate()
        .for_each(process_row);
}

fn box_blur_vertical(src: &[u8], dst: &mut [u8], w: usize, h: usize, radius: usize) {
    let win = (radius * 2 + 1) as u32;
    let inv_win = (((1u64 << 20) + (win as u64 / 2)) / win as u64) as u32;
    let stride = w * 4;
    let max_y = h - 1;
    let mut acc = vec![0u32; stride];

    for x in 0..stride {
        acc[x] = src[x] as u32 * (radius as u32 + 1);
    }
    for i in 1..=radius {
        let row = i.min(max_y) * stride;
        for x in 0..stride {
            acc[x] += src[row + x] as u32;
        }
    }

    for y in 0..h {
        let dst_row = &mut dst[y * stride..(y + 1) * stride];
        for x in 0..stride {
            dst_row[x] = (((acc[x] as u64 * inv_win as u64 + (1 << 19)) >> 20).min(255)) as u8;
        }
        let add_row = (y + radius + 1).min(max_y) * stride;
        let sub_row = y.saturating_sub(radius) * stride;
        for x in 0..stride {
            acc[x] = acc[x] + src[add_row + x] as u32 - src[sub_row + x] as u32;
        }
    }
}

/// Rasterizes a GPUI `Backdrop` primitive (blurred frosted backdrop behind an element).
pub(crate) fn rasterize_backdrop(
    backdrop: &Backdrop,
    captured: &BlurredBackdrop,
    fb: &mut [u8],
    fb_w: i32,
    fb_h: i32,
) {
    if backdrop.opacity <= 0.001 {
        return;
    }
    let Some(clip) = ClipRect::from_bounds(
        &backdrop.bounds,
        &backdrop.content_mask.bounds,
        fb_w,
        0,
        fb_h,
    ) else {
        return;
    };
    let cx = backdrop.bounds.origin.x.0 + backdrop.bounds.size.width.0 * 0.5;
    let cy = backdrop.bounds.origin.y.0 + backdrop.bounds.size.height.0 * 0.5;
    let hw = backdrop.bounds.size.width.0 * 0.5;
    let hh = backdrop.bounds.size.height.0 * 0.5;
    let shapes = QuadCornerShapes::new(backdrop.corner_radii, backdrop.corner_smoothing, hw, hh);
    let stride = (fb_w as usize) * 4;
    let opacity = backdrop.opacity.clamp(0.0, 1.0);
    let op_u8 = u8_from_norm(opacity);
    let direct_1x = captured.scale_div == 1 && captured.width > 0 && captured.height > 0;

    let y0 = clip.y0 as usize;
    let y1 = clip.y1 as usize;
    let slice = &mut fb[y0 * stride..y1 * stride];

    let render_row = |(rel_y, row): (usize, &mut [u8])| {
        let y = (y0 + rel_y) as i32;
        let py = y as f32 + 0.5;
        let (in_x0, in_x1) = rounded_rect_interior_span(
            py,
            cx,
            cy,
            hw,
            hh,
            shapes.max_extent,
            0.501,
            clip.x0,
            clip.x1,
        );
        let cy_idx = (y - captured.origin_y).clamp(0, captured.height as i32 - 1) as usize;
        let cap_row_off = cy_idx * (captured.width as usize) * 4;

        for x in clip.x0..clip.x1 {
            let px = x as f32 + 0.5;
            let cov = if x >= in_x0 && x < in_x1 {
                1.0
            } else {
                let dist = rounded_rect_sdf_prepared(px - cx, py - cy, hw, hh, &shapes);
                (0.5 - dist).clamp(0.0, 1.0)
            };
            if cov <= 0.001 {
                continue;
            }
            let dst = &mut row[(x as usize) * 4..(x as usize) * 4 + 4];
            if direct_1x {
                let cx_idx = (x - captured.origin_x).clamp(0, captured.width as i32 - 1) as usize;
                let si = cap_row_off + cx_idx * 4;
                let a = if cov >= 0.999 {
                    op_u8
                } else {
                    div255_round(op_u8 as u32 * u8_from_norm(cov) as u32)
                };
                blend_bgra_u8(
                    dst,
                    captured.pixels[si + 2],
                    captured.pixels[si + 1],
                    captured.pixels[si],
                    a,
                );
            } else {
                let sample = captured.sample_screen_rgba(px, py);
                blend_bgra_over(dst, sample[0], sample[1], sample[2], opacity * cov);
            }
        }
    };

    #[cfg(not(feature = "target-win95"))]
    if super::flush::use_parallel_tiles() && y1 - y0 >= 64 {
        slice.par_chunks_exact_mut(stride).enumerate().for_each(render_row);
        return;
    }
    slice.chunks_exact_mut(stride).enumerate().for_each(render_row);
}
