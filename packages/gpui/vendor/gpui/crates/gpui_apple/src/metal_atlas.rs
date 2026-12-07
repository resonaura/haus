use anyhow::{Context as _, Result};
use collections::FxHashMap;
use derive_more::{Deref, DerefMut};
use etagere::BucketedAtlasAllocator;
use gpui::{
    AtlasKey, AtlasTextureId, AtlasTextureKind, AtlasTextureList, AtlasTile, Bounds, DevicePixels,
    PlatformAtlas, Point, Size, TileId,
};
use metal::Device;
use parking_lot::Mutex;
use std::{
    borrow::Cow,
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
};

struct RetiredTexture {
    retire_after_seq: u64,
    id: AtlasTextureId,
    texture: AssertSend<metal::Texture>,
}

struct RetiredTile {
    retire_after_seq: u64,
    texture_id: AtlasTextureId,
    tile_id: TileId,
}

pub struct MetalAtlas {
    state: Mutex<MetalAtlasState>,
    last_submission: Mutex<Option<AssertSend<metal::CommandBuffer>>>,
    compositor_flush: Mutex<Option<Arc<dyn Fn() + Send + Sync>>>,
    has_tile_mutations: AtomicBool,
    has_retired_tiles: AtomicBool,
    enqueued_scene_seq: AtomicU64,
    gpu_completed_scene_seq: AtomicU64,
}

impl MetalAtlas {
    pub(crate) fn new(device: Device, is_apple_gpu: bool) -> Self {
        Self {
            state: Mutex::new(MetalAtlasState {
                device: AssertSend(device),
                is_apple_gpu,
                monochrome_textures: Default::default(),
                polychrome_textures: Default::default(),
                retired_textures: Vec::new(),
                retired_tiles: Vec::new(),
                tiles_by_key: Default::default(),
                tile_generations: Default::default(),
                next_tile_generation: 1,
            }),
            last_submission: Mutex::new(None),
            compositor_flush: Mutex::new(None),
            has_tile_mutations: AtomicBool::new(false),
            has_retired_tiles: AtomicBool::new(false),
            enqueued_scene_seq: AtomicU64::new(0),
            gpu_completed_scene_seq: AtomicU64::new(0),
        }
    }

    pub(crate) fn set_compositor_flush(&self, flush: Arc<dyn Fn() + Send + Sync>) {
        *self.compositor_flush.lock() = Some(flush);
    }

    pub(crate) fn clear_compositor_flush(&self) {
        *self.compositor_flush.lock() = None;
    }

    pub(crate) fn next_enqueued_scene_seq(&self) -> u64 {
        self.enqueued_scene_seq.fetch_add(1, Ordering::AcqRel) + 1
    }

    pub(crate) fn complete_scene_seq(&self, completed_seq: u64) {
        let mut lock = self.state.lock();
        if !lock.retired_textures.is_empty() {
            lock.reclaim_retired_textures_before(completed_seq);
        }
    }

    pub(crate) fn complete_gpu_scene_seq(&self, completed_seq: u64) {
        let prev = self
            .gpu_completed_scene_seq
            .fetch_max(completed_seq, Ordering::AcqRel);
        let effective = prev.max(completed_seq);
        if self.has_retired_tiles.load(Ordering::Acquire) {
            let mut lock = self.state.lock();
            lock.reclaim_retired_tiles_up_to(effective);
            self.has_retired_tiles
                .store(!lock.retired_tiles.is_empty(), Ordering::Release);
        }
    }

    pub(crate) fn reclaim_all_retired_textures(&self) {
        if let Some(command_buffer) = self.last_submission.lock().take() {
            command_buffer.wait_until_completed();
        }
        let mut lock = self.state.lock();
        if !lock.retired_tiles.is_empty() {
            lock.reclaim_retired_tiles_up_to(u64::MAX);
            self.has_retired_tiles.store(false, Ordering::Release);
        }
        if !lock.retired_textures.is_empty() {
            lock.reclaim_retired_textures_before(u64::MAX);
        }
    }

    pub(crate) fn snapshot_tile_generations(
        &self,
    ) -> Option<FxHashMap<(AtlasTextureId, TileId), u64>> {
        if !self.has_tile_mutations.load(Ordering::Relaxed) {
            return None;
        }
        Some(self.state.lock().tile_generations.clone())
    }

