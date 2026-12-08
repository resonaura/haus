/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Direct3D 9 (`vs_2_0`/`ps_2_0` and `vs_3_0`/`ps_3_0`) vertex & pixel shaders
//! for all GPUI core primitives, Dual-Kawase backdrop blur, and 2-pass ClearType
//! subpixel glyph blending.

#![allow(dead_code)]

use super::asm::{
    MASK_ALL, MASK_W, MASK_X, MASK_XY, MASK_XYZ, MASK_Y, MASK_Z, MASK_ZW, REG_INPUT, REG_OUTPUT,
    ShaderAsm, ShaderProfile, Src, c, dst, o, o_c0, o_pos, r, rd, s, swiz, v,
};

/// Emits the unified GPUI quad vertex shader (`vs_2_0` or `vs_3_0`).
///
/// Constant `c0 = (2/vp_w, -2/vp_h, -1 - 1/vp_w, 1 + 1/vp_h)` applies the exact
/// Direct3D 9 half-pixel offset `(-1/vp_w, +1/vp_h)` so 1px rims and atlas texels
/// land squarely on pixel centers.
pub(crate) fn build_vs_quad(profile: ShaderProfile) -> Vec<u32> {
    let mut a = ShaderAsm::new(profile);
    a.dcl_semantic(super::asm::USAGE_POSITION, 0, dst(REG_INPUT, 0, MASK_ALL));
    a.dcl_semantic(super::asm::USAGE_TEXCOORD, 0, dst(REG_INPUT, 1, MASK_ALL));
    a.dcl_semantic(super::asm::USAGE_TEXCOORD, 1, dst(REG_INPUT, 2, MASK_ALL));
    a.dcl_semantic(super::asm::USAGE_COLOR, 0, dst(REG_INPUT, 3, MASK_ALL));
    a.dcl_semantic(super::asm::USAGE_TEXCOORD, 2, dst(REG_INPUT, 4, MASK_ALL));
    a.dcl_semantic(super::asm::USAGE_TEXCOORD, 3, dst(REG_INPUT, 5, MASK_ALL));
    a.dcl_semantic(super::asm::USAGE_TEXCOORD, 4, dst(REG_INPUT, 6, MASK_ALL));

    if profile == ShaderProfile::Vs30 {
        a.dcl_semantic(super::asm::USAGE_POSITION, 0, dst(REG_OUTPUT, 0, MASK_ALL));
        for i in 0..7 {
            a.dcl_semantic(super::asm::USAGE_TEXCOORD, i, dst(REG_OUTPUT, i + 1, MASK_ALL));
        }
    }
    a.def(31, 0.0, 1.0, 0.0, 0.0);

    // r0.xy = bounds.xy + unit.xy * bounds.zw = device pixel position (px, py)
    a.mad(rd(0, MASK_XY), v(0), v(1).swz(swiz(2, 3, 2, 3)), v(1));
    // r1.xy = (px, py) * (2/W, -2/H) + (-1 - 1/W, 1 + 1/H)  [exact half-pixel shift]
    a.mad(rd(1, MASK_XY), r(0), c(0), c(0).swz(swiz(2, 3, 2, 3)));
    a.mov(rd(1, MASK_ZW), c(31).swz(swiz(0, 1, 0, 1)));

    // r2.xy = uv_rect.xy + unit.xy * uv_rect.zw
    a.mad(rd(2, MASK_XY), v(0), v(2).swz(swiz(2, 3, 2, 3)), v(2));
    a.mov(rd(2, MASK_ZW), v(1));

    // r3 = (unit.x, unit.y, px, py)
    a.mov(rd(3, MASK_XY), v(0));
    a.mov(rd(3, MASK_ZW), r(0).swz(swiz(0, 1, 0, 1)));

    if profile == ShaderProfile::Vs30 {
        a.mov(o(0, MASK_ALL), r(1));
        a.mov(o(1, MASK_ALL), r(3));
        a.mov(o(2, MASK_ALL), r(2));
        a.mov(o(3, MASK_ALL), v(3));
        a.mov(o(4, MASK_ALL), v(1));
        a.mov(o(5, MASK_ALL), v(4));
        a.mov(o(6, MASK_ALL), v(5));
        a.mov(o(7, MASK_ALL), v(6));
    } else {
        a.mov(o_pos(), r(1));
        a.mov(o(0, MASK_ALL), r(3));
        a.mov(o(1, MASK_ALL), r(2));
        a.mov(o(2, MASK_ALL), v(3));
        a.mov(o(3, MASK_ALL), v(1));
        a.mov(o(4, MASK_ALL), v(4));
        a.mov(o(5, MASK_ALL), v(5));
        a.mov(o(6, MASK_ALL), v(6));
    }
    a.finish()
}

