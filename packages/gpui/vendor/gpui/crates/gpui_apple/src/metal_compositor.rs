//! Dedicated Chromium/Viz-inspired Metal GPU compositor thread (`gpui-metal-compositor`).
//!
//! Decouples `CAMetalLayer::next_drawable()`, Metal instance-buffer uploads, blur-cache
//! hashing, render-pass encoding, and drawable presentation from the macOS main UI/JS thread,
//! while draining cleanly on synchronous `CATransaction` resize, atlas in-place updates,
//! screenshot readbacks, and teardown.

use crate::{
    metal_atlas::MetalAtlas,
    metal_renderer::{FramePacing, MetalRenderer},
};
use derive_more::{Deref, DerefMut};
use foreign_types::ForeignType;
use gpui::{DevicePixels, Scene, Size};
use metal::CAMetalLayer;
use parking_lot::{Condvar, Mutex};
use std::{
    ptr,
    sync::{
        Arc, OnceLock,
        atomic::{AtomicU64, Ordering},
    },
    thread::{self, JoinHandle},
};

const QOS_CLASS_USER_INTERACTIVE: u32 = 0x21;
const MAX_POOLED_SCENES: usize = 3;

unsafe extern "C" {
    fn pthread_set_qos_class_self_np(qos_class: u32, relative_priority: i32) -> i32;
}

static COMPOSITOR_SUBMITTED_FRAMES: AtomicU64 = AtomicU64::new(0);
static COMPOSITOR_COALESCED_FRAMES: AtomicU64 = AtomicU64::new(0);

/// Returns cumulative `(submitted_frames, coalesced_frames)` processed by `MetalCompositor` workers.
pub fn compositor_frame_stats() -> (u64, u64) {
    (
        COMPOSITOR_SUBMITTED_FRAMES.load(Ordering::Relaxed),
        COMPOSITOR_COALESCED_FRAMES.load(Ordering::Relaxed),
    )
}

fn async_metal_enabled() -> bool {
    static ENABLED: OnceLock<bool> = OnceLock::new();
    *ENABLED.get_or_init(|| {
        std::env::var("GPUI_ASYNC_METAL")
            .ok()
            .is_none_or(|v| v != "0" && !v.eq_ignore_ascii_case("false"))
    })
}

#[derive(Deref, DerefMut)]
struct AssertSend<T>(T);

unsafe impl<T> Send for AssertSend<T> {}

struct CompositorMailbox {
    renderer: Option<AssertSend<MetalRenderer>>,
    pending_scene: Option<(u64, AssertSend<Scene>)>,
    free_scenes: Vec<AssertSend<Scene>>,
    worker_busy: bool,
    shutdown: bool,
}

struct CompositorShared {
    mailbox: Mutex<CompositorMailbox>,
    work_cvar: Condvar,
    idle_cvar: Condvar,
}

impl CompositorShared {
    fn flush_pending(&self) {
        let mut st = self.mailbox.lock();
        while st.pending_scene.is_some() || st.worker_busy {
            self.idle_cvar.wait(&mut st);
        }
    }

    fn with_renderer_sync<R>(&self, f: impl FnOnce(&mut MetalRenderer) -> R) -> Option<R> {
        let mut st = self.mailbox.lock();
        while st.pending_scene.is_some() || st.worker_busy {
            self.idle_cvar.wait(&mut st);
        }
        let renderer = st.renderer.as_mut()?;
        Some(f(&mut renderer.0))
    }
}

pub struct MetalCompositor {
    shared: Arc<CompositorShared>,
    layer: Option<metal::MetalLayer>,
    sprite_atlas: Arc<MetalAtlas>,
    frame_pacing: Arc<FramePacing>,
    presents_with_transaction: bool,
    async_enabled: bool,
    worker: Mutex<Option<JoinHandle<()>>>,
}