    pub(crate) fn track_submission(&self, command_buffer: &metal::CommandBufferRef) {
        *self.last_submission.lock() = Some(AssertSend(command_buffer.to_owned()));
    }

    fn wait_for_pending_submissions(&self) {
        if let Some(flush) = self.compositor_flush.lock().clone() {
            flush();
        }
        // All frames use one ordered Metal command queue. Waiting for the most
        // recent submission also completes every older frame that could sample
        // an atlas tile before replace_region mutates it in place.
        if let Some(command_buffer) = self.last_submission.lock().take() {
            command_buffer.wait_until_completed();
        }
        let seq = self.enqueued_scene_seq.load(Ordering::Acquire);
        self.complete_gpu_scene_seq(seq);
    }

    pub(crate) fn try_metal_texture(&self, id: AtlasTextureId) -> Option<metal::Texture> {
        self.state.lock().try_metal_texture(id)
    }
}

struct MetalAtlasState {
    device: AssertSend<Device>,
    is_apple_gpu: bool,
    monochrome_textures: AtlasTextureList<MetalAtlasTexture>,
    polychrome_textures: AtlasTextureList<MetalAtlasTexture>,
    retired_textures: Vec<RetiredTexture>,
    retired_tiles: Vec<RetiredTile>,
    tiles_by_key: FxHashMap<AtlasKey, AtlasTile>,
    tile_generations: FxHashMap<(AtlasTextureId, TileId), u64>,
    next_tile_generation: u64,
}

impl MetalAtlasState {
    fn bump_tile_generation(&mut self, texture_id: AtlasTextureId, tile_id: TileId) {
        let generation = self.next_tile_generation;
        self.next_tile_generation = self.next_tile_generation.wrapping_add(1).max(1);
        self.tile_generations
            .insert((texture_id, tile_id), generation);
    }
}

impl PlatformAtlas for MetalAtlas {
    fn get_or_insert_with<'a>(
        &self,
        key: &AtlasKey,
        build: &mut dyn FnMut() -> Result<Option<(Size<DevicePixels>, Cow<'a, [u8]>)>>,
    ) -> Result<Option<AtlasTile>> {
        let mut lock = self.state.lock();
        if let Some(tile) = lock.tiles_by_key.get(key) {
            Ok(Some(*tile))
        } else {
            let Some((size, bytes)) = build()? else {
                return Ok(None);
            };
            let (alloc_size, upload_bytes, padding) =
                gpui::prepare_atlas_tile_upload(key, size, bytes);
            let tile = lock
                .allocate(alloc_size, key.texture_kind())
                .context("failed to allocate")?;
            let texture = lock.texture(tile.texture_id);
            texture.upload(tile.bounds, &upload_bytes);
            let tile = gpui::inset_padded_atlas_tile(tile, padding);
            lock.tiles_by_key.insert(key.clone(), tile);
            Ok(Some(tile))
        }
    }

    fn update(
        &self,
        key: &AtlasKey,
        size: Size<DevicePixels>,
        bytes: &[u8],
    ) -> Result<Option<AtlasTile>> {
        self.wait_for_pending_submissions();
        let mut lock = self.state.lock();
        if let Some(tile) = lock.tiles_by_key.get(key).copied() {
            if tile.bounds.size == size {
                lock.texture(tile.texture_id).upload(tile.bounds, bytes);
                lock.bump_tile_generation(tile.texture_id, tile.tile_id);
                self.has_tile_mutations.store(true, Ordering::Relaxed);
                return Ok(Some(tile));
            }
        }
        drop(lock);
        self.remove(key);
        self.get_or_insert_with(key, &mut || Ok(Some((size, Cow::Borrowed(bytes)))))
    }

