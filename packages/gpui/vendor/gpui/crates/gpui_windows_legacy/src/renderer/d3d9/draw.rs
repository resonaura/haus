/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Direct3D 9 / 9Ex full [`gpui::Scene`] draw loop & `LegacyRenderer` impl.

use std::sync::Arc;

use anyhow::{Context as _, Result};
use gpui::{
    Bounds, ContentMask, DevicePixels, GpuSpecs, Hsla, LayerEffect, PlatformAtlas,
    PrimitiveBatch, Rgba, ScaledPixels, Scene, Size,
};
use windows::Win32::Foundation::{HWND, RECT};
use windows::Win32::Graphics::Direct3D9::{
    D3DBLEND_INVSRCALPHA, D3DBLEND_SRCALPHA, D3DCLEAR_TARGET, D3DCULL_NONE, D3DPT_TRIANGLELIST,
    D3DRS_ALPHABLENDENABLE, D3DRS_CULLMODE, D3DRS_DESTBLEND, D3DRS_LIGHTING,
    D3DRS_SCISSORTESTENABLE, D3DRS_SRCBLEND, D3DRS_ZENABLE, D3DSAMP_ADDRESSU, D3DSAMP_ADDRESSV,
    D3DSAMP_MAGFILTER, D3DSAMP_MINFILTER, D3DTADDRESS_CLAMP, D3DTEXF_LINEAR, IDirect3DSurface9,
};

use crate::renderer::{LegacyBackendKind, LegacyRenderer};

use super::atlas::D3d9Atlas;
use super::device::{D3d9Device, DeviceReady, MAX_BATCH_QUADS, QuadVertex};
use super::targets::D3d9Targets;

const MAX_LAYER_DEPTH: usize = 4;

pub struct D3d9Renderer {
    pub(super) d3d: D3d9Device,
    pub(super) atlas: Arc<D3d9Atlas>,
    pub(super) targets: D3d9Targets,
    pub(super) frame_seq: u64,
    clear_color_d3d: u32,
}

impl D3d9Renderer {
    pub fn try_new(hwnd: HWND, width: u32, height: u32) -> Result<Self> {
        let d3d = D3d9Device::new(hwnd, width, height)?;
        let targets = D3d9Targets::new(width, height);
        Ok(Self {
            d3d,
            atlas: D3d9Atlas::new(),
            targets,
            frame_seq: 0,
            clear_color_d3d: 0xFF10_1214,
        })
    }

    pub fn draw_and_present(&mut self, scene: &Scene) {
        match self.d3d.check_device_ready() {
            DeviceReady::LostWait => return,
            DeviceReady::NeedsReset => {
                if self.recover_device().is_err() {
                    return;
                }
            }
            DeviceReady::Ready => {}
        }

        if let Err(err) = self.render_scene(scene) {
            log::warn!("gpui_d3d9 frame error: {err:#}");
            return;
        }
        if let Err(hr) = self.d3d.present() {
            if hr == super::device::D3DERR_DEVICELOST || hr == super::device::D3DERR_DEVICENOTRESET
            {
                let _ = self.recover_device();
            }
        }
    }

    pub fn present_cached(&mut self) {
        if self.frame_seq > 0 && matches!(self.d3d.check_device_ready(), DeviceReady::Ready) {
            let _ = self.d3d.present();
        }
    }

    fn recover_device(&mut self) -> Result<()> {
        self.targets.release_all();
        if !self.d3d.is_ex() {
            self.atlas.invalidate_gpu_resources();
        }
        let (w, h) = (self.d3d.width, self.d3d.height);
        self.d3d.reset_swapchain(w, h)?;
        self.d3d.recreate_default_buffers()?;
        Ok(())
    }

    fn render_scene(&mut self, scene: &Scene) -> Result<()> {
        self.frame_seq = self.frame_seq.wrapping_add(1);
        self.targets.sync_size(self.d3d.width, self.d3d.height);
        let dev = self.d3d.device.clone();
        let backbuffer = unsafe {
            dev.GetBackBuffer(0, 0, windows::Win32::Graphics::Direct3D9::D3DBACKBUFFER_TYPE_MONO)
        }
        .context("GetBackBuffer")?;

        unsafe { dev.SetRenderTarget(0, &backbuffer) }.context("SetRenderTarget(backbuffer)")?;
        unsafe { dev.Clear(0, std::ptr::null(), D3DCLEAR_TARGET as u32, self.clear_color_d3d, 1.0, 0) }?;
        unsafe { dev.BeginScene() }.context("BeginScene")?;

        let draw_res = self.draw_batches(scene, &backbuffer);
        let _ = unsafe { dev.SetTexture(0, None) };
        let _ = unsafe { dev.EndScene() };
        draw_res
    }

