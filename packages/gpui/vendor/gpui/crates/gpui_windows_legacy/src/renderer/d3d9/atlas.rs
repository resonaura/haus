/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Direct3D 9 texture atlas implementing [`gpui::PlatformAtlas`].
//!
//! Uses `D3DPOOL_MANAGED` on XP D3D9 (automatically restored by the runtime across
//! `D3DERR_DEVICELOST` resets!) and `D3DPOOL_SYSTEMMEM` + `D3DPOOL_DEFAULT` with
//! `UpdateTexture` on Vista/7 `IDirect3DDevice9Ex`.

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
use windows::Win32::Graphics::Direct3D9::{
    D3DFMT_A8, D3DFMT_A8R8G8B8, D3DLOCKED_RECT, D3DPOOL_DEFAULT, D3DPOOL_MANAGED,
    D3DPOOL_SYSTEMMEM, IDirect3DDevice9, IDirect3DTexture9,
};

const DEFAULT_PAGE_DIM: i32 = 1024;

struct CpuAtlasPage {
    id: AtlasTextureId,
    width: u32,
    height: u32,
    bytes_per_pixel: usize,
    pixels: Vec<u8>,
    allocator: BucketedAtlasAllocator,
    live_tiles: usize,
    dirty: bool,
    gpu_tex: Option<IDirect3DTexture9>,
    sys_tex: Option<IDirect3DTexture9>,
}

impl CpuAtlasPage {
    fn new(id: AtlasTextureId, width: i32, height: i32) -> Self {
        let bytes_per_pixel = match id.kind {
            AtlasTextureKind::Monochrome => 1,
            AtlasTextureKind::Polychrome | AtlasTextureKind::Subpixel => 4,
        };
        Self {
            id,
            width: width as u32,
            height: height as u32,
            bytes_per_pixel,
            pixels: vec![0u8; (width as usize) * (height as usize) * bytes_per_pixel],
            allocator: BucketedAtlasAllocator::new(size2(width, height)),
            live_tiles: 0,
            dirty: true,
            gpu_tex: None,
            sys_tex: None,
        }
    }

    fn allocate(&mut self, size: Size<DevicePixels>, bytes: &[u8]) -> Option<AtlasTile> {
        let alloc = self.allocator.allocate(size2(size.width.0, size.height.0))?;
        let ox = alloc.rectangle.min.x;
        let oy = alloc.rectangle.min.y;
        self.write_rect(ox as usize, oy as usize, size.width.0 as usize, size.height.0 as usize, bytes);
        self.live_tiles += 1;
        self.dirty = true;
        Some(AtlasTile {
            texture_id: self.id,
            tile_id: TileId::from(alloc.id),
            padding: 0,
            bounds: Bounds {
                origin: Point {
                    x: DevicePixels(ox),
                    y: DevicePixels(oy),
                },
                size,
            },
        })
    }

    fn write_rect(&mut self, ox: usize, oy: usize, w: usize, h: usize, bytes: &[u8]) {
        let bpp = self.bytes_per_pixel;
        let src_stride = w * bpp;
        let dst_stride = (self.width as usize) * bpp;
        for row in 0..h {
            let s0 = row * src_stride;
            let d0 = (oy + row) * dst_stride + ox * bpp;
            if s0 + src_stride <= bytes.len() && d0 + src_stride <= self.pixels.len() {
                self.pixels[d0..d0 + src_stride].copy_from_slice(&bytes[s0..s0 + src_stride]);
            }
        }
        self.dirty = true;
    }

