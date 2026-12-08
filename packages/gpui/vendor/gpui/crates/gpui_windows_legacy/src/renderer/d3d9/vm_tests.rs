/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Pure-Rust Direct3D 9 Shader Bytecode VM & Validator Tests.
//!
//! Executes the EXACT binary `Vec<u32>` token streams emitted for `vs_2_0`,
//! `vs_3_0`, `ps_2_0`, and `ps_3_0` — verifying hardware slot limits (including
//! `ps_2_0`'s 64-ALU / 32-TEX / 12-temp / 4-indirection caps), exact D3D9
//! half-pixel vertex shift `(-1/W, +1/H)`, and pixel-level Liquid Glass optics.

use gpui::{Bounds, ContentMask, Corners, ScaledPixels, ShaderId, ShaderQuad, point, size};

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
use super::uniforms::{pack_liquid_glass_sm20, pack_liquid_glass_sm30};
use super::validate::validate_d3d9_bytecode;
use super::vm::VmState;

#[test]
fn all_d3d9_sm20_and_sm30_shaders_pass_strict_spec_validation() {
    let shaders: Vec<(&str, Vec<u32>)> = vec![
        ("vs_quad_20", build_vs_quad(ShaderProfile::Vs20)),
        ("vs_quad_30", build_vs_quad(ShaderProfile::Vs30)),
        ("vs_path_20", build_vs_path(ShaderProfile::Vs20)),
        ("vs_path_30", build_vs_path(ShaderProfile::Vs30)),
        ("ps_quad_solid_20", build_ps_quad_solid(ShaderProfile::Ps20)),
        ("ps_quad_solid_30", build_ps_quad_solid(ShaderProfile::Ps30)),
        ("ps_quad_grad_20", build_ps_quad_gradient(ShaderProfile::Ps20)),
        ("ps_quad_grad_30", build_ps_quad_gradient(ShaderProfile::Ps30)),
        ("ps_shadow_20", build_ps_shadow(ShaderProfile::Ps20)),
        ("ps_shadow_30", build_ps_shadow(ShaderProfile::Ps30)),
        ("ps_path_20", build_ps_path(ShaderProfile::Ps20)),
        ("ps_path_30", build_ps_path(ShaderProfile::Ps30)),
        ("ps_underline_20", build_ps_underline(ShaderProfile::Ps20)),
        ("ps_underline_30", build_ps_underline(ShaderProfile::Ps30)),
        ("ps_mono_20", build_ps_mono_sprite(ShaderProfile::Ps20)),
        ("ps_mono_30", build_ps_mono_sprite(ShaderProfile::Ps30)),
        ("ps_subpixel_p1_20", build_ps_subpixel_p1(ShaderProfile::Ps20)),
        ("ps_subpixel_p1_30", build_ps_subpixel_p1(ShaderProfile::Ps30)),
        ("ps_subpixel_p2_20", build_ps_subpixel_p2(ShaderProfile::Ps20)),
        ("ps_subpixel_p2_30", build_ps_subpixel_p2(ShaderProfile::Ps30)),
        ("ps_poly_20", build_ps_poly_sprite(ShaderProfile::Ps20)),
        ("ps_poly_30", build_ps_poly_sprite(ShaderProfile::Ps30)),
        ("ps_kawase_down_20", build_ps_kawase_down(ShaderProfile::Ps20)),
        ("ps_kawase_down_30", build_ps_kawase_down(ShaderProfile::Ps30)),
        ("ps_kawase_up_20", build_ps_kawase_up(ShaderProfile::Ps20)),
        ("ps_kawase_up_30", build_ps_kawase_up(ShaderProfile::Ps30)),
        ("ps_backdrop_20", build_ps_backdrop(ShaderProfile::Ps20)),
        ("ps_backdrop_30", build_ps_backdrop(ShaderProfile::Ps30)),
        ("ps_layer_20", build_ps_layer_composite(ShaderProfile::Ps20)),
        ("ps_layer_30", build_ps_layer_composite(ShaderProfile::Ps30)),
        ("ps_blit_20", build_ps_blit(ShaderProfile::Ps20)),
        ("ps_blit_30", build_ps_blit(ShaderProfile::Ps30)),
        ("haus_prog_blur_20", build_ps_progressive_blur(ShaderProfile::Ps20)),
        ("haus_prog_blur_30", build_ps_progressive_blur(ShaderProfile::Ps30)),
        ("haus_grad_srgb_20", build_ps_gradient(ShaderProfile::Ps20, false)),
        ("haus_grad_oklab_20", build_ps_gradient(ShaderProfile::Ps20, true)),
        ("haus_grad_srgb_30", build_ps_gradient(ShaderProfile::Ps30, false)),
        ("haus_grad_oklab_30", build_ps_gradient(ShaderProfile::Ps30, true)),
        ("haus_glass_rim_20", build_ps_glass_rim_sm20()),
        ("haus_glass_rim_30", build_ps_glass_rim_sm30()),
        ("haus_liquid_glass_20", build_ps_liquid_glass_sm20()),
        ("haus_liquid_glass_30", build_ps_liquid_glass_sm30()),
        ("haus_unknown_20", build_ps_unknown_fallback(ShaderProfile::Ps20)),
        ("haus_unknown_30", build_ps_unknown_fallback(ShaderProfile::Ps30)),
    ];

    for (name, bytecode) in &shaders {
        let stats = validate_d3d9_bytecode(bytecode)
            .unwrap_or_else(|err| panic!("D3D9 shader `{name}` failed validation: {err}"));
        println!(
            "[d3d9-validate] {name:22} alu={:3} tex={:2} temps={:2} consts={:2} indir={}",
            stats.alu_slots,
            stats.tex_slots,
            stats.max_temp_reg,
            stats.max_const_reg,
            stats.dependent_tex_levels
        );
    }
}

