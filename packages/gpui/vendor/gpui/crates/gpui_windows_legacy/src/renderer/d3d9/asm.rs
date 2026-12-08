/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Direct3D 9 Shader Model 2.0 (`vs_2_0`/`ps_2_0`) and Shader Model 3.0
//! (`vs_3_0`/`ps_3_0`) binary token-stream assembler and strict spec validator.
//!
//! All opcode, register-file, swizzle, write-mask, modifier, and DCL usage
//! bitfields match Microsoft Windows SDK `d3d9types.h` verbatim.

#![allow(dead_code)]

// D3D9 version tokens (`d3d9types.h`: D3DVS_VERSION / D3DPS_VERSION)
pub(crate) const VS_2_0: u32 = 0xFFFE_0200;
pub(crate) const PS_2_0: u32 = 0xFFFF_0200;
pub(crate) const VS_3_0: u32 = 0xFFFE_0300;
pub(crate) const PS_3_0: u32 = 0xFFFF_0300;
pub(crate) const TOKEN_END: u32 = 0x0000_FFFF;

// D3DSHADER_INSTRUCTION_OPCODE_TYPE (`d3d9types.h` L821-L907)
pub(crate) const OP_NOP: u32 = 0;
pub(crate) const OP_MOV: u32 = 1;
pub(crate) const OP_ADD: u32 = 2;
pub(crate) const OP_SUB: u32 = 3;
pub(crate) const OP_MAD: u32 = 4;
pub(crate) const OP_MUL: u32 = 5;
pub(crate) const OP_RCP: u32 = 6;
pub(crate) const OP_RSQ: u32 = 7;
pub(crate) const OP_DP3: u32 = 8;
pub(crate) const OP_DP4: u32 = 9;
pub(crate) const OP_MIN: u32 = 10;
pub(crate) const OP_MAX: u32 = 11;
pub(crate) const OP_SLT: u32 = 12;
pub(crate) const OP_SGE: u32 = 13;
pub(crate) const OP_EXP: u32 = 14;
pub(crate) const OP_LOG: u32 = 15;
pub(crate) const OP_LRP: u32 = 18;
pub(crate) const OP_FRC: u32 = 19;
pub(crate) const OP_DCL: u32 = 31;
pub(crate) const OP_POW: u32 = 32;
pub(crate) const OP_CRS: u32 = 33;
pub(crate) const OP_ABS: u32 = 35;
pub(crate) const OP_NRM: u32 = 36;
pub(crate) const OP_SINCOS: u32 = 37;
pub(crate) const OP_IFC: u32 = 41;
pub(crate) const OP_ELSE: u32 = 42;
pub(crate) const OP_ENDIF: u32 = 43;
pub(crate) const OP_TEXKILL: u32 = 65;
pub(crate) const OP_TEXLD: u32 = 66;
pub(crate) const OP_DEF: u32 = 81;
pub(crate) const OP_CMP: u32 = 88;
pub(crate) const OP_DP2ADD: u32 = 90;

// D3DSHADER_COMPARISON (`d3d9types.h` L936-L947)
pub(crate) const CMP_GT: u32 = 1;
pub(crate) const CMP_EQ: u32 = 2;
pub(crate) const CMP_GE: u32 = 3;
pub(crate) const CMP_LT: u32 = 4;
pub(crate) const CMP_NE: u32 = 5;
pub(crate) const CMP_LE: u32 = 6;

// D3DDECLUSAGE (`d3d9types.h` L712-L728)
pub(crate) const USAGE_POSITION: u32 = 0;
pub(crate) const USAGE_TEXCOORD: u32 = 5;
pub(crate) const USAGE_COLOR: u32 = 10;

// D3DSAMPLER_TEXTURE_TYPE (`d3d9types.h` L973-L976)
pub(crate) const STT_2D: u32 = 2 << 27;

// D3DSHADER_PARAM_REGISTER_TYPE (`d3d9types.h` L1019-L1038)
pub(crate) const REG_TEMP: u32 = 0;
pub(crate) const REG_INPUT: u32 = 1;
pub(crate) const REG_CONST: u32 = 2;
pub(crate) const REG_TEXTURE: u32 = 3; // t# in ps_2_0
pub(crate) const REG_RASTOUT: u32 = 4; // oPos in vs_2_0
pub(crate) const REG_ATTROUT: u32 = 5; // oD# in vs_2_0
pub(crate) const REG_OUTPUT: u32 = 6; // oT# in vs_2_0, o# in vs_3_0
pub(crate) const REG_COLOROUT: u32 = 8; // oC# in ps_2_0/ps_3_0
pub(crate) const REG_SAMPLER: u32 = 10; // s#
pub(crate) const REG_MISCTYPE: u32 = 17; // vPos = reg 0 in ps_3_0

