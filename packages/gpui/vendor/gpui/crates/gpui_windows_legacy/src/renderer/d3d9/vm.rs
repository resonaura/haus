/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Pure-Rust Direct3D 9 shader-bytecode interpreter used to execute the exact
//! `vs_2_0` / `vs_3_0` / `ps_2_0` / `ps_3_0` token streams on any host.

use super::asm::{
    CMP_EQ, CMP_GE, CMP_GT, CMP_LE, CMP_LT, CMP_NE, DST_SAT, OP_ABS, OP_ADD, OP_CMP, OP_CRS,
    OP_DCL, OP_DEF, OP_DP2ADD, OP_DP3, OP_DP4, OP_ELSE, OP_ENDIF, OP_EXP, OP_FRC, OP_IFC, OP_LOG,
    OP_LRP, OP_MAD, OP_MAX, OP_MIN, OP_MOV, OP_MUL, OP_NRM, OP_POW, OP_RCP, OP_RSQ, OP_SGE,
    OP_SLT, OP_SUB, OP_TEXKILL, OP_TEXLD, REG_COLOROUT, REG_CONST, REG_INPUT, REG_OUTPUT,
    REG_RASTOUT, REG_TEMP, REG_TEXTURE, SRC_ABS, SRC_ABSNEG, SRC_NEG, TOKEN_END, decode_reg_type,
};

pub(super) struct VmState<'a> {
    pub(super) consts: [[f32; 4]; 64],
    pub(super) inputs: [[f32; 4]; 10],
    pub(super) temps: [[f32; 4]; 32],
    pub(super) outputs: [[f32; 4]; 10],
    pub(super) pos_out: [f32; 4],
    pub(super) color_out: [f32; 4],
    pub(super) killed: bool,
    sampler: &'a dyn Fn(f32, f32) -> [f32; 4],
}

fn zip4(a: [f32; 4], b: [f32; 4], f: impl Fn(f32, f32) -> f32) -> [f32; 4] {
    [f(a[0], b[0]), f(a[1], b[1]), f(a[2], b[2]), f(a[3], b[3])]
}

impl<'a> VmState<'a> {
    pub(super) fn new(sampler: &'a dyn Fn(f32, f32) -> [f32; 4]) -> Self {
        Self {
            consts: [[0.0; 4]; 64],
            inputs: [[0.0; 4]; 10],
            temps: [[0.0; 4]; 32],
            outputs: [[0.0; 4]; 10],
            pos_out: [0.0; 4],
            color_out: [0.0; 4],
            killed: false,
            sampler,
        }
    }

    fn read_src(&self, tok: u32) -> [f32; 4] {
        let num = (tok & 0x7FF) as usize;
        let raw = match decode_reg_type(tok) {
            REG_TEMP => self.temps[num],
            REG_INPUT | REG_TEXTURE => self.inputs[num],
            REG_CONST => self.consts[num],
            _ => [0.0; 4],
        };
        let sw = (tok >> 16) & 0xFF;
        let mut out = [
            raw[(sw & 3) as usize],
            raw[((sw >> 2) & 3) as usize],
            raw[((sw >> 4) & 3) as usize],
            raw[((sw >> 6) & 3) as usize],
        ];
        match tok & 0x0F00_0000 {
            SRC_NEG => out.iter_mut().for_each(|v| *v = -*v),
            SRC_ABS => out.iter_mut().for_each(|v| *v = v.abs()),
            SRC_ABSNEG => out.iter_mut().for_each(|v| *v = -v.abs()),
            _ => {}
        }
        out
    }

    fn write_dst(&mut self, tok: u32, mut val: [f32; 4]) {
        if (tok & DST_SAT) != 0 {
            val.iter_mut().for_each(|v| *v = v.clamp(0.0, 1.0));
        }
        let mask = (tok >> 16) & 0xF;
        let num = (tok & 0x7FF) as usize;
        let target = match decode_reg_type(tok) {
            REG_TEMP => &mut self.temps[num],
            REG_OUTPUT => &mut self.outputs[num],
            REG_RASTOUT => &mut self.pos_out,
            REG_COLOROUT => &mut self.color_out,
            _ => return,
        };
        for (lane, v) in val.iter().enumerate() {
            if (mask & (1 << lane)) != 0 {
                target[lane] = *v;
            }
        }
    }

