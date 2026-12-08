/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Direct3D 9 Dual-Kawase blur, backdrop composite, layer composite, and blit
//! pixel shaders (`ps_2_0` / `ps_3_0`).

#![allow(dead_code)]

use super::asm::{MASK_ALL, MASK_W, MASK_X, MASK_XY, MASK_Y, MASK_Z, MASK_ZW, ShaderAsm, ShaderProfile, c, o_c0, r, rd, s, swiz};
use super::shaders_prim::emit_rounded_rect_sdf;

/// 5-tap Dual-Kawase downsample blur (`c0 = (du, dv, 0, 0)` where `du = offset / src_w`).
pub(crate) fn build_ps_kawase_down(profile: ShaderProfile) -> Vec<u32> {
    let mut a = ShaderAsm::new(profile);
    a.dcl_ps_texcoord(1, MASK_XY);
    a.dcl_2d(0);
    a.def(30, 4.0, 0.125, -1.0, 1.0);
    let t1 = a.ps_in(1);

    a.texld(rd(0, MASK_ALL), t1, s(0));
    a.mul(rd(0, MASK_ALL), r(0), c(30).x());

    a.sub(rd(1, MASK_XY), t1, c(0));
    a.texld(rd(2, MASK_ALL), r(1), s(0));
    a.add(rd(0, MASK_ALL), r(0), r(2));
    a.add(rd(1, MASK_XY), t1, c(0));
    a.texld(rd(2, MASK_ALL), r(1), s(0));
    a.add(rd(0, MASK_ALL), r(0), r(2));
    a.mad(rd(1, MASK_XY), c(0), c(30).swz(swiz(3, 2, 0, 0)), t1);
    a.texld(rd(2, MASK_ALL), r(1), s(0));
    a.add(rd(0, MASK_ALL), r(0), r(2));
    a.mad(rd(1, MASK_XY), c(0), c(30).swz(swiz(2, 3, 0, 0)), t1);
    a.texld(rd(2, MASK_ALL), r(1), s(0));
    a.add(rd(0, MASK_ALL), r(0), r(2));

    a.mul(o_c0(), r(0), c(30).y());
    a.finish()
}

/// 8-tap Dual-Kawase upsample blur (`c0 = (du, dv, 2*du, 2*dv)`).
pub(crate) fn build_ps_kawase_up(profile: ShaderProfile) -> Vec<u32> {
    let mut a = ShaderAsm::new(profile);
    a.dcl_ps_texcoord(1, MASK_XY);
    a.dcl_2d(0);
    a.def(30, 2.0, 1.0 / 12.0, -1.0, 1.0);
    a.def(31, 0.0, 1.0, -1.0, 0.0);
    let t1 = a.ps_in(1);

    a.sub(rd(1, MASK_XY), t1, c(0));
    a.texld(rd(0, MASK_ALL), r(1), s(0));
    a.add(rd(1, MASK_XY), t1, c(0));
    a.texld(rd(2, MASK_ALL), r(1), s(0));
    a.add(rd(0, MASK_ALL), r(0), r(2));
    a.mad(rd(1, MASK_XY), c(0), c(30).swz(swiz(3, 2, 0, 0)), t1);
    a.texld(rd(2, MASK_ALL), r(1), s(0));
    a.add(rd(0, MASK_ALL), r(0), r(2));
    a.mad(rd(1, MASK_XY), c(0), c(30).swz(swiz(2, 3, 0, 0)), t1);
    a.texld(rd(2, MASK_ALL), r(1), s(0));
    a.add(rd(0, MASK_ALL), r(0), r(2));
    a.mul(rd(0, MASK_ALL), r(0), c(30).x());

    a.mad(rd(1, MASK_XY), c(0).swz(swiz(2, 3, 0, 0)), c(31).swz(swiz(1, 0, 0, 0)), t1);
    a.texld(rd(2, MASK_ALL), r(1), s(0));
    a.add(rd(0, MASK_ALL), r(0), r(2));
    a.mad(rd(1, MASK_XY), c(0).swz(swiz(2, 3, 0, 0)), c(31).swz(swiz(2, 0, 0, 0)), t1);
    a.texld(rd(2, MASK_ALL), r(1), s(0));
    a.add(rd(0, MASK_ALL), r(0), r(2));
    a.mad(rd(1, MASK_XY), c(0).swz(swiz(2, 3, 0, 0)), c(31).swz(swiz(0, 1, 0, 0)), t1);
    a.texld(rd(2, MASK_ALL), r(1), s(0));
    a.add(rd(0, MASK_ALL), r(0), r(2));
    a.mad(rd(1, MASK_XY), c(0).swz(swiz(2, 3, 0, 0)), c(31).swz(swiz(0, 2, 0, 0)), t1);
    a.texld(rd(2, MASK_ALL), r(1), s(0));
    a.add(rd(0, MASK_ALL), r(0), r(2));

    a.mul(o_c0(), r(0), c(30).y());
    a.finish()
}

