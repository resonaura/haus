/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! `haus.liquid-glass.v1` for Direct3D 9 **Shader Model 3.0** (`ps_3_0`).
//!
//! Faithful port of `liquid-glass.wgsl`: exact continuous-corner superellipse SDF,
//! Hermite Snell bevel displacement (A&S `asin`, 4-term `tan`), 8-Rooks stratified
//! sub-pixel RGB chromatic dispersion inside the bevel, flat-interior 1-tap early-out,
//! Rec.709 saturation, tint, dual-band native rim with both vibrancy matrices,
//! specular hairline/edge/dark-rim Gaussians, and screen-space dither.
//!
//! Documented deviations from the WGSL reference (all verified against the
//! `gpui_soft` CPU kernel in `vm_tests`): the bevel displacement is evaluated at
//! `inside` and `inside + 0.5` and linearised across the 8 sub-pixel taps (first-order
//! Taylor over < 0.5 px), and the edge normal is the analytic gradient rather than the
//! 4-tap central difference (identical except within 0.75 px of a corner seam).
//!
//! Constant contract (`uniforms::pack_liquid_glass_sm30`):
//! - `c0 = (explicit_radius, bevel, ior, refraction)`, `c1 = (dispersion, saturation, specular, edge_highlight)`
//! - `c2 = (darkened_edge, native_rim, tint_opacity, is_dark)`, `c3 = (1/mag, 1/z_r, 1/log_w, 1/log_h)`
//! - `c4 = tint`, `c9 = (log_w, log_h, scale, opacity)`, `c10 = (tl, tr, br, bl)` logical radii
//! - `c11 = backdrop rect (u0, v0, du, dv)`, `c12 = (edge_amount, zoom, refr_sign, z_r)`
//! - `c13 = (refr_sign*3.8*dispersion, zoom*0.08*dispersion, 1/ior, scale/1.6)`

#![allow(dead_code)]

use super::asm::{
    CMP_LT, MASK_W, MASK_X, MASK_XY, MASK_XYZ, MASK_Y, MASK_Z, ShaderAsm, ShaderProfile, c,
    o_c0, r, rd, s, swiz,
};
use super::shaders_shape::{def_shape_constants, emit_asin, emit_glass_shape_sm30};

const ROOK_OFFSETS_8: [[f32; 2]; 8] = [
    [-0.4375, -0.1875],
    [-0.3125, 0.3125],
    [-0.1875, -0.4375],
    [-0.0625, 0.0625],
    [0.0625, -0.3125],
    [0.1875, 0.4375],
    [0.3125, -0.0625],
    [0.4375, 0.1875],
];

/// Emits `haus_bevel_disp(inside, z_r, ior)` into `out`. Uses `r[t]` (xyzw) and `r[t+1]` (xyz).
fn emit_bevel_disp(a: &mut ShaderAsm, inside: super::asm::Src, out: super::asm::Dst, t: u32) {
    // u = sat(1 - inside / z_r); u_smooth = u*u*(3 - 2u)
    a.mad(rd(t, MASK_X).sat(), inside.neg(), c(3).y(), c(20).z());
    a.mad(rd(t, MASK_Y), r(t).x(), c(22).y(), c(22).x());
    a.mul(rd(t, MASK_Z), r(t).x(), r(t).x());
    a.mul(rd(t, MASK_X), r(t).z(), r(t).y());
    // meniscus = smoothstep(0, 2.8, inside)
    a.mul(rd(t, MASK_Y).sat(), inside, c(22).z());
    a.mad(rd(t, MASK_Z), r(t).y(), c(22).y(), c(22).x());
    a.mul(rd(t, MASK_W), r(t).y(), r(t).y());
    a.mul(rd(t, MASK_W), r(t).w(), r(t).z());
    // sin_i = u_smooth * 0.86; sin_t = sin_i / ior
    a.mul(rd(t, MASK_X), r(t).x(), c(22).w());
    a.mul(rd(t, MASK_Y), r(t).x(), c(13).z());
    emit_asin(a, rd(t, MASK_Z), r(t).x(), t + 1);
    emit_asin(a, rd(t, MASK_Y), r(t).y(), t + 1);
    a.sub(rd(t, MASK_X), r(t).z(), r(t).y());
    // tan(d) = d (1 + d^2 (1/3 + d^2 (2/15 + 17/315 d^2)))
    a.mul(rd(t, MASK_Z), r(t).x(), r(t).x());
    a.mad(rd(t, MASK_Y), r(t).z(), c(33).w(), c(33).z());
    a.mad(rd(t, MASK_Y), r(t).y(), r(t).z(), c(33).y());
    a.mad(rd(t, MASK_Y), r(t).y(), r(t).z(), c(20).z());
    a.mul(rd(t, MASK_X), r(t).x(), r(t).y());
    a.mul(rd(t, MASK_X), r(t).x(), c(23).w());
    a.mul(out, r(t).x(), r(t).w());
}