impl MetalCompositor {
    pub fn new(renderer: MetalRenderer) -> Self {
        let layer = renderer.layer_handle();
        let sprite_atlas = renderer.sprite_atlas().clone();
        let frame_pacing = renderer.frame_pacing().clone();
        let async_enabled = layer.is_some() && async_metal_enabled();

        let shared = Arc::new(CompositorShared {
            mailbox: Mutex::new(CompositorMailbox {
                renderer: Some(AssertSend(renderer)),
                pending_scene: None,
                free_scenes: Vec::with_capacity(MAX_POOLED_SCENES),
                worker_busy: false,
                shutdown: !async_enabled,
            }),
            work_cvar: Condvar::new(),
            idle_cvar: Condvar::new(),
        });

        let worker = if async_enabled {
            let flush_shared = shared.clone();
            sprite_atlas.set_compositor_flush(Arc::new(move || {
                flush_shared.flush_pending();
            }));

            let worker_shared = shared.clone();
            let worker_pacing = frame_pacing.clone();
            let worker_atlas = sprite_atlas.clone();
            let handle = thread::Builder::new()
                .name("gpui-metal-compositor".to_string())
                .spawn(move || {
                    unsafe {
                        let _ = pthread_set_qos_class_self_np(QOS_CLASS_USER_INTERACTIVE, 0);
                    }
                    run_compositor_loop(worker_shared, worker_pacing, worker_atlas);
                })
                .ok();
            handle
        } else {
            None
        };

        Self {
            shared,
            layer,
            sprite_atlas,
            frame_pacing,
            presents_with_transaction: false,
            async_enabled,
            worker: Mutex::new(worker),
        }
    }

    pub fn layer(&self) -> Option<&metal::MetalLayerRef> {
        self.layer.as_ref().map(|l| l.as_ref())
    }

    pub fn layer_ptr(&self) -> *mut CAMetalLayer {
        self.layer
            .as_ref()
            .map(|l| l.as_ptr())
            .unwrap_or(ptr::null_mut())
    }

    pub fn sprite_atlas(&self) -> &Arc<MetalAtlas> {
        &self.sprite_atlas
    }

    pub fn set_presents_with_transaction(&mut self, presents_with_transaction: bool) {
        self.presents_with_transaction = presents_with_transaction;
        self.shared.with_renderer_sync(|renderer| {
            renderer.set_presents_with_transaction(presents_with_transaction);
        });
    }

    pub fn update_drawable_size(&mut self, size: Size<DevicePixels>) {
        self.shared.with_renderer_sync(|renderer| {
            renderer.update_drawable_size(size);
        });
    }

    pub fn release_idle_targets(&mut self) {
        self.shared.with_renderer_sync(|renderer| {
            renderer.release_idle_targets();
        });
        self.sprite_atlas.reclaim_all_retired_textures();
    }

    pub fn update_transparency(&mut self, transparent: bool) {
        self.shared.with_renderer_sync(|renderer| {
            renderer.update_transparency(transparent);
        });
    }

    pub fn destroy(&self) {
        self.sprite_atlas.clear_compositor_flush();
        {
            let mut st = self.shared.mailbox.lock();
            if let Some((_, mut dropped)) = st.pending_scene.take() {
                dropped.0.clear();
            }
            st.shutdown = true;
            self.shared.work_cvar.notify_all();
        }
        if let Some(handle) = self.worker.lock().take() {
            let _ = handle.join();
        }
        self.shared.with_renderer_sync(|renderer| {
            renderer.destroy();
        });
        self.sprite_atlas.reclaim_all_retired_textures();
    }

    pub fn flush(&self) {
        self.shared.flush_pending();
    }

