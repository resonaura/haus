/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Direct3D 9 / 9Ex hardware-accelerated legacy renderer (`gpui_d3d9`).
//!
//! - Bytecode assembler, SM 3.0 & adaptive SM 2.0 shaders, uniform packing, and the
//!   validator compile on all host platforms so CI verifies every shader everywhere.
//! - The Win32 COM device path compiles under `cfg(target_os = "windows")` and loads
//!   `d3d9.dll` strictly via `LoadLibraryW` (never in the PE static IAT).

pub(crate) mod asm;
#[cfg(all(target_os = "windows", feature = "d3d9"))]
pub mod atlas;
#[cfg(all(target_os = "windows", feature = "d3d9"))]
pub(crate) mod device;
#[cfg(all(target_os = "windows", feature = "d3d9"))]
pub mod draw;
#[cfg(all(target_os = "windows", feature = "d3d9"))]
mod draw_prims;
#[cfg(all(target_os = "windows", feature = "d3d9"))]
mod draw_shaders;
#[cfg(all(target_os = "windows", feature = "d3d9"))]
pub(crate) mod pipelines;
pub(crate) mod shaders_blit;
pub(crate) mod shaders_glass;
pub(crate) mod shaders_glass20;
pub(crate) mod shaders_prim;
pub(crate) mod shaders_rim_grad;
pub(crate) mod shaders_shape;
#[cfg(all(target_os = "windows", feature = "d3d9"))]
pub(crate) mod targets;
pub(crate) mod uniforms;
pub(crate) mod validate;

#[cfg(test)]
mod vm;
#[cfg(test)]
mod vm_tests;