#[test]
fn vs_quad_applies_exact_d3d9_half_pixel_offset() {
    let noop = |_, _| [0.0; 4];
    for profile in [ShaderProfile::Vs20, ShaderProfile::Vs30] {
        let vs = build_vs_quad(profile);
        let mut vm = VmState::new(&noop);
        let (vp_w, vp_h) = (800.0f32, 600.0f32);
        vm.consts[0] = [2.0 / vp_w, -2.0 / vp_h, -1.0 - 1.0 / vp_w, 1.0 + 1.0 / vp_h];
        vm.inputs[0] = [0.0, 0.0, 0.0, 0.0];
        vm.inputs[1] = [0.0, 0.0, 800.0, 600.0];
        vm.execute(&vs);
        let pos = if profile == ShaderProfile::Vs30 {
            vm.outputs[0]
        } else {
            vm.pos_out
        };
        assert!((pos[0] - (-1.0 - 1.0 / 800.0)).abs() < 1e-6, "pos={pos:?}");
        assert!((pos[1] - (1.0 + 1.0 / 600.0)).abs() < 1e-6, "pos={pos:?}");
    }
}

fn test_glass_quad() -> ShaderQuad {
    let mut params = [0.0f32; gpui::SHADER_PARAM_COUNT];
    params[0] = 20.0; // corner_r
    params[1] = 14.0; // bevel
    params[2] = 1.5; // ior
    params[3] = 0.9; // refraction
    params[4] = 0.6; // dispersion
    params[5] = 1.25; // saturation
    params[6] = 0.65; // specular
    params[7] = 0.35; // edge_hl
    params[9] = 1.0; // native_rim
    params[10] = 0.2; // tint_opacity
    params[11] = 1.0; // is_dark
    params[12] = 1.0; // mag
    let mut colors = [[0.0f32; 4]; gpui::SHADER_COLOR_COUNT];
    colors[0] = [0.1, 0.12, 0.16, 1.0];
    ShaderQuad {
        order: 0,
        shader: ShaderId(0),
        opacity: 1.0,
        time: 0.0,
        bounds: Bounds {
            origin: point(ScaledPixels(0.0), ScaledPixels(0.0)),
            size: size(ScaledPixels(140.0), ScaledPixels(100.0)),
        },
        content_mask: ContentMask {
            bounds: Bounds {
                origin: point(ScaledPixels(0.0), ScaledPixels(0.0)),
                size: size(ScaledPixels(140.0), ScaledPixels(100.0)),
            },
        },
        corner_radii: Corners::all(ScaledPixels(20.0)),
        scale_factor: 1.0,
        corner_smoothing: 1.0,
        flags: gpui::SHADER_FLAG_SAMPLES_BACKDROP | gpui::SHADER_FLAG_CUSTOM_SHAPE_ALPHA,
        backdrop_blur_radius: 6.0,
        params,
        colors,
    }
}

