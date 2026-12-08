/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! `haus.progressive-blur.v1` (`ps_2_0` / `ps_3_0`) and the adaptive
//! `haus.liquid-glass.v1` **Shader Model 2.0** profile (<= 64 ALU, 3 TEX, 12 temps,
//! one texture-indirection level) for GeForce FX / Radeon 9500-X850 / Intel GMA.
//!
//! The `ps_2_0` profile keeps: rounded-rectangle silhouette + AA, Hermite Snell bevel
//! magnification/refraction (two-term fit of the exact displacement curve, computed on the
//! CPU for the actual `ior`), RGB chromatic dispersion (3 taps), saturation, tint, and a
//! top/bottom-facing glass rim lift. It drops the continuous (superellipse) corner
//! blend, 8-Rooks supersampling, and the specular/dark-rim Gaussians.
//!
//! Constant contract (`uniforms::pack_liquid_glass_sm20`): `c0..c4`, `c9`, `c11` as in
//! `ps_3_0`; `c3 = (1/mag, 1/z_r, 1/log_w, 1/log_h)`; `c12 = (edge_amount, zoom, _, z_r)`;
//! `c13 = (_, refr_sign*3.8*dispersion, _, scale/1.6)`; `c14 = (k1, k2, 0, 0)`.

#![allow(dead_code)]

use super::asm::{
    MASK_ALL, MASK_W, MASK_X, MASK_XY, MASK_XYZ, MASK_Y, MASK_Z, ShaderAsm, ShaderProfile, c,
    o_c0, r, rd, s, swiz,
};

/// `haus.progressive-blur.v1`: `c0 = (start, is_top, plateau, inv_span)`, `c9.w = opacity`,
/// `c11 = backdrop rect`.
pub(crate) fn build_ps_progressive_blur(profile: ShaderProfile) -> Vec<u32> {
    let mut a = ShaderAsm::new(profile);
    a.dcl_ps_texcoord(0, MASK_XY);
    a.dcl_2d(0);
    a.def(30, 1.0, 3.0, -2.0, 0.0);
    let t0 = a.ps_in(0);
    a.sub(rd(0, MASK_X), c(30).x(), t0.y());
    a.lrp(rd(0, MASK_X), c(0).y(), r(0).x(), t0.y());
    a.sub(rd(0, MASK_Y), r(0).x(), c(0).x());
    a.mul(rd(0, MASK_Y).sat(), r(0).y(), c(0).w());
    a.mad(rd(0, MASK_Z), r(0).y(), c(30).z(), c(30).y());
    a.mul(rd(0, MASK_W), r(0).y(), r(0).y());
    a.mul(rd(0, MASK_W), r(0).w(), r(0).z());
    a.mov(rd(1, MASK_XY).sat(), t0);
    a.mad(rd(1, MASK_XY), r(1), c(11).swz(swiz(2, 3, 2, 3)), c(11));
    a.texld(rd(2, MASK_ALL), r(1), s(0));
    a.mul(rd(2, MASK_W).sat(), r(0).w(), c(9).w());
    a.mov(o_c0(), r(2));
    a.finish()
}