    fn sync_gpu(
        &mut self,
        device: &IDirect3DDevice9,
        is_ex: bool,
        supports_a8: bool,
    ) -> Result<&IDirect3DTexture9> {
        if self.gpu_tex.is_some() && !self.dirty {
            return Ok(self.gpu_tex.as_ref().unwrap());
        }
        let native_a8 = self.bytes_per_pixel == 1 && supports_a8;
        let fmt = if native_a8 { D3DFMT_A8 } else { D3DFMT_A8R8G8B8 };

        if self.gpu_tex.is_none() {
            let pool = if is_ex { D3DPOOL_DEFAULT } else { D3DPOOL_MANAGED };
            let mut tex: Option<IDirect3DTexture9> = None;
            unsafe {
                device.CreateTexture(
                    self.width,
                    self.height,
                    1,
                    0,
                    fmt,
                    pool,
                    &mut tex,
                    std::ptr::null_mut(),
                )
            }
            .context("D3d9Atlas CreateTexture(gpu)")?;
            self.gpu_tex = tex;
            if is_ex {
                let mut sys: Option<IDirect3DTexture9> = None;
                unsafe {
                    device.CreateTexture(
                        self.width,
                        self.height,
                        1,
                        0,
                        fmt,
                        D3DPOOL_SYSTEMMEM,
                        &mut sys,
                        std::ptr::null_mut(),
                    )
                }
                .context("D3d9Atlas CreateTexture(systemmem)")?;
                self.sys_tex = sys;
            }
        }

        let upload_target = if is_ex {
            self.sys_tex.as_ref().context("missing sys_tex")?
        } else {
            self.gpu_tex.as_ref().context("missing gpu_tex")?
        };

        let mut locked = D3DLOCKED_RECT::default();
        unsafe { upload_target.LockRect(0, &mut locked, std::ptr::null(), 0) }
            .context("D3d9Atlas LockRect")?;
        let pitch = locked.Pitch as usize;
        let dst_base = locked.pBits.cast::<u8>();
        let w = self.width as usize;
        let h = self.height as usize;

        if self.bytes_per_pixel == 4 {
            let src_stride = w * 4;
            for y in 0..h {
                let src_row = &self.pixels[y * src_stride..(y + 1) * src_stride];
                unsafe {
                    std::ptr::copy_nonoverlapping(
                        src_row.as_ptr(),
                        dst_base.add(y * pitch),
                        src_stride,
                    );
                }
            }
        } else if native_a8 {
            for y in 0..h {
                let src_row = &self.pixels[y * w..(y + 1) * w];
                unsafe {
                    std::ptr::copy_nonoverlapping(src_row.as_ptr(), dst_base.add(y * pitch), w);
                }
            }
        } else {
            for y in 0..h {
                let src_row = &self.pixels[y * w..(y + 1) * w];
                let dst_row = unsafe { std::slice::from_raw_parts_mut(dst_base.add(y * pitch), w * 4) };
                for (x, &a) in src_row.iter().enumerate() {
                    let di = x * 4;
                    dst_row[di] = 255;
                    dst_row[di + 1] = 255;
                    dst_row[di + 2] = 255;
                    dst_row[di + 3] = a;
                }
            }
        }
        unsafe { upload_target.UnlockRect(0) }.context("D3d9Atlas UnlockRect")?;

        if is_ex {
            let gpu = self.gpu_tex.as_ref().unwrap();
            unsafe { device.UpdateTexture(upload_target, gpu) }
                .context("D3d9Atlas UpdateTexture")?;
        }

        self.dirty = false;
        Ok(self.gpu_tex.as_ref().unwrap())
    }
}

pub(crate) struct D3d9AtlasState {
    monochrome: Vec<Option<CpuAtlasPage>>,
    polychrome: Vec<Option<CpuAtlasPage>>,
    subpixel: Vec<Option<CpuAtlasPage>>,
    tiles: FxHashMap<AtlasKey, AtlasTile>,
    tile_generations: FxHashMap<(AtlasTextureId, TileId), u64>,
    next_generation: u64,
}

impl D3d9AtlasState {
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

    fn bump_gen(&mut self, tile: &AtlasTile) {
        let g = self.next_generation;
        self.next_generation = self.next_generation.wrapping_add(1).max(1);
        self.tile_generations.insert((tile.texture_id, tile.tile_id), g);
    }

    fn pages_mut(&mut self, kind: AtlasTextureKind) -> &mut Vec<Option<CpuAtlasPage>> {
        match kind {
            AtlasTextureKind::Monochrome => &mut self.monochrome,
            AtlasTextureKind::Polychrome => &mut self.polychrome,
            AtlasTextureKind::Subpixel => &mut self.subpixel,
        }
    }

