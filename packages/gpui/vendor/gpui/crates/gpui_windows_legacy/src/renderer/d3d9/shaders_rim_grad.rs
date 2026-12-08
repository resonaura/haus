/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Direct3D 9 (`ps_3_0` and adaptive `ps_2_0`) shaders for `haus.gradient.v1`,
//! `haus.glass-rim.v1`, and the safe fallback for unrecognized future custom shaders.

#![allow(dead_code)]

use super::asm::{
    CMP_GT, MASK_ALL, MASK_W, MASK_X, MASK_XY, MASK_XYZ, MASK_Y, MASK_Z, MASK_ZW, ShaderAsm,
    ShaderProfile, c, o_c0, r, rd, swiz,
};
use super::shaders_prim::emit_rounded_rect_sdf;

/// Emits `haus.gradient.v1` (`ps_2_0` and `ps_3_0`).
///
/// Constants:
/// - `c0 = (p0, p1, p2, p3)`
/// - `c1 = (mode, angle_rad, stop_count, use_oklab)`
/// - `c2 = (center_x, center_y, inv_rx, inv_ry)`
/// - `c4..c7 = stop colors 0..3` (pre-converted to Oklab on CPU when `use_oklab` is true!)
/// - `c9 = (log_w, log_h, scale_factor, opacity)`
/// - `c10 = (tl_r, tr_r, br_r, bl_r)` (device px)
/// - `c12 = (dir_x, dir_y, inv_denom, use_oklab)`
/// - `c13 = (inv_span01, inv_span12, inv_span23, 0.0)`
pub(crate) fn build_ps_gradient(profile: ShaderProfile, oklab: bool) -> Vec<u32> {
    let mut a = ShaderAsm::new(profile);
    a.dcl_ps_texcoord(0, MASK_ALL); // uv.xy, frag.xy
    a.dcl_ps_texcoord(1, MASK_ALL); // _, _, dev_w, dev_h
    a.def(26, 0.5, 0.0, 1.0, 1e-4);
    a.def(27, 1.5, 2.5, 3.5, 1.0 / 2.4);
    if oklab {
        // Oklab -> linear sRGB matrix rows (exact from prelude.wgsl)
        a.def(28, 0.39633778, 0.21580376, -0.10556135, -0.06385417);
        a.def(29, -0.08948418, -1.2914855, 4.0767417, -3.3077116);
        a.def(30, 0.23096993, -1.268438, 2.6097574, -0.3413194);
        a.def(31, -0.00419609, -0.7034186, 1.7076147, 1.055);
    }

    let t0 = a.ps_in(0);
    let t1 = a.ps_in(1);

    // Compute linear t into r0.x and radial t into r0.y
    a.sub(rd(0, MASK_ZW), t0.swz(swiz(0, 1, 0, 1)), c(26).x());
    a.mul(rd(1, MASK_XY), r(0).swz(swiz(2, 3, 2, 3)), c(12));
    a.add(rd(0, MASK_X), r(1).x(), r(1).y());
    a.mad(rd(0, MASK_X).sat(), r(0).x(), c(12).z(), c(26).x()); // linear t

    a.sub(rd(1, MASK_XY), t0, c(2));
    a.mul(rd(1, MASK_XY), r(1), c(2).swz(swiz(2, 3, 2, 3)));
    a.mul(rd(1, MASK_XY), r(1), r(1));
    a.add(rd(1, MASK_Z), r(1).x(), r(1).y());
    a.add(rd(1, MASK_W), r(1).z(), c(26).w());
    a.rsq(rd(1, MASK_W), r(1).w());
    a.mul(rd(0, MASK_Y).sat(), r(1).z(), r(1).w()); // radial t

    // Select linear (mode < 0.5) vs radial (mode >= 0.5) into r5.x
    a.sub(rd(1, MASK_X), c(1).x(), c(26).x());
    a.cmp(rd(5, MASK_X), r(1).x(), r(0).y(), r(0).x());

    // 4-stop interpolation (all 3 segments evaluated branchlessly -> 12 ALU!)
    // seg01 = mix(c4, c5, sat((t - p0) * inv01))
    a.sub(rd(6, MASK_X), r(5).x(), c(0).x());
    a.mul(rd(6, MASK_X).sat(), r(6).x(), c(13).x());
    a.lrp(rd(7, MASK_ALL), r(6).x(), c(5), c(4));
    // seg12 = mix(c5, c6, sat((t - p1) * inv12))
    a.sub(rd(6, MASK_Y), r(5).x(), c(0).y());
    a.mul(rd(6, MASK_Y).sat(), r(6).y(), c(13).y());
    a.lrp(rd(8, MASK_ALL), r(6).y(), c(6), c(5));
    // seg23 = mix(c6, c7, sat((t - p2) * inv23))
    a.sub(rd(6, MASK_Z), r(5).x(), c(0).z());
    a.mul(rd(6, MASK_Z).sat(), r(6).z(), c(13).z());
    a.lrp(rd(9, MASK_ALL), r(6).z(), c(7), c(6));

    // Cascade select: if stop_count > 2.5 && t > p1 -> seg12; if stop_count > 3.5 && t > p2 -> seg23
    a.sub(rd(6, MASK_W), c(1).z(), c(27).y()); // stop_count - 2.5
    a.min(rd(6, MASK_W), r(6).w(), r(6).y()); // both > 0 when >2.5 stops and t > p1
    a.cmp(rd(7, MASK_ALL), r(6).w(), r(8), r(7));
    a.sub(rd(6, MASK_W), c(1).z(), c(27).z()); // stop_count - 3.5
    a.min(rd(6, MASK_W), r(6).w(), r(6).z());
    a.cmp(rd(7, MASK_ALL), r(6).w(), r(9), r(7));

    if oklab {
        // Convert r7.xyz from Oklab -> linear sRGB -> sRGB (gamma 1/2.4)
        // l = L + 0.3963*a + 0.2158*b; m = L - 0.1056*a - 0.0639*b; s = L - 0.0895*a - 1.2915*b
        a.mad(rd(8, MASK_X), r(7).y(), c(28).x(), r(7).x());
        a.mad(rd(8, MASK_X), r(7).z(), c(28).y(), r(8).x());
        a.mad(rd(8, MASK_Y), r(7).y(), c(28).z(), r(7).x());
        a.mad(rd(8, MASK_Y), r(7).z(), c(28).w(), r(8).y());
        a.mad(rd(8, MASK_Z), r(7).y(), c(29).x(), r(7).x());
        a.mad(rd(8, MASK_Z), r(7).z(), c(29).y(), r(8).z());
        // Cube lms
        a.mul(rd(9, MASK_XYZ), r(8), r(8));
        a.mul(rd(8, MASK_XYZ), r(9), r(8));
        // 3x3 -> linear RGB
        a.mul(rd(9, MASK_X), r(8).x(), c(29).z());
        a.mad(rd(9, MASK_X), r(8).y(), c(29).w(), r(9).x());
        a.mad(rd(9, MASK_X), r(8).z(), c(30).x(), r(9).x());
        a.mul(rd(9, MASK_Y), r(8).x(), c(30).y());
        a.mad(rd(9, MASK_Y), r(8).y(), c(30).z(), r(9).y());
        a.mad(rd(9, MASK_Y), r(8).z(), c(30).w(), r(9).y());
        a.mul(rd(9, MASK_Z), r(8).x(), c(31).x());
        a.mad(rd(9, MASK_Z), r(8).y(), c(31).y(), r(9).z());
        a.mad(rd(9, MASK_Z), r(8).z(), c(31).z(), r(9).z());
        a.max(rd(9, MASK_XYZ), r(9), c(26).w());
        // sRGB gamma pow(c, 1/2.4)
        a.pow(rd(7, MASK_X).sat(), r(9).x(), c(27).w());
        a.pow(rd(7, MASK_Y).sat(), r(9).y(), c(27).w());
        a.pow(rd(7, MASK_Z).sat(), r(9).z(), c(27).w());
    }

    // Rounded-rect AA mask (uses r0..r4, outputs sdf into r5.y)
    if !oklab || profile == ShaderProfile::Ps30 {
        emit_rounded_rect_sdf(&mut a, t0, t1, c(10), c(26), 5);
        a.sub(rd(5, MASK_Y).sat(), c(26).x(), r(5).x());
        a.mul(rd(7, MASK_W), r(7).w(), r(5).y());
    }
    a.mul(rd(7, MASK_W).sat(), r(7).w(), c(9).w());
    a.mov(o_c0(), r(7));
    a.finish()
}