/// Samples R, G, B from `s0` at `base +/- chroma` (element-pixel space) into `r[out].xyz`.
fn emit_sample_rgb(a: &mut ShaderAsm, base: u32, chroma: u32, uv: u32, out: u32) {
    let inv = c(3).swz(swiz(2, 3, 2, 3));
    let rect_size = c(11).swz(swiz(2, 3, 2, 3));
    a.add(rd(uv, MASK_XY), r(base), r(chroma));
    a.mul(rd(uv, MASK_XY).sat(), r(uv), inv);
    a.mad(rd(uv, MASK_XY), r(uv), rect_size, c(11));
    a.texld(rd(out, MASK_X), r(uv), s(0));
    a.mul(rd(uv, MASK_XY).sat(), r(base), inv);
    a.mad(rd(uv, MASK_XY), r(uv), rect_size, c(11));
    a.texld(rd(out, MASK_Y), r(uv), s(0));
    a.sub(rd(uv, MASK_XY), r(base), r(chroma));
    a.mul(rd(uv, MASK_XY).sat(), r(uv), inv);
    a.mad(rd(uv, MASK_XY), r(uv), rect_size, c(11));
    a.texld(rd(out, MASK_Z), r(uv), s(0));
}

fn def_glass_constants(a: &mut ShaderAsm) {
    def_shape_constants(a);
    a.def(22, 3.0, -2.0, 1.0 / 2.8, 0.86);
    a.def(23, 0.0, 0.0, 0.88, 1.32);
    a.def(25, 0.2126, 0.7152, 0.0722, 0.12);
    a.def(26, 0.0472517, 1.049598, 0.5484452, 2.2145705);
    a.def(27, 0.75, 8.0, 0.125, 11.333333);
    a.def(28, 1.09375, -0.357666015625, -0.0360107421875, 0.0);
    a.def(29, -0.1063232421875, 0.84228515625, -0.036102294921875, 0.0);
    a.def(30, -0.10638427734375, -0.357421875, 1.1640625, 1.0 / 255.0);
    a.def(31, 0.06711056, 0.00583715, 52.9829189, 0.70710678);
    a.def(35, 1.2626953125, -0.238525390625, -0.0240020751953125, 0.0);
    a.def(36, -0.07080078125, 1.0947265625, -0.0240936279296875, 0.0);
    a.def(37, -0.0709228515625, -0.23828125, 1.3095703125, 0.0);
    a.def(38, 0.25, 0.199951171875, -0.75, 1.0);
    a.def(39, 0.85, 0.65, 0.45, 0.0);
    a.def(40, 0.857945, 1.091930, 3.431780, 0.0);
    a.def(41, 0.35, 0.15, 0.25, 0.18);
    a.def(42, 0.42, 0.15, 0.65, 0.95);
    for pair in 0..4usize {
        let (o0, o1) = (ROOK_OFFSETS_8[pair * 2], ROOK_OFFSETS_8[pair * 2 + 1]);
        a.def(16 + pair as u32, o0[0], o0[1], o1[0], o1[1]);
    }
}

