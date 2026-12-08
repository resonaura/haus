/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Direct3D 9 primitive batch emitters (`Shadows`, `Quads`, `Paths`,
//! `Underlines`, `MonochromeSprites`, `SubpixelSprites`, `PolychromeSprites`).

use anyhow::Result;
use gpui::{AtlasTile, AtlasTextureId, Bounds, Quad, ScaledPixels};
use windows::Win32::Graphics::Direct3D9::{
    D3DBLEND_INVSRCALPHA, D3DBLEND_INVSRCCOLOR, D3DBLEND_ONE, D3DBLEND_SRCALPHA, D3DBLEND_ZERO,
    D3DPT_TRIANGLELIST, D3DRS_DESTBLEND, D3DRS_SRCBLEND,
};

use super::device::{PathVertex, QuadVertex};
use super::draw::{D3d9Renderer, hsla_to_rgba};

fn atlas_sprite_vertex(
    bounds: Bounds<ScaledPixels>,
    tile: AtlasTile,
    inv_w: f32,
    inv_h: f32,
    color0: [f32; 4],
    radii: [f32; 4],
    extra0: [f32; 4],
) -> QuadVertex {
    let tb = tile.bounds;
    QuadVertex {
        bounds: [
            bounds.origin.x.0,
            bounds.origin.y.0,
            bounds.size.width.0,
            bounds.size.height.0,
        ],
        uv_rect: [
            tb.origin.x.0 as f32 * inv_w,
            tb.origin.y.0 as f32 * inv_h,
            tb.size.width.0 as f32 * inv_w,
            tb.size.height.0 as f32 * inv_h,
        ],
        color0,
        radii,
        extra0,
        ..Default::default()
    }
}

impl D3d9Renderer {
    pub(super) fn draw_shadows(&self, shadows: &[gpui::Shadow]) -> Result<()> {
        if shadows.is_empty() {
            return Ok(());
        }
        let _ = unsafe { self.d3d.device.SetPixelShader(&self.d3d.pipelines.ps_shadow) };
        let mut batch = Vec::with_capacity(shadows.len());
        let mut active_mask = shadows[0].content_mask.clone();
        self.set_scissor_mask(&active_mask);
        for sh in shadows {
            if sh.color.is_transparent() {
                continue;
            }
            if sh.content_mask != active_mask {
                self.submit_quads(&batch)?;
                batch.clear();
                active_mask = sh.content_mask.clone();
                self.set_scissor_mask(&active_mask);
            }
            let sigma = sh.blur_radius.0.max(0.5);
            let pad = (sigma * 3.0).ceil();
            batch.push(QuadVertex {
                bounds: [
                    sh.bounds.origin.x.0 - pad,
                    sh.bounds.origin.y.0 - pad,
                    sh.bounds.size.width.0 + pad * 2.0,
                    sh.bounds.size.height.0 + pad * 2.0,
                ],
                color0: hsla_to_rgba(sh.color),
                radii: [
                    sh.corner_radii.top_left.0,
                    sh.corner_radii.top_right.0,
                    sh.corner_radii.bottom_right.0,
                    sh.corner_radii.bottom_left.0,
                ],
                extra0: [1.0 / (std::f32::consts::SQRT_2 * sigma), sh.inset as f32, pad, pad],
                ..Default::default()
            });
        }
        self.submit_quads(&batch)
    }

    pub(super) fn draw_quads(&self, quads: &[Quad]) -> Result<()> {
        if quads.is_empty() {
            return Ok(());
        }
        let dev = &self.d3d.device;
        let mut solid_batch = Vec::new();
        let mut grad_batch = Vec::new();
        let mut active_mask = quads[0].content_mask.clone();
        self.set_scissor_mask(&active_mask);

        for q in quads {
            if q.content_mask != active_mask {
                if !solid_batch.is_empty() {
                    let _ = unsafe { dev.SetPixelShader(&self.d3d.pipelines.ps_quad_solid) };
                    self.submit_quads(&solid_batch)?;
                    solid_batch.clear();
                }
                if !grad_batch.is_empty() {
                    let _ = unsafe { dev.SetPixelShader(&self.d3d.pipelines.ps_quad_grad) };
                    self.submit_quads(&grad_batch)?;
                    grad_batch.clear();
                }
                active_mask = q.content_mask.clone();
                self.set_scissor_mask(&active_mask);
            }
            let b = q.bounds;
            let radii = [
                q.corner_radii.top_left.0,
                q.corner_radii.top_right.0,
                q.corner_radii.bottom_right.0,
                q.corner_radii.bottom_left.0,
            ];
            let raw = crate::renderer::soft::color::decode_background(q.background);
            if raw.tag == crate::renderer::soft::color::BG_TAG_LINEAR_GRADIENT {
                let ang = raw.gradient_angle_or_pattern_height.to_radians();
                let p0 = raw.colors[0].percentage;
                let span = (raw.colors[1].percentage - p0).abs().max(1e-4);
                grad_batch.push(QuadVertex {
                    bounds: [b.origin.x.0, b.origin.y.0, b.size.width.0, b.size.height.0],
                    color0: hsla_to_rgba(raw.colors[0].color),
                    radii,
                    extra0: [ang.sin(), -ang.cos(), p0, 1.0 / span],
                    extra1: hsla_to_rgba(raw.colors[1].color),
                    ..Default::default()
                });
            } else {
                solid_batch.push(QuadVertex {
                    bounds: [b.origin.x.0, b.origin.y.0, b.size.width.0, b.size.height.0],
                    color0: hsla_to_rgba(raw.solid),
                    radii,
                    extra0: [
                        q.border_widths.left.0,
                        q.border_widths.top.0,
                        q.border_widths.right.0,
                        q.border_widths.bottom.0,
                    ],
                    extra1: hsla_to_rgba(q.border_color),
                    ..Default::default()
                });
            }
        }
        if !solid_batch.is_empty() {
            let _ = unsafe { dev.SetPixelShader(&self.d3d.pipelines.ps_quad_solid) };
            self.submit_quads(&solid_batch)?;
        }
        if !grad_batch.is_empty() {
            let _ = unsafe { dev.SetPixelShader(&self.d3d.pipelines.ps_quad_grad) };
            self.submit_quads(&grad_batch)?;
        }
        Ok(())
    }

    pub(super) fn draw_paths(&self, paths: &[gpui::Path<ScaledPixels>]) -> Result<()> {
        if paths.is_empty() {
            return Ok(());
        }
        let dev = &self.d3d.device;
        let _ = unsafe { dev.SetVertexDeclaration(&self.d3d.pipelines.path_decl) };
        let _ = unsafe { dev.SetVertexShader(&self.d3d.pipelines.vs_path) };
        let _ = unsafe { dev.SetPixelShader(&self.d3d.pipelines.ps_path) };

        let mut verts = Vec::new();
        for p in paths {
            if p.color.is_transparent() || p.vertices.len() < 3 {
                continue;
            }
            self.set_scissor_mask(&p.content_mask);
            let raw = crate::renderer::soft::color::decode_background(p.color);
            let color = hsla_to_rgba(raw.solid);
            verts.clear();
            for v in &p.vertices {
                verts.push(PathVertex {
                    xy_st: [v.xy_position.x.0, v.xy_position.y.0, v.st_position.x, v.st_position.y],
                    color,
                });
            }
            let _ = unsafe {
                dev.DrawPrimitiveUP(
                    D3DPT_TRIANGLELIST,
                    (verts.len() / 3) as u32,
                    verts.as_ptr().cast(),
                    std::mem::size_of::<PathVertex>() as u32,
                )
            };
        }
        let _ = unsafe { dev.SetVertexDeclaration(&self.d3d.pipelines.quad_decl) };
        let _ = unsafe { dev.SetVertexShader(&self.d3d.pipelines.vs_quad) };
        Ok(())
    }

    pub(super) fn draw_underlines(&self, underlines: &[gpui::Underline]) -> Result<()> {
        if underlines.is_empty() {
            return Ok(());
        }
        let _ = unsafe { self.d3d.device.SetPixelShader(&self.d3d.pipelines.ps_underline) };
        let mut active_mask = underlines[0].content_mask.clone();
        self.set_scissor_mask(&active_mask);
        let mut batch = Vec::with_capacity(underlines.len());
        for ul in underlines {
            if ul.color.is_transparent() {
                continue;
            }
            if ul.content_mask != active_mask {
                self.submit_quads(&batch)?;
                batch.clear();
                active_mask = ul.content_mask.clone();
                self.set_scissor_mask(&active_mask);
            }
            batch.push(QuadVertex {
                bounds: [
                    ul.bounds.origin.x.0,
                    ul.bounds.origin.y.0,
                    ul.bounds.size.width.0,
                    ul.bounds.size.height.0.max(1.0),
                ],
                color0: hsla_to_rgba(ul.color),
                extra0: [ul.thickness.0.max(1.0) * 0.5, 0.0, 0.0, 0.0],
                ..Default::default()
            });
        }
        self.submit_quads(&batch)
    }

    pub(super) fn draw_mono_sprites(
        &self,
        texture_id: AtlasTextureId,
        sprites: &[gpui::MonochromeSprite],
    ) -> Result<()> {
        if sprites.is_empty() {
            return Ok(());
        }
        let Some((tex, inv_w, inv_h)) = self.atlas.state_write().get_texture(
            texture_id,
            &self.d3d.device,
            self.d3d.is_ex(),
            self.d3d.supports_a8,
        )?
        else {
            return Ok(());
        };
        let dev = &self.d3d.device;
        let _ = unsafe { dev.SetPixelShader(&self.d3d.pipelines.ps_mono) };
        let _ = unsafe { dev.SetTexture(0, &tex) };
        let mut active_mask = sprites[0].content_mask.clone();
        self.set_scissor_mask(&active_mask);
        let mut batch = Vec::with_capacity(sprites.len());
        for sp in sprites {
            if sp.color.is_transparent() {
                continue;
            }
            if sp.content_mask != active_mask {
                self.submit_quads(&batch)?;
                batch.clear();
                active_mask = sp.content_mask.clone();
                self.set_scissor_mask(&active_mask);
            }
            batch.push(atlas_sprite_vertex(
                sp.bounds,
                sp.tile,
                inv_w,
                inv_h,
                hsla_to_rgba(sp.color),
                [0.0; 4],
                [0.0; 4],
            ));
        }
        self.submit_quads(&batch)?;
        let _ = unsafe { dev.SetTexture(0, None) };
        Ok(())
    }

    pub(super) fn draw_subpixel_sprites(
        &self,
        texture_id: AtlasTextureId,
        sprites: &[gpui::SubpixelSprite],
    ) -> Result<()> {
        if sprites.is_empty() {
            return Ok(());
        }
        let Some((tex, inv_w, inv_h)) = self.atlas.state_write().get_texture(
            texture_id,
            &self.d3d.device,
            self.d3d.is_ex(),
            self.d3d.supports_a8,
        )?
        else {
            return Ok(());
        };
        let dev = &self.d3d.device;
        let _ = unsafe { dev.SetTexture(0, &tex) };
        let mut active_mask = sprites[0].content_mask.clone();
        self.set_scissor_mask(&active_mask);
        let mut batch = Vec::with_capacity(sprites.len());

        let flush_two_pass = |verts: &[QuadVertex]| -> Result<()> {
            if verts.is_empty() {
                return Ok(());
            }
            let _ = unsafe { dev.SetRenderState(D3DRS_SRCBLEND, D3DBLEND_ZERO.0 as u32) };
            let _ = unsafe { dev.SetRenderState(D3DRS_DESTBLEND, D3DBLEND_INVSRCCOLOR.0 as u32) };
            let _ = unsafe { dev.SetPixelShader(&self.d3d.pipelines.ps_subpixel_p1) };
            self.submit_quads(verts)?;

            let _ = unsafe { dev.SetRenderState(D3DRS_SRCBLEND, D3DBLEND_ONE.0 as u32) };
            let _ = unsafe { dev.SetRenderState(D3DRS_DESTBLEND, D3DBLEND_ONE.0 as u32) };
            let _ = unsafe { dev.SetPixelShader(&self.d3d.pipelines.ps_subpixel_p2) };
            self.submit_quads(verts)?;

            let _ = unsafe { dev.SetRenderState(D3DRS_SRCBLEND, D3DBLEND_SRCALPHA.0 as u32) };
            let _ = unsafe { dev.SetRenderState(D3DRS_DESTBLEND, D3DBLEND_INVSRCALPHA.0 as u32) };
            Ok(())
        };

        for sp in sprites {
            if sp.color.is_transparent() {
                continue;
            }
            if sp.content_mask != active_mask {
                flush_two_pass(&batch)?;
                batch.clear();
                active_mask = sp.content_mask.clone();
                self.set_scissor_mask(&active_mask);
            }
            batch.push(atlas_sprite_vertex(
                sp.bounds,
                sp.tile,
                inv_w,
                inv_h,
                hsla_to_rgba(sp.color),
                [0.0; 4],
                [0.0; 4],
            ));
        }
        flush_two_pass(&batch)?;
        let _ = unsafe { dev.SetTexture(0, None) };
        Ok(())
    }

    pub(super) fn draw_poly_sprites(
        &self,
        texture_id: AtlasTextureId,
        sprites: &[gpui::PolychromeSprite],
    ) -> Result<()> {
        if sprites.is_empty() {
            return Ok(());
        }
        let Some((tex, inv_w, inv_h)) = self.atlas.state_write().get_texture(
            texture_id,
            &self.d3d.device,
            self.d3d.is_ex(),
            self.d3d.supports_a8,
        )?
        else {
            return Ok(());
        };
        let dev = &self.d3d.device;
        let _ = unsafe { dev.SetPixelShader(&self.d3d.pipelines.ps_poly) };
        let _ = unsafe { dev.SetTexture(0, &tex) };
        let mut active_mask = sprites[0].content_mask.clone();
        self.set_scissor_mask(&active_mask);
        let mut batch = Vec::with_capacity(sprites.len());
        for sp in sprites {
            if sp.opacity <= 0.001 {
                continue;
            }
            if sp.content_mask != active_mask {
                self.submit_quads(&batch)?;
                batch.clear();
                active_mask = sp.content_mask.clone();
                self.set_scissor_mask(&active_mask);
            }
            batch.push(atlas_sprite_vertex(
                sp.bounds,
                sp.tile,
                inv_w,
                inv_h,
                [1.0, 1.0, 1.0, sp.opacity],
                [
                    sp.corner_radii.top_left.0,
                    sp.corner_radii.top_right.0,
                    sp.corner_radii.bottom_right.0,
                    sp.corner_radii.bottom_left.0,
                ],
                [if sp.grayscale != false.into() { 1.0 } else { 0.0 }, 0.0, 0.0, 0.0],
            ));
        }
        self.submit_quads(&batch)?;
        let _ = unsafe { dev.SetTexture(0, None) };
        Ok(())
    }
}