/// Emits the GPUI path vertex shader (`vs_2_0` or `vs_3_0`) with half-pixel offset.
/// `v0 = (px, py, st_x, st_y)`, `v1 = color0`.
pub(crate) fn build_vs_path(profile: ShaderProfile) -> Vec<u32> {
    let mut a = ShaderAsm::new(profile);
    a.dcl_semantic(super::asm::USAGE_POSITION, 0, dst(REG_INPUT, 0, MASK_ALL));
    a.dcl_semantic(super::asm::USAGE_COLOR, 0, dst(REG_INPUT, 1, MASK_ALL));
    if profile == ShaderProfile::Vs30 {
        a.dcl_semantic(super::asm::USAGE_POSITION, 0, dst(REG_OUTPUT, 0, MASK_ALL));
        a.dcl_semantic(super::asm::USAGE_TEXCOORD, 0, dst(REG_OUTPUT, 1, MASK_ALL));
        a.dcl_semantic(super::asm::USAGE_TEXCOORD, 1, dst(REG_OUTPUT, 2, MASK_ALL));
    }
    a.def(31, 0.0, 1.0, 0.0, 0.0);
    a.mad(rd(0, MASK_XY), v(0), c(0), c(0).swz(swiz(2, 3, 2, 3)));
    a.mov(rd(0, MASK_ZW), c(31).swz(swiz(0, 1, 0, 1)));
    if profile == ShaderProfile::Vs30 {
        a.mov(o(0, MASK_ALL), r(0));
        a.mov(o(1, MASK_ALL), v(0).swz(swiz(2, 3, 0, 1)));
        a.mov(o(2, MASK_ALL), v(1));
    } else {
        a.mov(o_pos(), r(0));
        a.mov(o(0, MASK_ALL), v(0).swz(swiz(2, 3, 0, 1)));
        a.mov(o(1, MASK_ALL), v(1));
    }
    a.finish()
}

/// Shared rounded-rect SDF helper (`out_reg.x = sdf`, `r0.xy = centered p`, `r2.xy = half_size`).
/// Expects `c_const = (0.5, 0.0, 1.0, 1e-4)` and uses temps `r0..r4`.
pub(crate) fn emit_rounded_rect_sdf(
    a: &mut ShaderAsm,
    uv_in: Src,
    size_in_zw: Src,
    radii_in: Src,
    c_const: Src,
    out_temp: u32,
) {
    // r0.xy = (uv - 0.5) * size
    a.sub(rd(0, MASK_XY), uv_in, c_const.x());
    a.mul(rd(0, MASK_XY), r(0), size_in_zw.swz(swiz(2, 3, 2, 3)));
    // Quadrant radius selection: r1.x = radii[quadrant]
    a.cmp(
        rd(1, MASK_XY),
        r(0).y(),
        radii_in.swz(swiz(3, 2, 0, 0)),
        radii_in.swz(swiz(0, 1, 0, 0)),
    );
    a.cmp(rd(1, MASK_X), r(0).x(), r(1).y(), r(1).x());
    // Clamp radius to min(half_w, half_h)
    a.mul(rd(2, MASK_XY), size_in_zw.swz(swiz(2, 3, 2, 3)), c_const.x());
    a.min(rd(2, MASK_Z), r(2).x(), r(2).y());
    a.min(rd(1, MASK_X), r(1).x(), r(2).z());
    // r3.xy = q = abs(p) - half_size + r
    a.sub(rd(3, MASK_XY), r(0).abs(), r(2));
    a.add(rd(3, MASK_XY), r(3), r(1).x());
    // length(max(q, 0))
    a.max(rd(4, MASK_XY), r(3), c_const.y());
    a.mul(rd(4, MASK_XY), r(4), r(4));
    a.add(rd(4, MASK_Z), r(4).x(), r(4).y());
    a.add(rd(4, MASK_W), r(4).z(), c_const.w());
    a.rsq(rd(4, MASK_W), r(4).w());
    a.mul(rd(4, MASK_Z), r(4).z(), r(4).w());
    // min(max(q.x, q.y), 0)
    a.max(rd(3, MASK_Z), r(3).x(), r(3).y());
    a.min(rd(3, MASK_Z), r(3).z(), c_const.y());
    // sdf = len + inside_term - r
    a.add(rd(3, MASK_W), r(4).z(), r(3).z());
    a.sub(rd(out_temp, MASK_X), r(3).w(), r(1).x());
}