pub(crate) fn build_ps_liquid_glass_sm30() -> Vec<u32> {
    let mut a = ShaderAsm::new(ShaderProfile::Ps30);
    a.dcl_ps_texcoord(0, super::asm::MASK_ALL);
    a.dcl_2d(0);
    def_glass_constants(&mut a);
    let v0 = a.ps_in(0);

    // p = (uv - 0.5) * size, half = size / 2, quadrant / explicit corner radius -> r2.x
    a.sub(rd(0, MASK_XY), v0, c(20).x());
    a.mul(rd(0, MASK_XY), r(0), c(9));
    a.mul(rd(1, MASK_XY), c(9), c(20).x());
    a.cmp(rd(2, MASK_XY), r(0).y(), c(10).swz(swiz(3, 2, 0, 0)), c(10).swz(swiz(0, 1, 0, 0)));
    a.cmp(rd(2, MASK_X), r(0).x(), r(2).y(), r(2).x());
    a.sub(rd(2, MASK_Z), c(0).x(), c(20).w());
    a.cmp(rd(2, MASK_X), r(2).z(), c(0).x(), r(2).x());

    emit_glass_shape_sm30(&mut a, 0, 1, r(2).x(), 4);
    a.mov(rd(6, MASK_X), r(4).x().neg()); // inside
    a.mad(rd(6, MASK_Y).sat(), r(4).x().neg(), c(13).w(), c(20).x()); // aa_mask
    a.mov(rd(7, MASK_XY), r(4).swz(swiz(1, 2, 2, 2))); // n_edge

    // n_out = normalize(n_edge * 0.88 + normalize(clamp(p / half, -1, 1)) * 0.12)
    a.rcp(rd(8, MASK_Z), r(1).x());
    a.rcp(rd(8, MASK_W), r(1).y());
    a.mul(rd(8, MASK_XY), r(0), r(8).swz(swiz(2, 3, 2, 3)));
    a.max(rd(8, MASK_XY), r(8), c(20).z().neg());
    a.min(rd(8, MASK_XY), r(8), c(20).z());
    a.dp2add(rd(9, MASK_Z), r(8), r(8), c(20).w());
    a.rsq(rd(9, MASK_Z), r(9).z());
    a.mul(rd(8, MASK_XY), r(8), r(9).z());
    a.mul(rd(8, MASK_XY), r(8), c(25).w());
    a.mad(rd(8, MASK_XY), r(7), c(23).z(), r(8));
    a.dp2add(rd(9, MASK_Z), r(8), r(8), c(20).w());
    a.rsq(rd(9, MASK_Z), r(9).z());
    a.mul(rd(8, MASK_XY), r(8), r(9).z());

    // disp0 = disp(inside), disp1 = disp(inside + 0.5); dd = d(disp)/d(inside)
    a.add(rd(18, MASK_X), r(6).x(), c(20).x());
    emit_bevel_disp(&mut a, r(6).x(), rd(12, MASK_X), 13);
    emit_bevel_disp(&mut a, r(18).x(), rd(12, MASK_Y), 13);
    a.sub(rd(12, MASK_Z), r(12).y(), r(12).x());
    a.add(rd(12, MASK_Z), r(12).z(), r(12).z());

    a.add(rd(9, MASK_X), c(12).w(), c(20).z());
    a.mov(rd(10, MASK_XYZ), c(20).y());
    a.if_cmp(CMP_LT, r(6).x(), r(9).x());
    for i in 0..8usize {
        let creg = 16 + (i / 2) as u32;
        let sub = c(creg).swz(if i % 2 == 0 { swiz(0, 1, 0, 1) } else { swiz(2, 3, 2, 3) });
        a.dp2add(rd(13, MASK_X), sub, r(7), c(20).y());
        a.mad(rd(13, MASK_Y), r(13).x().neg(), r(12).z(), r(12).x());
        a.max(rd(13, MASK_Y), r(13).y(), c(20).y());
        a.add(rd(11, MASK_XY), r(0), sub);
        a.mad(rd(14, MASK_XY), r(11), c(3).x(), r(1));
        a.mul(rd(13, MASK_Z), r(13).y(), c(12).x());
        a.mad(rd(14, MASK_XY), r(8).neg(), r(13).z(), r(14));
        a.mul(rd(13, MASK_W), r(13).y(), c(13).x());
        a.mul(rd(15, MASK_XY), r(11).neg(), c(13).y());
        a.mad(rd(15, MASK_XY), r(8).neg(), r(13).w(), r(15));
        emit_sample_rgb(&mut a, 14, 15, 16, 17);
        a.add(rd(10, MASK_XYZ), r(10), r(17));
    }
    a.mul(rd(10, MASK_XYZ), r(10), c(27).z());
    a.else_();
    a.mad(rd(14, MASK_XY), r(0), c(3).x(), r(1));
    a.mul(rd(15, MASK_XY), r(0).neg(), c(13).y());
    emit_sample_rgb(&mut a, 14, 15, 16, 17);
    a.mov(rd(10, MASK_XYZ), r(17));
    a.endif();

    // saturation (Rec.709) and tint
    a.dp3(rd(11, MASK_X), r(10), c(25));
    a.lrp(rd(10, MASK_XYZ), c(1).y(), r(10), r(11).x());
    a.lrp(rd(10, MASK_XYZ), c(2).z(), c(4), r(10));

    // Gaussians: dark_rim (12.x), edge_rim (12.y), hairline (12.z)
    a.max(rd(11, MASK_X), r(6).x(), c(20).y());
    a.sub(rd(12, MASK_XYZ), r(11).x(), c(39));
    a.mul(rd(12, MASK_XYZ), r(12), c(40));
    a.mul(rd(12, MASK_XYZ), r(12), r(12));
    a.exp(rd(12, MASK_X), r(12).x().neg());
    a.exp(rd(12, MASK_Y), r(12).y().neg());
    a.exp(rd(12, MASK_Z), r(12).z().neg());
    a.mul(rd(13, MASK_X), r(12).x(), c(2).x());
    a.sub(rd(13, MASK_X), c(20).z(), r(13).x());
    a.mul(rd(18, MASK_XYZ), r(10), r(13).x()); // fin = col * (1 - dark_rim)

    a.if_cmp(super::asm::CMP_GT, c(2).y(), c(20).x());
    emit_native_rim(&mut a);
    a.else_();
    emit_specular(&mut a);
    a.endif();

    // dither: (interleaved_noise(floor(frag)) - 0.5) / 255
    a.frc(rd(15, MASK_XY), v0.swz(swiz(2, 3, 3, 3)));
    a.sub(rd(15, MASK_XY), v0.swz(swiz(2, 3, 3, 3)), r(15));
    a.dp2add(rd(15, MASK_Z), r(15), c(31), c(20).y());
    a.frc(rd(15, MASK_Z), r(15).z());
    a.mul(rd(15, MASK_Z), r(15).z(), c(31).z());
    a.frc(rd(15, MASK_Z), r(15).z());
    a.sub(rd(15, MASK_Z), r(15).z(), c(20).x());
    a.mul(rd(15, MASK_Z), r(15).z(), c(30).w());
    a.add(rd(18, MASK_XYZ).sat(), r(18), r(15).z());
    a.mul(rd(18, MASK_W).sat(), r(6).y(), c(9).w());
    a.mov(o_c0(), r(18));
    a.finish()
}

