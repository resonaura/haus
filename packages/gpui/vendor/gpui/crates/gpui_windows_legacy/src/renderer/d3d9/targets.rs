/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Direct3D 9 offscreen `D3DPOOL_DEFAULT` render targets, Dual-Kawase blur pyramid,
//! `LayerEffect` offscreen targets, and content-addressed `D3d9BackdropCache`.

use anyhow::{Context as _, Result};
use collections::FxHashMap;
use gpui::{BlurPasses, Bounds, KAWASE_LEVELS, ScaledPixels};
use windows::Win32::Foundation::RECT;
use windows::Win32::Graphics::Direct3D9::{
    D3DBLEND_ONE, D3DBLEND_ZERO, D3DCLEAR_TARGET, D3DFMT_A8R8G8B8, D3DPOOL_DEFAULT,
    D3DPT_TRIANGLELIST, D3DRS_ALPHABLENDENABLE, D3DRS_DESTBLEND, D3DRS_SCISSORTESTENABLE,
    D3DRS_SRCBLEND, D3DSAMP_ADDRESSU, D3DSAMP_ADDRESSV, D3DSAMP_MAGFILTER, D3DSAMP_MINFILTER,
    D3DTADDRESS_CLAMP, D3DTEXF_LINEAR, D3DUSAGE_RENDERTARGET, IDirect3DDevice9,
    IDirect3DSurface9, IDirect3DTexture9,
};

use crate::renderer::shaders::BackdropCacheKey;

use super::device::{D3d9Device, QuadVertex};

const MAX_CACHE_ENTRIES: usize = 24;

#[derive(Clone)]
pub(crate) struct RenderTex {
    pub(crate) tex: IDirect3DTexture9,
    pub(crate) surf: IDirect3DSurface9,
    pub(crate) width: u32,
    pub(crate) height: u32,
}

impl RenderTex {
    fn create(device: &IDirect3DDevice9, width: u32, height: u32) -> Result<Self> {
        let w = width.max(1);
        let h = height.max(1);
        let mut tex: Option<IDirect3DTexture9> = None;
        unsafe {
            device.CreateTexture(
                w,
                h,
                1,
                D3DUSAGE_RENDERTARGET as u32,
                D3DFMT_A8R8G8B8,
                D3DPOOL_DEFAULT,
                &mut tex,
                std::ptr::null_mut(),
            )
        }
        .context("CreateTexture(RENDERTARGET)")?;
        let tex = tex.context("RenderTex null")?;
        let surf = unsafe { tex.GetSurfaceLevel(0) }.context("GetSurfaceLevel(0)")?;
        Ok(Self {
            tex,
            surf,
            width: w,
            height: h,
        })
    }
}

struct CachedBackdropEntry {
    rt: RenderTex,
    last_used_seq: u64,
}

/// Manages `D3DPOOL_DEFAULT` render targets, released cleanly before `Reset()`.
pub(crate) struct D3d9Targets {
    pub(crate) width: u32,
    pub(crate) height: u32,
    pub(crate) layer_rts: Vec<RenderTex>,
    pub(crate) backdrop_capture: Option<RenderTex>,
    pub(crate) kawase_mips: Vec<RenderTex>,
    cache: FxHashMap<BackdropCacheKey, CachedBackdropEntry>,
    free_cache_rts: FxHashMap<(u32, u32), Vec<RenderTex>>,
}

impl D3d9Targets {
    pub(crate) fn new(width: u32, height: u32) -> Self {
        Self {
            width: width.max(1),
            height: height.max(1),
            layer_rts: Vec::new(),
            backdrop_capture: None,
            kawase_mips: Vec::new(),
            cache: FxHashMap::default(),
            free_cache_rts: FxHashMap::default(),
        }
    }

    pub(crate) fn sync_size(&mut self, width: u32, height: u32) {
        let w = width.max(1);
        let h = height.max(1);
        if self.width != w || self.height != h {
            self.width = w;
            self.height = h;
            self.release_all();
        }
    }

    pub(crate) fn release_all(&mut self) {
        self.layer_rts.clear();
        self.backdrop_capture = None;
        self.kawase_mips.clear();
        self.cache.clear();
        self.free_cache_rts.clear();
    }

    pub(crate) fn layer_rt(&mut self, device: &IDirect3DDevice9, depth: usize) -> Result<RenderTex> {
        while self.layer_rts.len() <= depth {
            self.layer_rts
                .push(RenderTex::create(device, self.width, self.height)?);
        }
        Ok(self.layer_rts[depth].clone())
    }

    pub(crate) fn backdrop_rt(&mut self, device: &IDirect3DDevice9) -> Result<RenderTex> {
        if self.backdrop_capture.is_none() {
            self.backdrop_capture = Some(RenderTex::create(device, self.width, self.height)?);
        }
        Ok(self.backdrop_capture.clone().unwrap())
    }