/// Rounded rectangle solid fill + anti-aliased border (`ps_2_0` / `ps_3_0`).
/// `t0=(u,v,px,py)`, `t1=(_,_,w,h)`, `t2=fill_rgba`, `t4=radii`, `t5=border_widths(l,t,r,b)`, `t6=border_rgba`.
pub(crate) fn build_ps_quad_solid(profile: ShaderProfile) -> Vec<u32> {
    let mut a = ShaderAsm::new(profile);
    for slot in [0, 1, 2, 4, 5, 6] {
        a.dcl_ps_texcoord(slot, MASK_ALL);
    }
    a.def(30, 0.5, 0.0, 1.0, 1e-4);
    let t0 = a.ps_in(0);
    let t1 = a.ps_in(1);
    let t2 = a.ps_in(2);
    let t4 = a.ps_in(4);
    let t5 = a.ps_in(5);
    let t6 = a.ps_in(6);

    emit_rounded_rect_sdf(&mut a, t0, t1, t4, c(30), 5);
    // r5.y = outer_cov = saturate(0.5 - sdf)
    a.sub(rd(5, MASK_Y).sat(), c(30).x(), r(5).x());

    // Inner inset border approximation: border_w = max(max(l,r), max(t,b)), inner_cov = saturate(0.5 + sdf + border_w)
    a.max(rd(6, MASK_XY), t5, t5.swz(swiz(2, 3, 0, 1)));
    a.max(rd(6, MASK_X), r(6).x(), r(6).y());
    a.add(rd(6, MASK_Y), r(5).x(), r(6).x());
    a.add(rd(6, MASK_Y).sat(), c(30).x(), r(6).y());
    // Zero border coverage when border_w <= 0
    a.sub(rd(6, MASK_Z), r(6).x(), c(30).w());
    a.cmp(rd(6, MASK_Y), r(6).z(), r(6).y(), c(30).y());
    // border_alpha = border_rgba.a * border_cov
    a.mul(rd(6, MASK_W), t6.w(), r(6).y());

    // Composite border over fill (straight-alpha over):
    // out_rgb = lerp(fill.rgb, border.rgb, border_a)
    a.lrp(rd(7, MASK_XYZ), r(6).w(), t6, t2);
    // out_a = (fill.a * (1 - border_a) + border_a) * outer_cov
    a.sub(rd(7, MASK_W), c(30).z(), r(6).w());
    a.mad(rd(7, MASK_W), t2.w(), r(7).w(), r(6).w());
    a.mul(rd(7, MASK_W).sat(), r(7).w(), r(5).y());
    a.mov(o_c0(), r(7));
    a.finish()
}

