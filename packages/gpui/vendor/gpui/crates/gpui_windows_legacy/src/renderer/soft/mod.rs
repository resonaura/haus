/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

pub mod atlas;
pub(crate) mod blur;
pub(crate) mod color;
pub(crate) mod digest;
pub(crate) mod flush;
#[cfg(target_os = "windows")]
pub mod gdi;
pub(crate) mod layers;
pub mod pal8;
pub(crate) mod primitives;
pub(crate) mod sdf;
pub(crate) mod shaders;
pub(crate) mod sprites;

use std::sync::Arc;

use gpui::{
    BlurPasses, Bounds, DevicePixels, PlatformAtlas, PrimitiveBatch, ScaledPixels, Scene, Size,
};

use crate::renderer::shaders::{
    BackdropCacheKey, bounds_to_bits, canonical_f32_bits, classify_shader,
};

use self::atlas::SoftwareAtlas;
use self::blur::{SoftBackdropCache, rasterize_backdrop};
use self::digest::{SceneSignature, compute_scene_signature};
use self::flush::{SceneSlices, clear_buffer, flush_pending, resolve_backdrop};
use self::layers::{LayerPool, composite_layer};
use self::shaders::rasterize_shader_quad;

const MAX_LAYER_DEPTH: usize = 4;

/// Tile/band-parallel CPU rasterizer (`gpui_soft`) rendering full `gpui::Scene`
/// primitives, `LayerEffect`s, `Backdrop`s, and all 4 Haus Liquid Glass shaders
/// into a 32-bit BGRA framebuffer ready for Win32 GDI `BitBlt`.
pub struct SoftwareRenderer {
    atlas: Arc<SoftwareAtlas>,
    framebuffer: Vec<u8>,
    width: u32,
    height: u32,
    clear_bgra: [u8; 4],
    backdrop_cache: SoftBackdropCache,
    layer_pool: LayerPool,
    frame_seq: u64,
    last_frame_sig: Option<SceneSignature>,
}

impl SoftwareRenderer {
    pub fn new() -> Self {
        Self {
            atlas: SoftwareAtlas::new(),
            framebuffer: Vec::new(),
            width: 0,
            height: 0,
            clear_bgra: [0x14, 0x12, 0x10, 0xff],
            backdrop_cache: SoftBackdropCache::new(),
            layer_pool: LayerPool::new(),
            frame_seq: 0,
            last_frame_sig: None,
        }
    }

    pub fn set_clear_color_bgra(&mut self, bgra: [u8; 4]) {
        if self.clear_bgra != bgra {
            self.clear_bgra = bgra;
            self.last_frame_sig = None;
        }
    }

    pub fn sprite_atlas(&self) -> Arc<dyn PlatformAtlas> {
        self.atlas.clone()
    }

    pub fn software_atlas(&self) -> Arc<SoftwareAtlas> {
        self.atlas.clone()
    }

    pub fn backdrop_cache_hits(&self) -> u64 {
        self.backdrop_cache.hits
    }

    pub fn backdrop_cache_misses(&self) -> u64 {
        self.backdrop_cache.misses
    }

    pub fn resize(&mut self, size: Size<DevicePixels>) {
        let w = size.width.0.max(0) as u32;
        let h = size.height.0.max(0) as u32;
        if self.width == w && self.height == h {
            return;
        }
        self.width = w;
        self.height = h;
        self.last_frame_sig = None;
        self.framebuffer.resize((w as usize) * (h as usize) * 4, 0);
        clear_buffer(&mut self.framebuffer, self.clear_bgra);
        self.backdrop_cache.sync_frame_size((w, h));
    }

    pub fn width(&self) -> u32 {
        self.width
    }

    pub fn height(&self) -> u32 {
        self.height
    }

    pub fn framebuffer_bgra(&self) -> &[u8] {
        &self.framebuffer
    }

    /// Exports the rendered framebuffer as RGBA8 bytes (useful for PNG tests).
    pub fn to_rgba_bytes(&self) -> Vec<u8> {
        let mut out = self.framebuffer.clone();
        for px in out.chunks_exact_mut(4) {
            px.swap(0, 2);
        }
        out
    }

    /// Rasterizes `scene` only if its content or atlas state changed since the last frame.
    /// Returns `true` if the framebuffer was updated, `false` if the previous frame is exact.
    pub fn draw_scene_if_changed(&mut self, scene: &Scene) -> bool {
        if self.width == 0 || self.height == 0 {
            return false;
        }
        let atlas_epoch = self.atlas.reset_epoch();
        let atlas_mut_gen = self.atlas.read().mutation_generation();
        let sig = compute_scene_signature(
            scene,
            (self.width, self.height),
            self.clear_bgra,
            atlas_epoch,
            atlas_mut_gen,
        );
        if sig.is_some() && sig == self.last_frame_sig {
            return false;
        }
        self.draw_scene(scene);
        self.last_frame_sig = sig;
        true
    }