    fn kawase_mip(&mut self, device: &IDirect3DDevice9, level: usize) -> Result<RenderTex> {
        while self.kawase_mips.len() <= level {
            let idx = self.kawase_mips.len() + 1;
            let div = 1u32 << idx;
            let mw = (self.width / div).max(1);
            let mh = (self.height / div).max(1);
            self.kawase_mips.push(RenderTex::create(device, mw, mh)?);
        }
        Ok(self.kawase_mips[level].clone())
    }

    pub(crate) fn cache_get(&mut self, key: &BackdropCacheKey, seq: u64) -> Option<RenderTex> {
        let entry = self.cache.get_mut(key)?;
        entry.last_used_seq = seq;
        gpui::record_backdrop_cache_hit();
        Some(entry.rt.clone())
    }

    fn acquire_cache_rt(&mut self, device: &IDirect3DDevice9, w: u32, h: u32) -> Result<RenderTex> {
        if let Some(list) = self.free_cache_rts.get_mut(&(w, h)) {
            if let Some(rt) = list.pop() {
                return Ok(rt);
            }
        }
        RenderTex::create(device, w, h)
    }

    pub(crate) fn resolve_backdrop(
        &mut self,
        d3d: &D3d9Device,
        active_rt: &IDirect3DSurface9,
        source_clip: Option<Bounds<ScaledPixels>>,
        sigma: f32,
        key: Option<BackdropCacheKey>,
        frame_seq: u64,
    ) -> Result<RenderTex> {
        if let Some(ref k) = key {
            if let Some(hit) = self.cache_get(k, frame_seq) {
                return Ok(hit);
            }
        }
        gpui::record_backdrop_pass();
        let dev = &d3d.device;
        let capture = self.backdrop_rt(dev)?;

        let copy_rect = source_clip.map(|b| RECT {
            left: (b.origin.x.0.floor() as i32).clamp(0, self.width as i32 - 1),
            top: (b.origin.y.0.floor() as i32).clamp(0, self.height as i32 - 1),
            right: ((b.origin.x.0 + b.size.width.0).ceil() as i32).clamp(1, self.width as i32),
            bottom: ((b.origin.y.0 + b.size.height.0).ceil() as i32).clamp(1, self.height as i32),
        });
        let rect_ptr = copy_rect.as_ref().map_or(std::ptr::null(), |r| r as *const RECT);
        unsafe {
            dev.StretchRect(active_rt, rect_ptr, &capture.surf, rect_ptr, D3DTEXF_LINEAR)
        }
        .context("StretchRect active_rt -> backdrop_capture")?;

        let result = if sigma <= 0.25 {
            capture
        } else {
            self.run_kawase_blur(d3d, &capture, sigma)?
        };

        if let Some(k) = key {
            while self.cache.len() >= MAX_CACHE_ENTRIES {
                if let Some(oldest) = self
                    .cache
                    .iter()
                    .min_by_key(|(_, e)| e.last_used_seq)
                    .map(|(key_k, _)| *key_k)
                {
                    if let Some(removed) = self.cache.remove(&oldest) {
                        self.free_cache_rts
                            .entry((removed.rt.width, removed.rt.height))
                            .or_default()
                            .push(removed.rt);
                    }
                } else {
                    break;
                }
            }
            if let Ok(copy_rt) = self.acquire_cache_rt(dev, result.width, result.height) {
                let _ = unsafe {
                    dev.StretchRect(
                        &result.surf,
                        std::ptr::null(),
                        &copy_rt.surf,
                        std::ptr::null(),
                        D3DTEXF_LINEAR,
                    )
                };
                self.cache.insert(
                    k,
                    CachedBackdropEntry {
                        rt: copy_rt.clone(),
                        last_used_seq: frame_seq,
                    },
                );
                return Ok(copy_rt);
            }
        }
        Ok(result)
    }