    pub(super) fn execute(&mut self, tokens: &[u32]) {
        let mut insts: Vec<(u32, u32, &[u32])> = Vec::new();
        let mut pc = 1;
        while pc < tokens.len() && tokens[pc] != TOKEN_END {
            let tok = tokens[pc];
            let len = ((tok >> 24) & 0xF) as usize;
            insts.push((tok & 0xFFFF, (tok >> 16) & 0xFF, &tokens[pc + 1..pc + 1 + len]));
            pc += 1 + len;
        }
        let mut ip = 0usize;
        while ip < insts.len() {
            let (op, spec, args) = insts[ip];
            match op {
                OP_DCL => {}
                OP_DEF => {
                    let num = (args[0] & 0x7FF) as usize;
                    self.consts[num] = [
                        f32::from_bits(args[1]),
                        f32::from_bits(args[2]),
                        f32::from_bits(args[3]),
                        f32::from_bits(args[4]),
                    ];
                }
                OP_MOV => {
                    let a = self.read_src(args[1]);
                    self.write_dst(args[0], a);
                }
                OP_ADD => self.binary(args, |x, y| x + y),
                OP_SUB => self.binary(args, |x, y| x - y),
                OP_MUL => self.binary(args, |x, y| x * y),
                OP_MIN => self.binary(args, f32::min),
                OP_MAX => self.binary(args, f32::max),
                OP_SLT => self.binary(args, |x, y| if x < y { 1.0 } else { 0.0 }),
                OP_SGE => self.binary(args, |x, y| if x >= y { 1.0 } else { 0.0 }),
                OP_MAD => {
                    let (a, b, c) = (self.read_src(args[1]), self.read_src(args[2]), self.read_src(args[3]));
                    self.write_dst(args[0], [a[0] * b[0] + c[0], a[1] * b[1] + c[1], a[2] * b[2] + c[2], a[3] * b[3] + c[3]]);
                }
                OP_RCP => {
                    let v = 1.0 / self.read_src(args[1])[0];
                    self.write_dst(args[0], [v; 4]);
                }
                OP_RSQ => {
                    let v = 1.0 / self.read_src(args[1])[0].abs().sqrt();
                    self.write_dst(args[0], [v; 4]);
                }
                OP_DP3 => {
                    let (a, b) = (self.read_src(args[1]), self.read_src(args[2]));
                    self.write_dst(args[0], [a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; 4]);
                }
                OP_DP4 => {
                    let (a, b) = (self.read_src(args[1]), self.read_src(args[2]));
                    self.write_dst(args[0], [a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]; 4]);
                }
                OP_DP2ADD => {
                    let (a, b, c) = (self.read_src(args[1]), self.read_src(args[2]), self.read_src(args[3]));
                    self.write_dst(args[0], [a[0] * b[0] + a[1] * b[1] + c[0]; 4]);
                }
                OP_EXP => {
                    let v = self.read_src(args[1])[0].exp2();
                    self.write_dst(args[0], [v; 4]);
                }
                OP_LOG => {
                    let v = self.read_src(args[1])[0].abs().log2();
                    self.write_dst(args[0], [v; 4]);
                }
                OP_POW => {
                    let (a, b) = (self.read_src(args[1])[0].abs(), self.read_src(args[2])[0]);
                    self.write_dst(args[0], [a.powf(b); 4]);
                }
                OP_LRP => {
                    let (f, a, b) = (self.read_src(args[1]), self.read_src(args[2]), self.read_src(args[3]));
                    self.write_dst(args[0], [
                        f[0] * a[0] + (1.0 - f[0]) * b[0],
                        f[1] * a[1] + (1.0 - f[1]) * b[1],
                        f[2] * a[2] + (1.0 - f[2]) * b[2],
                        f[3] * a[3] + (1.0 - f[3]) * b[3],
                    ]);
                }
                OP_FRC => {
                    let a = self.read_src(args[1]);
                    self.write_dst(args[0], a.map(|v| v - v.floor()));
                }
                OP_ABS => {
                    let a = self.read_src(args[1]);
                    self.write_dst(args[0], a.map(f32::abs));
                }
                OP_CRS => {
                    let (a, b) = (self.read_src(args[1]), self.read_src(args[2]));
                    self.write_dst(args[0], [
                        a[1] * b[2] - a[2] * b[1],
                        a[2] * b[0] - a[0] * b[2],
                        a[0] * b[1] - a[1] * b[0],
                        0.0,
                    ]);
                }
                OP_NRM => {
                    let a = self.read_src(args[1]);
                    let inv = 1.0 / (a[0] * a[0] + a[1] * a[1] + a[2] * a[2]).sqrt().max(1e-8);
                    self.write_dst(args[0], [a[0] * inv, a[1] * inv, a[2] * inv, 0.0]);
                }
                OP_CMP => {
                    let (c, ge, lt) = (self.read_src(args[1]), self.read_src(args[2]), self.read_src(args[3]));
                    let pick = |i: usize| if c[i] >= 0.0 { ge[i] } else { lt[i] };
                    self.write_dst(args[0], [pick(0), pick(1), pick(2), pick(3)]);
                }
                OP_TEXLD => {
                    let uv = self.read_src(args[1]);
                    let val = (self.sampler)(uv[0], uv[1]);
                    self.write_dst(args[0], val);
                }
                OP_TEXKILL => {
                    let v = self.read_src(args[0]);
                    if v[0] < 0.0 || v[1] < 0.0 || v[2] < 0.0 {
                        self.killed = true;
                        return;
                    }
                }
                OP_IFC => {
                    let (a, b) = (self.read_src(args[0])[0], self.read_src(args[1])[0]);
                    let take = match spec {
                        CMP_GT => a > b,
                        CMP_EQ => a == b,
                        CMP_GE => a >= b,
                        CMP_LT => a < b,
                        CMP_NE => a != b,
                        CMP_LE => a <= b,
                        _ => false,
                    };
                    if !take {
                        ip = skip_to_else_or_endif(&insts, ip);
                    }
                }
                OP_ELSE => ip = skip_to_endif(&insts, ip),
                OP_ENDIF => {}
                other => panic!("unhandled D3D9 VM opcode {other}"),
            }
            ip += 1;
        }
    }

    fn binary(&mut self, args: &[u32], f: impl Fn(f32, f32) -> f32) {
        let (a, b) = (self.read_src(args[1]), self.read_src(args[2]));
        self.write_dst(args[0], zip4(a, b, f));
    }
}

/// Returns the index of the matching `else` (continue after it) or `endif` at the same depth.
fn skip_to_else_or_endif(insts: &[(u32, u32, &[u32])], mut ip: usize) -> usize {
    let mut depth = 0i32;
    ip += 1;
    while ip < insts.len() {
        match insts[ip].0 {
            OP_IFC => depth += 1,
            OP_ELSE if depth == 0 => return ip,
            OP_ENDIF => {
                if depth == 0 {
                    return ip;
                }
                depth -= 1;
            }
            _ => {}
        }
        ip += 1;
    }
    ip
}

fn skip_to_endif(insts: &[(u32, u32, &[u32])], mut ip: usize) -> usize {
    let mut depth = 0i32;
    ip += 1;
    while ip < insts.len() {
        match insts[ip].0 {
            OP_IFC => depth += 1,
            OP_ENDIF => {
                if depth == 0 {
                    return ip;
                }
                depth -= 1;
            }
            _ => {}
        }
        ip += 1;
    }
    ip
}