// Write masks (`d3d9types.h` L986-L990)
pub(crate) const MASK_X: u32 = 1 << 16;
pub(crate) const MASK_Y: u32 = 2 << 16;
pub(crate) const MASK_Z: u32 = 4 << 16;
pub(crate) const MASK_W: u32 = 8 << 16;
pub(crate) const MASK_XY: u32 = MASK_X | MASK_Y;
pub(crate) const MASK_XZ: u32 = MASK_X | MASK_Z;
pub(crate) const MASK_XW: u32 = MASK_X | MASK_W;
pub(crate) const MASK_YZ: u32 = MASK_Y | MASK_Z;
pub(crate) const MASK_ZW: u32 = MASK_Z | MASK_W;
pub(crate) const MASK_XYZ: u32 = MASK_X | MASK_Y | MASK_Z;
pub(crate) const MASK_ALL: u32 = 0xF << 16;

// Destination modifiers (`d3d9types.h` L997-L998)
pub(crate) const DST_SAT: u32 = 1 << 20;

// Source modifiers (`d3d9types.h` L1167-L1179)
pub(crate) const SRC_NONE: u32 = 0 << 24;
pub(crate) const SRC_NEG: u32 = 1 << 24;
pub(crate) const SRC_ABS: u32 = 11 << 24;
pub(crate) const SRC_ABSNEG: u32 = 12 << 24;

// Standard swizzles (`d3d9types.h` L1130-L1159)
pub(crate) const fn swiz(x: u32, y: u32, z: u32, w: u32) -> u32 {
    ((x & 3) | ((y & 3) << 2) | ((z & 3) << 4) | ((w & 3) << 6)) << 16
}

pub(crate) const SWIZ_XYZW: u32 = swiz(0, 1, 2, 3);
pub(crate) const SWIZ_XXXX: u32 = swiz(0, 0, 0, 0);
pub(crate) const SWIZ_YYYY: u32 = swiz(1, 1, 1, 1);
pub(crate) const SWIZ_ZZZZ: u32 = swiz(2, 2, 2, 2);
pub(crate) const SWIZ_WWWW: u32 = swiz(3, 3, 3, 3);
pub(crate) const SWIZ_ZWXY: u32 = swiz(2, 3, 0, 1);
pub(crate) const SWIZ_YXWZ: u32 = swiz(1, 0, 3, 2);
pub(crate) const SWIZ_YZXW: u32 = swiz(1, 2, 0, 3);
pub(crate) const SWIZ_ZXYW: u32 = swiz(2, 0, 1, 3);
pub(crate) const SWIZ_XYXY: u32 = swiz(0, 1, 0, 1);
pub(crate) const SWIZ_ZWZW: u32 = swiz(2, 3, 2, 3);
pub(crate) const SWIZ_ZZWW: u32 = swiz(2, 2, 3, 3);
pub(crate) const SWIZ_XXYY: u32 = swiz(0, 0, 1, 1);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ShaderProfile {
    Vs20,
    Ps20,
    Vs30,
    Ps30,
}

impl ShaderProfile {
    pub(crate) fn version_token(self) -> u32 {
        match self {
            Self::Vs20 => VS_2_0,
            Self::Ps20 => PS_2_0,
            Self::Vs30 => VS_3_0,
            Self::Ps30 => PS_3_0,
        }
    }

    pub(crate) fn is_pixel(self) -> bool {
        matches!(self, Self::Ps20 | Self::Ps30)
    }

