/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

#[cfg(any(all(feature = "d3d9", not(feature = "target-win95")), test))]
pub(crate) mod d3d9;
pub(crate) mod shaders;
pub mod soft;

use std::sync::Arc;

use gpui::{DevicePixels, GpuSpecs, PlatformAtlas, Scene, Size};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LegacyBackendKind {
    /// Tier 1 Default: Direct3D 9 / 9Ex hardware backend (loaded strictly via `LoadLibraryW("d3d9.dll")`).
    D3d9,
    /// Optional Tier 2: OpenGL 3.3+ ICD (loaded strictly via `LoadLibraryW("opengl32.dll")`).
    OpenGl,
    /// Universal Tier 3: Tile-parallel CPU rasterizer + Win32 GDI `BitBlt`.
    SoftGdi,
}

#[derive(Debug, Clone, Copy)]
pub struct RuntimeGraphicsCapabilities {
    pub has_d3d9_dll: bool,
    pub has_d3d9ex: bool,
    pub has_opengl32_dll: bool,
}

impl RuntimeGraphicsCapabilities {
    /// Dynamically probes `d3d9.dll` and `opengl32.dll` using `LoadLibraryW` / `GetProcAddress`
    /// so neither DLL ever appears in the PE static import table. Under `target-win95`, skips
    /// probing entirely and runs unconditionally on `gpui_soft` CPU + GDI `BitBlt`.
    #[cfg(all(target_os = "windows", not(feature = "target-win95")))]
    pub fn probe() -> Self {
        use windows::Win32::Foundation::FreeLibrary;
        use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};
        use windows::core::{PCSTR, w};

        let mut caps = Self {
            has_d3d9_dll: false,
            has_d3d9ex: false,
            has_opengl32_dll: false,
        };

        unsafe {
            if let Ok(d3d9) = LoadLibraryW(w!("d3d9.dll")) {
                caps.has_d3d9_dll = GetProcAddress(d3d9, PCSTR(c"Direct3DCreate9".as_ptr().cast())).is_some();
                caps.has_d3d9ex = GetProcAddress(d3d9, PCSTR(c"Direct3DCreate9Ex".as_ptr().cast())).is_some();
                let _ = FreeLibrary(d3d9);
            }
            if let Ok(gl) = LoadLibraryW(w!("opengl32.dll")) {
                caps.has_opengl32_dll = GetProcAddress(gl, PCSTR(c"wglCreateContext".as_ptr().cast())).is_some();
                let _ = FreeLibrary(gl);
            }
        }
        caps
    }

    #[cfg(any(not(target_os = "windows"), feature = "target-win95"))]
    pub fn probe() -> Self {
        Self {
            has_d3d9_dll: false,
            has_d3d9ex: false,
            has_opengl32_dll: false,
        }
    }

    /// Selects the active rendering tier (Tier 1 D3D9 default -> Tier 3 SoftGdi fallback).
    pub fn select_backend(&self) -> LegacyBackendKind {
        #[cfg(feature = "target-win95")]
        {
            return LegacyBackendKind::SoftGdi;
        }
        #[cfg(not(feature = "target-win95"))]
        {
            if std::env::var("HAUS_LEGACY_RENDERER").as_deref() == Ok("soft") {
                return LegacyBackendKind::SoftGdi;
            }
            #[cfg(feature = "d3d9")]
            if self.has_d3d9_dll {
                return LegacyBackendKind::D3d9;
            }
            LegacyBackendKind::SoftGdi
        }
    }
}

/// Internal renderer abstraction implemented by `gpui_soft`, `gpui_d3d9`, and `WindowRenderer`.
pub trait LegacyRenderer {
    fn backend_kind(&self) -> LegacyBackendKind;
    fn sprite_atlas(&self) -> Arc<dyn PlatformAtlas>;
    fn resize(&mut self, size: Size<DevicePixels>);
    fn draw(&mut self, scene: &Scene);
    fn is_subpixel_rendering_supported(&self) -> bool;
    fn gpu_specs(&self) -> GpuSpecs;
}