pub(crate) fn build_ps_liquid_glass_sm20() -> Vec<u32> {
    let mut a = ShaderAsm::new(ShaderProfile::Ps20);
    a.dcl_ps_texcoord(0, MASK_XY);
    a.dcl_2d(0);
    a.def(28, 0.5, 0.0, 1.0, 1e-4);
    a.def(29, 3.0, -2.0, 1.0 / 2.8, 0.0);
    a.def(30, 0.2126, 0.7152, 0.0722, 0.25);
    a.def(31, 0.0472517, 1.049598, 0.5, 0.0);
    let t0 = a.ps_in(0);
    let inv_log = c(3).swz(swiz(2, 3, 2, 3));
    let rect_size = c(11).swz(swiz(2, 3, 2, 3));

    // p, half, clamped radius
    a.sub(rd(0, MASK_XY), t0, c(28).x());
    a.mul(rd(0, MASK_XY), r(0), c(9));
    a.mul(rd(1, MASK_XY), c(9), c(28).x());
    a.min(rd(2, MASK_Y), r(1).x(), r(1).y());
    a.min(rd(2, MASK_X), c(0).x().abs(), r(2).y());
    a.max(rd(2, MASK_X), r(2).x(), c(28).w());
    // sdf = |max(q, 0)| + min(max(q.x, q.y), 0) - r
    a.sub(rd(3, MASK_XY), r(0).abs(), r(1));
    a.add(rd(3, MASK_XY), r(3), r(2).x());
    a.max(rd(4, MASK_XY), r(3), c(28).y());
    a.dp2add(rd(4, MASK_Z), r(4), r(4), c(28).y());
    a.add(rd(4, MASK_W), r(4).z(), c(28).w());
    a.rsq(rd(4, MASK_W), r(4).w());
    a.mul(rd(5, MASK_X), r(4).z(), r(4).w());
    a.max(rd(3, MASK_Z), r(3).x(), r(3).y());
    a.min(rd(3, MASK_Z), r(3).z(), c(28).y());
    a.add(rd(5, MASK_X), r(5).x(), r(3).z());
    a.sub(rd(5, MASK_X), r(5).x(), r(2).x());
    // outward normal
    a.mul(rd(6, MASK_XY), r(4), r(4).w());
    a.cmp(rd(7, MASK_XY), r(0), c(28).z(), c(28).z().neg());
    a.mul(rd(6, MASK_XY), r(6), r(7));
    // disp = u_smooth * (k1 + k2 * u_smooth) * meniscus
    a.mad(rd(7, MASK_X).sat(), r(5).x(), c(3).y(), c(28).z());
    a.mad(rd(7, MASK_Y), r(7).x(), c(29).y(), c(29).x());
    a.mul(rd(7, MASK_X), r(7).x(), r(7).x());
    a.mul(rd(7, MASK_X), r(7).x(), r(7).y());
    a.mad(rd(7, MASK_Y), r(7).x(), c(14).y(), c(14).x());
    a.mul(rd(7, MASK_X), r(7).x(), r(7).y());
    a.mul(rd(7, MASK_Z).sat(), r(5).x().neg(), c(29).z());
    a.mul(rd(7, MASK_X), r(7).x(), r(7).z());
    // base = p / mag + half - n * (disp * edge_amount); chroma = -n * (disp * k_chroma)
    a.mul(rd(7, MASK_Y), r(7).x(), c(12).x());
    a.mad(rd(8, MASK_XY), r(0), c(3).x(), r(1));
    a.mad(rd(8, MASK_XY), r(6).neg(), r(7).y(), r(8));
    a.mul(rd(7, MASK_Z), r(7).x(), c(13).y());
    a.mul(rd(9, MASK_XY), r(6).neg(), r(7).z());
    a.add(rd(10, MASK_XY), r(8), r(9));
    a.mul(rd(10, MASK_XY).sat(), r(10), inv_log);
    a.mad(rd(10, MASK_XY), r(10), rect_size, c(11));
    a.texld(rd(11, MASK_X), r(10), s(0));
    a.mul(rd(10, MASK_XY).sat(), r(8), inv_log);
    a.mad(rd(10, MASK_XY), r(10), rect_size, c(11));
    a.texld(rd(11, MASK_Y), r(10), s(0));
    a.sub(rd(10, MASK_XY), r(8), r(9));
    a.mul(rd(10, MASK_XY).sat(), r(10), inv_log);
    a.mad(rd(10, MASK_XY), r(10), rect_size, c(11));
    a.texld(rd(11, MASK_Z), r(10), s(0));
    // saturation, tint
    a.dp3(rd(7, MASK_W), r(11), c(30));
    a.lrp(rd(11, MASK_XYZ), c(1).y(), r(11), r(7).w());
    a.lrp(rd(11, MASK_XYZ), c(2).z(), c(4), r(11));
    // top/bottom-facing rim lift within 1 px of the edge
    a.sub(rd(8, MASK_X), r(6).y().abs(), c(31).x());
    a.mul(rd(8, MASK_X).sat(), r(8).x(), c(31).y());
    a.add(rd(8, MASK_Y).sat(), c(28).z(), r(5).x());
    a.mul(rd(8, MASK_X), r(8).x(), r(8).y());
    a.mul(rd(8, MASK_X), r(8).x(), c(31).z());
    a.add(rd(9, MASK_XYZ).sat(), r(11), c(30).w());
    a.lrp(rd(11, MASK_XYZ).sat(), r(8).x(), r(9), r(11));
    // aa mask, opacity
    a.mad(rd(8, MASK_W).sat(), r(5).x().neg(), c(13).w(), c(28).x());
    a.mul(rd(11, MASK_W).sat(), r(8).w(), c(9).w());
    a.mov(o_c0(), r(11));
    a.finish()
}
