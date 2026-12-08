/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Direct3D 9 backdrop blur & Haus custom shader emitters
//! (`haus.liquid-glass.v1`, `haus.gradient.v1`, `haus.glass-rim.v1`,
//! `haus.progressive-blur.v1`).

use anyhow::Result;
use gpui::{BlurPasses, ScaledPixels, Scene, ShaderQuad};
use windows::Win32::Graphics::Direct3D9::{IDirect3DPixelShader9, IDirect3DSurface9};

use crate::renderer::shaders::{
    BackdropCacheKey, HausShaderKind, bounds_to_bits, canonical_f32_bits, classify_shader,
    eval_glass_rim_motion,
};

use super::device::QuadVertex;
use super::draw::D3d9Renderer;
use super::targets::RenderTex;
use super::uniforms::{pack_liquid_glass_sm20, pack_liquid_glass_sm30};

impl D3d9Renderer {
    pub(super) fn draw_backdrops(
        &mut self,
        scene: &Scene,
        range: std::ops::Range<usize>,
        stack: &[usize],
        active_rt: &IDirect3DSurface9,
        frame_size: (u32, u32),
        atlas_epoch: u64,
    ) -> Result<()> {
        if range.is_empty() {
            return Ok(());
        }
        let backdrops = &scene.backdrops[range.clone()];
        let sigma = backdrops.iter().fold(0.0_f32, |acc, b| acc.max(b.blur));
        let clip = backdrops.iter().map(|b| b.bounds).reduce(|a, b| a.union(&b));
        let source_clip = clip.map(|c| c.dilate(BlurPasses::for_sigma(sigma).source_margin()));
        let key = scene
            .backdrop_underneath_digest_for_backdrops(
                range.start,
                source_clip,
                stack,
                1.0f32.to_bits(),
                |tex, tile| self.atlas.state_read().tile_generation(tex, tile),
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
        let captured = self.targets.resolve_backdrop(
            &self.d3d,
            active_rt,
            source_clip,
            sigma,
            key,
            self.frame_seq,
        )?;
        let dev = &self.d3d.device;
        unsafe { dev.SetRenderTarget(0, active_rt) }?;
        self.setup_common_state(self.d3d.width, self.d3d.height);
        let _ = unsafe { dev.SetPixelShader(&self.d3d.pipelines.ps_backdrop) };
        let _ = unsafe { dev.SetTexture(0, &captured.tex) };
        let inv_w = 1.0 / (self.d3d.width.max(1) as f32);
        let inv_h = 1.0 / (self.d3d.height.max(1) as f32);
        for bd in backdrops {
            if bd.opacity <= 0.001 {
                continue;
            }
            self.set_scissor_mask(&bd.content_mask);
            let qv = QuadVertex {
                bounds: [
                    bd.bounds.origin.x.0,
                    bd.bounds.origin.y.0,
                    bd.bounds.size.width.0,
                    bd.bounds.size.height.0,
                ],
                uv_rect: [
                    bd.bounds.origin.x.0 * inv_w,
                    bd.bounds.origin.y.0 * inv_h,
                    bd.bounds.size.width.0 * inv_w,
                    bd.bounds.size.height.0 * inv_h,
                ],
                color0: [1.0, 1.0, 1.0, bd.opacity],
                radii: [
                    bd.corner_radii.top_left.0,
                    bd.corner_radii.top_right.0,
                    bd.corner_radii.bottom_right.0,
                    bd.corner_radii.bottom_left.0,
                ],
                ..Default::default()
            };
            self.submit_quads(&[qv])?;
        }
        let _ = unsafe { dev.SetTexture(0, None) };
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn draw_shaders(
        &mut self,
        scene: &Scene,
        shader: gpui::ShaderId,
        range: std::ops::Range<usize>,
        stack: &[usize],
        active_rt: &IDirect3DSurface9,
        frame_size: (u32, u32),
        atlas_epoch: u64,
    ) -> Result<()> {
        if range.is_empty() {
            return Ok(());
        }
        let quads = &scene.shaders[range.clone()];
        let classified = classify_shader(shader, quads[0].flags);
        let captured: Option<RenderTex> = if classified.samples_backdrop {
            let sigma = quads
                .iter()
                .fold(0.0_f32, |acc, q| acc.max(q.backdrop_blur_radius));
            let union = quads.iter().map(|q| q.bounds).reduce(|a, b| a.union(&b));
            let refr_margin = ScaledPixels(64.0);
            let blur_margin = if sigma > 0.0 {
                BlurPasses::for_sigma(sigma).source_margin()
            } else {
                ScaledPixels(0.0)
            };
            let clip = union.map(|b| b.dilate(refr_margin));
            let source_clip = union.map(|b| b.dilate(refr_margin + blur_margin));
            let key = scene
                .backdrop_underneath_digest_for_shaders(
                    range.start,
                    source_clip,
                    stack,
                    1.0f32.to_bits(),
                    |tex, tile| self.atlas.state_read().tile_generation(tex, tile),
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
            let tex = self.targets.resolve_backdrop(
                &self.d3d,
                active_rt,
                source_clip,
                sigma,
                key,
                self.frame_seq,
            )?;
            unsafe { self.d3d.device.SetRenderTarget(0, active_rt) }?;
            self.setup_common_state(self.d3d.width, self.d3d.height);
            Some(tex)
        } else {
            None
        };

        let dev = &self.d3d.device;
        if let Some(ref bg) = captured {
            let _ = unsafe { dev.SetTexture(0, &bg.tex) };
        }
        let inv_w = 1.0 / (self.d3d.width.max(1) as f32);
        let inv_h = 1.0 / (self.d3d.height.max(1) as f32);

        for sq in quads {
            if sq.opacity <= 0.001 {
                continue;
            }
            self.set_scissor_mask(&sq.content_mask);
            let b = sq.bounds;
            let bd_rect = [
                b.origin.x.0 * inv_w,
                b.origin.y.0 * inv_h,
                b.size.width.0 * inv_w,
                b.size.height.0 * inv_h,
            ];
            let ps: &IDirect3DPixelShader9 = match classified.kind {
                HausShaderKind::LiquidGlass => {
                    let consts = if self.d3d.use_sm30 {
                        pack_liquid_glass_sm30(sq, bd_rect)
                    } else {
                        pack_liquid_glass_sm20(sq, bd_rect)
                    };
                    let _ = unsafe { dev.SetPixelShaderConstantF(0, consts[0].as_ptr(), 15) };
                    &self.d3d.pipelines.ps_liquid_glass
                }
                HausShaderKind::ProgressiveBlur => {
                    let span = (sq.params[2] - sq.params[0]).max(0.001);
                    let c0 = [sq.params[0], sq.params[1], sq.params[2], 1.0 / span];
                    let c9 = [b.size.width.0, b.size.height.0, sq.scale_factor, sq.opacity];
                    let _ = unsafe { dev.SetPixelShaderConstantF(0, c0.as_ptr(), 1) };
                    let _ = unsafe { dev.SetPixelShaderConstantF(9, c9.as_ptr(), 1) };
                    let _ = unsafe { dev.SetPixelShaderConstantF(11, bd_rect.as_ptr(), 1) };
                    &self.d3d.pipelines.ps_prog_blur
                }
                HausShaderKind::Gradient => {
                    let use_oklab = sq.params[7] > 0.5;
                    let ang = sq.params[5];
                    let (dx, dy) = (ang.sin(), -ang.cos());
                    let denom = (dx.abs() + dy.abs()).max(1e-4);
                    let mut consts = [[0.0f32; 4]; 14];
                    consts[0] = [sq.params[0], sq.params[1], sq.params[2], sq.params[3]];
                    consts[1] = [sq.params[4], ang, sq.params[6], sq.params[7]];
                    consts[2] = [
                        sq.params[8],
                        sq.params[9],
                        1.0 / sq.params[10].max(1e-4),
                        1.0 / sq.params[11].max(1e-4),
                    ];
                    for i in 0..4 {
                        consts[4 + i] = if use_oklab {
                            srgb_to_oklab_rgba(sq.colors[i])
                        } else {
                            sq.colors[i]
                        };
                    }
                    let inv_s = 1.0 / sq.scale_factor.max(1e-4);
                    consts[9] = [b.size.width.0 * inv_s, b.size.height.0 * inv_s, sq.scale_factor, sq.opacity];
                    consts[10] = [
                        sq.corner_radii.top_left.0,
                        sq.corner_radii.top_right.0,
                        sq.corner_radii.bottom_right.0,
                        sq.corner_radii.bottom_left.0,
                    ];
                    consts[12] = [dx, dy, 1.0 / denom, if use_oklab { 1.0 } else { 0.0 }];
                    consts[13] = [
                        1.0 / (sq.params[1] - sq.params[0]).max(1e-4),
                        1.0 / (sq.params[2] - sq.params[1]).max(1e-4),
                        1.0 / (sq.params[3] - sq.params[2]).max(1e-4),
                        0.0,
                    ];
                    let _ = unsafe { dev.SetPixelShaderConstantF(0, consts[0].as_ptr(), 14) };
                    if use_oklab {
                        &self.d3d.pipelines.ps_grad_oklab
                    } else {
                        &self.d3d.pipelines.ps_grad_srgb
                    }
                }
                HausShaderKind::GlassRim => {
                    let consts = pack_glass_rim_consts(sq, !self.d3d.use_sm30);
                    let _ = unsafe { dev.SetPixelShaderConstantF(0, consts[0].as_ptr(), 14) };
                    &self.d3d.pipelines.ps_glass_rim
                }
                HausShaderKind::Unknown => {
                    let c4 = sq.colors[0];
                    let c9 = [b.size.width.0, b.size.height.0, sq.scale_factor, sq.opacity];
                    let c10 = [
                        sq.corner_radii.top_left.0,
                        sq.corner_radii.top_right.0,
                        sq.corner_radii.bottom_right.0,
                        sq.corner_radii.bottom_left.0,
                    ];
                    let _ = unsafe { dev.SetPixelShaderConstantF(4, c4.as_ptr(), 1) };
                    let _ = unsafe { dev.SetPixelShaderConstantF(9, c9.as_ptr(), 1) };
                    let _ = unsafe { dev.SetPixelShaderConstantF(10, c10.as_ptr(), 1) };
                    &self.d3d.pipelines.ps_unknown
                }
            };
            let _ = unsafe { dev.SetPixelShader(ps) };
            let qv = QuadVertex {
                bounds: [b.origin.x.0, b.origin.y.0, b.size.width.0, b.size.height.0],
                uv_rect: [0.0, 0.0, 1.0, 1.0],
                ..Default::default()
            };
            self.submit_quads(&[qv])?;
        }

        if captured.is_some() {
            let _ = unsafe { dev.SetTexture(0, None) };
        }
        Ok(())
    }
}

fn srgb_to_oklab_rgba(c: [f32; 4]) -> [f32; 4] {
    let to_lin = |v: f32| {
        if v <= 0.04045 {
            v / 12.92
        } else {
            ((v + 0.055) / 1.055).powf(2.4)
        }
    };
    let (r, g, b) = (to_lin(c[0]), to_lin(c[1]), to_lin(c[2]));
    let l = (0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b).cbrt();
    let m = (0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b).cbrt();
    let s = (0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b).cbrt();
    [
        0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
        1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
        c[3],
    ]
}

fn pack_glass_rim_consts(sq: &ShaderQuad, pre_rotate_cpu: bool) -> [[f32; 4]; 14] {
    let motion = eval_glass_rim_motion(sq);
    let (sin_h, cos_h) = motion.hue_deg.to_radians().sin_cos();
    let scale = sq.scale_factor.max(1e-4);
    let inv_s = 1.0 / scale;
    let mut c = [[0.0f32; 4]; 14];
    c[0] = [sq.params[0], sq.params[1].clamp(0.0, 1.0), sq.params[2], sq.params[3]];
    c[1] = [sq.params[4], sq.params[5], sq.params[6], sq.params[7]];
    c[2] = [sq.params[8], sq.params[9], sq.params[10], 1.0 / (1.0 - sq.params[4]).max(0.08)];
    for i in 0..3 {
        let mut col = sq.colors[i];
        if pre_rotate_cpu && motion.hue_deg.abs() > 1e-4 {
            const K: f32 = 0.57735027;
            let k_dot = (col[0] + col[1] + col[2]) * K;
            let cr = [K * (col[2] - col[1]), K * (col[0] - col[2]), K * (col[1] - col[0])];
            col[0] = (col[0] * cos_h + cr[0] * sin_h + K * k_dot * (1.0 - cos_h)).clamp(0.0, 1.0);
            col[1] = (col[1] * cos_h + cr[1] * sin_h + K * k_dot * (1.0 - cos_h)).clamp(0.0, 1.0);
            col[2] = (col[2] * cos_h + cr[2] * sin_h + K * k_dot * (1.0 - cos_h)).clamp(0.0, 1.0);
        }
        c[4 + i] = col;
    }
    c[9] = [
        (sq.bounds.size.width.0 * inv_s).max(1.0),
        (sq.bounds.size.height.0 * inv_s).max(1.0),
        scale,
        sq.opacity,
    ];
    c[10] = [
        sq.corner_radii.top_left.0 * inv_s,
        sq.corner_radii.top_right.0 * inv_s,
        sq.corner_radii.bottom_right.0 * inv_s,
        sq.corner_radii.bottom_left.0 * inv_s,
    ];
    c[12] = [motion.fx_op, cos_h, sin_h, motion.sat];
    c[13] = [motion.bright, sq.params[7], scale, 0.0];
    c
}