/// Tiered legacy window renderer selecting `D3d9Renderer` (Tier 1) when available
/// and automatically falling back to `SoftGdiRenderer` (Tier 3) when D3D9 / SM 2.0+ is unavailable.
#[cfg(target_os = "windows")]
pub enum WindowRenderer {
    #[cfg(all(feature = "d3d9", not(feature = "target-win95")))]
    D3d9(d3d9::draw::D3d9Renderer),
    SoftGdi(soft::gdi::SoftGdiRenderer),
}

#[cfg(target_os = "windows")]
impl WindowRenderer {
    pub fn new(hwnd: windows::Win32::Foundation::HWND, width: u32, height: u32) -> Self {
        let caps = RuntimeGraphicsCapabilities::probe();
        #[cfg(all(feature = "d3d9", not(feature = "target-win95")))]
        if caps.select_backend() == LegacyBackendKind::D3d9 {
            match d3d9::draw::D3d9Renderer::try_new(hwnd, width, height) {
                Ok(renderer) => return Self::D3d9(renderer),
                Err(err) => {
                    log::warn!("gpui_d3d9 unavailable ({err:#}); falling back to gpui_soft GDI");
                }
            }
        }
        let _ = (caps, width, height);
        Self::SoftGdi(soft::gdi::SoftGdiRenderer::new(hwnd))
    }

    pub fn draw_and_present(
        &mut self,
        scene: &Scene,
        target_hdc: Option<windows::Win32::Graphics::Gdi::HDC>,
    ) {
        match self {
            #[cfg(all(feature = "d3d9", not(feature = "target-win95")))]
            Self::D3d9(r) => r.draw_and_present(scene),
            Self::SoftGdi(r) => r.draw_and_present(scene, target_hdc),
        }
    }

    pub fn present_cached(
        &mut self,
        target_hdc: Option<windows::Win32::Graphics::Gdi::HDC>,
    ) {
        match self {
            #[cfg(all(feature = "d3d9", not(feature = "target-win95")))]
            Self::D3d9(r) => r.present_cached(),
            Self::SoftGdi(r) => r.present_cached(target_hdc),
        }
    }
}

#[cfg(target_os = "windows")]
impl LegacyRenderer for WindowRenderer {
    fn backend_kind(&self) -> LegacyBackendKind {
        match self {
            #[cfg(all(feature = "d3d9", not(feature = "target-win95")))]
            Self::D3d9(r) => r.backend_kind(),
            Self::SoftGdi(r) => r.backend_kind(),
        }
    }

    fn sprite_atlas(&self) -> Arc<dyn PlatformAtlas> {
        match self {
            #[cfg(all(feature = "d3d9", not(feature = "target-win95")))]
            Self::D3d9(r) => r.sprite_atlas(),
            Self::SoftGdi(r) => r.sprite_atlas(),
        }
    }

    fn resize(&mut self, size: Size<DevicePixels>) {
        match self {
            #[cfg(all(feature = "d3d9", not(feature = "target-win95")))]
            Self::D3d9(r) => r.resize(size),
            Self::SoftGdi(r) => r.resize(size),
        }
    }

    fn draw(&mut self, scene: &Scene) {
        match self {
            #[cfg(all(feature = "d3d9", not(feature = "target-win95")))]
            Self::D3d9(r) => r.draw(scene),
            Self::SoftGdi(r) => r.draw(scene),
        }
    }

    fn is_subpixel_rendering_supported(&self) -> bool {
        match self {
            #[cfg(all(feature = "d3d9", not(feature = "target-win95")))]
            Self::D3d9(r) => r.is_subpixel_rendering_supported(),
            Self::SoftGdi(r) => r.is_subpixel_rendering_supported(),
        }
    }

    fn gpu_specs(&self) -> GpuSpecs {
        match self {
            #[cfg(all(feature = "d3d9", not(feature = "target-win95")))]
            Self::D3d9(r) => r.gpu_specs(),
            Self::SoftGdi(r) => r.gpu_specs(),
        }
    }
}