    pub(crate) fn get_texture(
        &mut self,
        id: AtlasTextureId,
        device: &IDirect3DDevice9,
        is_ex: bool,
        supports_a8: bool,
    ) -> Result<Option<(IDirect3DTexture9, f32, f32)>> {
        let Some(Some(page)) = self.pages_mut(id.kind).get_mut(id.index as usize) else {
            return Ok(None);
        };
        let (inv_w, inv_h) = (1.0 / page.width as f32, 1.0 / page.height as f32);
        let tex = page.sync_gpu(device, is_ex, supports_a8)?.clone();
        Ok(Some((tex, inv_w, inv_h)))
    }

    fn release_gpu_resources(&mut self) {
        for pages in [&mut self.monochrome, &mut self.polychrome, &mut self.subpixel] {
            for page in pages.iter_mut().flatten() {
                page.gpu_tex = None;
                page.sys_tex = None;
                page.dirty = true;
            }
        }
    }

    fn allocate(
        &mut self,
        kind: AtlasTextureKind,
        size: Size<DevicePixels>,
        bytes: &[u8],
    ) -> Result<AtlasTile> {
        let pages = self.pages_mut(kind);
        for page in pages.iter_mut().flatten() {
            if let Some(tile) = page.allocate(size, bytes) {
                return Ok(tile);
            }
        }
        let dim_w = DEFAULT_PAGE_DIM.max((size.width.0.max(1) as u32).next_power_of_two() as i32);
        let dim_h = DEFAULT_PAGE_DIM.max((size.height.0.max(1) as u32).next_power_of_two() as i32);
        let idx = pages.iter().position(Option::is_none).unwrap_or_else(|| {
            pages.push(None);
            pages.len() - 1
        });
        let id = AtlasTextureId {
            index: idx as u32,
            kind,
        };
        let mut page = CpuAtlasPage::new(id, dim_w, dim_h);
        let tile = page
            .allocate(size, bytes)
            .context("D3d9Atlas fresh page allocation failed")?;
        pages[idx] = Some(page);
        Ok(tile)
    }
}

pub struct D3d9Atlas {
    state: RwLock<D3d9AtlasState>,
    reset_epoch: AtomicU64,
}

impl D3d9Atlas {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            state: RwLock::new(D3d9AtlasState::new()),
            reset_epoch: AtomicU64::new(1),
        })
    }

    pub(crate) fn state_read(&self) -> parking_lot::RwLockReadGuard<'_, D3d9AtlasState> {
        self.state.read()
    }

    pub(crate) fn state_write(&self) -> parking_lot::RwLockWriteGuard<'_, D3d9AtlasState> {
        self.state.write()
    }

    pub(crate) fn reset_epoch(&self) -> u64 {
        self.reset_epoch.load(Ordering::Relaxed)
    }

    pub(crate) fn invalidate_gpu_resources(&self) {
        self.reset_epoch.fetch_add(1, Ordering::Relaxed);
        self.state.write().release_gpu_resources();
    }
}

impl PlatformAtlas for D3d9Atlas {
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
        let (up_size, up_bytes, padding) = prepare_atlas_tile_upload(key, size, bytes);
        let mut state = self.state.write();
        if let Some(&existing) = state.tiles.get(key) {
            return Ok(Some(existing));
        }
        let raw_tile = state.allocate(key.texture_kind(), up_size, &up_bytes)?;
        let tile = inset_padded_atlas_tile(raw_tile, padding);
        state.bump_gen(&tile);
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
                if let Some(Some(page)) = state
                    .pages_mut(existing.texture_id.kind)
                    .get_mut(existing.texture_id.index as usize)
                {
                    page.write_rect(
                        existing.bounds.origin.x.0 as usize,
                        existing.bounds.origin.y.0 as usize,
                        size.width.0 as usize,
                        size.height.0 as usize,
                        bytes,
                    );
                    state.bump_gen(&existing);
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
        state.tile_generations.remove(&(tile.texture_id, tile.tile_id));
        let pages = state.pages_mut(tile.texture_id.kind);
        if let Some(slot) = pages.get_mut(tile.texture_id.index as usize) {
            if let Some(page) = slot.as_mut() {
                page.allocator.deallocate(AllocId::from(tile.tile_id));
                page.live_tiles = page.live_tiles.saturating_sub(1);
                if page.live_tiles == 0 {
                    *slot = None;
                }
            }
        }
    }
}