#[test]
fn liquid_glass_sm30_and_sm20_vm_refract_disperse_clip_and_rim_match_optics() {
    let backdrop = |u: f32, v: f32| -> [f32; 4] { [u.clamp(0.0, 1.0), 0.3, v.clamp(0.0, 1.0), 1.0] };
    let quad = test_glass_quad();
    let consts_30 = pack_liquid_glass_sm30(&quad, [0.0, 0.0, 1.0, 1.0]);
    let consts_20 = pack_liquid_glass_sm20(&quad, [0.0, 0.0, 1.0, 1.0]);

    for (label, bytecode, packed) in [
        ("ps_3_0", build_ps_liquid_glass_sm30(), consts_30),
        ("ps_2_0", build_ps_liquid_glass_sm20(), consts_20),
    ] {
        let eval_at = |uv_x: f32, uv_y: f32| -> [f32; 4] {
            let mut vm = VmState::new(&backdrop);
            vm.inputs[0] = [uv_x, uv_y, uv_x * 140.0, uv_y * 100.0];
            vm.consts[..15].copy_from_slice(&packed);
            vm.execute(&bytecode);
            vm.color_out
        };

        // 1. Outside rounded corner (0.01, 0.01) -> alpha must clip to 0!
        let corner = eval_at(0.01, 0.01);
        assert!(corner[3] < 0.05, "{label}: corner should clip: {corner:?}");

        // 2. Interior center (0.5, 0.5) -> opaque with tinted backdrop!
        let center = eval_at(0.5, 0.5);
        assert!(center[3] > 0.95, "{label}: center should be opaque: {center:?}");
        assert!(center[0] > 0.3 && center[2] > 0.3, "{label}: center={center:?}");

        // 3. Top rim edge (0.5, 0.005) -> visibly lifted brighter than slightly below (0.5, 0.18) on G (uniform backdrop=0.3)!
        let top_rim = eval_at(0.5, 0.005);
        let below = eval_at(0.5, 0.18);
        assert!(
            top_rim[1] > below[1] + 0.05,
            "{label}: top rim should brighten edge: rim={top_rim:?} vs below={below:?}"
        );

        // 4. Right bevel edge (0.96, 0.5) -> Snell refraction pulls inward vs refraction=0!
        let mut no_refr = test_glass_quad();
        no_refr.params[3] = 0.0;
        let packed_no_refr = if label == "ps_3_0" {
            pack_liquid_glass_sm30(&no_refr, [0.0, 0.0, 1.0, 1.0])
        } else {
            pack_liquid_glass_sm20(&no_refr, [0.0, 0.0, 1.0, 1.0])
        };
        let mut vm_unrefr = VmState::new(&backdrop);
        vm_unrefr.inputs[0] = [0.96, 0.5, 0.96 * 140.0, 50.0];
        vm_unrefr.consts[..15].copy_from_slice(&packed_no_refr);
        vm_unrefr.execute(&bytecode);
        let right_bevel = eval_at(0.96, 0.5);
        assert!(
            right_bevel[3] > 0.95 && right_bevel[0] + 0.02 < vm_unrefr.color_out[0],
            "{label}: right bevel should refract inward: refr={right_bevel:?} vs flat={:?}",
            vm_unrefr.color_out
        );
    }
}

