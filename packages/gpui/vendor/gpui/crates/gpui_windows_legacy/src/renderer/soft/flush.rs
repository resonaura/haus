/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Parallel band flush & offscreen backdrop flatten helpers for `gpui_soft`.

use std::sync::Arc;
#[cfg(not(feature = "target-win95"))]
use std::sync::OnceLock;

use gpui::{
    Bounds, MonochromeSprite, Path, PolychromeSprite, PrimitiveBatch, Quad, ScaledPixels, Scene,
    Shadow, SubpixelSprite, Underline,
};
#[cfg(not(feature = "target-win95"))]
use rayon::prelude::*;

use crate::renderer::shaders::BackdropCacheKey;

use super::atlas::SoftwareAtlasState;
use super::blur::{BlurredBackdrop, SoftBackdropCache, capture_and_blur_bgra};
use super::primitives::{rasterize_path, rasterize_quad, rasterize_shadow, rasterize_underline};
use super::sprites::{
    rasterize_monochrome_sprite, rasterize_polychrome_sprite, rasterize_subpixel_sprite,
};

#[cfg(not(feature = "target-win95"))]
const BAND_HEIGHT: usize = 64;

/// Returns `true` only when multi-core tile parallelism is beneficial.
/// Always `false` under `target-win95` (single-core Pentium / zero Rayon pool overhead)
/// and on single-core NT 5.x hosts so tiles execute synchronously on the UI thread.
#[cfg(not(feature = "target-win95"))]
#[inline]
pub(super) fn use_parallel_tiles() -> bool {
    static PARALLEL: OnceLock<bool> = OnceLock::new();
    *PARALLEL.get_or_init(|| {
        std::thread::available_parallelism()
            .map(|n| n.get() > 1)
            .unwrap_or(false)
    })
}

pub(super) struct SceneSlices<'a> {
    pub(super) shadows: &'a [Shadow],
    pub(super) quads: &'a [Quad],
    pub(super) paths: &'a [Path<ScaledPixels>],
    pub(super) underlines: &'a [Underline],
    pub(super) monochrome_sprites: &'a [MonochromeSprite],
    pub(super) subpixel_sprites: &'a [SubpixelSprite],
    pub(super) polychrome_sprites: &'a [PolychromeSprite],
}

impl<'a> SceneSlices<'a> {
    pub(super) fn from_scene(scene: &'a Scene) -> Self {
        Self {
            shadows: &scene.shadows,
            quads: &scene.quads,
            paths: &scene.paths,
            underlines: &scene.underlines,
            monochrome_sprites: &scene.monochrome_sprites,
            subpixel_sprites: &scene.subpixel_sprites,
            polychrome_sprites: &scene.polychrome_sprites,
        }
    }
}

pub(super) fn fill_bgra_words(buf: &mut [u8], bgra: [u8; 4]) {
    let word = u32::from_ne_bytes(bgra);
    // SAFETY: `buf` is BGRA8 (length multiple of 4); `align_to_mut` safely handles any alignment.
    let (prefix, middle, suffix) = unsafe { buf.align_to_mut::<u32>() };
    if prefix.is_empty() && suffix.is_empty() {
        middle.fill(word);
    } else {
        for px in buf.chunks_exact_mut(4) {
            px.copy_from_slice(&bgra);
        }
    }
}

pub(super) fn clear_buffer(buf: &mut [u8], clear: [u8; 4]) {
    #[cfg(not(feature = "target-win95"))]
    if use_parallel_tiles() && buf.len() >= 128 * 1024 {
        buf.par_chunks_mut(64 * 1024)
            .for_each(|chunk| fill_bgra_words(chunk, clear));
        return;
    }
    fill_bgra_words(buf, clear);
}

