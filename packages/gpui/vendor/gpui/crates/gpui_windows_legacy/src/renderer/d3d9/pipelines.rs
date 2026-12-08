/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Compiled D3D9 vertex/pixel shader pipelines & vertex declarations.

use anyhow::{Context as _, Result};
use windows::Win32::Graphics::Direct3D9::{
    D3DDECLMETHOD_DEFAULT, D3DDECLTYPE_FLOAT4, D3DDECLTYPE_UNUSED, D3DDECLUSAGE_COLOR,
    D3DDECLUSAGE_POSITION, D3DDECLUSAGE_TEXCOORD, D3DVERTEXELEMENT9, IDirect3DDevice9,
    IDirect3DPixelShader9, IDirect3DVertexDeclaration9, IDirect3DVertexShader9,
};

use super::asm::ShaderProfile;
use super::shaders_blit::{
    build_ps_backdrop, build_ps_blit, build_ps_kawase_down, build_ps_kawase_up,
    build_ps_layer_composite,
};
use super::shaders_glass::build_ps_liquid_glass_sm30;
use super::shaders_glass20::{build_ps_liquid_glass_sm20, build_ps_progressive_blur};
use super::shaders_prim::{
    build_ps_mono_sprite, build_ps_path, build_ps_poly_sprite, build_ps_quad_gradient,
    build_ps_quad_solid, build_ps_shadow, build_ps_subpixel_p1, build_ps_subpixel_p2,
    build_ps_underline, build_vs_path, build_vs_quad,
};
use super::shaders_rim_grad::{
    build_ps_glass_rim_sm20, build_ps_glass_rim_sm30, build_ps_gradient, build_ps_unknown_fallback,
};

pub(crate) struct D3d9Pipelines {
    pub(crate) quad_decl: IDirect3DVertexDeclaration9,
    pub(crate) path_decl: IDirect3DVertexDeclaration9,
    pub(crate) vs_quad: IDirect3DVertexShader9,
    pub(crate) vs_path: IDirect3DVertexShader9,
    pub(crate) ps_quad_solid: IDirect3DPixelShader9,
    pub(crate) ps_quad_grad: IDirect3DPixelShader9,
    pub(crate) ps_shadow: IDirect3DPixelShader9,
    pub(crate) ps_path: IDirect3DPixelShader9,
    pub(crate) ps_underline: IDirect3DPixelShader9,
    pub(crate) ps_mono: IDirect3DPixelShader9,
    pub(crate) ps_subpixel_p1: IDirect3DPixelShader9,
    pub(crate) ps_subpixel_p2: IDirect3DPixelShader9,
    pub(crate) ps_poly: IDirect3DPixelShader9,
    pub(crate) ps_kawase_down: IDirect3DPixelShader9,
    pub(crate) ps_kawase_up: IDirect3DPixelShader9,
    pub(crate) ps_backdrop: IDirect3DPixelShader9,
    pub(crate) ps_layer: IDirect3DPixelShader9,
    pub(crate) ps_blit: IDirect3DPixelShader9,
    pub(crate) ps_liquid_glass: IDirect3DPixelShader9,
    pub(crate) ps_prog_blur: IDirect3DPixelShader9,
    pub(crate) ps_grad_srgb: IDirect3DPixelShader9,
    pub(crate) ps_grad_oklab: IDirect3DPixelShader9,
    pub(crate) ps_glass_rim: IDirect3DPixelShader9,
    pub(crate) ps_unknown: IDirect3DPixelShader9,
}