    fn draw_batches(&mut self, scene: &Scene, backbuffer: &IDirect3DSurface9) -> Result<()> {
        let batches: Vec<PrimitiveBatch> = scene.batches().collect();
        if batches.is_empty() {
            return Ok(());
        }

        let dev = self.d3d.device.clone();
        self.setup_common_state(self.d3d.width, self.d3d.height);

        let has_effects = !scene.effects.is_empty();
        let mut stack: Vec<usize> = Vec::new();
        let mut spans: Vec<Bounds<ScaledPixels>> = Vec::new();
        let mut active_rt = backbuffer.clone();
        let atlas_epoch = self.atlas.reset_epoch();
        let frame_size = (self.d3d.width, self.d3d.height);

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
                let mut merged = false;
                while stack.len() > shared {
                    if stack.len() == shared + 1 && wanted.len() == stack.len() {
                        if let (Some(open), Some(span)) = (stack.last_mut(), spans.last_mut()) {
                            let next = scene.effects[wanted[shared]];
                            if scene.effects[*open].can_merge_with(&next) {
                                *open = wanted[shared];
                                *span = span.union(&next.destination_clip());
                                merged = true;
                                break;
                            }
                        }
                    }
                    let idx = stack.pop().unwrap();
                    let layer = scene.effects[idx];
                    let clip = spans.pop().unwrap_or_else(|| layer.destination_clip());
                    active_rt = self.close_layer(layer, clip, stack.len(), backbuffer)?;
                }
                for index in wanted.iter().skip(shared + usize::from(merged)) {
                    if stack.len() >= MAX_LAYER_DEPTH {
                        break;
                    }
                    let depth = stack.len();
                    let rt = self.targets.layer_rt(&dev, depth)?;
                    unsafe { dev.SetRenderTarget(0, &rt.surf) }?;
                    unsafe { dev.SetRenderState(D3DRS_SCISSORTESTENABLE, 0) }?;
                    unsafe { dev.Clear(0, std::ptr::null(), D3DCLEAR_TARGET as u32, 0, 1.0, 0) }?;
                    unsafe { dev.SetRenderState(D3DRS_SCISSORTESTENABLE, 1) }?;
                    active_rt = rt.surf;
                    stack.push(*index);
                    spans.push(scene.effects[*index].destination_clip());
                }
            }