    fn remove(&self, key: &AtlasKey) {
        let async_compositor = self.compositor_flush.lock().is_some();
        let mut lock = self.state.lock();
        let Some(tile) = lock.tiles_by_key.remove(key) else {
            return;
        };
        let id = tile.texture_id;
        lock.bump_tile_generation(id, tile.tile_id);
        self.has_tile_mutations.store(true, Ordering::Relaxed);
        let enqueued_seq = self.enqueued_scene_seq.load(Ordering::Acquire);
        let gpu_done_seq = self.gpu_completed_scene_seq.load(Ordering::Acquire);
        let retire_after_seq = enqueued_seq.saturating_add(1);

        let textures = match id.kind {
            AtlasTextureKind::Monochrome => &mut lock.monochrome_textures,
            AtlasTextureKind::Polychrome => &mut lock.polychrome_textures,
            AtlasTextureKind::Subpixel => unreachable!(),
        };

        let Some(texture_slot) = textures
            .textures
            .iter_mut()
            .find(|texture| texture.as_ref().is_some_and(|v| v.id == id))
        else {
            return;
        };

        if let Some(mut texture) = texture_slot.take() {
            if texture.live_atlas_keys > 1 && enqueued_seq > gpu_done_seq {
                // Keep the sub-tile reserved while any earlier scene is still queued in
                // MetalCompositor or executing on the GPU; otherwise a subsequent
                // `replace_region` on shared unified memory overwrites pixels still being
                // sampled by another sprite in flight.
                *texture_slot = Some(texture);
                lock.retired_tiles.push(RetiredTile {
                    retire_after_seq: enqueued_seq,
                    texture_id: id,
                    tile_id: tile.tile_id,
                });
                self.has_retired_tiles.store(true, Ordering::Release);
            } else {
                texture.allocator.deallocate(tile.tile_id.into());
                texture.decrement_ref_count();
                if texture.is_unreferenced() {
                    if async_compositor {
                        lock.retired_textures.push(RetiredTexture {
                            retire_after_seq,
                            id,
                            texture: texture.metal_texture,
                        });
                    } else {
                        textures.free_list.push(id.index as usize);
                    }
                } else {
                    *texture_slot = Some(texture);
                }
            }
        }
    }
}

impl MetalAtlasState {
    fn allocate(
        &mut self,
        size: Size<DevicePixels>,
        texture_kind: AtlasTextureKind,
    ) -> Option<AtlasTile> {
        {
            let textures = match texture_kind {
                AtlasTextureKind::Monochrome => &mut self.monochrome_textures,
                AtlasTextureKind::Polychrome => &mut self.polychrome_textures,
                AtlasTextureKind::Subpixel => unreachable!(),
            };

            if let Some(tile) = textures
                .iter_mut()
                .rev()
                .find_map(|texture| texture.allocate(size))
            {
                return Some(tile);
            }
        }

        let texture = self.push_texture(size, texture_kind);
        texture.allocate(size)
    }

    fn push_texture(
        &mut self,
        min_size: Size<DevicePixels>,
        kind: AtlasTextureKind,
    ) -> &mut MetalAtlasTexture {
        const DEFAULT_ATLAS_SIZE: Size<DevicePixels> = Size {
            width: DevicePixels(1024),
            height: DevicePixels(1024),
        };
        // Max texture size on all modern Apple GPUs. Anything bigger than that crashes in validateWithDevice.
        const MAX_ATLAS_SIZE: Size<DevicePixels> = Size {
            width: DevicePixels(16384),
            height: DevicePixels(16384),
        };
        let size = min_size.min(&MAX_ATLAS_SIZE).max(&DEFAULT_ATLAS_SIZE);
        let texture_descriptor = metal::TextureDescriptor::new();
        texture_descriptor.set_width(size.width.into());
        texture_descriptor.set_height(size.height.into());
        let pixel_format;
        let usage;
        match kind {
            AtlasTextureKind::Monochrome => {
                pixel_format = metal::MTLPixelFormat::A8Unorm;
                usage = metal::MTLTextureUsage::ShaderRead;
            }
            AtlasTextureKind::Polychrome => {
                pixel_format = metal::MTLPixelFormat::BGRA8Unorm;
                usage = metal::MTLTextureUsage::ShaderRead;
            }
            AtlasTextureKind::Subpixel => unreachable!(),
        }
        texture_descriptor.set_pixel_format(pixel_format);
        texture_descriptor.set_usage(usage);
        // Shared memory mode can be used only on Apple GPU families
        // https://developer.apple.com/documentation/metal/mtlresourceoptions/storagemodeshared
        texture_descriptor.set_storage_mode(if self.is_apple_gpu {
            metal::MTLStorageMode::Shared
        } else {
            metal::MTLStorageMode::Managed
        });
        let metal_texture = self.device.new_texture(&texture_descriptor);

        let texture_list = match kind {
            AtlasTextureKind::Monochrome => &mut self.monochrome_textures,
            AtlasTextureKind::Polychrome => &mut self.polychrome_textures,
            AtlasTextureKind::Subpixel => unreachable!(),
        };

        let index = texture_list.free_list.pop();

        let atlas_texture = MetalAtlasTexture {
            id: AtlasTextureId {
                index: index.unwrap_or(texture_list.textures.len()) as u32,
                kind,
            },
            allocator: etagere::BucketedAtlasAllocator::new(size_to_etagere(size)),
            metal_texture: AssertSend(metal_texture),
            live_atlas_keys: 0,
        };

        if let Some(ix) = index {
            texture_list.textures[ix] = Some(atlas_texture);
            texture_list.textures.get_mut(ix)
        } else {
            texture_list.textures.push(Some(atlas_texture));
            texture_list.textures.last_mut()
        }
        .unwrap()
        .as_mut()
        .unwrap()
    }

