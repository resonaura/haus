/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Self-contained NT 5.1+ (`Windows XP SP3` – `Windows 7+`) GPUI platform and tiered renderer.
//!
//! Keeps `gpui_windows` untouched for modern Windows 10/11 while providing:
//! - Pure-Rust text shaping & rasterization via `gpui_cosmic_text`.
//! - Classic NT 5.1 Win32 windowing, IMM32 IME, clipboard, dialogs, notifications, and VSync.
//! - Tier-3 tile-parallel CPU rasterizer (`gpui_soft`) + GDI `CreateDIBSection`/`BitBlt` presenter.
//! - Runtime capability probing via `LoadLibraryW` (never static IAT) for D3D9/OpenGL.

pub mod dispatcher;
pub mod renderer;

#[cfg(target_os = "windows")]
pub mod win32;

#[cfg(target_os = "windows")]
pub use win32::LegacyWindowsPlatform;