#[allow(clippy::too_many_arguments)]
pub(super) fn resolve_backdrop(
    cache: &mut SoftBackdropCache,
    root_fb: &[u8],
    layer_bufs: &[Vec<u8>],
    fb_w: u32,
    fb_h: u32,
    source_clip: Option<Bounds<ScaledPixels>>,
    sigma: f32,
    key: Option<BackdropCacheKey>,
    frame_seq: u64,
) -> Arc<BlurredBackdrop> {
    if let Some(ref k) = key {
        if let Some(hit) = cache.get(k, frame_seq) {
            return hit;
        }
    }
    let captured = if layer_bufs.is_empty() {
        capture_and_blur_bgra(root_fb, fb_w, fb_h, source_clip, sigma)
    } else {
        let mut flat = root_fb.to_vec();
        for layer in layer_bufs {
            for (dst, src) in flat.chunks_exact_mut(4).zip(layer.chunks_exact(4)) {
                let a = src[3] as u32;
                if a == 0 {
                    continue;
                }
                if a == 255 {
                    dst.copy_from_slice(src);
                } else {
                    let inv = 255 - a;
                    dst[0] = (src[0] as u32 + ((dst[0] as u32 * inv + 127) / 255)).min(255) as u8;
                    dst[1] = (src[1] as u32 + ((dst[1] as u32 * inv + 127) / 255)).min(255) as u8;
                    dst[2] = (src[2] as u32 + ((dst[2] as u32 * inv + 127) / 255)).min(255) as u8;
                    dst[3] = (a + ((dst[3] as u32 * inv + 127) / 255)).min(255) as u8;
                }
            }
        }
        capture_and_blur_bgra(&flat, fb_w, fb_h, source_clip, sigma)
    };
    if let Some(k) = key {
        cache.insert(k, Arc::clone(&captured), frame_seq);
    }
    captured
}

pub(super) fn flush_pending(
    target: &mut [u8],
    fb_w: i32,
    fb_h: i32,
    slices: &SceneSlices<'_>,
    pending: &mut Vec<PrimitiveBatch>,
    atlas: &SoftwareAtlasState,
) {
    if pending.is_empty() {
        return;
    }
    let row_bytes = (fb_w as usize) * 4;
    #[cfg(not(feature = "target-win95"))]
    if use_parallel_tiles() && fb_h as usize >= BAND_HEIGHT * 2 {
        let band_bytes = row_bytes * BAND_HEIGHT;
        target
            .par_chunks_mut(band_bytes)
            .enumerate()
            .for_each(|(band_idx, band_buf)| {
                let y0 = (band_idx * BAND_HEIGHT) as i32;
                let rows = band_buf.len() / row_bytes;
                let y1 = (y0 + rows as i32).min(fb_h);
                render_band(band_buf, fb_w, y0, y1, slices, pending, atlas);
            });
        pending.clear();
        return;
    }
    let _ = row_bytes;
    render_band(target, fb_w, 0, fb_h, slices, pending, atlas);
    pending.clear();
}

fn render_band(
    band_buf: &mut [u8],
    fb_w: i32,
    y0: i32,
    y1: i32,
    scene: &SceneSlices<'_>,
    batches: &[PrimitiveBatch],
    atlas: &SoftwareAtlasState,
) {
    for batch in batches {
        match batch {
            PrimitiveBatch::Shadows(range) => {
                for shadow in &scene.shadows[range.clone()] {
                    rasterize_shadow(shadow, band_buf, fb_w, y0, y1);
                }
            }
            PrimitiveBatch::Quads(range) => {
                for quad in &scene.quads[range.clone()] {
                    rasterize_quad(quad, band_buf, fb_w, y0, y1);
                }
            }
            PrimitiveBatch::Paths(range) => {
                for path in &scene.paths[range.clone()] {
                    rasterize_path(path, band_buf, fb_w, y0, y1);
                }
            }
            PrimitiveBatch::Underlines(range) => {
                for underline in &scene.underlines[range.clone()] {
                    rasterize_underline(underline, band_buf, fb_w, y0, y1);
                }
            }
            PrimitiveBatch::MonochromeSprites { texture_id, range } => {
                if let Some(page) = atlas.page(*texture_id) {
                    for sprite in &scene.monochrome_sprites[range.clone()] {
                        rasterize_monochrome_sprite(sprite, page, band_buf, fb_w, y0, y1);
                    }
                }
            }
            PrimitiveBatch::SubpixelSprites { texture_id, range } => {
                if let Some(page) = atlas.page(*texture_id) {
                    for sprite in &scene.subpixel_sprites[range.clone()] {
                        rasterize_subpixel_sprite(sprite, page, band_buf, fb_w, y0, y1);
                    }
                }
            }
            PrimitiveBatch::PolychromeSprites { texture_id, range } => {
                if let Some(page) = atlas.page(*texture_id) {
                    for sprite in &scene.polychrome_sprites[range.clone()] {
                        rasterize_polychrome_sprite(sprite, page, band_buf, fb_w, y0, y1);
                    }
                }
            }
            PrimitiveBatch::Backdrops(_)
            | PrimitiveBatch::Shaders { .. }
            | PrimitiveBatch::Surfaces(_) => {}
        }
    }
}