            match batch {
                PrimitiveBatch::Shadows(r) => self.draw_shadows(&scene.shadows[r])?,
                PrimitiveBatch::Quads(r) => self.draw_quads(&scene.quads[r])?,
                PrimitiveBatch::Paths(r) => self.draw_paths(&scene.paths[r])?,
                PrimitiveBatch::Underlines(r) => self.draw_underlines(&scene.underlines[r])?,
                PrimitiveBatch::MonochromeSprites { texture_id, range } => {
                    self.draw_mono_sprites(texture_id, &scene.monochrome_sprites[range])?;
                }
                PrimitiveBatch::SubpixelSprites { texture_id, range } => {
                    self.draw_subpixel_sprites(texture_id, &scene.subpixel_sprites[range])?;
                }
                PrimitiveBatch::PolychromeSprites { texture_id, range } => {
                    self.draw_poly_sprites(texture_id, &scene.polychrome_sprites[range])?;
                }
                PrimitiveBatch::Backdrops(r) => {
                    self.draw_backdrops(scene, r, &stack, &active_rt, frame_size, atlas_epoch)?;
                }
                PrimitiveBatch::Shaders { shader, range } => {
                    self.draw_shaders(scene, shader, range, &stack, &active_rt, frame_size, atlas_epoch)?;
                }
                PrimitiveBatch::Surfaces(_) => {}
            }
        }

        while let Some(idx) = stack.pop() {
            let layer = scene.effects[idx];
            let clip = spans.pop().unwrap_or_else(|| layer.destination_clip());
            active_rt = self.close_layer(layer, clip, stack.len(), backbuffer)?;
        }
        let _ = active_rt;
        Ok(())
    }

    fn close_layer(
        &mut self,
        layer: LayerEffect,
        clip: Bounds<ScaledPixels>,
        parent_depth: usize,
        backbuffer: &IDirect3DSurface9,
    ) -> Result<IDirect3DSurface9> {
        let finished = self.targets.layer_rt(&self.d3d.device, parent_depth)?;
        let source = if layer.filter.blurs() {
            self.targets.run_kawase_blur(&self.d3d, &finished, layer.filter.blur)?
        } else {
            finished
        };
        let parent_rt = if parent_depth == 0 {
            backbuffer.clone()
        } else {
            self.targets.layer_rt(&self.d3d.device, parent_depth - 1)?.surf
        };
        let dev = self.d3d.device.clone();
        unsafe { dev.SetRenderTarget(0, &parent_rt) }?;
        self.setup_common_state(self.d3d.width, self.d3d.height);
        self.set_scissor_bounds(layer.destination_scissor_bounds(clip));
        let _ = unsafe { dev.SetPixelShader(&self.d3d.pipelines.ps_layer) };
        let _ = unsafe { dev.SetTexture(0, &source.tex) };

        let cb = layer.clip_bounds;
        let f = layer.filter;
        let inv = |v: f32| if v > 1e-4 { 1.0 / v } else { 1e4 };
        let c0 = [inv(f.fade_left), inv(f.fade_top), inv(f.fade_right), inv(f.fade_bottom)];
        let c1 = [
            cb.origin.x.0,
            cb.origin.y.0,
            cb.origin.x.0 + cb.size.width.0,
            cb.origin.y.0 + cb.size.height.0,
        ];
        let _ = unsafe { dev.SetPixelShaderConstantF(0, c0.as_ptr(), 1) };
        let _ = unsafe { dev.SetPixelShaderConstantF(1, c1.as_ptr(), 1) };

        let db = layer.destination_bounds;
        let qv = QuadVertex {
            bounds: [db.origin.x.0, db.origin.y.0, db.size.width.0, db.size.height.0],
            uv_rect: [0.0, 0.0, 1.0, 1.0],
            radii: [
                f.clip_radii.top_left.0,
                f.clip_radii.top_right.0,
                f.clip_radii.bottom_right.0,
                f.clip_radii.bottom_left.0,
            ],
            ..Default::default()
        };
        self.submit_quads(&[qv])?;
        let _ = unsafe { dev.SetTexture(0, None) };
        Ok(parent_rt)
    }

    pub(super) fn setup_common_state(&self, width: u32, height: u32) {
        let dev = self.d3d.device.clone();
        let w = width.max(1) as f32;
        let h = height.max(1) as f32;
        let vp = [2.0 / w, -2.0 / h, -1.0 - 1.0 / w, 1.0 + 1.0 / h];
        unsafe {
            let _ = dev.SetRenderState(D3DRS_ZENABLE, 0);
            let _ = dev.SetRenderState(D3DRS_LIGHTING, 0);
            let _ = dev.SetRenderState(D3DRS_CULLMODE, D3DCULL_NONE.0 as u32);
            let _ = dev.SetRenderState(D3DRS_SCISSORTESTENABLE, 1);
            let _ = dev.SetRenderState(D3DRS_ALPHABLENDENABLE, 1);
            let _ = dev.SetRenderState(D3DRS_SRCBLEND, D3DBLEND_SRCALPHA.0 as u32);
            let _ = dev.SetRenderState(D3DRS_DESTBLEND, D3DBLEND_INVSRCALPHA.0 as u32);
            let _ = dev.SetSamplerState(0, D3DSAMP_ADDRESSU, D3DTADDRESS_CLAMP.0 as u32);
            let _ = dev.SetSamplerState(0, D3DSAMP_ADDRESSV, D3DTADDRESS_CLAMP.0 as u32);
            let _ = dev.SetSamplerState(0, D3DSAMP_MINFILTER, D3DTEXF_LINEAR.0 as u32);
            let _ = dev.SetSamplerState(0, D3DSAMP_MAGFILTER, D3DTEXF_LINEAR.0 as u32);
            let _ = dev.SetVertexDeclaration(&self.d3d.pipelines.quad_decl);
            let _ = dev.SetVertexShader(&self.d3d.pipelines.vs_quad);
            let _ = dev.SetVertexShaderConstantF(0, vp.as_ptr(), 1);
            let _ = dev.SetIndices(&self.d3d.quad_ib);
        }
    }

    pub(super) fn set_scissor_mask(&self, mask: &ContentMask<ScaledPixels>) {
        self.set_scissor_bounds(mask.bounds);
    }

    pub(super) fn set_scissor_bounds(&self, b: Bounds<ScaledPixels>) {
        let max_w = self.d3d.width as i32;
        let max_h = self.d3d.height as i32;
        let left = (b.origin.x.0.floor() as i32).clamp(0, max_w);
        let top = (b.origin.y.0.floor() as i32).clamp(0, max_h);
        let right = ((b.origin.x.0 + b.size.width.0).ceil() as i32).clamp(left, max_w);
        let bottom = ((b.origin.y.0 + b.size.height.0).ceil() as i32).clamp(top, max_h);
        self.d3d.set_scissor(RECT { left, top, right, bottom });
    }

    pub(super) fn submit_quads(&self, instances: &[QuadVertex]) -> Result<()> {
        if instances.is_empty() {
            return Ok(());
        }
        let dev = self.d3d.device.clone();
        let stride = std::mem::size_of::<QuadVertex>() as u32;
        let units = [
            [0.0, 0.0, 0.0, 1.0],
            [1.0, 0.0, 0.0, 1.0],
            [0.0, 1.0, 0.0, 1.0],
            [1.0, 1.0, 0.0, 1.0],
        ];
        for chunk in instances.chunks(MAX_BATCH_QUADS) {
            let vcount = chunk.len() * 4;
            let mut ptr: *mut std::ffi::c_void = std::ptr::null_mut();
            unsafe {
                self.d3d.quad_vb.Lock(
                    0,
                    (vcount as u32) * stride,
                    &mut ptr,
                    windows::Win32::Graphics::Direct3D9::D3DLOCK_DISCARD as u32,
                )
            }?;
            let verts = unsafe { std::slice::from_raw_parts_mut(ptr.cast::<QuadVertex>(), vcount) };
            for (qi, inst) in chunk.iter().enumerate() {
                for (vi, u) in units.into_iter().enumerate() {
                    let mut v = *inst;
                    v.unit = u;
                    verts[qi * 4 + vi] = v;
                }
            }
            unsafe { self.d3d.quad_vb.Unlock() }?;
            let _ = unsafe { dev.SetStreamSource(0, &self.d3d.quad_vb, 0, stride) };
            let _ = unsafe {
                dev.DrawIndexedPrimitive(
                    D3DPT_TRIANGLELIST,
                    0,
                    0,
                    vcount as u32,
                    0,
                    (chunk.len() * 2) as u32,
                )
            };
        }
        Ok(())
    }
}