    /// Rasterizes every primitive batch, `LayerEffect`, `Backdrop`, and custom shader in `scene`.
    pub fn draw_scene(&mut self, scene: &Scene) {
        if self.width == 0 || self.height == 0 {
            return;
        }
        self.frame_seq = self.frame_seq.wrapping_add(1);
        let frame_size = (self.width, self.height);
        self.backdrop_cache.sync_frame_size(frame_size);
        let atlas_epoch_sig = self.atlas.reset_epoch();
        let atlas_mut_sig = self.atlas.read().mutation_generation();
        self.last_frame_sig = compute_scene_signature(
            scene,
            frame_size,
            self.clear_bgra,
            atlas_epoch_sig,
            atlas_mut_sig,
        );

        let clear = self.clear_bgra;
        let clear_alpha_bits = (clear[3] as f32 / 255.0).to_bits();
        clear_buffer(&mut self.framebuffer, clear);

        let batches: Vec<PrimitiveBatch> = scene.batches().collect();
        if batches.is_empty() {
            return;
        }

        let slices = SceneSlices::from_scene(scene);
        let atlas_guard = self.atlas.read();
        let atlas_epoch = self.atlas.reset_epoch();
        let fb_w = self.width as i32;
        let fb_h = self.height as i32;
        let byte_len = self.framebuffer.len();

        let has_effects = !scene.effects.is_empty();
        let mut stack: Vec<usize> = Vec::new();
        let mut spans: Vec<Bounds<ScaledPixels>> = Vec::new();
        let mut layer_bufs: Vec<Vec<u8>> = Vec::new();
        let mut pending: Vec<PrimitiveBatch> = Vec::new();

        for batch in batches {
            if has_effects {
                let wanted = scene
                    .filtered(scene.batch_order(&batch))
                    .map(|idx| scene.filter_chain(idx))
                    .unwrap_or_default();
                let shared = stack
                    .iter()
                    .zip(wanted.iter())
                    .take_while(|(open, next)| open == next)
                    .count();
                let needs_change = stack.len() > shared || wanted.len() > shared;
                if needs_change {
                    flush_pending(
                        active_target_mut(&mut self.framebuffer, &mut layer_bufs),
                        fb_w,
                        fb_h,
                        &slices,
                        &mut pending,
                        &atlas_guard,
                    );
                    let mut merged = false;
                    while stack.len() > shared {
                        if stack.len() == shared + 1 && wanted.len() == stack.len() {
                            if let (Some(open), Some(span)) = (stack.last_mut(), spans.last_mut()) {
                                let next = scene.effects[wanted[shared]];
                                let held = scene.effects[*open];
                                if held.can_merge_with(&next) {
                                    *open = wanted[shared];
                                    *span = span.union(&next.destination_clip());
                                    merged = true;
                                    break;
                                }
                            }
                        }
                        let idx = stack.pop().expect("layer stack non-empty");
                        let layer = scene.effects[idx];
                        let clip = spans.pop().unwrap_or_else(|| layer.destination_clip());
                        if let Some(mut finished_buf) = layer_bufs.pop() {
                            let dst = active_target_mut(&mut self.framebuffer, &mut layer_bufs);
                            composite_layer(layer, clip, &mut finished_buf, dst, self.width, self.height);
                            self.layer_pool.release(finished_buf);
                        }
                    }
                    for index in wanted.iter().skip(shared + usize::from(merged)) {
                        if stack.len() >= MAX_LAYER_DEPTH {
                            break;
                        }
                        let layer = scene.effects[*index];
                        layer_bufs.push(self.layer_pool.acquire(byte_len));
                        stack.push(*index);
                        spans.push(layer.destination_clip());
                    }
                }
            }

            match batch {
                PrimitiveBatch::Backdrops(range) => {
                    flush_pending(
                        active_target_mut(&mut self.framebuffer, &mut layer_bufs),
                        fb_w,
                        fb_h,
                        &slices,
                        &mut pending,
                        &atlas_guard,
                    );
                    if range.is_empty() {
                        continue;
                    }
                    let backdrops = &scene.backdrops[range.clone()];
                    let sigma = backdrops
                        .iter()
                        .fold(0.0_f32, |widest, b| widest.max(b.blur));
                    let clip = backdrops
                        .iter()
                        .map(|b| b.bounds)
                        .reduce(|acc, b| acc.union(&b));
                    let source_clip =
                        clip.map(|c| c.dilate(BlurPasses::for_sigma(sigma).source_margin()));
                    let key = scene
                        .backdrop_underneath_digest_for_backdrops(
                            range.start,
                            source_clip,
                            &stack,
                            clear_alpha_bits,
                            |tex, tile| atlas_guard.tile_generation(tex, tile),
                        )
                        .map(|underneath_digest| BackdropCacheKey {
                            frame_size,
                            atlas_reset_epoch: atlas_epoch,
                            is_shader_zero_blur: false,
                            sigma_bits: canonical_f32_bits(sigma.max(0.0)),
                            clip_bits: clip.map(bounds_to_bits),
                            source_clip_bits: source_clip.map(bounds_to_bits),
                            underneath_digest,
                        });
                    let captured = resolve_backdrop(
                        &mut self.backdrop_cache,
                        &self.framebuffer,
                        &layer_bufs,
                        self.width,
                        self.height,
                        source_clip,
                        sigma,
                        key,
                        self.frame_seq,
                    );
                    let dst = active_target_mut(&mut self.framebuffer, &mut layer_bufs);
                    for backdrop in backdrops {
                        rasterize_backdrop(backdrop, &captured, dst, fb_w, fb_h);
                    }
                }
                PrimitiveBatch::Shaders { shader, range } => {
                    flush_pending(
                        active_target_mut(&mut self.framebuffer, &mut layer_bufs),
                        fb_w,
                        fb_h,
                        &slices,
                        &mut pending,
                        &atlas_guard,
                    );
                    if range.is_empty() {
                        continue;
                    }
                    let quads = &scene.shaders[range.clone()];
                    let classified = classify_shader(shader, quads[0].flags);
                    let captured = if classified.samples_backdrop {
                        let sigma = quads
                            .iter()
                            .fold(0.0_f32, |widest, q| widest.max(q.backdrop_blur_radius));
                        let union_bounds = quads
                            .iter()
                            .map(|q| q.bounds)
                            .reduce(|acc, b| acc.union(&b));
                        let refraction_margin = ScaledPixels(64.0);
                        let blur_margin = if sigma > 0.0 {
                            BlurPasses::for_sigma(sigma).source_margin()
                        } else {
                            ScaledPixels(0.0)
                        };
                        let clip = union_bounds.map(|b| b.dilate(refraction_margin));
                        let source_clip =
                            union_bounds.map(|b| b.dilate(refraction_margin + blur_margin));
                        let key = scene
                            .backdrop_underneath_digest_for_shaders(
                                range.start,
                                source_clip,
                                &stack,
                                clear_alpha_bits,
                                |tex, tile| atlas_guard.tile_generation(tex, tile),
                            )
                            .map(|underneath_digest| BackdropCacheKey {
                                frame_size,
                                atlas_reset_epoch: atlas_epoch,
                                is_shader_zero_blur: sigma <= 0.0,
                                sigma_bits: canonical_f32_bits(sigma.max(0.0)),
                                clip_bits: clip.map(bounds_to_bits),
                                source_clip_bits: source_clip.map(bounds_to_bits),
                                underneath_digest,
                            });
                        Some(resolve_backdrop(
                            &mut self.backdrop_cache,
                            &self.framebuffer,
                            &layer_bufs,
                            self.width,
                            self.height,
                            source_clip,
                            sigma,
                            key,
                            self.frame_seq,
                        ))
                    } else {
                        None
                    };
                    let dst = active_target_mut(&mut self.framebuffer, &mut layer_bufs);
                    for quad in quads {
                        rasterize_shader_quad(quad, classified, captured.as_deref(), dst, fb_w, fb_h);
                    }
                }
                PrimitiveBatch::Surfaces(_) => {}
                other => pending.push(other),
            }
        }

        flush_pending(
            active_target_mut(&mut self.framebuffer, &mut layer_bufs),
            fb_w,
            fb_h,
            &slices,
            &mut pending,
            &atlas_guard,
        );

        while let Some(idx) = stack.pop() {
            let layer = scene.effects[idx];
            let clip = spans.pop().unwrap_or_else(|| layer.destination_clip());
            if let Some(mut finished_buf) = layer_bufs.pop() {
                let dst = active_target_mut(&mut self.framebuffer, &mut layer_bufs);
                composite_layer(layer, clip, &mut finished_buf, dst, self.width, self.height);
                self.layer_pool.release(finished_buf);
            }
        }
    }
}

#[inline]
fn active_target_mut<'a>(root: &'a mut Vec<u8>, layers: &'a mut [Vec<u8>]) -> &'a mut [u8] {
    if let Some(top) = layers.last_mut() {
        top.as_mut_slice()
    } else {
        root.as_mut_slice()
    }
}

#[cfg(test)]
mod liquid_glass_tests;
#[cfg(test)]
mod pal8_tests;
#[cfg(test)]
mod tests;