/// Rounded rectangle 2-stop linear gradient (`ps_2_0` / `ps_3_0`).
/// `t2=color0`, `t6=color1`, `t5=(dir_x, dir_y, p0, inv_span)`.
pub(crate) fn build_ps_quad_gradient(profile: ShaderProfile) -> Vec<u32> {
    let mut a = ShaderAsm::new(profile);
    for slot in [0, 1, 2, 4, 5, 6] {
        a.dcl_ps_texcoord(slot, MASK_ALL);
    }
    a.def(30, 0.5, 0.0, 1.0, 1e-4);
    let t0 = a.ps_in(0);
    let t1 = a.ps_in(1);
    let t2 = a.ps_in(2);
    let t4 = a.ps_in(4);
    let t5 = a.ps_in(5);
    let t6 = a.ps_in(6);

    emit_rounded_rect_sdf(&mut a, t0, t1, t4, c(30), 5);
    a.sub(rd(5, MASK_Y).sat(), c(30).x(), r(5).x());

    // r6.xy = uv - 0.5; t_raw = dot(uv - 0.5, dir) + 0.5
    a.sub(rd(6, MASK_XY), t0, c(30).x());
    a.dp2add(rd(6, MASK_Z), r(6), t5, c(30).x());
    // t = saturate((t_raw - p0) * inv_span)
    a.sub(rd(6, MASK_Z), r(6).z(), t5.z());
    a.mul(rd(6, MASK_Z).sat(), r(6).z(), t5.w());

    a.lrp(rd(7, MASK_ALL), r(6).z(), t6, t2);
    a.mul(rd(7, MASK_W).sat(), r(7).w(), r(5).y());
    a.mov(o_c0(), r(7));
    a.finish()
}

/// Analytical blurred rounded-box shadow (`ps_2_0` / `ps_3_0`).
/// `t2=color`, `t4=radii`, `t5=(inv_sigma, inset_flag, pad_x, pad_y)`.
/// Uses `0.5 * erfc(d / (sqrt(2)*sigma)) ≈ 1 / (1 + 2^(2.445 * d * inv_sigma))`.
pub(crate) fn build_ps_shadow(profile: ShaderProfile) -> Vec<u32> {
    let mut a = ShaderAsm::new(profile);
    for slot in [0, 1, 2, 4, 5] {
        a.dcl_ps_texcoord(slot, MASK_ALL);
    }
    a.def(30, 0.5, 0.0, 1.0, 1e-4);
    a.def(31, 2.445, -16.0, 16.0, 0.0);
    let t0 = a.ps_in(0);
    let t1 = a.ps_in(1);
    let t2 = a.ps_in(2);
    let t4 = a.ps_in(4);
    let t5 = a.ps_in(5);

    // Shadow box size is quad_size - 2 * pad (passed in t5.zw)
    a.sub(rd(6, MASK_ZW), t1, t5.swz(swiz(0, 1, 2, 3)));
    a.sub(rd(6, MASK_ZW), r(6), t5.swz(swiz(0, 1, 2, 3)));
    // Local p relative to expanded quad center: (uv - 0.5) * quad_size
    a.sub(rd(0, MASK_XY), t0, c(30).x());
    a.mul(rd(0, MASK_XY), r(0), t1.swz(swiz(2, 3, 2, 3)));
    // Quadrant radius
    a.cmp(rd(1, MASK_XY), r(0).y(), t4.swz(swiz(3, 2, 0, 0)), t4.swz(swiz(0, 1, 0, 0)));
    a.cmp(rd(1, MASK_X), r(0).x(), r(1).y(), r(1).x());
    a.mul(rd(2, MASK_XY), r(6).swz(swiz(2, 3, 2, 3)), c(30).x());
    a.min(rd(2, MASK_Z), r(2).x(), r(2).y());
    a.min(rd(1, MASK_X), r(1).x(), r(2).z());
    a.sub(rd(3, MASK_XY), r(0).abs(), r(2));
    a.add(rd(3, MASK_XY), r(3), r(1).x());
    a.max(rd(4, MASK_XY), r(3), c(30).y());
    a.mul(rd(4, MASK_XY), r(4), r(4));
    a.add(rd(4, MASK_Z), r(4).x(), r(4).y());
    a.add(rd(4, MASK_W), r(4).z(), c(30).w());
    a.rsq(rd(4, MASK_W), r(4).w());
    a.mul(rd(4, MASK_Z), r(4).z(), r(4).w());
    a.max(rd(3, MASK_Z), r(3).x(), r(3).y());
    a.min(rd(3, MASK_Z), r(3).z(), c(30).y());
    a.add(rd(3, MASK_W), r(4).z(), r(3).z());
    a.sub(rd(5, MASK_X), r(3).w(), r(1).x()); // r5.x = sdf

    // Sigmoid Gaussian CDF: alpha = 1 / (1 + 2^(clamp(2.445 * sdf * inv_sigma, -16, 16)))
    a.mul(rd(5, MASK_Y), r(5).x(), t5.x());
    a.mul(rd(5, MASK_Y), r(5).y(), c(31).x());
    a.max(rd(5, MASK_Y), r(5).y(), c(31).y());
    a.min(rd(5, MASK_Y), r(5).y(), c(31).z());
    a.exp(rd(5, MASK_Z), r(5).y());
    a.add(rd(5, MASK_Z), r(5).z(), c(30).z());
    a.rcp(rd(5, MASK_W), r(5).z());

    // If inset (> 0.5): alpha = 1 - alpha
    a.sub(rd(6, MASK_X), c(30).z(), r(5).w());
    a.sub(rd(6, MASK_Y), t5.y(), c(30).x());
    a.cmp(rd(5, MASK_W), r(6).y(), r(6).x(), r(5).w());

    a.mov(rd(7, MASK_XYZ), t2);
    a.mul(rd(7, MASK_W).sat(), t2.w(), r(5).w());
    a.mov(o_c0(), r(7));
    a.finish()
}

