/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Strict Microsoft Direct3D 9 (`vs_2_0`/`ps_2_0`/`vs_3_0`/`ps_3_0`)
//! shader bytecode spec validator enforcing hardware slot & register limits.

#![allow(dead_code)]

use anyhow::{Result, bail};

use super::asm::{
    OP_CRS, OP_DCL, OP_DEF, OP_DP2ADD, OP_ELSE, OP_ENDIF, OP_IFC, OP_LRP, OP_NRM, OP_POW,
    OP_SINCOS, OP_TEXKILL, OP_TEXLD, PS_2_0, PS_3_0, REG_COLOROUT, REG_CONST, REG_OUTPUT,
    REG_RASTOUT, REG_SAMPLER, REG_TEMP, ShaderProfile, TOKEN_END, VS_2_0, VS_3_0, decode_reg_type,
};

/// Hardware resource metrics computed by [`validate_d3d9_bytecode`].
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct BytecodeStats {
    pub(crate) alu_slots: usize,
    pub(crate) tex_slots: usize,
    pub(crate) max_temp_reg: usize,
    pub(crate) max_const_reg: usize,
    pub(crate) dependent_tex_levels: usize,
}

/// Strictly validates a D3D9 binary token stream against Microsoft `vs_2_0`/`ps_2_0`/
/// `vs_3_0`/`ps_3_0` hardware limits (including `ps_2_0`'s 64 ALU + 32 TEX + 12 temp caps).
pub(crate) fn validate_d3d9_bytecode(tokens: &[u32]) -> Result<BytecodeStats> {
    if tokens.len() < 2 {
        bail!("D3D9 bytecode too short ({} tokens)", tokens.len());
    }
    let profile = match tokens[0] {
        VS_2_0 => ShaderProfile::Vs20,
        PS_2_0 => ShaderProfile::Ps20,
        VS_3_0 => ShaderProfile::Vs30,
        PS_3_0 => ShaderProfile::Ps30,
        other => bail!("invalid D3D9 shader version token: {other:#010x}"),
    };
    if *tokens.last().unwrap() != TOKEN_END {
        bail!("D3D9 bytecode missing D3DSIO_END (0x0000FFFF) terminator");
    }

    let mut stats = BytecodeStats::default();
    let mut pc = 1usize;
    let mut if_depth = 0i32;
    let mut saw_exec = false;
    let mut writes_color_out = false;
    let mut writes_pos_out = false;
    let mut temp_tex_level = [0usize; 32];
    let mut declared_samplers = [false; 16];

    while pc < tokens.len() - 1 {
        let tok = tokens[pc];
        let op = tok & 0xFFFF;
        let len = ((tok >> 24) & 0xF) as usize;
        if pc + 1 + len >= tokens.len() {
            bail!("instruction at pc={pc} (op={op}) extends past END token");
        }
        let args = &tokens[pc + 1..pc + 1 + len];
        pc += 1 + len;

        match op {
            OP_DCL => {
                if saw_exec {
                    bail!("dcl instruction emitted after executable instructions");
                }
                if args.len() != 2 {
                    bail!("dcl must have 2 operands, got {}", args.len());
                }
                let reg_ty = decode_reg_type(args[1]);
                let reg_num = (args[1] & 0x7FF) as usize;
                if reg_ty == REG_SAMPLER && reg_num < 16 {
                    declared_samplers[reg_num] = true;
                }
            }
            OP_DEF => {
                if saw_exec {
                    bail!("def instruction emitted after executable instructions");
                }
                if args.len() != 5 {
                    bail!("def must have 5 operands, got {}", args.len());
                }
                let reg_num = (args[0] & 0x7FF) as usize;
                stats.max_const_reg = stats.max_const_reg.max(reg_num + 1);
            }
            OP_IFC => {
                if !profile.is_sm3() {
                    bail!("if_c is illegal in Shader Model 2.0");
                }
                saw_exec = true;
                if_depth += 1;
                stats.alu_slots += 1;
            }
            OP_ELSE => {
                if if_depth <= 0 {
                    bail!("unmatched else");
                }
                stats.alu_slots += 1;
            }
            OP_ENDIF => {
                if if_depth <= 0 {
                    bail!("unmatched endif");
                }
                if_depth -= 1;
                stats.alu_slots += 1;
            }
            OP_TEXLD => {
                saw_exec = true;
                if args.len() != 3 {
                    bail!("texld requires 3 operands");
                }
                stats.tex_slots += 1;
                let samp_num = (args[2] & 0x7FF) as usize;
                if samp_num >= 16 || !declared_samplers[samp_num] {
                    bail!("texld uses undeclared sampler s{samp_num}");
                }
                let coord_ty = decode_reg_type(args[1]);
                let coord_num = (args[1] & 0x7FF) as usize;
                let level = if coord_ty == REG_TEMP && coord_num < 32 {
                    temp_tex_level[coord_num] + 1
                } else {
                    1
                };
                stats.dependent_tex_levels = stats.dependent_tex_levels.max(level);
                let dst_ty = decode_reg_type(args[0]);
                let dst_num = (args[0] & 0x7FF) as usize;
                if dst_ty == REG_TEMP && dst_num < 32 {
                    stats.max_temp_reg = stats.max_temp_reg.max(dst_num + 1);
                    temp_tex_level[dst_num] = level;
                }
            }
            OP_TEXKILL => {
                saw_exec = true;
                stats.tex_slots += 1;
            }
            _ => {
                saw_exec = true;
                let slot_cost = match op {
                    OP_POW => 3,
                    OP_LRP | OP_DP2ADD | OP_CRS => 2,
                    OP_NRM => 3,
                    OP_SINCOS => 8,
                    _ => 1,
                };
                stats.alu_slots += slot_cost;
                if let Some(&dst_tok) = args.first() {
                    let dst_ty = decode_reg_type(dst_tok);
                    let dst_num = (dst_tok & 0x7FF) as usize;
                    if dst_ty == REG_TEMP {
                        stats.max_temp_reg = stats.max_temp_reg.max(dst_num + 1);
                        let mut max_src_lvl = 0usize;
                        for &s_tok in &args[1..] {
                            if decode_reg_type(s_tok) == REG_TEMP {
                                let sn = (s_tok & 0x7FF) as usize;
                                if sn < 32 {
                                    max_src_lvl = max_src_lvl.max(temp_tex_level[sn]);
                                }
                            }
                        }
                        if dst_num < 32 {
                            temp_tex_level[dst_num] = max_src_lvl;
                        }
                    } else if dst_ty == REG_COLOROUT {
                        writes_color_out = true;
                    } else if dst_ty == REG_RASTOUT || (dst_ty == REG_OUTPUT && dst_num == 0) {
                        writes_pos_out = true;
                    }
                }
                for &arg in args {
                    let ty = decode_reg_type(arg);
                    let num = (arg & 0x7FF) as usize;
                    if ty == REG_CONST {
                        stats.max_const_reg = stats.max_const_reg.max(num + 1);
                    } else if ty == REG_TEMP {
                        stats.max_temp_reg = stats.max_temp_reg.max(num + 1);
                    }
                }
            }
        }
    }

    if if_depth != 0 {
        bail!("unclosed if block (depth={if_depth})");
    }
    if profile.is_pixel() && !writes_color_out {
        bail!("pixel shader never writes oC0");
    }
    if !profile.is_pixel() && !writes_pos_out {
        bail!("vertex shader never writes position output");
    }

    match profile {
        ShaderProfile::Ps20 => {
            if stats.alu_slots > 64 {
                bail!("ps_2_0 ALU limit exceeded: {} > 64", stats.alu_slots);
            }
            if stats.tex_slots > 32 {
                bail!("ps_2_0 TEX limit exceeded: {} > 32", stats.tex_slots);
            }
            if stats.max_temp_reg > 12 {
                bail!("ps_2_0 temp register limit exceeded: {} > 12", stats.max_temp_reg);
            }
            if stats.max_const_reg > 32 {
                bail!("ps_2_0 constant register limit exceeded: {} > 32", stats.max_const_reg);
            }
            if stats.dependent_tex_levels > 4 {
                bail!("ps_2_0 texture indirection limit exceeded: {} > 4", stats.dependent_tex_levels);
            }
        }
        ShaderProfile::Ps30 => {
            if stats.alu_slots + stats.tex_slots > 512 {
                bail!(
                    "ps_3_0 minimum 512-slot limit exceeded: {}",
                    stats.alu_slots + stats.tex_slots
                );
            }
            if stats.max_temp_reg > 32 {
                bail!("ps_3_0 temp register limit exceeded: {} > 32", stats.max_temp_reg);
            }
        }
        ShaderProfile::Vs20 => {
            if stats.alu_slots > 256 {
                bail!("vs_2_0 instruction limit exceeded: {} > 256", stats.alu_slots);
            }
            if stats.max_temp_reg > 12 {
                bail!("vs_2_0 temp register limit exceeded: {} > 12", stats.max_temp_reg);
            }
        }
        ShaderProfile::Vs30 => {
            if stats.alu_slots > 512 {
                bail!("vs_3_0 instruction limit exceeded: {} > 512", stats.alu_slots);
            }
            if stats.max_temp_reg > 32 {
                bail!("vs_3_0 temp register limit exceeded: {} > 32", stats.max_temp_reg);
            }
        }
    }

    Ok(stats)
}
