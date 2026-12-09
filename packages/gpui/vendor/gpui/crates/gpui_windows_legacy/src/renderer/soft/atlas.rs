/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

use std::borrow::Cow;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use anyhow::{Context as _, Result};
use collections::FxHashMap;
use etagere::{AllocId, BucketedAtlasAllocator, size2};
use gpui::{
    AtlasKey, AtlasTextureId, AtlasTextureKind, AtlasTile, Bounds, DevicePixels, PlatformAtlas,
    Point, Size, TileId, inset_padded_atlas_tile, prepare_atlas_tile_upload,
};
use parking_lot::RwLock;

const DEFAULT_PAGE_DIM: i32 = 1024;

pub(crate) struct AtlasPage {
    pub(crate) id: AtlasTextureId,
    pub(crate) width: u32,
    pub(crate) height: u32,
    pub(crate) bytes_per_pixel: usize,
    pub(crate) pixels: Vec<u8>,
    allocator: BucketedAtlasAllocator,
    live_tiles: usize,
}

impl AtlasPage {
    fn new(id: AtlasTextureId, width: i32, height: i32) -> Self {
        let bytes_per_pixel = bytes_per_pixel(id.kind);
        let len = (width as usize) * (height as usize) * bytes_per_pixel;
        Self {
            id,
            width: width as u32,
            height: height as u32,
            bytes_per_pixel,
            pixels: vec![0u8; len],
            allocator: BucketedAtlasAllocator::new(size2(width, height)),
            live_tiles: 0,
        }
    }

    fn allocate(&mut self, size: Size<DevicePixels>, bytes: &[u8]) -> Option<AtlasTile> {
        let alloc = self.allocator.allocate(size2(size.width.0, size.height.0))?;
        let origin_x = alloc.rectangle.min.x;
        let origin_y = alloc.rectangle.min.y;
        let w = size.width.0 as usize;
        let h = size.height.0 as usize;
        let bpp = self.bytes_per_pixel;
        let src_stride = w * bpp;
        let dst_stride = (self.width as usize) * bpp;

        for row in 0..h {
            let src_start = row * src_stride;
            let dst_start = ((origin_y as usize) + row) * dst_stride + (origin_x as usize) * bpp;
            if src_start + src_stride <= bytes.len() && dst_start + src_stride <= self.pixels.len()
            {
                self.pixels[dst_start..dst_start + src_stride]
                    .copy_from_slice(&bytes[src_start..src_start + src_stride]);
            }
        }
        self.live_tiles += 1;

        Some(AtlasTile {
            texture_id: self.id,
            tile_id: TileId::from(alloc.id),
            padding: 0,
            bounds: Bounds {
                origin: Point {
                    x: DevicePixels(origin_x),
                    y: DevicePixels(origin_y),
                },
                size,
            },
        })
    }

    fn deallocate(&mut self, tile_id: TileId) {
        self.allocator.deallocate(AllocId::from(tile_id));
        self.live_tiles = self.live_tiles.saturating_sub(1);
    }

    fn overwrite(&mut self, tile: &AtlasTile, bytes: &[u8]) {
        let w = tile.bounds.size.width.0.max(0) as usize;
        let h = tile.bounds.size.height.0.max(0) as usize;
        let origin_x = tile.bounds.origin.x.0.max(0) as usize;
        let origin_y = tile.bounds.origin.y.0.max(0) as usize;
        let bpp = self.bytes_per_pixel;
        let src_stride = w * bpp;
        let dst_stride = (self.width as usize) * bpp;
        for row in 0..h {
            let src_start = row * src_stride;
            let dst_start = (origin_y + row) * dst_stride + origin_x * bpp;
            if src_start + src_stride <= bytes.len() && dst_start + src_stride <= self.pixels.len()
            {
                self.pixels[dst_start..dst_start + src_stride]
                    .copy_from_slice(&bytes[src_start..src_start + src_stride]);
            }
        }
    }
}

fn bytes_per_pixel(kind: AtlasTextureKind) -> usize {
    match kind {
        AtlasTextureKind::Monochrome => 1,
        AtlasTextureKind::Polychrome | AtlasTextureKind::Subpixel => 4,
    }
}

pub(crate) struct SoftwareAtlasState {
    monochrome: Vec<Option<AtlasPage>>,
    polychrome: Vec<Option<AtlasPage>>,
    subpixel: Vec<Option<AtlasPage>>,
    tiles: FxHashMap<AtlasKey, AtlasTile>,
    tile_generations: FxHashMap<(AtlasTextureId, TileId), u64>,
    next_generation: u64,
}

impl SoftwareAtlasState {
    fn new() -> Self {
        Self {
            monochrome: Vec::new(),
            polychrome: Vec::new(),
            subpixel: Vec::new(),
            tiles: FxHashMap::default(),
            tile_generations: FxHashMap::default(),
            next_generation: 1,
        }
    }

    pub(crate) fn tile_generation(&self, texture_id: AtlasTextureId, tile_id: TileId) -> u64 {
        self.tile_generations
            .get(&(texture_id, tile_id))
            .copied()
            .unwrap_or(0)
    }

    pub(crate) fn mutation_generation(&self) -> u64 {
        self.next_generation
    }

    fn bump_tile_generation(&mut self, tile: &AtlasTile) {
        let generation = self.next_generation;
        self.next_generation = self.next_generation.wrapping_add(1).max(1);
        self.tile_generations
            .insert((tile.texture_id, tile.tile_id), generation);
    }