impl LegacyRenderer for D3d9Renderer {
    fn backend_kind(&self) -> LegacyBackendKind {
        LegacyBackendKind::D3d9
    }

    fn sprite_atlas(&self) -> Arc<dyn PlatformAtlas> {
        self.atlas.clone()
    }

    fn resize(&mut self, size: Size<DevicePixels>) {
        let w = size.width.0.max(1) as u32;
        let h = size.height.0.max(1) as u32;
        if w == self.d3d.width && h == self.d3d.height {
            return;
        }
        self.targets.release_all();
        if !self.d3d.is_ex() {
            self.atlas.invalidate_gpu_resources();
        }
        if self.d3d.reset_swapchain(w, h).is_ok() {
            let _ = self.d3d.recreate_default_buffers();
        }
    }

    fn draw(&mut self, scene: &Scene) {
        self.draw_and_present(scene);
    }

    fn is_subpixel_rendering_supported(&self) -> bool {
        true
    }

    fn gpu_specs(&self) -> GpuSpecs {
        let sm = if self.d3d.use_sm30 { "ps_3_0" } else { "ps_2_0" };
        let ex = if self.d3d.is_ex() { "D3D9Ex" } else { "D3D9" };
        GpuSpecs {
            is_software_emulated: false,
            device_name: format!("{} ({ex} {sm})", self.d3d.adapter_name),
            driver_name: self.d3d.driver_name.clone(),
            driver_info: format!("Haus gpui_d3d9 {ex} ({sm})"),
        }
    }
}

pub(super) fn hsla_to_rgba(c: Hsla) -> [f32; 4] {
    let r = Rgba::from(c);
    [r.r, r.g, r.b, r.a]
}