    pub(crate) fn run_kawase_blur(
        &mut self,
        d3d: &D3d9Device,
        source: &RenderTex,
        sigma: f32,
    ) -> Result<RenderTex> {
        let kawase = match BlurPasses::for_sigma(sigma) {
            BlurPasses::Kawase(k) => k,
            BlurPasses::Gaussian(s) => BlurPasses::for_sigma(s.max(4.1))
                .into_kawase_or(s),
        };
        let levels = kawase.levels.clamp(2, KAWASE_LEVELS);
        let dev = &d3d.device;
        let _ = unsafe { dev.SetRenderState(D3DRS_SCISSORTESTENABLE, 0) };
        let _ = unsafe { dev.SetRenderState(D3DRS_ALPHABLENDENABLE, 0) };
        let _ = unsafe { dev.SetRenderState(D3DRS_SRCBLEND, D3DBLEND_ONE.0 as u32) };
        let _ = unsafe { dev.SetRenderState(D3DRS_DESTBLEND, D3DBLEND_ZERO.0 as u32) };
        let _ = unsafe { dev.SetSamplerState(0, D3DSAMP_ADDRESSU, D3DTADDRESS_CLAMP.0 as u32) };
        let _ = unsafe { dev.SetSamplerState(0, D3DSAMP_ADDRESSV, D3DTADDRESS_CLAMP.0 as u32) };
        let _ = unsafe { dev.SetSamplerState(0, D3DSAMP_MINFILTER, D3DTEXF_LINEAR.0 as u32) };
        let _ = unsafe { dev.SetSamplerState(0, D3DSAMP_MAGFILTER, D3DTEXF_LINEAR.0 as u32) };
        let _ = unsafe { dev.SetVertexDeclaration(&d3d.pipelines.quad_decl) };
        let _ = unsafe { dev.SetVertexShader(&d3d.pipelines.vs_quad) };
        let _ = unsafe { dev.SetIndices(&d3d.quad_ib) };

        // Downsample cascade: source -> mip[0] -> ... -> mip[levels-1]
        let _ = unsafe { dev.SetPixelShader(&d3d.pipelines.ps_kawase_down) };
        let mut prev = source.clone();
        for lvl in 0..levels {
            let dst = self.kawase_mip(dev, lvl)?;
            let du = (kawase.offset + 0.5) / (prev.width as f32);
            let dv = (kawase.offset + 0.5) / (prev.height as f32);
            fullscreen_pass(d3d, &prev, &dst, [du, dv, 0.0, 0.0])?;
            prev = dst;
        }

        // Upsample cascade back up to mip[0] (settled level)
        let _ = unsafe { dev.SetPixelShader(&d3d.pipelines.ps_kawase_up) };
        for lvl in (0..levels - 1).rev() {
            let dst = self.kawase_mip(dev, lvl)?;
            let du = (kawase.offset + 0.5) / (prev.width as f32);
            let dv = (kawase.offset + 0.5) / (prev.height as f32);
            fullscreen_pass(d3d, &prev, &dst, [du, dv, 2.0 * du, 2.0 * dv])?;
            prev = dst;
        }
        Ok(prev)
    }
}

trait BlurExt {
    fn into_kawase_or(self, sigma: f32) -> gpui::Kawase;
}

impl BlurExt for BlurPasses {
    fn into_kawase_or(self, sigma: f32) -> gpui::Kawase {
        match self {
            BlurPasses::Kawase(k) => k,
            BlurPasses::Gaussian(_) => gpui::Kawase {
                levels: 2,
                offset: (sigma / 4.0).clamp(0.1, 1.5),
                settled: 1,
            },
        }
    }
}

fn fullscreen_pass(
    d3d: &D3d9Device,
    src: &RenderTex,
    dst: &RenderTex,
    c0: [f32; 4],
) -> Result<()> {
    let dev = &d3d.device;
    unsafe { dev.SetRenderTarget(0, &dst.surf) }.context("fullscreen_pass SetRenderTarget")?;
    let _ = unsafe { dev.Clear(0, std::ptr::null(), D3DCLEAR_TARGET as u32, 0, 1.0, 0) };
    let w = dst.width as f32;
    let h = dst.height as f32;
    let vp = [2.0 / w, -2.0 / h, -1.0 - 1.0 / w, 1.0 + 1.0 / h];
    let _ = unsafe { dev.SetVertexShaderConstantF(0, vp.as_ptr(), 1) };
    let _ = unsafe { dev.SetPixelShaderConstantF(0, c0.as_ptr(), 1) };
    let _ = unsafe { dev.SetTexture(0, &src.tex) };

    let mut ptr: *mut std::ffi::c_void = std::ptr::null_mut();
    let stride = std::mem::size_of::<QuadVertex>() as u32;
    unsafe {
        d3d.quad_vb.Lock(
            0,
            4 * stride,
            &mut ptr,
            windows::Win32::Graphics::Direct3D9::D3DLOCK_DISCARD as u32,
        )
    }?;
    let verts = unsafe { std::slice::from_raw_parts_mut(ptr.cast::<QuadVertex>(), 4) };
    let units = [[0.0, 0.0, 0.0, 1.0], [1.0, 0.0, 0.0, 1.0], [0.0, 1.0, 0.0, 1.0], [1.0, 1.0, 0.0, 1.0]];
    for (i, u) in units.into_iter().enumerate() {
        verts[i] = QuadVertex {
            unit: u,
            bounds: [0.0, 0.0, w, h],
            uv_rect: [0.0, 0.0, 1.0, 1.0],
            ..Default::default()
        };
    }
    unsafe { d3d.quad_vb.Unlock() }?;
    let _ = unsafe { dev.SetStreamSource(0, &d3d.quad_vb, 0, stride) };
    let _ = unsafe { dev.DrawIndexedPrimitive(D3DPT_TRIANGLELIST, 0, 0, 4, 0, 2) };
    let _ = unsafe { dev.SetTexture(0, None) };
    Ok(())
}