/// Loop-Blinn quadratic Bezier path pixel shader (`ps_2_0` / `ps_3_0`).
pub(crate) fn build_ps_path(profile: ShaderProfile) -> Vec<u32> {
    let mut a = ShaderAsm::new(profile);
    a.dcl_ps_texcoord(0, MASK_ALL);
    a.dcl_ps_texcoord(1, MASK_ALL);
    let t0 = a.ps_in(0);
    let t1 = a.ps_in(1);
    // Discard when s*s - t > 0  <=>  t - s*s < 0
    a.mad(rd(0, MASK_ALL), t0.x().neg(), t0.x(), t0.y());
    a.texkill(r(0));
    a.mov(o_c0(), t1);
    a.finish()
}

/// Anti-aliased solid underline pixel shader (`ps_2_0` / `ps_3_0`).
pub(crate) fn build_ps_underline(profile: ShaderProfile) -> Vec<u32> {
    let mut a = ShaderAsm::new(profile);
    a.dcl_ps_texcoord(0, MASK_ALL);
    a.dcl_ps_texcoord(1, MASK_ALL);
    a.dcl_ps_texcoord(2, MASK_ALL);
    a.dcl_ps_texcoord(5, MASK_ALL);
    a.def(30, 0.5, 0.0, 1.0, 0.0);
    let t0 = a.ps_in(0);
    let t1 = a.ps_in(1);
    let t2 = a.ps_in(2);
    let t5 = a.ps_in(5); // x = half_thickness
    a.sub(rd(0, MASK_X), t0.y(), c(30).x());
    a.mul(rd(0, MASK_X), r(0).x().abs(), t1.w());
    a.sub(rd(0, MASK_X), r(0).x(), t5.x());
    a.sub(rd(0, MASK_Y).sat(), c(30).x(), r(0).x());
    a.mov(rd(1, MASK_XYZ), t2);
    a.mul(rd(1, MASK_W).sat(), t2.w(), r(0).y());
    a.mov(o_c0(), r(1));
    a.finish()
}