    fn pages_for_kind(&self, kind: AtlasTextureKind) -> &[Option<AtlasPage>] {
        match kind {
            AtlasTextureKind::Monochrome => &self.monochrome,
            AtlasTextureKind::Polychrome => &self.polychrome,
            AtlasTextureKind::Subpixel => &self.subpixel,
        }
    }

    fn pages_for_kind_mut(&mut self, kind: AtlasTextureKind) -> &mut Vec<Option<AtlasPage>> {
        match kind {
            AtlasTextureKind::Monochrome => &mut self.monochrome,
            AtlasTextureKind::Polychrome => &mut self.polychrome,
            AtlasTextureKind::Subpixel => &mut self.subpixel,
        }
    }

    pub(crate) fn page(&self, id: AtlasTextureId) -> Option<&AtlasPage> {
        self.pages_for_kind(id.kind)
            .get(id.index as usize)
            .and_then(|slot| slot.as_ref())
    }

    fn allocate(&mut self, kind: AtlasTextureKind, size: Size<DevicePixels>, bytes: &[u8]) -> Result<AtlasTile> {
        let pages = self.pages_for_kind_mut(kind);
        for page in pages.iter_mut().flatten() {
            if let Some(tile) = page.allocate(size, bytes) {
                return Ok(tile);
            }
        }

        let dim_w = DEFAULT_PAGE_DIM
            .max((size.width.0.max(1) as u32).next_power_of_two() as i32);
        let dim_h = DEFAULT_PAGE_DIM
            .max((size.height.0.max(1) as u32).next_power_of_two() as i32);
        let slot_index = pages
            .iter()
            .position(Option::is_none)
            .unwrap_or_else(|| {
                pages.push(None);
                pages.len() - 1
            });
        let id = AtlasTextureId {
            index: slot_index as u32,
            kind,
        };
        let mut page = AtlasPage::new(id, dim_w, dim_h);
        let tile = page
            .allocate(size, bytes)
            .context("failed to allocate tile in freshly created software atlas page")?;
        pages[slot_index] = Some(page);
        Ok(tile)
    }
}

/// CPU-backed `PlatformAtlas` storing `Monochrome`, `Subpixel`, and `Polychrome`
/// sprite/glyph pages in lock-shared memory for parallel tile rasterization.
pub struct SoftwareAtlas {
    state: RwLock<SoftwareAtlasState>,
    reset_epoch: AtomicU64,
}

impl SoftwareAtlas {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            state: RwLock::new(SoftwareAtlasState::new()),
            reset_epoch: AtomicU64::new(1),
        })
    }

    pub(crate) fn read(&self) -> parking_lot::RwLockReadGuard<'_, SoftwareAtlasState> {
        self.state.read()
    }

    pub(crate) fn reset_epoch(&self) -> u64 {
        self.reset_epoch.load(Ordering::Relaxed)
    }
}

impl PlatformAtlas for SoftwareAtlas {
    fn get_or_insert_with<'a>(
        &self,
        key: &AtlasKey,
        build: &mut dyn FnMut() -> Result<Option<(Size<DevicePixels>, Cow<'a, [u8]>)>>,
    ) -> Result<Option<AtlasTile>> {
        if let Some(&tile) = self.state.read().tiles.get(key) {
            return Ok(Some(tile));
        }

        let Some((size, bytes)) = build()? else {
            return Ok(None);
        };
        if size.width.0 <= 0 || size.height.0 <= 0 {
            return Ok(None);
        }

        let (upload_size, upload_bytes, padding) = prepare_atlas_tile_upload(key, size, bytes);
        let mut state = self.state.write();
        if let Some(&existing) = state.tiles.get(key) {
            return Ok(Some(existing));
        }

        let raw_tile = state.allocate(key.texture_kind(), upload_size, &upload_bytes)?;
        let tile = inset_padded_atlas_tile(raw_tile, padding);
        state.bump_tile_generation(&tile);
        state.tiles.insert(key.clone(), tile);
        Ok(Some(tile))
    }

    fn update(
        &self,
        key: &AtlasKey,
        size: Size<DevicePixels>,
        bytes: &[u8],
    ) -> Result<Option<AtlasTile>> {
        let mut state = self.state.write();
        if let Some(&existing) = state.tiles.get(key) {
            if existing.bounds.size == size && existing.padding == 0 {
                let pages = state.pages_for_kind_mut(existing.texture_id.kind);
                if let Some(Some(page)) = pages.get_mut(existing.texture_id.index as usize) {
                    page.overwrite(&existing, bytes);
                    state.bump_tile_generation(&existing);
                    return Ok(Some(existing));
                }
            }
        }
        drop(state);
        self.remove(key);
        self.get_or_insert_with(key, &mut || Ok(Some((size, Cow::Borrowed(bytes)))))
    }

    fn remove(&self, key: &AtlasKey) {
        let mut state = self.state.write();
        let Some(tile) = state.tiles.remove(key) else {
            return;
        };
        state
            .tile_generations
            .remove(&(tile.texture_id, tile.tile_id));
        let pages = state.pages_for_kind_mut(tile.texture_id.kind);
        if let Some(slot) = pages.get_mut(tile.texture_id.index as usize) {
            if let Some(page) = slot.as_mut() {
                page.deallocate(tile.tile_id);
                if page.live_tiles == 0 {
                    *slot = None;
                }
            }
        }
    }
}
