/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

#[cfg(target_os = "windows")]
use windows::Win32::{
    Foundation::HWND,
    Graphics::Gdi::{
        BI_RGB, BITMAPINFO, BITMAPINFOHEADER, BitBlt, CreateCompatibleDC, CreateDIBSection,
        DIB_RGB_COLORS, DeleteDC, DeleteObject, GetDC, HBITMAP, HDC, HGDIOBJ, ReleaseDC, SRCCOPY,
        SelectObject,
    },
};

/// Win32 GDI top-down 32-bit BGRA DIB section presenter.
/// Compatible with every Windows NT/9x version from Windows 95 / NT 4.0 / 2000 / XP SP3 onward.
#[cfg(target_os = "windows")]
pub struct GdiPresenter {
    hwnd: HWND,
    mem_dc: HDC,
    bitmap: HBITMAP,
    old_obj: HGDIOBJ,
    bits: *mut u8,
    width: u32,
    height: u32,
}

#[cfg(target_os = "windows")]
impl GdiPresenter {
    pub fn new(hwnd: HWND) -> Self {
        Self {
            hwnd,
            mem_dc: HDC::default(),
            bitmap: HBITMAP::default(),
            old_obj: HGDIOBJ::default(),
            bits: std::ptr::null_mut(),
            width: 0,
            height: 0,
        }
    }

    fn ensure_surface(&mut self, width: u32, height: u32) -> bool {
        if width == 0 || height == 0 {
            return false;
        }
        if self.width == width && self.height == height && !self.bits.is_null() {
            return true;
        }

        self.release_surface();

        unsafe {
            let screen_dc = GetDC(Some(self.hwnd));
            if screen_dc.is_invalid() {
                return false;
            }
            let mem_dc = CreateCompatibleDC(Some(screen_dc));
            if mem_dc.is_invalid() {
                ReleaseDC(Some(self.hwnd), screen_dc);
                return false;
            }

            let bmi = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: width as i32,
                    // Negative height selects a top-down DIB matching GPUI's Y-down coordinates.
                    biHeight: -(height as i32),
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..Default::default()
                },
                ..Default::default()
            };

            let mut bits: *mut std::ffi::c_void = std::ptr::null_mut();
            let bitmap = match CreateDIBSection(
                Some(mem_dc),
                &bmi,
                DIB_RGB_COLORS,
                &mut bits,
                None,
                0,
            ) {
                Ok(bmp) => bmp,
                Err(_) => {
                    let _ = DeleteDC(mem_dc);
                    ReleaseDC(Some(self.hwnd), screen_dc);
                    return false;
                }
            };

            let old_obj = SelectObject(mem_dc, HGDIOBJ(bitmap.0));
            ReleaseDC(Some(self.hwnd), screen_dc);

            self.mem_dc = mem_dc;
            self.bitmap = bitmap;
            self.old_obj = old_obj;
            self.bits = bits.cast::<u8>();
            self.width = width;
            self.height = height;
            true
        }
    }

    /// Uploads a BGRA8 framebuffer and blits it onto the target HWND (or supplied paint HDC).
    pub fn present(&mut self, bgra: &[u8], width: u32, height: u32, target_hdc: Option<HDC>) {
        if !self.ensure_surface(width, height) {
            return;
        }
        let byte_len = (width as usize) * (height as usize) * 4;
        if bgra.len() < byte_len || self.bits.is_null() {
            return;
        }
        unsafe {
            std::ptr::copy_nonoverlapping(bgra.as_ptr(), self.bits, byte_len);
            let (hdc, must_release) = match target_hdc {
                Some(hdc) => (hdc, false),
                None => (GetDC(Some(self.hwnd)), true),
            };
            if !hdc.is_invalid() {
                let _ = BitBlt(
                    hdc,
                    0,
                    0,
                    width as i32,
                    height as i32,
                    Some(self.mem_dc),
                    0,
                    0,
                    SRCCOPY,
                );
                if must_release {
                    ReleaseDC(Some(self.hwnd), hdc);
                }
            }
        }
    }

    fn release_surface(&mut self) {
        unsafe {
            if !self.mem_dc.is_invalid() {
                if !self.old_obj.is_invalid() {
                    SelectObject(self.mem_dc, self.old_obj);
                    self.old_obj = HGDIOBJ::default();
                }
                let _ = DeleteDC(self.mem_dc);
                self.mem_dc = HDC::default();
            }
            if !self.bitmap.is_invalid() {
                let _ = DeleteObject(HGDIOBJ(self.bitmap.0));
                self.bitmap = HBITMAP::default();
            }
        }
        self.bits = std::ptr::null_mut();
        self.width = 0;
        self.height = 0;
    }
}

#[cfg(target_os = "windows")]
impl Drop for GdiPresenter {
    fn drop(&mut self) {
        self.release_surface();
    }
}

/// Complete Tier-3 renderer combining the parallel CPU rasterizer (`SoftwareRenderer`)
/// with the Win32 GDI `CreateDIBSection` + `BitBlt` presenter (`GdiPresenter`).
#[cfg(target_os = "windows")]
pub struct SoftGdiRenderer {
    software: super::SoftwareRenderer,
    presenter: GdiPresenter,
}

#[cfg(target_os = "windows")]
impl SoftGdiRenderer {
    pub fn new(hwnd: HWND) -> Self {
        Self {
            software: super::SoftwareRenderer::new(),
            presenter: GdiPresenter::new(hwnd),
        }
    }

    pub fn draw_and_present(&mut self, scene: &gpui::Scene, target_hdc: Option<HDC>) {
        self.software.draw_scene(scene);
        self.presenter.present(
            self.software.framebuffer_bgra(),
            self.software.width(),
            self.software.height(),
            target_hdc,
        );
    }

    pub fn present_cached(&mut self, target_hdc: Option<HDC>) {
        if self.software.width() > 0 && self.software.height() > 0 {
            self.presenter.present(
                self.software.framebuffer_bgra(),
                self.software.width(),
                self.software.height(),
                target_hdc,
            );
        }
    }
}

#[cfg(target_os = "windows")]
impl crate::renderer::LegacyRenderer for SoftGdiRenderer {
    fn backend_kind(&self) -> crate::renderer::LegacyBackendKind {
        crate::renderer::LegacyBackendKind::SoftGdi
    }

    fn sprite_atlas(&self) -> std::sync::Arc<dyn gpui::PlatformAtlas> {
        self.software.sprite_atlas()
    }

    fn resize(&mut self, size: gpui::Size<gpui::DevicePixels>) {
        self.software.resize(size);
    }

    fn draw(&mut self, scene: &gpui::Scene) {
        self.draw_and_present(scene, None);
    }

    fn is_subpixel_rendering_supported(&self) -> bool {
        true
    }

    fn gpu_specs(&self) -> gpui::GpuSpecs {
        gpui::GpuSpecs {
            is_software_emulated: true,
            device_name: "Haus gpui_soft CPU Rasterizer (GDI)".to_string(),
            driver_name: "Win32 GDI BitBlt".to_string(),
            driver_info: "NT 5.1+ Software Backend".to_string(),
        }
    }
}