/// Monochrome glyph/icon sprite (`s0` = `D3DFMT_A8` or `A8R8G8B8` alpha).
pub(crate) fn build_ps_mono_sprite(profile: ShaderProfile) -> Vec<u32> {
    let mut a = ShaderAsm::new(profile);
    a.dcl_ps_texcoord(1, MASK_XY);
    a.dcl_ps_texcoord(2, MASK_ALL);
    a.dcl_2d(0);
    let t1 = a.ps_in(1);
    let t2 = a.ps_in(2);
    a.texld(rd(0, MASK_ALL), t1, s(0));
    a.mov(rd(1, MASK_XYZ), t2);
    a.mul(rd(1, MASK_W).sat(), t2.w(), r(0).w());
    a.mov(o_c0(), r(1));
    a.finish()
}

/// 2-pass LCD ClearType subpixel text blend without dual-source blending:
/// Pass 1 (`ZERO, INVSRCCOLOR`): outputs `(mask.rgb * alpha, 1.0)`.
pub(crate) fn build_ps_subpixel_p1(profile: ShaderProfile) -> Vec<u32> {
    let mut a = ShaderAsm::new(profile);
    a.dcl_ps_texcoord(1, MASK_XY);
    a.dcl_ps_texcoord(2, MASK_ALL);
    a.dcl_2d(0);
    a.def(30, 1.0, 0.0, 0.0, 0.0);
    let t1 = a.ps_in(1);
    let t2 = a.ps_in(2);
    a.texld(rd(0, MASK_ALL), t1, s(0));
    a.mul(rd(1, MASK_XYZ).sat(), r(0), t2.w());
    a.mov(rd(1, MASK_W), c(30).x());
    a.mov(o_c0(), r(1));
    a.finish()
}

/// Pass 2 (`ONE, ONE`): outputs `(color.rgb * mask.rgb * alpha, 0.0)`.
pub(crate) fn build_ps_subpixel_p2(profile: ShaderProfile) -> Vec<u32> {
    let mut a = ShaderAsm::new(profile);
    a.dcl_ps_texcoord(1, MASK_XY);
    a.dcl_ps_texcoord(2, MASK_ALL);
    a.dcl_2d(0);
    a.def(30, 0.0, 0.0, 0.0, 0.0);
    let t1 = a.ps_in(1);
    let t2 = a.ps_in(2);
    a.texld(rd(0, MASK_ALL), t1, s(0));
    a.mul(rd(1, MASK_XYZ), r(0), t2);
    a.mul(rd(1, MASK_XYZ).sat(), r(1), t2.w());
    a.mov(rd(1, MASK_W), c(30).x());
    a.mov(o_c0(), r(1));
    a.finish()
}

/// Polychrome sprite (images, emoji, Canvas2D) with optional rounded corners & grayscale.
pub(crate) fn build_ps_poly_sprite(profile: ShaderProfile) -> Vec<u32> {
    let mut a = ShaderAsm::new(profile);
    for slot in [0, 1, 2, 4, 5] {
        a.dcl_ps_texcoord(slot, MASK_ALL);
    }
    a.dcl_2d(0);
    a.def(30, 0.5, 0.0, 1.0, 1e-4);
    a.def(31, 0.2126, 0.7152, 0.0722, 0.0);
    let t0 = a.ps_in(0);
    let t1 = a.ps_in(1);
    let t2 = a.ps_in(2);
    let t4 = a.ps_in(4);
    let t5 = a.ps_in(5); // x = grayscale flag

    a.texld(rd(6, MASK_ALL), t1, s(0));
    emit_rounded_rect_sdf(&mut a, t0, t1, t4, c(30), 5);
    a.sub(rd(5, MASK_Y).sat(), c(30).x(), r(5).x());

    a.dp3(rd(7, MASK_X), r(6), c(31));
    a.lrp(rd(6, MASK_XYZ), t5.x(), r(7).x(), r(6));
    a.mul(rd(6, MASK_W), r(6).w(), t2.w());
    a.mul(rd(6, MASK_W).sat(), r(6).w(), r(5).y());
    a.mov(o_c0(), r(6));
    a.finish()
}