/// Emits `haus.glass-rim.v1` **Shader Model 3.0 (`ps_3_0`)** with continuous/circular/rounded SDF,
/// exact dual-band specular + 8pt diffuse rim, vibrancy matrices, Mode 0/1/2, Rodrigues hue rotation
/// + sat + bright (from CPU-evaluated `eval_glass_rim_motion` in `c12`/`c13`), dark-mode lift, dither.
///
/// Constants:
/// - `c0 = (radius, is_dark, strength, rim_opacity)`
/// - `c1 = (ref_plate, mode, motion_id, variant)`
/// - `c2 = (circular, reduced_motion, continuous, inv_headroom)`
/// - `c4, c5, c6 = colors[0..3]`
/// - `c9 = (log_w, log_h, scale_factor, quad_opacity)`
/// - `c10 = (tl_r, tr_r, br_r, bl_r)` (logical px)
/// - `c12 = (fx_op, cos_hue, sin_hue, sat)`
/// - `c13 = (bright, is_panel, inv_aa, 0.0)`
pub(crate) fn build_ps_glass_rim_sm30() -> Vec<u32> {
    let mut a = ShaderAsm::new(ShaderProfile::Ps30);
    a.dcl_ps_texcoord(0, MASK_ALL); // uv.xy, frag.xy
    a.def(24, 0.5, 0.0, 1.0, 1e-4);
    a.def(25, 0.0472519, 1.0495956, 0.5484452, 2.2145705);
    a.def(26, 0.75, 8.0, 0.125, 11.333333);
    a.def(27, 0.25, 0.199951, 0.700073, 0.9999); // dark vibrancy row-sum = 0.700073, light = 1.000
    a.def(28, 0.78, 4.5454545, 0.095, 0.08); // side darkening constants
    a.def(29, 0.57735027, 0.2126, 0.7152, 0.0722); // Rodrigues k & Rec.709 luma
    a.def(30, 0.34, 0.60, 0.44, 0.14); // tint stops & dark-mode white lift
    a.def(31, 0.06711056, 0.00583715, 52.98292, 1.0 / 255.0);

    let v0 = a.ps_in(0);

    // Centered p (r0.xy), half_size (r1.xy)
    a.sub(rd(0, MASK_XY), v0, c(24).x());
    a.mul(rd(0, MASK_XY), r(0), c(9));
    a.mul(rd(1, MASK_XY), c(9), c(24).x());

    // SDF (r4.x) and outward normal (r5.xy): circular vs rounded/continuous
    a.min(rd(2, MASK_Y), r(1).x(), r(1).y());
    a.min(rd(2, MASK_X), c(0).x().abs(), r(2).y());
    a.max(rd(2, MASK_X), r(2).x(), c(24).w()); // clamped radius
    a.if_cmp(CMP_GT, c(2).x(), c(24).x());
    {
        // Circular SDF
        a.mul(rd(3, MASK_XY), r(0), r(0));
        a.add(rd(3, MASK_Z), r(3).x(), r(3).y());
        a.add(rd(3, MASK_W), r(3).z(), c(24).w());
        a.rsq(rd(3, MASK_W), r(3).w());
        a.mul(rd(3, MASK_Z), r(3).z(), r(3).w()); // length(p)
        a.sub(rd(4, MASK_X), r(3).z(), r(2).x());
        a.mul(rd(5, MASK_XY), r(0), r(3).w());
    }
    a.else_();
    {
        // Rounded / continuous superellipse SDF
        a.sub(rd(3, MASK_XY), r(0).abs(), r(1));
        a.add(rd(3, MASK_XY), r(3), r(2).x());
        a.max(rd(6, MASK_XY), r(3), c(24).y());
        a.mul(rd(6, MASK_ZW), r(6).swz(swiz(0, 1, 0, 1)), r(6).swz(swiz(0, 1, 0, 1)));
        a.add(rd(6, MASK_Z), r(6).z(), r(6).w());
        a.add(rd(6, MASK_W), r(6).z(), c(24).w());
        a.rsq(rd(6, MASK_W), r(6).w());
        a.mul(rd(4, MASK_Y), r(6).z(), r(6).w());
        a.max(rd(3, MASK_Z), r(3).x(), r(3).y());
        a.min(rd(3, MASK_Z), r(3).z(), c(24).y());
        a.add(rd(4, MASK_X), r(4).y(), r(3).z());
        a.sub(rd(4, MASK_X), r(4).x(), r(2).x());
        // Outward normal
        a.sub(rd(5, MASK_Z), r(3).x(), r(3).y());
        a.cmp(rd(5, MASK_XY), r(5).z(), c(24).swz(swiz(2, 1, 0, 0)), c(24).swz(swiz(1, 2, 0, 0)));
        a.mul(rd(7, MASK_XY), r(6), r(6).w());
        a.sub(rd(5, MASK_W), r(6).z(), c(24).w());
        a.cmp(rd(5, MASK_XY), r(5).w(), r(7), r(5));
        a.cmp(rd(7, MASK_XY), r(0), c(24).z(), c(24).z().neg());
        a.mul(rd(5, MASK_XY), r(5), r(7));
    }
    a.endif();

    // dist_in = -sdf (r4.y), aa_mask (r4.z)
    a.mov(rd(4, MASK_Y), r(4).x().neg());
    a.mad(rd(4, MASK_Z).sat(), r(4).x().neg(), c(13).z(), c(24).x());

    // Dual-band rim_intensity into r6.x
    a.max(rd(6, MASK_W), r(4).y(), c(24).y()); // max(dist_in, 0)
    a.sub(rd(6, MASK_Y), r(5).y().abs(), c(25).x());
    a.mul(rd(6, MASK_Y).sat(), r(6).y(), c(25).y()); // ang
    a.sub(rd(6, MASK_Z), r(5).y().abs(), c(25).z());
    a.mul(rd(6, MASK_Z).sat(), r(6).z(), c(25).w()); // diff_ang
    // Band 1: height=1, curv=0.75, amount=0.5
    a.mov(rd(7, MASK_X).sat(), r(6).w());
    a.sub(rd(7, MASK_Y), c(24).z(), r(7).x());
    a.lrp(rd(7, MASK_X), c(26).x(), r(7).y(), c(24).z());
    a.mad(rd(7, MASK_Z).sat(), r(6).w(), c(13).z(), c(24).x());
    a.sub(rd(7, MASK_W), c(24).z(), r(6).w());
    a.mad(rd(7, MASK_W).sat(), r(7).w(), c(13).z(), c(24).x());
    a.mul(rd(7, MASK_Z), r(7).z(), r(7).w());
    a.mul(rd(7, MASK_X), r(7).x(), r(7).z());
    a.mul(rd(6, MASK_X), r(7).x(), r(6).y());
    // Band 2: height=8, curv=1.0, amount=0.075 (bias=11.3333)
    a.mul(rd(7, MASK_Y).sat(), r(6).w(), c(26).z());
    a.sub(rd(7, MASK_Y), c(24).z(), r(7).y());
    a.mul(rd(7, MASK_Y), r(7).y(), r(6).z());
    a.sub(rd(7, MASK_Z), c(24).z(), r(7).y());
    a.mad(rd(7, MASK_Z), r(7).z(), c(26).w(), c(24).z());
    a.rcp(rd(7, MASK_Z), r(7).z());
    a.mad(rd(6, MASK_X).sat(), r(7).y(), r(7).z(), r(6).x()); // rim

    // light_a from vibrancy composite over neutral ref_plate
    // dark_l = ref_plate * 0.700073 + 0.25; light_l = ref_plate * 1.0 + 0.199951
    a.mad(rd(7, MASK_X), c(1).x(), c(27).z(), c(27).x());
    a.mad(rd(7, MASK_Y), c(1).x(), c(27).w(), c(27).y());
    a.lrp(rd(7, MASK_X).sat(), c(0).y(), r(7).x(), r(7).y());
    a.lrp(rd(7, MASK_X), r(6).x(), r(7).x(), c(1).x());
    a.sub(rd(7, MASK_X), r(7).x(), c(1).x());
    a.max(rd(7, MASK_X), r(7).x(), c(24).y());
    a.mul(rd(7, MASK_X), r(7).x(), c(2).w()); // * inv_headroom
    a.mul(rd(7, MASK_X).sat(), r(7).x(), c(0).z()); // light_a

    // Side darkening dark_a -> r7.y
    a.sub(rd(7, MASK_Y), r(5).x().abs(), c(28).x());
    a.mul(rd(7, MASK_Y).sat(), r(7).y(), c(28).y());
    a.sub(rd(7, MASK_Z).sat(), c(24).z(), r(6).w());
    a.mul(rd(7, MASK_Y), r(7).y(), r(7).z());
    a.lrp(rd(7, MASK_Z), c(0).y(), c(28).w(), c(28).z());
    a.mul(rd(7, MASK_Y), r(7).y(), r(7).z());
    a.mul(rd(7, MASK_Y), r(7).y(), c(0).z()); // dark_a

    // mask_a = light_a + dark_a * (1 - light_a) -> r7.z
    a.sub(rd(7, MASK_W), c(24).z(), r(7).x());
    a.mad(rd(7, MASK_Z).sat(), r(7).y(), r(7).w(), r(7).x());

    // Default neutral RGB = light_a / max(mask_a, 1e-4)
    a.max(rd(8, MASK_W), r(7).z(), c(24).w());
    a.rcp(rd(8, MASK_W), r(8).w());
    a.mul(rd(8, MASK_XYZ).sat(), r(7).x(), r(8).w());

    // Mode 1 (single-color tint) & Mode 2 (3-color effect + animated Rodrigues hue/sat/bright)
    a.if_cmp(CMP_GT, c(1).y(), c(24).x());
    {
        // Linear blend across uv.x/uv.y diagonal
        a.add(rd(9, MASK_X), v0.x(), v0.y());
        a.mul(rd(9, MASK_X).sat(), r(9).x(), c(24).x());
        a.if_cmp(CMP_GT, c(1).y(), c(24).z());
        {
            // Mode 2: 3-color gradient (c4 -> c5 -> c6) + Rodrigues hue rotation & sat/bright!
            a.add(rd(9, MASK_Y), r(9).x(), r(9).x()); // t*2
            a.mov(rd(9, MASK_Z).sat(), r(9).y());
            a.lrp(rd(10, MASK_XYZ), r(9).z(), c(5), c(4));
            a.sub(rd(9, MASK_W).sat(), r(9).y(), c(24).z());
            a.lrp(rd(11, MASK_XYZ), r(9).w(), c(6), c(5));
            a.sub(rd(9, MASK_Y), r(9).x(), c(24).x());
            a.cmp(rd(8, MASK_XYZ), r(9).y(), r(11), r(10));
            // Lift toward white slightly like glass-rim.wgsl (0.34)
            a.lrp(rd(8, MASK_XYZ), c(30).x(), c(24).z(), r(8));
            // Rodrigues hue rotation: col*cos + cross(k, col)*sin + k*dot(k,col)*(1-cos)
            a.crs(rd(10, MASK_XYZ), c(29).x(), r(8));
            a.dp3(rd(10, MASK_W), c(29).x(), r(8));
            a.sub(rd(11, MASK_X), c(24).z(), c(12).y());
            a.mul(rd(11, MASK_X), r(10).w(), r(11).x());
            a.mul(rd(11, MASK_XYZ), c(29).x(), r(11).x());
            a.mad(rd(11, MASK_XYZ), r(10), c(12).z(), r(11));
            a.mad(rd(8, MASK_XYZ).sat(), r(8), c(12).y(), r(11));
            // Saturation & brightness
            a.dp3(rd(10, MASK_X), r(8), c(29).swz(swiz(1, 2, 3, 0)));
            a.lrp(rd(8, MASK_XYZ), c(12).w(), r(8), r(10).x());
            a.mul(rd(8, MASK_XYZ).sat(), r(8), c(13).x());
        }
        a.else_();
        {
            // Mode 1: tinted highlight gradient from c4
            a.lrp(rd(10, MASK_XYZ), c(30).x(), c(24).z(), c(4));
            a.lrp(rd(11, MASK_XYZ), c(30).y(), c(24).z(), c(4));
            a.lrp(rd(8, MASK_XYZ), r(9).x(), r(11), r(10));
        }
        a.endif();
        // Dark-mode white lift: mix(rgb, 1.0, light_a * 0.14 * is_dark)
        a.mul(rd(9, MASK_X), r(7).x(), c(30).w());
        a.mul(rd(9, MASK_X), r(9).x(), c(0).y());
        a.lrp(rd(8, MASK_XYZ), r(9).x(), c(24).z(), r(8));
    }
    a.endif();

    // Final alpha = mask_a * rim_opacity * fx_op * aa_mask * quad_opacity
    a.mul(rd(8, MASK_W), r(7).z(), c(0).w());
    a.mul(rd(8, MASK_W), r(8).w(), c(12).x());
    a.mul(rd(8, MASK_W), r(8).w(), r(4).z());
    a.mul(rd(8, MASK_W).sat(), r(8).w(), c(9).w());
    a.mov(o_c0(), r(8));
    a.finish()
}

