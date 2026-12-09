/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Fast two-lane 128-bit `Scene` content signature for skipping redundant
//! full-screen software rasterizations when consecutive frames are identical.

use std::hash::{Hash, Hasher};

use collections::FxHasher;
use gpui::{Bounds, Corners, Edges, Hsla, ScaledPixels, Scene};

use super::color::decode_background;

/// Two-lane 128-bit scene fingerprint paired with exact primitive counts and
/// atlas generation counters. Returns `None` when a scene contains non-hashable
/// dynamic surfaces so those frames always redraw.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) struct SceneSignature {
    frame_size: (u32, u32),
    clear_bgra: [u8; 4],
    atlas_epoch: u64,
    atlas_mutation_gen: u64,
    counts: [u32; 9],
    lane_a: u64,
    lane_b: u64,
}

struct DualHasher {
    a: FxHasher,
    b: u64,
}

impl DualHasher {
    #[inline]
    fn new() -> Self {
        Self {
            a: FxHasher::default(),
            b: 0xcbf2_9ce4_8422_2325,
        }
    }

    #[inline(always)]
    fn mix_u32(&mut self, v: u32) {
        v.hash(&mut self.a);
        self.b ^= v as u64;
        self.b = self.b.wrapping_mul(0x0100_0000_01b3);
    }

    #[inline(always)]
    fn mix_f32(&mut self, v: f32) {
        let bits = if v == 0.0 { 0u32 } else { v.to_bits() };
        self.mix_u32(bits);
    }

    #[inline]
    fn mix_bounds(&mut self, b: Bounds<ScaledPixels>) {
        self.mix_f32(b.origin.x.0);
        self.mix_f32(b.origin.y.0);
        self.mix_f32(b.size.width.0);
        self.mix_f32(b.size.height.0);
    }

    #[inline]
    fn mix_corners(&mut self, c: Corners<ScaledPixels>) {
        self.mix_f32(c.top_left.0);
        self.mix_f32(c.top_right.0);
        self.mix_f32(c.bottom_right.0);
        self.mix_f32(c.bottom_left.0);
    }

    #[inline]
    fn mix_edges(&mut self, e: Edges<ScaledPixels>) {
        self.mix_f32(e.top.0);
        self.mix_f32(e.right.0);
        self.mix_f32(e.bottom.0);
        self.mix_f32(e.left.0);
    }

    #[inline]
    fn mix_hsla(&mut self, c: Hsla) {
        self.mix_f32(c.h);
        self.mix_f32(c.s);
        self.mix_f32(c.l);
        self.mix_f32(c.a);
    }

    #[inline]
    fn mix_background(&mut self, bg: gpui::Background) {
        let raw = decode_background(bg);
        self.mix_u32(raw.tag);
        self.mix_u32(raw.color_space as u32);
        self.mix_hsla(raw.solid);
        self.mix_f32(raw.gradient_angle_or_pattern_height);
        for stop in raw.colors {
            self.mix_hsla(stop.color);
            self.mix_f32(stop.percentage);
        }
    }

    #[inline]
    fn finish(self) -> (u64, u64) {
        (self.a.finish(), self.b)
    }
}