/// `haus_glass_rim` dual-band intensity + `haus_glass_rim_composite` on `r18.xyz` (edge_dist = `r11.x`).
fn emit_native_rim(a: &mut ShaderAsm) {
    let dist = r(11).x();
    a.sub(rd(13, MASK_X), r(7).y().abs(), c(26).x());
    a.mul(rd(13, MASK_X).sat(), r(13).x(), c(26).y());
    a.sub(rd(13, MASK_Y), r(7).y().abs(), c(26).z());
    a.mul(rd(13, MASK_Y).sat(), r(13).y(), c(26).w());
    a.mad(rd(13, MASK_Z).sat(), dist, c(9).z(), c(20).x());
    a.sub(rd(14, MASK_X), c(20).z(), dist);
    a.mad(rd(14, MASK_X).sat(), r(14).x(), c(9).z(), c(20).x());
    a.sub(rd(14, MASK_Y), c(27).y(), dist);
    a.mad(rd(14, MASK_Y).sat(), r(14).y(), c(9).z(), c(20).x());
    // band 1: height 1, curvature 0.75, amount 0.5
    a.mov(rd(14, MASK_Z).sat(), dist);
    a.sub(rd(14, MASK_W), c(20).z(), r(14).z());
    a.sub(rd(15, MASK_X), r(14).z(), c(20).z());
    a.cmp(rd(15, MASK_X), r(15).x(), c(20).y(), c(20).z());
    a.lrp(rd(15, MASK_X), c(27).x(), r(14).w(), r(15).x());
    a.mul(rd(15, MASK_X), r(15).x(), r(13).z());
    a.mul(rd(15, MASK_X), r(15).x(), r(14).x());
    a.mul(rd(15, MASK_X), r(15).x(), r(13).x());
    // band 2: height 8, curvature 1, amount 0.075
    a.mul(rd(14, MASK_Z).sat(), dist, c(27).z());
    a.sub(rd(14, MASK_W), c(20).z(), r(14).z());
    a.mul(rd(14, MASK_W), r(14).w(), r(13).z());
    a.mul(rd(14, MASK_W), r(14).w(), r(14).y());
    a.mul(rd(14, MASK_W), r(14).w(), r(13).y());
    a.sub(rd(14, MASK_Z), c(20).z(), r(14).w());
    a.mad(rd(14, MASK_Z), r(14).z(), c(27).w(), c(20).z());
    a.max(rd(14, MASK_Z), r(14).z(), c(20).w());
    a.rcp(rd(14, MASK_Z), r(14).z());
    a.mul(rd(14, MASK_W), r(14).w(), r(14).z());
    a.add(rd(15, MASK_Y), r(15).x(), r(14).w()); // rim intensity
    // composite: mix(material, clamp(mix(light, dark, is_dark), -0.75, 1), rim)
    a.dp3(rd(16, MASK_X), r(18), c(28));
    a.dp3(rd(16, MASK_Y), r(18), c(29));
    a.dp3(rd(16, MASK_Z), r(18), c(30));
    a.dp3(rd(17, MASK_X), r(18), c(35));
    a.dp3(rd(17, MASK_Y), r(18), c(36));
    a.dp3(rd(17, MASK_Z), r(18), c(37));
    a.add(rd(16, MASK_XYZ), r(16), c(38).x());
    a.add(rd(17, MASK_XYZ), r(17), c(38).y());
    a.lrp(rd(16, MASK_XYZ), c(2).w(), r(16), r(17));
    a.max(rd(16, MASK_XYZ), r(16), c(38).z());
    a.min(rd(16, MASK_XYZ), r(16), c(38).w());
    a.lrp(rd(18, MASK_XYZ), r(15).y(), r(16), r(18));
}