    fn reclaim_retired_tiles_up_to(&mut self, completed_seq: u64) {
        if self.retired_tiles.is_empty() {
            return;
        }
        let mut keep = Vec::with_capacity(self.retired_tiles.len());
        for entry in std::mem::take(&mut self.retired_tiles) {
            if completed_seq >= entry.retire_after_seq {
                let textures = match entry.texture_id.kind {
                    AtlasTextureKind::Monochrome => &mut self.monochrome_textures,
                    AtlasTextureKind::Polychrome => &mut self.polychrome_textures,
                    AtlasTextureKind::Subpixel => unreachable!(),
                };
                if let Some(texture_slot) = textures
                    .textures
                    .iter_mut()
                    .find(|texture| texture.as_ref().is_some_and(|v| v.id == entry.texture_id))
                    && let Some(mut texture) = texture_slot.take()
                {
                    texture.allocator.deallocate(entry.tile_id.into());
                    texture.decrement_ref_count();
                    if texture.is_unreferenced() {
                        textures.free_list.push(entry.texture_id.index as usize);
                    } else {
                        *texture_slot = Some(texture);
                    }
                }
            } else {
                keep.push(entry);
            }
        }
        self.retired_tiles = keep;
    }

    fn reclaim_retired_textures_before(&mut self, completed_seq: u64) {
        let mut keep = Vec::with_capacity(self.retired_textures.len());
        for entry in std::mem::take(&mut self.retired_textures) {
            if completed_seq > entry.retire_after_seq {
                let textures = match entry.id.kind {
                    AtlasTextureKind::Monochrome => &mut self.monochrome_textures,
                    AtlasTextureKind::Polychrome => &mut self.polychrome_textures,
                    AtlasTextureKind::Subpixel => unreachable!(),
                };
                if textures
                    .textures
                    .get(entry.id.index as usize)
                    .is_some_and(Option::is_none)
                {
                    textures.free_list.push(entry.id.index as usize);
                }
            } else {
                keep.push(entry);
            }
        }
        self.retired_textures = keep;
    }

    fn try_metal_texture(&self, id: AtlasTextureId) -> Option<metal::Texture> {
        let textures = match id.kind {
            AtlasTextureKind::Monochrome => &self.monochrome_textures,
            AtlasTextureKind::Polychrome => &self.polychrome_textures,
            AtlasTextureKind::Subpixel => unreachable!(),
        };
        if let Some(Some(tex)) = textures.textures.get(id.index as usize) {
            return Some(tex.metal_texture.0.clone());
        }
        self.retired_textures
            .iter()
            .rev()
            .find(|entry| entry.id == id)
            .map(|entry| entry.texture.0.clone())
    }

    fn texture(&self, id: AtlasTextureId) -> &MetalAtlasTexture {
        let textures = match id.kind {
            AtlasTextureKind::Monochrome => &self.monochrome_textures,
            AtlasTextureKind::Polychrome => &self.polychrome_textures,
            AtlasTextureKind::Subpixel => unreachable!(),
        };
        textures[id.index as usize].as_ref().unwrap()
    }
}

struct MetalAtlasTexture {
    id: AtlasTextureId,
    allocator: BucketedAtlasAllocator,
    metal_texture: AssertSend<metal::Texture>,
    live_atlas_keys: u32,
}

