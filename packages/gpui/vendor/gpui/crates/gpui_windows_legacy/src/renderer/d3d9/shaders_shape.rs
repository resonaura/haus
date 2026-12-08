/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! `ps_3_0` emitters shared by `haus.liquid-glass.v1` and `haus.glass-rim.v1`:
//! the exact continuous-corner superellipse SDF (`haus_glass_shape`) and a
//! high-accuracy `asin` (Abramowitz & Stegun 4.4.45, |error| <= 5e-5).

#![allow(dead_code)]

use super::asm::{
    MASK_X, MASK_XY, MASK_Y, MASK_YZ, MASK_Z, MASK_W, ShaderAsm, Src, c, r, rd, swiz,
};

/// Scratch temporaries `r20..r27` are clobbered by [`emit_glass_shape_sm30`].
pub(crate) const SHAPE_SCRATCH_FIRST: u32 = 20;

/// Defines the constants required by the shape/asin emitters.
///
/// - `c14 = (-1.8915609, 2.8915609, 3.1560099, -0.9260540)`
/// - `c15 = (-3.6412201, 1.2680301, 0.2685310, 1.5286649)`
/// - `c20 = (0.5, 0.0, 1.0, 1e-4)`
/// - `c21 = (1.5286649, -0.5286650, 0.65416557, 0.34583443)`
/// - `c32 = (1.5707288, -0.2121144, 0.0742610, -0.0187293)` (asin polynomial)
/// - `c33 = (1.5707963, 1/3, 2/15, 17/315)` (pi/2 and tan series)
pub(crate) fn def_shape_constants(a: &mut ShaderAsm) {
    a.def(14, -1.8915609, 2.8915609, 3.1560099, -0.9260540);
    a.def(15, -3.6412201, 1.2680301, 0.2685310, 1.5286649);
    a.def(20, 0.5, 0.0, 1.0, 1e-4);
    a.def(21, 1.5286649, -0.5286650, 0.65416557, 0.34583443);
    a.def(32, 1.5707288, -0.2121144, 0.0742610, -0.0187293);
    a.def(33, 1.5707963, 1.0 / 3.0, 2.0 / 15.0, 17.0 / 315.0);
}

/// Emits `asin(x)` into `out` (single component) for `0 <= x <= 0.99`.
/// Uses scratch `r[tmp].xyz`. 8 ALU slots.
pub(crate) fn emit_asin(a: &mut ShaderAsm, out: super::asm::Dst, x: Src, tmp: u32) {
    // sqrt(1 - x) = (1 - x) * rsq(1 - x)
    a.sub(rd(tmp, MASK_X), c(20).z(), x);
    a.rsq(rd(tmp, MASK_Y), r(tmp).x());
    a.mul(rd(tmp, MASK_Y), r(tmp).x(), r(tmp).y());
    // poly = ((c3*x + c2)*x + c1)*x + c0
    a.mad(rd(tmp, MASK_Z), x, c(32).w(), c(32).z());
    a.mad(rd(tmp, MASK_Z), r(tmp).z(), x, c(32).y());
    a.mad(rd(tmp, MASK_Z), r(tmp).z(), x, c(32).x());
    a.mul(rd(tmp, MASK_Z), r(tmp).z(), r(tmp).y());
    a.sub(out, c(33).x(), r(tmp).z());
}