#[test]
fn glass_rim_progressive_blur_and_oklab_gradient_vm_outputs_are_accurate() {
    let backdrop = |u: f32, _v: f32| -> [f32; 4] { [u, 0.5, 1.0 - u, 1.0] };

    for profile in [ShaderProfile::Ps20, ShaderProfile::Ps30] {
        let ps = build_ps_progressive_blur(profile);
        let mut vm = VmState::new(&backdrop);
        vm.consts[0] = [0.4, 0.0, 0.9, 1.0 / 0.5];
        vm.consts[9] = [100.0, 100.0, 1.0, 1.0];
        vm.consts[11] = [0.0, 0.0, 1.0, 1.0];
        vm.inputs[0] = [0.5, 0.1, 0.0, 0.0];
        vm.execute(&ps);
        assert!(vm.color_out[3] < 0.01, "above start must be transparent");

        let mut vm2 = VmState::new(&backdrop);
        vm2.consts[0] = [0.4, 0.0, 0.9, 1.0 / 0.5];
        vm2.consts[9] = [100.0, 100.0, 1.0, 1.0];
        vm2.consts[11] = [0.0, 0.0, 1.0, 1.0];
        vm2.inputs[0] = [0.5, 0.95, 0.0, 0.0];
        vm2.execute(&ps);
        assert!(vm2.color_out[3] > 0.95, "in plateau must be opaque");
    }

    for (label, ps) in [
        ("rim_ps20", build_ps_glass_rim_sm20()),
        ("rim_ps30", build_ps_glass_rim_sm30()),
    ] {
        let eval_rim = |uv_x: f32, uv_y: f32| -> [f32; 4] {
            let mut vm = VmState::new(&backdrop);
            vm.inputs[0] = [uv_x, uv_y, uv_x * 100.0, uv_y * 100.0];
            vm.consts[0] = [18.0, 1.0, 1.0, 0.95];
            vm.consts[1] = [0.12, 2.0, 3.0, 0.0];
            vm.consts[2] = [0.0, 0.0, 1.0, 1.0 / 0.88];
            vm.consts[4] = [1.0, 0.2, 0.1, 1.0];
            vm.consts[5] = [0.1, 0.9, 0.3, 1.0];
            vm.consts[6] = [0.2, 0.4, 1.0, 1.0];
            vm.consts[9] = [100.0, 100.0, 1.0, 1.0];
            vm.consts[12] = [1.0, 1.0, 0.0, 1.0];
            vm.consts[13] = [1.0, 0.0, 1.0, 0.0];
            vm.execute(&ps);
            vm.color_out
        };
        let edge = eval_rim(0.5, 0.005);
        let center = eval_rim(0.5, 0.5);
        assert!(edge[3] > 0.08, "{label}: top edge should glow: {edge:?}");
        assert!(center[3] < 0.005, "{label}: center must stay transparent: {center:?}");
    }

    for profile in [ShaderProfile::Ps20, ShaderProfile::Ps30] {
        let ps = build_ps_gradient(profile, true);
        let mut vm = VmState::new(&backdrop);
        vm.inputs[0] = [0.5, 0.5, 40.0, 40.0];
        vm.inputs[1] = [0.5, 0.5, 80.0, 80.0];
        vm.consts[0] = [0.0, 0.5, 1.0, 1.0];
        vm.consts[1] = [0.0, std::f32::consts::FRAC_PI_2, 3.0, 1.0];
        vm.consts[4] = [0.628, 0.225, 0.126, 1.0];
        vm.consts[5] = [0.80, -0.20, 0.15, 1.0];
        vm.consts[6] = [0.45, -0.03, -0.31, 1.0];
        vm.consts[9] = [80.0, 80.0, 1.0, 1.0];
        vm.consts[12] = [1.0, 0.0, 1.0, 1.0];
        vm.consts[13] = [2.0, 2.0, 1.0, 0.0];
        vm.execute(&ps);
        assert!(
            vm.color_out[1] > vm.color_out[0] && vm.color_out[1] > vm.color_out[2],
            "{profile:?}: midpoint of R->G->B Oklab gradient must be green-dominant: {:?}",
            vm.color_out
        );
    }
}