pub(crate) fn compute_scene_signature(
    scene: &Scene,
    frame_size: (u32, u32),
    clear_bgra: [u8; 4],
    atlas_epoch: u64,
    atlas_mutation_gen: u64,
) -> Option<SceneSignature> {
    if !scene.surfaces.is_empty() {
        return None;
    }

    let counts = [
        scene.effects.len() as u32,
        scene.shadows.len() as u32,
        scene.backdrops.len() as u32,
        scene.quads.len() as u32,
        scene.shaders.len() as u32,
        scene.paths.len() as u32,
        scene.underlines.len() as u32,
        scene.monochrome_sprites.len() as u32,
        (scene.subpixel_sprites.len() + scene.polychrome_sprites.len()) as u32,
    ];

    let mut h = DualHasher::new();
    for e in &scene.effects {
        h.mix_u32(e.start);
        h.mix_u32(e.end);
        h.mix_bounds(e.source_bounds);
        h.mix_bounds(e.clip_bounds);
        h.mix_bounds(e.destination_bounds);
        h.mix_bounds(e.content_mask);
        h.mix_f32(e.transform_origin.x.0);
        h.mix_f32(e.transform_origin.y.0);
        h.mix_f32(e.filter.blur);
        h.mix_corners(e.filter.clip_radii);
        h.mix_f32(e.filter.clip_smoothing);
        h.mix_f32(e.filter.fade_top);
        h.mix_f32(e.filter.fade_bottom);
        h.mix_f32(e.filter.fade_left);
        h.mix_f32(e.filter.fade_right);
        h.mix_f32(e.filter.translate.x.0);
        h.mix_f32(e.filter.translate.y.0);
        h.mix_f32(e.filter.scale_x);
        h.mix_f32(e.filter.scale_y);
        h.mix_f32(e.filter.rotate_rad);
        h.mix_f32(e.filter.skew_x_rad);
        h.mix_f32(e.filter.skew_y_rad);
        h.mix_u32(e.parent.map(|p| p as u32 + 1).unwrap_or(0));
    }

    for s in &scene.shadows {
        h.mix_u32(s.order);
        h.mix_f32(s.blur_radius.0);
        h.mix_bounds(s.bounds);
        h.mix_corners(s.corner_radii);
        h.mix_bounds(s.content_mask.bounds);
        h.mix_hsla(s.color);
        h.mix_bounds(s.element_bounds);
        h.mix_corners(s.element_corner_radii);
        h.mix_u32(s.inset);
        h.mix_f32(s.element_corner_smoothing);
    }

    for b in &scene.backdrops {
        h.mix_u32(b.order);
        h.mix_f32(b.corner_smoothing);
        h.mix_f32(b.blur);
        h.mix_f32(b.opacity);
        h.mix_bounds(b.bounds);
        h.mix_bounds(b.content_mask.bounds);
        h.mix_corners(b.corner_radii);
    }

    for q in &scene.quads {
        h.mix_u32(q.order);
        h.mix_u32(q.border_style as u32);
        h.mix_bounds(q.bounds);
        h.mix_bounds(q.content_mask.bounds);
        h.mix_background(q.background);
        h.mix_hsla(q.border_color);
        h.mix_corners(q.corner_radii);
        h.mix_edges(q.border_widths);
        h.mix_f32(q.corner_smoothing);
    }

    for sh in &scene.shaders {
        h.mix_u32(sh.order);
        h.mix_u32(sh.shader.0);
        h.mix_f32(sh.opacity);
        h.mix_f32(sh.time);
        h.mix_bounds(sh.bounds);
        h.mix_bounds(sh.content_mask.bounds);
        h.mix_corners(sh.corner_radii);
        h.mix_f32(sh.scale_factor);
        h.mix_f32(sh.corner_smoothing);
        h.mix_u32(sh.flags);
        h.mix_f32(sh.backdrop_blur_radius);
        for p in sh.params {
            h.mix_f32(p);
        }
        for col in sh.colors {
            for ch in col {
                h.mix_f32(ch);
            }
        }
    }

    for p in &scene.paths {
        h.mix_u32(p.order);
        h.mix_bounds(p.bounds);
        h.mix_bounds(p.content_mask.bounds);
        h.mix_background(p.color);
        h.mix_u32(p.vertices.len() as u32);
        for v in &p.vertices {
            h.mix_f32(v.xy_position.x.0);
            h.mix_f32(v.xy_position.y.0);
            h.mix_f32(v.st_position.x);
            h.mix_f32(v.st_position.y);
        }
    }

    for u in &scene.underlines {
        h.mix_u32(u.order);
        h.mix_bounds(u.bounds);
        h.mix_bounds(u.content_mask.bounds);
        h.mix_hsla(u.color);
        h.mix_f32(u.thickness.0);
        h.mix_u32(if u.wavy != gpui::PaddedBool32::from(false) { 1 } else { 0 });
    }

    for sp in &scene.monochrome_sprites {
        h.mix_u32(sp.order);
        h.mix_bounds(sp.bounds);
        h.mix_bounds(sp.content_mask.bounds);
        h.mix_hsla(sp.color);
        h.mix_u32(sp.tile.texture_id.index);
        h.mix_u32(sp.tile.tile_id.0);
        h.mix_u32(sp.tile.bounds.origin.x.0 as u32);
        h.mix_u32(sp.tile.bounds.origin.y.0 as u32);
        for row in sp.transformation.rotation_scale {
            h.mix_f32(row[0]);
            h.mix_f32(row[1]);
        }
        h.mix_f32(sp.transformation.translation[0]);
        h.mix_f32(sp.transformation.translation[1]);
    }

    for sp in &scene.subpixel_sprites {
        h.mix_u32(sp.order);
        h.mix_bounds(sp.bounds);
        h.mix_bounds(sp.content_mask.bounds);
        h.mix_hsla(sp.color);
        h.mix_u32(sp.tile.texture_id.index);
        h.mix_u32(sp.tile.tile_id.0);
        h.mix_u32(sp.tile.bounds.origin.x.0 as u32);
        h.mix_u32(sp.tile.bounds.origin.y.0 as u32);
        for row in sp.transformation.rotation_scale {
            h.mix_f32(row[0]);
            h.mix_f32(row[1]);
        }
        h.mix_f32(sp.transformation.translation[0]);
        h.mix_f32(sp.transformation.translation[1]);
    }

    for sp in &scene.polychrome_sprites {
        h.mix_u32(sp.order);
        h.mix_bounds(sp.bounds);
        h.mix_bounds(sp.content_mask.bounds);
        h.mix_corners(sp.corner_radii);
        h.mix_f32(sp.opacity);
        h.mix_u32(sp.tile.texture_id.index);
        h.mix_u32(sp.tile.tile_id.0);
        h.mix_u32(sp.tile.bounds.origin.x.0 as u32);
        h.mix_u32(sp.tile.bounds.origin.y.0 as u32);
        h.mix_u32(if sp.grayscale != gpui::PaddedBool32::from(false) { 1 } else { 0 });
        h.mix_u32(if sp.nearest_neighbor != gpui::PaddedBool32::from(false) { 1 } else { 0 });
    }

    let (lane_a, lane_b) = h.finish();
    Some(SceneSignature {
        frame_size,
        clear_bgra,
        atlas_epoch,
        atlas_mutation_gen,
        counts,
        lane_a,
        lane_b,
    })
}