    pub fn draw(&mut self, scene: &Scene) {
        if !self.async_enabled || self.presents_with_transaction || self.layer.is_none() {
            let seq = self.sprite_atlas.next_enqueued_scene_seq();
            if self
                .shared
                .with_renderer_sync(|renderer| {
                    renderer.draw_for_scene_seq(scene, seq);
                })
                .is_none()
            {
                self.sprite_atlas.complete_gpu_scene_seq(seq);
            }
            self.sprite_atlas.complete_scene_seq(seq);
            return;
        }

        let mut st = self.shared.mailbox.lock();
        if st.shutdown {
            let seq = self.sprite_atlas.next_enqueued_scene_seq();
            if let Some(renderer) = st.renderer.as_mut() {
                renderer.0.draw_for_scene_seq(scene, seq);
            } else {
                self.sprite_atlas.complete_gpu_scene_seq(seq);
            }
            drop(st);
            self.sprite_atlas.complete_scene_seq(seq);
            return;
        }

        let seq = self.sprite_atlas.next_enqueued_scene_seq();
        let mut gpu_scene = st
            .free_scenes
            .pop()
            .unwrap_or_else(|| AssertSend(Scene::default()));
        gpu_scene.0.clone_for_gpu(scene);
        if let Some((_, mut superseded)) = st.pending_scene.replace((seq, gpu_scene)) {
            superseded.0.clear();
            if st.free_scenes.len() < MAX_POOLED_SCENES {
                st.free_scenes.push(superseded);
            }
            COMPOSITOR_COALESCED_FRAMES.fetch_add(1, Ordering::Relaxed);
        }
        self.frame_pacing.record_commit();
        self.shared.work_cvar.notify_one();
    }

    pub fn gpu_behind(&self) -> bool {
        self.frame_pacing.gpu_behind()
    }

    pub fn set_frame_waker(&self, wake: impl Fn() + Send + Sync + 'static) {
        *self.frame_pacing.wake.lock() = Some(Box::new(wake));
    }

    #[cfg(any(test, feature = "test-support"))]
    pub fn render_to_image(&mut self, scene: &Scene) -> anyhow::Result<image::RgbaImage> {
        self.shared
            .with_renderer_sync(|renderer| renderer.render_to_image(scene))
            .unwrap_or_else(|| Err(anyhow::anyhow!("MetalRenderer unavailable")))
    }
}

impl Drop for MetalCompositor {
    fn drop(&mut self) {
        self.destroy();
    }
}