impl MetalAtlasTexture {
    fn allocate(&mut self, size: Size<DevicePixels>) -> Option<AtlasTile> {
        let allocation = self.allocator.allocate(size_to_etagere(size))?;
        let tile = AtlasTile {
            texture_id: self.id,
            tile_id: allocation.id.into(),
            bounds: Bounds {
                origin: point_from_etagere(allocation.rectangle.min),
                size,
            },
            padding: 0,
        };
        self.live_atlas_keys += 1;
        Some(tile)
    }

    fn upload(&self, bounds: Bounds<DevicePixels>, bytes: &[u8]) {
        let region = metal::MTLRegion::new_2d(
            bounds.origin.x.into(),
            bounds.origin.y.into(),
            bounds.size.width.into(),
            bounds.size.height.into(),
        );
        self.metal_texture.replace_region(
            region,
            0,
            bytes.as_ptr() as *const _,
            bounds.size.width.to_bytes(self.bytes_per_pixel()) as u64,
        );
    }

    fn bytes_per_pixel(&self) -> u8 {
        use metal::MTLPixelFormat::*;
        match self.metal_texture.pixel_format() {
            A8Unorm | R8Unorm => 1,
            RGBA8Unorm | BGRA8Unorm => 4,
            _ => unimplemented!(),
        }
    }

    fn decrement_ref_count(&mut self) {
        self.live_atlas_keys -= 1;
    }

    fn is_unreferenced(&mut self) -> bool {
        self.live_atlas_keys == 0
    }
}

fn size_to_etagere(size: Size<DevicePixels>) -> etagere::Size {
    etagere::Size::new(size.width.into(), size.height.into())
}

fn point_from_etagere(value: etagere::Point) -> Point<DevicePixels> {
    Point {
        x: DevicePixels::from(value.x),
        y: DevicePixels::from(value.y),
    }
}

#[derive(Deref, DerefMut)]
struct AssertSend<T>(T);