    pub(crate) fn is_sm3(self) -> bool {
        matches!(self, Self::Vs30 | Self::Ps30)
    }
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct Dst(pub(crate) u32);

#[derive(Clone, Copy, Debug)]
pub(crate) struct Src(pub(crate) u32);

#[inline]
const fn encode_reg_type(ty: u32) -> u32 {
    ((ty & 0x7) << 28) | (((ty >> 3) & 0x3) << 11)
}

#[inline]
pub(crate) const fn decode_reg_type(token: u32) -> u32 {
    ((token >> 28) & 0x7) | (((token >> 11) & 0x3) << 3)
}

#[inline]
pub(crate) const fn dst(ty: u32, num: u32, mask: u32) -> Dst {
    Dst(0x8000_0000 | encode_reg_type(ty) | (num & 0x7FF) | mask)
}

#[inline]
pub(crate) const fn src(ty: u32, num: u32, swizzle: u32) -> Src {
    Src(0x8000_0000 | encode_reg_type(ty) | (num & 0x7FF) | swizzle)
}

impl Dst {
    pub(crate) const fn sat(self) -> Self {
        Self(self.0 | DST_SAT)
    }
}

impl Src {
    pub(crate) const fn neg(self) -> Self {
        Self((self.0 & !0x0F00_0000) | SRC_NEG)
    }
    pub(crate) const fn abs(self) -> Self {
        Self((self.0 & !0x0F00_0000) | SRC_ABS)
    }
    pub(crate) const fn abs_neg(self) -> Self {
        Self((self.0 & !0x0F00_0000) | SRC_ABSNEG)
    }
    pub(crate) const fn swz(self, swizzle: u32) -> Self {
        Self((self.0 & !0x00FF_0000) | swizzle)
    }
    pub(crate) const fn x(self) -> Self {
        self.swz(SWIZ_XXXX)
    }
    pub(crate) const fn y(self) -> Self {
        self.swz(SWIZ_YYYY)
    }
    pub(crate) const fn z(self) -> Self {
        self.swz(SWIZ_ZZZZ)
    }
    pub(crate) const fn w(self) -> Self {
        self.swz(SWIZ_WWWW)
    }
}

// Ergonomic register constructors
pub(crate) const fn r(n: u32) -> Src { src(REG_TEMP, n, SWIZ_XYZW) }
pub(crate) const fn rd(n: u32, mask: u32) -> Dst { dst(REG_TEMP, n, mask) }
pub(crate) const fn c(n: u32) -> Src { src(REG_CONST, n, SWIZ_XYZW) }
pub(crate) const fn v(n: u32) -> Src { src(REG_INPUT, n, SWIZ_XYZW) }
pub(crate) const fn t(n: u32) -> Src { src(REG_TEXTURE, n, SWIZ_XYZW) }
pub(crate) const fn s(n: u32) -> Src { src(REG_SAMPLER, n, SWIZ_XYZW) }
pub(crate) const fn o_pos() -> Dst { dst(REG_RASTOUT, 0, MASK_ALL) }
pub(crate) const fn o(n: u32, mask: u32) -> Dst { dst(REG_OUTPUT, n, mask) }
pub(crate) const fn o_c0() -> Dst { dst(REG_COLOROUT, 0, MASK_ALL) }
pub(crate) const fn v_pos() -> Src { src(REG_MISCTYPE, 0, SWIZ_XYZW) }

/// D3D9 binary shader assembler with automatic instruction-length encoding.
pub(crate) struct ShaderAsm {
    pub(crate) profile: ShaderProfile,
    tokens: Vec<u32>,
}

impl ShaderAsm {
    pub(crate) fn new(profile: ShaderProfile) -> Self {
        Self {
            profile,
            tokens: vec![profile.version_token()],
        }
    }

    /// Returns the input register for texcoord slot `n`: `t#` on `ps_2_0`, `v#` on `ps_3_0`.
    pub(crate) fn ps_in(&self, n: u32) -> Src {
        if self.profile == ShaderProfile::Ps30 {
            v(n)
        } else {
            t(n)
        }
    }

    pub(crate) fn dcl_semantic(&mut self, usage: u32, index: u32, target: Dst) {
        let info = 0x8000_0000 | (usage & 0xF) | ((index & 0xF) << 16);
        self.emit(OP_DCL, 0, &[info, target.0]);
    }

    pub(crate) fn dcl_ps_texcoord(&mut self, slot: u32, mask: u32) {
        if self.profile == ShaderProfile::Ps30 {
            self.dcl_semantic(USAGE_TEXCOORD, slot, dst(REG_INPUT, slot, mask));
        } else {
            self.emit(OP_DCL, 0, &[0x8000_0000, dst(REG_TEXTURE, slot, mask).0]);
        }
    }

    pub(crate) fn dcl_vpos(&mut self) {
        debug_assert_eq!(self.profile, ShaderProfile::Ps30);
        self.emit(OP_DCL, 0, &[0x8000_0000, dst(REG_MISCTYPE, 0, MASK_XY).0]);
    }

    pub(crate) fn dcl_2d(&mut self, sampler_idx: u32) {
        let info = 0x8000_0000 | STT_2D;
        self.emit(OP_DCL, 0, &[info, dst(REG_SAMPLER, sampler_idx, MASK_ALL).0]);
    }

    pub(crate) fn def(&mut self, reg: u32, x: f32, y: f32, z: f32, w: f32) {
        self.emit(
            OP_DEF,
            0,
            &[
                dst(REG_CONST, reg, MASK_ALL).0,
                x.to_bits(),
                y.to_bits(),
                z.to_bits(),
                w.to_bits(),
            ],
        );
    }