fn run_compositor_loop(
    shared: Arc<CompositorShared>,
    pacing: Arc<FramePacing>,
    atlas: Arc<MetalAtlas>,
) {
    loop {
        let (mut renderer, seq, mut scene) = {
            let mut st = shared.mailbox.lock();
            while st.pending_scene.is_none() && !st.shutdown {
                shared.work_cvar.wait(&mut st);
            }
            if st.shutdown && st.pending_scene.is_none() {
                break;
            }
            let Some(renderer) = st.renderer.take() else {
                shared.work_cvar.wait(&mut st);
                continue;
            };
            let Some((seq, scene)) = st.pending_scene.take() else {
                st.renderer = Some(renderer);
                continue;
            };
            st.worker_busy = true;
            (renderer, seq, scene)
        };

        objc::rc::autoreleasepool(|| {
            renderer.0.draw_for_scene_seq(&scene.0, seq);
        });
        atlas.complete_scene_seq(seq);
        COMPOSITOR_SUBMITTED_FRAMES.fetch_add(1, Ordering::Relaxed);
        pacing.notify_if_ready();
        scene.0.clear();

        {
            let mut st = shared.mailbox.lock();
            st.renderer = Some(renderer);
            st.worker_busy = false;
            if st.free_scenes.len() < MAX_POOLED_SCENES {
                st.free_scenes.push(scene);
            }
            shared.idle_cvar.notify_all();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::metal_renderer::InstanceBufferPool;
    use gpui::{Background, Bounds, ContentMask, Quad, ScaledPixels, point, size};

    #[test]
    fn compositor_submits_and_flushes_off_main_thread() {
        let pool = Arc::new(Mutex::new(InstanceBufferPool::default()));
        let renderer = MetalRenderer::new(pool, false);
        let mut compositor = MetalCompositor::new(renderer);
        compositor.update_drawable_size(size(DevicePixels(128), DevicePixels(96)));

        let (before_sub, _) = compositor_frame_stats();
        for i in 0..4 {
            let mut scene = Scene::default();
            scene.insert_primitive(Quad {
                order: 0,
                border_style: gpui::BorderStyle::default(),
                bounds: Bounds {
                    origin: point(ScaledPixels((i * 4) as f32), ScaledPixels(4.0)),
                    size: size(ScaledPixels(40.0), ScaledPixels(30.0)),
                },
                content_mask: ContentMask {
                    bounds: Bounds {
                        origin: point(ScaledPixels(0.0), ScaledPixels(0.0)),
                        size: size(ScaledPixels(128.0), ScaledPixels(96.0)),
                    },
                },
                background: Background::from(gpui::rgb(0x3b82f6)),
                ..Default::default()
            });
            scene.finish();
            compositor.draw(&scene);
        }
        compositor.flush();
        let (after_sub, _) = compositor_frame_stats();
        assert!(
            after_sub > before_sub,
            "Expected gpui-metal-compositor thread to submit frames ({before_sub} -> {after_sub})"
        );
        compositor.destroy();
    }

    #[test]
    fn retired_polychrome_texture_survives_in_flight_epoch_and_remount() {
        use gpui::{AtlasKey, PlatformAtlas, PolychromeSprite, RenderImageParams};
        use std::borrow::Cow;

        let pool = Arc::new(Mutex::new(InstanceBufferPool::default()));
        let renderer = MetalRenderer::new(pool, false);
        let mut compositor = MetalCompositor::new(renderer);
        compositor.update_drawable_size(size(DevicePixels(128), DevicePixels(96)));
        let atlas = compositor.sprite_atlas().clone();

        // Simulate Frame 1 (in flight) and Frame 2 (queued in pending_scene) referencing a
        // full-sheet Polychrome texture (`1280x720` > `1024x1024`), followed by an HMR remount
        // calling `atlas.remove(&key)` BEFORE Frame 1 finishes encoding!
        let _seq1 = atlas.next_enqueued_scene_seq();
        let key = AtlasKey::Image(RenderImageParams {
            image_id: gpui::ImageId(999),
            frame_index: 0,
        });
        let tile = atlas
            .get_or_insert_with(&key, &mut || {
                Ok(Some((
                    size(DevicePixels(1280), DevicePixels(720)),
                    Cow::Owned(vec![255u8; 1280 * 720 * 4]),
                )))
            })
            .unwrap()
            .unwrap();
        let mut scene_with_sprite = Scene::default();
        scene_with_sprite.insert_primitive(PolychromeSprite {
            order: 0,
            nearest_neighbor: false.into(),
            grayscale: false.into(),
            opacity: 1.0,
            bounds: Bounds {
                origin: point(ScaledPixels(0.0), ScaledPixels(0.0)),
                size: size(ScaledPixels(64.0), ScaledPixels(48.0)),
            },
            content_mask: ContentMask {
                bounds: Bounds {
                    origin: point(ScaledPixels(0.0), ScaledPixels(0.0)),
                    size: size(ScaledPixels(128.0), ScaledPixels(96.0)),
                },
            },
            corner_radii: Default::default(),
            tile,
        });
        scene_with_sprite.finish();

        // Enqueue Frame 2 referencing `tile.texture_id`, then remove `key` on the main thread.
        compositor.draw(&scene_with_sprite);
        atlas.remove(&key);

        // Simulate earlier Frame 1 finishing BEFORE Frame 2 is encoded: `tile.texture_id` MUST NOT be reclaimed!
        atlas.complete_scene_seq(1);
        assert!(
            atlas.try_metal_texture(tile.texture_id).is_some(),
            "Retired Polychrome texture must survive completion of earlier in-flight frame"
        );

        // Drain Frame 2 through the real gpui-metal-compositor worker without panicking or aborting!
        compositor.flush();
        assert!(
            atlas.try_metal_texture(tile.texture_id).is_some(),
            "Retired Polychrome texture stays alive through retire_after_seq"
        );

        // Subsequent clean frames advance completed_seq past retire_after_seq and reclaim the slot.
        for _ in 0..2 {
            let mut empty = Scene::default();
            empty.finish();
            compositor.draw(&empty);
        }
        compositor.flush();
        assert!(
            atlas.try_metal_texture(tile.texture_id).is_none(),
            "Retired Polychrome texture must be reclaimed once later scenes complete"
        );
        compositor.destroy();
    }
}