unsafe impl<T> Send for AssertSend<T> {}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::PlatformAtlas;
    use std::borrow::Cow;

    fn create_atlas() -> Option<MetalAtlas> {
        let device = metal::Device::system_default()?;
        Some(MetalAtlas::new(device, true))
    }

    fn make_image_key(image_id: usize, frame_index: usize) -> AtlasKey {
        AtlasKey::Image(gpui::RenderImageParams {
            image_id: gpui::ImageId(image_id),
            frame_index,
        })
    }

    fn insert_tile(atlas: &MetalAtlas, key: &AtlasKey, size: Size<DevicePixels>) -> AtlasTile {
        atlas
            .get_or_insert_with(key, &mut || {
                let byte_count = (size.width.0 as usize) * (size.height.0 as usize) * 4;
                Ok(Some((size, Cow::Owned(vec![0u8; byte_count]))))
            })
            .expect("allocation should succeed")
            .expect("callback returns Some")
    }

    #[test]
    fn test_update_waits_for_the_latest_gpu_submission() {
        let Some(device) = metal::Device::system_default() else {
            return;
        };
        let atlas = MetalAtlas::new(device.clone(), true);
        let queue = device.new_command_queue();
        let command_buffer = queue.new_command_buffer();
        atlas.track_submission(command_buffer);
        command_buffer.commit();

        atlas.wait_for_pending_submissions();

        assert_eq!(
            command_buffer.status(),
            metal::MTLCommandBufferStatus::Completed
        );
    }

    #[test]
    fn test_update_reuses_same_sized_tile() {
        let Some(atlas) = create_atlas() else {
            return;
        };
        let image_size = Size {
            width: DevicePixels(2),
            height: DevicePixels(1),
        };
        let key = make_image_key(1, 0);
        let initial_tile = insert_tile(&atlas, &key, image_size);

        let updated_tile = atlas
            .update(&key, image_size, &[0, 0, 0, 255, 255, 255, 255, 255])
            .expect("upload should succeed")
            .expect("tile should exist");

        assert_eq!(updated_tile, initial_tile);
    }

    #[test]
    fn test_remove_clears_stale_keys_from_tiles_by_key() {
        let Some(atlas) = create_atlas() else {
            return;
        };

        let small = Size {
            width: DevicePixels(64),
            height: DevicePixels(64),
        };

        let key_a = make_image_key(1, 0);
        let key_b = make_image_key(2, 0);
        let key_c = make_image_key(3, 0);

        let tile_a = insert_tile(&atlas, &key_a, small);
        let tile_b = insert_tile(&atlas, &key_b, small);
        let tile_c = insert_tile(&atlas, &key_c, small);

        assert_eq!(tile_a.texture_id, tile_b.texture_id);
        assert_eq!(tile_b.texture_id, tile_c.texture_id);

        // Remove A: texture still has B and C, so it stays.
        // The key for A must be removed from tiles_by_key.
        atlas.remove(&key_a);

        // Remove B: texture still has C.
        atlas.remove(&key_b);

        // Remove C: texture becomes unreferenced and is deleted.
        atlas.remove(&key_c);

        // Re-inserting A must allocate a fresh tile on a new texture,
        // NOT return a stale tile referencing the deleted texture.
        let tile_a2 = insert_tile(&atlas, &key_a, small);

        // The texture must actually exist — this would panic before the fix.
        assert!(atlas.try_metal_texture(tile_a2.texture_id).is_some());
    }

    #[test]
    fn test_remove_deallocates_tile_space_for_reuse() {
        let Some(atlas) = create_atlas() else {
            return;
        };

        let small = Size {
            width: DevicePixels(64),
            height: DevicePixels(64),
        };
        let big = Size {
            width: DevicePixels(700),
            height: DevicePixels(700),
        };

        let keeper_key = make_image_key(1, 0);
        let big_key_a = make_image_key(2, 0);
        let big_key_b = make_image_key(3, 0);

        let keeper_tile = insert_tile(&atlas, &keeper_key, small);
        let tile_a = insert_tile(&atlas, &big_key_a, big);
        assert_eq!(keeper_tile.texture_id, tile_a.texture_id);

        atlas.remove(&big_key_a);
        let tile_b = insert_tile(&atlas, &big_key_b, big);
        assert_eq!(tile_b.texture_id, keeper_tile.texture_id);
    }

    #[test]
    fn test_remove_defers_tile_reuse_while_gpu_scene_is_in_flight() {
        let Some(atlas) = create_atlas() else {
            return;
        };

        let card_size = Size {
            width: DevicePixels(256),
            height: DevicePixels(64),
        };
        let cpu_f1 = make_image_key(10, 0);
        let mem_f1 = make_image_key(11, 0);
        let swap_f1 = make_image_key(12, 0);

        let tile_cpu_f1 = insert_tile(&atlas, &cpu_f1, card_size);
        let tile_mem_f1 = insert_tile(&atlas, &mem_f1, card_size);
        let tile_swap_f1 = insert_tile(&atlas, &swap_f1, card_size);

        // Simulate Frame 1 enqueued to MetalCompositor / GPU (not yet completed).
        let seq1 = atlas.next_enqueued_scene_seq();

        // Frame 2 drops all three previous live images before Frame 1 finishes on the GPU.
        atlas.remove(&cpu_f1);
        atlas.remove(&mem_f1);
        atlas.remove(&swap_f1);

        // New Frame 2 uploads MUST NOT reuse any of Frame 1's tile rectangles while seq1 is in flight!
        let cpu_f2 = make_image_key(20, 0);
        let mem_f2 = make_image_key(21, 0);
        let swap_f2 = make_image_key(22, 0);
        let tile_cpu_f2 = insert_tile(&atlas, &cpu_f2, card_size);
        let tile_mem_f2 = insert_tile(&atlas, &mem_f2, card_size);
        let tile_swap_f2 = insert_tile(&atlas, &swap_f2, card_size);

        let frame1_rects = [
            (tile_cpu_f1.texture_id, tile_cpu_f1.bounds),
            (tile_mem_f1.texture_id, tile_mem_f1.bounds),
            (tile_swap_f1.texture_id, tile_swap_f1.bounds),
        ];
        for (name, tile) in [("cpu", tile_cpu_f2), ("mem", tile_mem_f2), ("swap", tile_swap_f2)] {
            assert!(
                !frame1_rects.contains(&(tile.texture_id, tile.bounds)),
                "Frame 2 {name} tile overwrote an in-flight Frame 1 atlas region!"
            );
        }

        // Once the GPU completes seq1, retired Frame 1 tiles are reclaimed cleanly.
        atlas.complete_gpu_scene_seq(seq1);
        assert!(!atlas.has_retired_tiles.load(Ordering::Acquire));
    }

    #[test]
    fn test_remove_nonexistent_key_is_noop() {
        let Some(atlas) = create_atlas() else {
            return;
        };
        let key = make_image_key(999, 0);
        atlas.remove(&key);
    }
}