/// Blurred backdrop composite with rounded-rect SDF clip (`ps_2_0` / `ps_3_0`).
pub(crate) fn build_ps_backdrop(profile: ShaderProfile) -> Vec<u32> {
    let mut a = ShaderAsm::new(profile);
    for slot in [0, 1, 2, 4] {
        a.dcl_ps_texcoord(slot, MASK_ALL);
    }
    a.dcl_2d(0);
    a.def(30, 0.5, 0.0, 1.0, 1e-4);
    let t0 = a.ps_in(0);
    let t1 = a.ps_in(1);
    let t2 = a.ps_in(2);
    let t4 = a.ps_in(4);
    a.texld(rd(6, MASK_ALL), t1, s(0));
    emit_rounded_rect_sdf(&mut a, t0, t1, t4, c(30), 5);
    a.sub(rd(5, MASK_Y).sat(), c(30).x(), r(5).x());
    a.mul(rd(6, MASK_W).sat(), t2.w(), r(5).y());
    a.mov(o_c0(), r(6));
    a.finish()
}

/// Offscreen `LayerEffect` composite with rounded-rect clip & 4-edge alpha fade (`ps_2_0` / `ps_3_0`).
/// `c0 = (inv_fade_l, inv_fade_t, inv_fade_r, inv_fade_b)`, `c1 = (cb_x0, cb_y0, cb_x1, cb_y1)`.
pub(crate) fn build_ps_layer_composite(profile: ShaderProfile) -> Vec<u32> {
    let mut a = ShaderAsm::new(profile);
    for slot in [0, 1, 4] {
        a.dcl_ps_texcoord(slot, MASK_ALL);
    }
    a.dcl_2d(0);
    a.def(30, 0.5, 0.0, 1.0, 1e-4);
    let t0 = a.ps_in(0);
    let t1 = a.ps_in(1);
    let t4 = a.ps_in(4);
    a.texld(rd(6, MASK_ALL), t1, s(0));
    emit_rounded_rect_sdf(&mut a, t0, t1, t4, c(30), 5);
    a.sub(rd(5, MASK_Y).sat(), c(30).x(), r(5).x());

    a.sub(rd(7, MASK_XY), t0.swz(swiz(2, 3, 0, 1)), c(1));
    a.sub(rd(7, MASK_ZW), c(1), t0.swz(swiz(0, 1, 2, 3)));
    a.mul(rd(7, MASK_ALL).sat(), r(7), c(0));
    a.mul(rd(7, MASK_X), r(7).x(), r(7).y());
    a.mul(rd(7, MASK_Z), r(7).z(), r(7).w());
    a.mul(rd(7, MASK_X), r(7).x(), r(7).z());
    a.mul(rd(5, MASK_Y), r(5).y(), r(7).x());

    a.mul(o_c0(), r(6), r(5).y());
    a.finish()
}

/// Simple textured fullscreen/rect blit (`ps_2_0` / `ps_3_0`).
pub(crate) fn build_ps_blit(profile: ShaderProfile) -> Vec<u32> {
    let mut a = ShaderAsm::new(profile);
    a.dcl_ps_texcoord(1, MASK_XY);
    a.dcl_2d(0);
    let t1 = a.ps_in(1);
    a.texld(rd(0, MASK_ALL), t1, s(0));
    a.mov(o_c0(), r(0));
    a.finish()
}