/// Specular hairline + edge rim: `fin += (1 - col) * min(total_hl + edge_rim, 0.95)`.
fn emit_specular(a: &mut ShaderAsm) {
    a.add(rd(13, MASK_X), r(8).x(), r(8).y());
    a.mad(rd(13, MASK_Y).sat(), r(13).x(), c(31).w().neg(), c(41).x()); // a_key
    a.mad(rd(13, MASK_Z).sat(), r(13).x(), c(31).w(), c(41).y());
    a.mul(rd(13, MASK_Z), r(13).z(), c(41).z()); // a_fill
    a.mul(rd(13, MASK_W), r(13).y(), c(42).x());
    a.mad(rd(13, MASK_W), r(13).z(), c(42).y(), r(13).w());
    a.mul(rd(13, MASK_W), r(13).w(), r(12).z());
    a.mul(rd(13, MASK_W), r(13).w(), c(1).z()); // total_hl
    a.mul(rd(14, MASK_X), r(13).y(), c(42).z());
    a.mad(rd(14, MASK_X), r(13).z(), c(41).z(), r(14).x());
    a.add(rd(14, MASK_X), r(14).x(), c(41).w());
    a.mul(rd(14, MASK_X), r(14).x(), r(12).y());
    a.mul(rd(14, MASK_X), r(14).x(), c(1).w()); // edge_rim
    a.add(rd(13, MASK_W), r(13).w(), r(14).x());
    a.min(rd(13, MASK_W), r(13).w(), c(42).w());
    a.sub(rd(14, MASK_XYZ), c(20).z(), r(10));
    a.mad(rd(18, MASK_XYZ), r(14), r(13).w(), r(18));
}