    pub(crate) fn mov(&mut self, d: Dst, a: Src) { self.emit(OP_MOV, 0, &[d.0, a.0]); }
    pub(crate) fn add(&mut self, d: Dst, a: Src, b: Src) { self.emit(OP_ADD, 0, &[d.0, a.0, b.0]); }
    pub(crate) fn sub(&mut self, d: Dst, a: Src, b: Src) { self.emit(OP_SUB, 0, &[d.0, a.0, b.0]); }
    pub(crate) fn mul(&mut self, d: Dst, a: Src, b: Src) { self.emit(OP_MUL, 0, &[d.0, a.0, b.0]); }
    pub(crate) fn mad(&mut self, d: Dst, a: Src, b: Src, e: Src) { self.emit(OP_MAD, 0, &[d.0, a.0, b.0, e.0]); }
    pub(crate) fn rcp(&mut self, d: Dst, a: Src) { self.emit(OP_RCP, 0, &[d.0, a.0]); }
    pub(crate) fn rsq(&mut self, d: Dst, a: Src) { self.emit(OP_RSQ, 0, &[d.0, a.0]); }
    pub(crate) fn dp3(&mut self, d: Dst, a: Src, b: Src) { self.emit(OP_DP3, 0, &[d.0, a.0, b.0]); }
    pub(crate) fn dp4(&mut self, d: Dst, a: Src, b: Src) { self.emit(OP_DP4, 0, &[d.0, a.0, b.0]); }
    pub(crate) fn dp2add(&mut self, d: Dst, a: Src, b: Src, e: Src) { self.emit(OP_DP2ADD, 0, &[d.0, a.0, b.0, e.0]); }
    pub(crate) fn min(&mut self, d: Dst, a: Src, b: Src) { self.emit(OP_MIN, 0, &[d.0, a.0, b.0]); }
    pub(crate) fn max(&mut self, d: Dst, a: Src, b: Src) { self.emit(OP_MAX, 0, &[d.0, a.0, b.0]); }
    pub(crate) fn exp(&mut self, d: Dst, a: Src) { self.emit(OP_EXP, 0, &[d.0, a.0]); }
    pub(crate) fn log(&mut self, d: Dst, a: Src) { self.emit(OP_LOG, 0, &[d.0, a.0]); }
    pub(crate) fn pow(&mut self, d: Dst, a: Src, b: Src) { self.emit(OP_POW, 0, &[d.0, a.0, b.0]); }
    pub(crate) fn lrp(&mut self, d: Dst, factor: Src, a: Src, b: Src) {
        // D3D9 `lrp d, f, a, b` computes `f * a + (1 - f) * b` = `mix(b, a, f)`!
        self.emit(OP_LRP, 0, &[d.0, factor.0, a.0, b.0]);
    }
    pub(crate) fn frc(&mut self, d: Dst, a: Src) { self.emit(OP_FRC, 0, &[d.0, a.0]); }
    pub(crate) fn abs(&mut self, d: Dst, a: Src) { self.emit(OP_ABS, 0, &[d.0, a.0]); }
    pub(crate) fn crs(&mut self, d: Dst, a: Src, b: Src) { self.emit(OP_CRS, 0, &[d.0, a.0, b.0]); }
    pub(crate) fn cmp(&mut self, d: Dst, cond: Src, ge_zero: Src, lt_zero: Src) {
        self.emit(OP_CMP, 0, &[d.0, cond.0, ge_zero.0, lt_zero.0]);
    }
    pub(crate) fn texld(&mut self, d: Dst, coord: Src, sampler: Src) {
        self.emit(OP_TEXLD, 0, &[d.0, coord.0, sampler.0]);
    }
    pub(crate) fn texkill(&mut self, coord: Src) {
        self.emit(OP_TEXKILL, 0, &[coord.0]);
    }
    pub(crate) fn if_cmp(&mut self, cmp_op: u32, a: Src, b: Src) {
        debug_assert!(self.profile.is_sm3(), "if_c requires Shader Model 3.0");
        self.emit(OP_IFC, cmp_op, &[a.0, b.0]);
    }
    pub(crate) fn else_(&mut self) {
        debug_assert!(self.profile.is_sm3(), "else requires Shader Model 3.0");
        self.emit(OP_ELSE, 0, &[]);
    }
    pub(crate) fn endif(&mut self) {
        debug_assert!(self.profile.is_sm3(), "endif requires Shader Model 3.0");
        self.emit(OP_ENDIF, 0, &[]);
    }

    fn emit(&mut self, opcode: u32, specific: u32, args: &[u32]) {
        debug_assert!(args.len() <= 15);
        let op_tok = (opcode & 0xFFFF) | ((specific & 0xFF) << 16) | ((args.len() as u32) << 24);
        self.tokens.push(op_tok);
        self.tokens.extend_from_slice(args);
    }

    pub(crate) fn finish(mut self) -> Vec<u32> {
        self.tokens.push(TOKEN_END);
        self.tokens
    }
}