/// Emits the exact WGSL `haus_glass_shape(p, half_size, radius)`.
///
/// Inputs: `p` and `half` are registers with valid `.xy`; `radius` is a scalar source.
/// Outputs: `out.x = sdf` (negative inside), `out.yz = outward normal` (unit-length).
/// Clobbers `r20..r27`. ~75 ALU slots.
pub(crate) fn emit_glass_shape_sm30(a: &mut ShaderAsm, p: u32, half: u32, radius: Src, out: u32) {
    let s0 = SHAPE_SCRATCH_FIRST;
    let (s1, s2, s3, s4, s5, s6, s7) = (s0 + 1, s0 + 2, s0 + 3, s0 + 4, s0 + 5, s0 + 6, s0 + 7);

    // r = max(min(|radius|, min(hx, hy)), eps); extent = r * 1.5286649
    a.min(rd(s0, MASK_X), r(half).x(), r(half).y());
    a.min(rd(s0, MASK_X), radius.abs(), r(s0).x());
    a.max(rd(s0, MASK_X), r(s0).x(), c(20).w());
    a.mul(rd(s0, MASK_Y), r(s0).x(), c(21).x());
    a.rcp(rd(s0, MASK_Z), r(s0).x());
    a.rcp(rd(s0, MASK_W), r(s0).y());

    // blend = sat((half / r) * c14.x + c14.y); normal_extent = mix(extent, r, max(blend))
    a.mul(rd(s1, MASK_XY), r(half), r(s0).z());
    a.mad(rd(s1, MASK_XY).sat(), r(s1), c(14).x(), c(14).y());
    a.max(rd(s1, MASK_Z), r(s1).x(), r(s1).y());
    a.lrp(rd(s1, MASK_W), r(s1).z(), r(s0).x(), r(s0).y());

    // corner = |p| - half + normal_extent; q = max((|p| - half + extent) / extent, 0)
    a.sub(rd(s2, MASK_XY), r(p).abs(), r(half));
    a.add(rd(s3, MASK_XY), r(s2), r(s1).w());
    a.add(rd(s4, MASK_XY), r(s2), r(s0).y());
    a.mul(rd(s4, MASK_XY), r(s4), r(s0).w());
    a.max(rd(s4, MASK_XY), r(s4), c(20).y());

    // t = (major > 0) ? clamp(minor / major, 0, 1) : 0
    a.max(rd(s5, MASK_X), r(s4).x(), r(s4).y());
    a.min(rd(s5, MASK_Y), r(s4).x(), r(s4).y());
    a.max(rd(s5, MASK_Z), r(s5).x(), c(20).w());
    a.rcp(rd(s5, MASK_Z), r(s5).z());
    a.mul(rd(s5, MASK_Y).sat(), r(s5).y(), r(s5).z()); // s5.y = t

    // poly = (((3.156 - 0.926 t) t - 3.641) t + 1.268) t + 0.2685
    a.mad(rd(s6, MASK_X), r(s5).y(), c(14).w(), c(14).z());
    a.mad(rd(s6, MASK_X), r(s6).x(), r(s5).y(), c(15).x());
    a.mad(rd(s6, MASK_X), r(s6).x(), r(s5).y(), c(15).y());
    a.mad(rd(s6, MASK_X), r(s6).x(), r(s5).y(), c(15).z());

    // mag = length(q); continuous = mag + 1 - 1 / (1 - t^2 * sat(mag) * poly)
    a.dp2add(rd(s6, MASK_Y), r(s4), r(s4), c(20).y());
    a.add(rd(s6, MASK_Z), r(s6).y(), c(20).w());
    a.rsq(rd(s6, MASK_Z), r(s6).z());
    a.mul(rd(s6, MASK_Y), r(s6).y(), r(s6).z()); // mag
    a.mov(rd(s6, MASK_Z).sat(), r(s6).y());
    a.mul(rd(s6, MASK_Z), r(s6).z(), r(s6).x());
    a.mul(rd(s7, MASK_X), r(s5).y(), r(s5).y());
    a.mul(rd(s6, MASK_Z), r(s6).z(), r(s7).x());
    a.sub(rd(s6, MASK_Z), c(20).z(), r(s6).z());
    a.max(rd(s6, MASK_Z), r(s6).z(), c(20).w());
    a.rcp(rd(s6, MASK_Z), r(s6).z());
    a.add(rd(s6, MASK_W), r(s6).y(), c(20).z());
    a.sub(rd(s6, MASK_W), r(s6).w(), r(s6).z()); // s6.w = continuous

    // circular = length(max(q * 1.5286649 - 0.528665, 0)) * 0.6541656 + 0.3458344
    a.mad(rd(s7, MASK_XY), r(s4), c(21).x(), c(21).y());
    a.max(rd(s7, MASK_XY), r(s7), c(20).y());
    a.dp2add(rd(s7, MASK_Z), r(s7), r(s7), c(20).y());
    a.add(rd(s7, MASK_W), r(s7).z(), c(20).w());
    a.rsq(rd(s7, MASK_W), r(s7).w());
    a.mul(rd(s7, MASK_Z), r(s7).z(), r(s7).w());
    a.mad(rd(s7, MASK_Z), r(s7).z(), c(21).z(), c(21).w()); // s7.z = circular

    // weight = clamp(0.5 - o + o * t, 0, 1), o = (q.y > q.x) ? 1 : -1
    a.sub(rd(s7, MASK_X), r(s4).x(), r(s4).y());
    a.cmp(rd(s7, MASK_Y), r(s7).x(), c(20).z().neg(), c(20).z());
    a.sub(rd(s7, MASK_X), r(s5).y(), c(20).z());
    a.mad(rd(s7, MASK_X).sat(), r(s7).x(), r(s7).y(), c(20).x()); // s7.x = weight

    // dist = (mix(mix(cont, circ, b.x), mix(cont, circ, b.y), weight) - 1) * extent + min(max(corner), 0)
    a.lrp(rd(s2, MASK_X), r(s1).x(), r(s7).z(), r(s6).w());
    a.lrp(rd(s2, MASK_Y), r(s1).y(), r(s7).z(), r(s6).w());
    a.lrp(rd(s2, MASK_X), r(s7).x(), r(s2).y(), r(s2).x());
    a.sub(rd(s2, MASK_X), r(s2).x(), c(20).z());
    a.max(rd(s2, MASK_Y), r(s3).x(), r(s3).y());
    a.min(rd(s2, MASK_Y), r(s2).y(), c(20).y());
    a.mad(rd(out, MASK_X), r(s2).x(), r(s0).y(), r(s2).y());

    // normal = (len(max(corner, 0)) > 0 ? normalize(max(corner, 0)) : axis fallback) * sign(p)
    a.max(rd(s4, MASK_XY), r(s3), c(20).y());
    a.dp2add(rd(s4, MASK_Z), r(s4), r(s4), c(20).y());
    a.add(rd(s4, MASK_W), r(s4).z(), c(20).w());
    a.rsq(rd(s4, MASK_W), r(s4).w());
    a.mul(rd(s5, MASK_XY), r(s4), r(s4).w());
    a.sub(rd(s5, MASK_Z), r(s3).x(), r(s3).y());
    a.cmp(rd(s6, MASK_XY), r(s5).z(), c(20).swz(swiz(2, 1, 1, 1)), c(20).swz(swiz(1, 2, 2, 2)));
    a.sub(rd(s5, MASK_W), r(s4).z(), c(20).w());
    a.cmp(rd(s5, MASK_XY), r(s5).w(), r(s5), r(s6));
    a.cmp(rd(s6, MASK_XY), r(p), c(20).z(), c(20).z().neg());
    a.mul(
        rd(out, MASK_YZ),
        r(s5).swz(swiz(0, 0, 1, 1)),
        r(s6).swz(swiz(0, 0, 1, 1)),
    );
}