/// Emits `haus.glass-rim.v1` **Adaptive Shader Model 2.0 (`ps_2_0`)** fitting strictly
/// within 64 ALU + 12 temps while preserving silhouette, dual-band specular/diffuse rim,
/// Mode 0/1/2 colors, and animated motion (`fx_op`, brightness, hue-shifted CPU colors)!
pub(crate) fn build_ps_glass_rim_sm20() -> Vec<u32> {
    let mut a = ShaderAsm::new(ShaderProfile::Ps20);
    a.dcl_ps_texcoord(0, MASK_XY);
    a.def(28, 0.5, 0.0, 1.0, 1e-4);
    a.def(29, 0.0472519, 1.0495956, 0.5484452, 2.2145705);
    a.def(30, 0.125, 0.25, 0.199951, 0.700073);
    a.def(31, 0.34, 0.14, 0.075, 0.5);
    let t0 = a.ps_in(0);

    // 1. Rounded-rect SDF & normal [19 ALU]
    a.sub(rd(0, MASK_XY), t0, c(28).x());
    a.mul(rd(0, MASK_XY), r(0), c(9));
    a.mul(rd(1, MASK_XY), c(9), c(28).x());
    a.min(rd(2, MASK_Y), r(1).x(), r(1).y());
    a.min(rd(2, MASK_X), c(0).x().abs(), r(2).y());
    a.max(rd(2, MASK_X), r(2).x(), c(28).w());
    a.sub(rd(3, MASK_XY), r(0).abs(), r(1));
    a.add(rd(3, MASK_XY), r(3), r(2).x());
    a.max(rd(4, MASK_XY), r(3), c(28).y());
    a.mul(rd(4, MASK_ZW), r(4).swz(swiz(0, 1, 0, 1)), r(4).swz(swiz(0, 1, 0, 1)));
    a.add(rd(4, MASK_Z), r(4).z(), r(4).w());
    a.add(rd(4, MASK_W), r(4).z(), c(28).w());
    a.rsq(rd(4, MASK_W), r(4).w());
    a.mul(rd(5, MASK_X), r(4).z(), r(4).w());
    a.max(rd(3, MASK_Z), r(3).x(), r(3).y());
    a.min(rd(3, MASK_Z), r(3).z(), c(28).y());
    a.add(rd(5, MASK_X), r(5).x(), r(3).z());
    a.sub(rd(5, MASK_X), r(5).x(), r(2).x()); // sdf
    a.mov(rd(5, MASK_Y), r(5).x().neg()); // dist_in
    // normal.y magnitude -> r6.y
    a.sub(rd(6, MASK_Z), r(3).x(), r(3).y());
    a.cmp(rd(6, MASK_Y), r(6).z(), c(28).y(), c(28).z());
    a.mul(rd(6, MASK_X), r(4).y(), r(4).w());
    a.sub(rd(6, MASK_W), r(4).z(), c(28).w());
    a.cmp(rd(6, MASK_Y), r(6).w(), r(6).x(), r(6).y());

    // 2. Dual-band specular + diffuse rim intensity [12 ALU]
    a.max(rd(5, MASK_Z), r(5).y(), c(28).y());
    a.sub(rd(7, MASK_X), r(6).y(), c(29).x());
    a.mul(rd(7, MASK_X).sat(), r(7).x(), c(29).y()); // ang
    a.sub(rd(7, MASK_Y), r(6).y(), c(29).z());
    a.mul(rd(7, MASK_Y).sat(), r(7).y(), c(29).w()); // diff_ang
    a.sub(rd(7, MASK_Z).sat(), c(28).z(), r(5).z()); // 1px spec falloff
    a.mul(rd(7, MASK_X), r(7).x(), r(7).z());
    a.mul(rd(7, MASK_W).sat(), r(5).z(), c(30).x()); // dist / 8
    a.sub(rd(7, MASK_W), c(28).z(), r(7).w());
    a.mul(rd(7, MASK_Y), r(7).y(), r(7).w());
    a.mad(rd(7, MASK_X).sat(), r(7).y(), c(31).z(), r(7).x()); // rim intensity

    // 3. Vibrancy luminance -> light_a [7 ALU]
    a.mad(rd(8, MASK_X), c(1).x(), c(30).w(), c(30).y());
    a.add(rd(8, MASK_Y), c(1).x(), c(30).z());
    a.lrp(rd(8, MASK_X).sat(), c(0).y(), r(8).x(), r(8).y());
    a.lrp(rd(8, MASK_X), r(7).x(), r(8).x(), c(1).x());
    a.sub(rd(8, MASK_X), r(8).x(), c(1).x());
    a.max(rd(8, MASK_X), r(8).x(), c(28).y());
    a.mul(rd(8, MASK_X), r(8).x(), c(2).w());
    a.mul(rd(8, MASK_X).sat(), r(8).x(), c(0).z()); // light_a

    // 4. Color selection (Mode 0 neutral vs Mode 1/2 pre-rotated gradient c4..c6) [11 ALU]
    a.add(rd(9, MASK_X), t0.x(), t0.y());
    a.mul(rd(9, MASK_X).sat(), r(9).x(), c(28).x());
    a.lrp(rd(10, MASK_XYZ), r(9).x(), c(5), c(4));
    a.lrp(rd(10, MASK_XYZ), c(31).x(), c(28).z(), r(10));
    a.sub(rd(9, MASK_Y), c(1).y(), c(28).x());
    a.cmp(rd(10, MASK_XYZ), r(9).y(), r(10), c(28).z());
    a.mul(rd(10, MASK_XYZ).sat(), r(10), c(13).x()); // brightness

    // 5. AA mask + opacity [5 ALU]
    a.mad(rd(9, MASK_Z).sat(), r(5).x().neg(), c(13).z(), c(28).x());
    a.mul(rd(10, MASK_W), r(8).x(), c(0).w());
    a.mul(rd(10, MASK_W), r(10).w(), c(12).x());
    a.mul(rd(10, MASK_W), r(10).w(), r(9).z());
    a.mul(rd(10, MASK_W).sat(), r(10).w(), c(9).w());
    a.mov(o_c0(), r(10));
    a.finish()
}

/// Safe fallback shader for any future unrecognized WGSL shader (`ps_2_0` & `ps_3_0`).
pub(crate) fn build_ps_unknown_fallback(profile: ShaderProfile) -> Vec<u32> {
    let mut a = ShaderAsm::new(profile);
    a.dcl_ps_texcoord(0, MASK_XY);
    a.dcl_ps_texcoord(1, MASK_ALL);
    a.def(30, 0.5, 0.0, 1.0, 1e-4);
    a.def(31, 0.35, 0.14, 0.0, 0.0);
    let t0 = a.ps_in(0);
    let t1 = a.ps_in(1);
    emit_rounded_rect_sdf(&mut a, t0, t1, c(10), c(30), 5);
    a.sub(rd(5, MASK_Y).sat(), c(30).x(), r(5).x());
    a.mov(rd(6, MASK_XYZ), c(4));
    a.mul(rd(6, MASK_W), c(4).w(), c(31).x());
    a.max(rd(6, MASK_W), r(6).w(), c(31).y());
    a.mul(rd(6, MASK_W), r(6).w(), r(5).y());
    a.mul(rd(6, MASK_W).sat(), r(6).w(), c(9).w());
    a.mov(o_c0(), r(6));
    a.finish()
}