impl D3d9Pipelines {
    pub(crate) fn compile(device: &IDirect3DDevice9, use_sm30: bool) -> Result<Self> {
        let (vs_prof, ps_prof) = if use_sm30 {
            (ShaderProfile::Vs30, ShaderProfile::Ps30)
        } else {
            (ShaderProfile::Vs20, ShaderProfile::Ps20)
        };
        let quad_elems = [
            elem(0, 0, D3DDECLTYPE_FLOAT4.0 as u8, D3DDECLUSAGE_POSITION.0 as u8, 0),
            elem(0, 16, D3DDECLTYPE_FLOAT4.0 as u8, D3DDECLUSAGE_TEXCOORD.0 as u8, 0),
            elem(0, 32, D3DDECLTYPE_FLOAT4.0 as u8, D3DDECLUSAGE_TEXCOORD.0 as u8, 1),
            elem(0, 48, D3DDECLTYPE_FLOAT4.0 as u8, D3DDECLUSAGE_COLOR.0 as u8, 0),
            elem(0, 64, D3DDECLTYPE_FLOAT4.0 as u8, D3DDECLUSAGE_TEXCOORD.0 as u8, 2),
            elem(0, 80, D3DDECLTYPE_FLOAT4.0 as u8, D3DDECLUSAGE_TEXCOORD.0 as u8, 3),
            elem(0, 96, D3DDECLTYPE_FLOAT4.0 as u8, D3DDECLUSAGE_TEXCOORD.0 as u8, 4),
            decl_end(),
        ];
        let path_elems = [
            elem(0, 0, D3DDECLTYPE_FLOAT4.0 as u8, D3DDECLUSAGE_POSITION.0 as u8, 0),
            elem(0, 16, D3DDECLTYPE_FLOAT4.0 as u8, D3DDECLUSAGE_COLOR.0 as u8, 0),
            decl_end(),
        ];

        let quad_decl = unsafe { device.CreateVertexDeclaration(quad_elems.as_ptr()) }
            .context("CreateVertexDeclaration(quad)")?;
        let path_decl = unsafe { device.CreateVertexDeclaration(path_elems.as_ptr()) }
            .context("CreateVertexDeclaration(path)")?;

        let cvs = |toks: Vec<u32>, name: &str| -> Result<IDirect3DVertexShader9> {
            unsafe { device.CreateVertexShader(toks.as_ptr()) }
                .with_context(|| format!("CreateVertexShader({name})"))
        };
        let cps = |toks: Vec<u32>, name: &str| -> Result<IDirect3DPixelShader9> {
            unsafe { device.CreatePixelShader(toks.as_ptr()) }
                .with_context(|| format!("CreatePixelShader({name})"))
        };

        Ok(Self {
            quad_decl,
            path_decl,
            vs_quad: cvs(build_vs_quad(vs_prof), "vs_quad")?,
            vs_path: cvs(build_vs_path(vs_prof), "vs_path")?,
            ps_quad_solid: cps(build_ps_quad_solid(ps_prof), "ps_quad_solid")?,
            ps_quad_grad: cps(build_ps_quad_gradient(ps_prof), "ps_quad_grad")?,
            ps_shadow: cps(build_ps_shadow(ps_prof), "ps_shadow")?,
            ps_path: cps(build_ps_path(ps_prof), "ps_path")?,
            ps_underline: cps(build_ps_underline(ps_prof), "ps_underline")?,
            ps_mono: cps(build_ps_mono_sprite(ps_prof), "ps_mono")?,
            ps_subpixel_p1: cps(build_ps_subpixel_p1(ps_prof), "ps_subpixel_p1")?,
            ps_subpixel_p2: cps(build_ps_subpixel_p2(ps_prof), "ps_subpixel_p2")?,
            ps_poly: cps(build_ps_poly_sprite(ps_prof), "ps_poly")?,
            ps_kawase_down: cps(build_ps_kawase_down(ps_prof), "ps_kawase_down")?,
            ps_kawase_up: cps(build_ps_kawase_up(ps_prof), "ps_kawase_up")?,
            ps_backdrop: cps(build_ps_backdrop(ps_prof), "ps_backdrop")?,
            ps_layer: cps(build_ps_layer_composite(ps_prof), "ps_layer")?,
            ps_blit: cps(build_ps_blit(ps_prof), "ps_blit")?,
            ps_liquid_glass: cps(
                if use_sm30 {
                    build_ps_liquid_glass_sm30()
                } else {
                    build_ps_liquid_glass_sm20()
                },
                "ps_liquid_glass",
            )?,
            ps_prog_blur: cps(build_ps_progressive_blur(ps_prof), "ps_prog_blur")?,
            ps_grad_srgb: cps(build_ps_gradient(ps_prof, false), "ps_grad_srgb")?,
            ps_grad_oklab: cps(build_ps_gradient(ps_prof, true), "ps_grad_oklab")?,
            ps_glass_rim: cps(
                if use_sm30 {
                    build_ps_glass_rim_sm30()
                } else {
                    build_ps_glass_rim_sm20()
                },
                "ps_glass_rim",
            )?,
            ps_unknown: cps(build_ps_unknown_fallback(ps_prof), "ps_unknown")?,
        })
    }
}

const fn elem(stream: u16, offset: u16, ty: u8, usage: u8, idx: u8) -> D3DVERTEXELEMENT9 {
    D3DVERTEXELEMENT9 {
        Stream: stream,
        Offset: offset,
        Type: ty,
        Method: D3DDECLMETHOD_DEFAULT.0 as u8,
        Usage: usage,
        UsageIndex: idx,
    }
}

const fn decl_end() -> D3DVERTEXELEMENT9 {
    D3DVERTEXELEMENT9 {
        Stream: 0xFF,
        Offset: 0,
        Type: D3DDECLTYPE_UNUSED.0 as u8,
        Method: 0,
        Usage: 0,
        UsageIndex: 0,
    }
}
