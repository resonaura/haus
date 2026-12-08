/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

use std::ffi::c_void;
use std::sync::{Once, OnceLock};

use gpui::WindowAppearance;
use windows::Win32::Foundation::HWND;
use windows::Win32::Graphics::Gdi::{
    GetDC, GetDeviceCaps, HMONITOR, LOGPIXELSX, MONITOR_DEFAULTTONEAREST, MonitorFromWindow,
    ReleaseDC,
};
use windows::Win32::System::LibraryLoader::{GetModuleHandleW, GetProcAddress, LoadLibraryW};
use windows::Win32::System::SystemInformation::{GetVersionExW, OSVERSIONINFOW};
use windows::Win32::UI::WindowsAndMessaging::{
    GetSystemMetrics, SM_CXPADDEDBORDER, SM_CXSIZEFRAME, SM_CYSIZEFRAME, SYSTEM_METRICS_INDEX,
};
use windows::core::{BOOL, HRESULT, PCSTR, w};

pub(crate) const USER_DEFAULT_SCREEN_DPI: u32 = 96;

#[derive(Debug, Clone, Copy)]
pub(crate) struct WindowsVersion {
    pub major: u32,
    #[allow(dead_code)]
    pub minor: u32,
    pub build: u32,
}

#[repr(C)]
struct RtlOsVersionInfoW {
    os_version_info_size: u32,
    major_version: u32,
    minor_version: u32,
    build_number: u32,
    platform_id: u32,
    csd_version: [u16; 128],
}

/// Returns the true OS version via `ntdll.dll!RtlGetVersion` (falling back to `GetVersionExW`).
pub(crate) fn windows_version() -> WindowsVersion {
    static VERSION: OnceLock<WindowsVersion> = OnceLock::new();
    *VERSION.get_or_init(|| {
        type RtlGetVersionFn = unsafe extern "system" fn(*mut RtlOsVersionInfoW) -> i32;

        unsafe {
            if let Ok(ntdll) = GetModuleHandleW(w!("ntdll.dll")) {
                if let Some(proc) = GetProcAddress(ntdll, PCSTR(c"RtlGetVersion".as_ptr().cast())) {
                    let func: RtlGetVersionFn = std::mem::transmute(proc);
                    let mut info = RtlOsVersionInfoW {
                        os_version_info_size: std::mem::size_of::<RtlOsVersionInfoW>() as u32,
                        major_version: 0,
                        minor_version: 0,
                        build_number: 0,
                        platform_id: 0,
                        csd_version: [0; 128],
                    };
                    if func(&mut info) == 0 {
                        return WindowsVersion {
                            major: info.major_version,
                            minor: info.minor_version,
                            build: info.build_number,
                        };
                    }
                }
            }

            let mut osvi = OSVERSIONINFOW {
                dwOSVersionInfoSize: std::mem::size_of::<OSVERSIONINFOW>() as u32,
                ..Default::default()
            };
            if GetVersionExW(&mut osvi).is_ok() {
                return WindowsVersion {
                    major: osvi.dwMajorVersion,
                    minor: osvi.dwMinorVersion,
                    build: osvi.dwBuildNumber,
                };
            }
        }

        // Conservative Windows XP SP3 baseline.
        WindowsVersion {
            major: 5,
            minor: 1,
            build: 2600,
        }
    })
}

/// True on Windows Vista (NT 6.0) or newer.
#[inline]
pub(crate) fn is_vista_or_newer() -> bool {
    windows_version().major >= 6
}

/// True on Windows 10 1607 (build 14393) or newer, where `ToUnicode` supports flag `0x4`
/// without mutating the kernel dead-key buffer.
#[inline]
pub(crate) fn is_win10_1607_or_newer() -> bool {
    let v = windows_version();
    v.major > 10 || (v.major == 10 && v.build >= 14393)
}

/// Configures process DPI awareness using a dynamic NT 5.1 -> Win10 fallback chain
/// without static imports from `shcore.dll` or modern `user32.dll` exports.
pub(crate) fn init_process_dpi_awareness() {
    static INIT: Once = Once::new();
    INIT.call_once(|| unsafe {
        // 1. Windows 10 1703+: SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = -4)
        type SetProcessDpiAwarenessContextFn = unsafe extern "system" fn(isize) -> BOOL;
        if let Ok(user32) = GetModuleHandleW(w!("user32.dll")) {
            if let Some(proc) = GetProcAddress(
                user32,
                PCSTR(c"SetProcessDpiAwarenessContext".as_ptr().cast()),
            ) {
                let func: SetProcessDpiAwarenessContextFn = std::mem::transmute(proc);
                if func(-4).as_bool() {
                    return;
                }
            }
        }

        // 2. Windows 8.1+: shcore.dll!SetProcessDpiAwareness(PROCESS_PER_MONITOR_DPI_AWARE = 2)
        type SetProcessDpiAwarenessFn = unsafe extern "system" fn(i32) -> HRESULT;
        if let Ok(shcore) = LoadLibraryW(w!("shcore.dll")) {
            if let Some(proc) =
                GetProcAddress(shcore, PCSTR(c"SetProcessDpiAwareness".as_ptr().cast()))
            {
                let func: SetProcessDpiAwarenessFn = std::mem::transmute(proc);
                if func(2).is_ok() {
                    return;
                }
            }
        }

        // 3. Windows Vista/7/8: user32.dll!SetProcessDPIAware()
        type SetProcessDpiAwareFn = unsafe extern "system" fn() -> BOOL;
        if let Ok(user32) = GetModuleHandleW(w!("user32.dll")) {
            if let Some(proc) =
                GetProcAddress(user32, PCSTR(c"SetProcessDPIAware".as_ptr().cast()))
            {
                let func: SetProcessDpiAwareFn = std::mem::transmute(proc);
                let _ = func();
            }
        }
        // 4. Windows XP SP3 / Server 2003: system DPI queried via GetDeviceCaps(LOGPIXELSX).
    });
}

fn system_dpi_from_dc(hwnd: Option<HWND>) -> u32 {
    unsafe {
        let dc = GetDC(hwnd);
        if dc.is_invalid() {
            return USER_DEFAULT_SCREEN_DPI;
        }
        let dpi = GetDeviceCaps(Some(dc), LOGPIXELSX);
        ReleaseDC(hwnd, dc);
        if dpi > 0 {
            dpi as u32
        } else {
            USER_DEFAULT_SCREEN_DPI
        }
    }
}

pub(crate) fn dpi_for_monitor(monitor: HMONITOR) -> u32 {
    type GetDpiForMonitorFn =
        unsafe extern "system" fn(HMONITOR, i32, *mut u32, *mut u32) -> HRESULT;
    static GET_DPI_FOR_MONITOR: OnceLock<Option<GetDpiForMonitorFn>> = OnceLock::new();

    if let Some(func) = *GET_DPI_FOR_MONITOR.get_or_init(|| unsafe {
        let shcore = LoadLibraryW(w!("shcore.dll")).ok()?;
        let proc = GetProcAddress(shcore, PCSTR(c"GetDpiForMonitor".as_ptr().cast()))?;
        Some(std::mem::transmute(proc))
    }) {
        let mut dpi_x = 0u32;
        let mut dpi_y = 0u32;
        // MDT_EFFECTIVE_DPI = 0
        if unsafe { func(monitor, 0, &mut dpi_x, &mut dpi_y) }.is_ok() && dpi_x > 0 {
            return dpi_x;
        }
    }

    system_dpi_from_dc(None)
}

pub(crate) fn dpi_for_window(hwnd: HWND) -> u32 {
    type GetDpiForWindowFn = unsafe extern "system" fn(HWND) -> u32;
    static GET_DPI_FOR_WINDOW: OnceLock<Option<GetDpiForWindowFn>> = OnceLock::new();

    if let Some(func) = *GET_DPI_FOR_WINDOW.get_or_init(|| unsafe {
        let user32 = GetModuleHandleW(w!("user32.dll")).ok()?;
        let proc = GetProcAddress(user32, PCSTR(c"GetDpiForWindow".as_ptr().cast()))?;
        Some(std::mem::transmute(proc))
    }) {
        let dpi = unsafe { func(hwnd) };
        if dpi > 0 {
            return dpi;
        }
    }

    let monitor = unsafe { MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST) };
    if !monitor.is_invalid() {
        return dpi_for_monitor(monitor);
    }

    system_dpi_from_dc(Some(hwnd))
}

pub(crate) fn system_metrics_for_dpi(index: SYSTEM_METRICS_INDEX, dpi: u32) -> i32 {
    type GetSystemMetricsForDpiFn = unsafe extern "system" fn(i32, u32) -> i32;
    static GET_SYSTEM_METRICS_FOR_DPI: OnceLock<Option<GetSystemMetricsForDpiFn>> = OnceLock::new();

    if let Some(func) = *GET_SYSTEM_METRICS_FOR_DPI.get_or_init(|| unsafe {
        let user32 = GetModuleHandleW(w!("user32.dll")).ok()?;
        let proc = GetProcAddress(user32, PCSTR(c"GetSystemMetricsForDpi".as_ptr().cast()))?;
        Some(std::mem::transmute(proc))
    }) {
        return unsafe { func(index.0, dpi) };
    }

    unsafe { GetSystemMetrics(index) }
}

pub(crate) fn frame_thickness_x(dpi: u32) -> i32 {
    let base = system_metrics_for_dpi(SM_CXSIZEFRAME, dpi);
    if is_vista_or_newer() {
        base + system_metrics_for_dpi(SM_CXPADDEDBORDER, dpi)
    } else {
        base
    }
}

pub(crate) fn frame_thickness_y(dpi: u32) -> i32 {
    let base = system_metrics_for_dpi(SM_CYSIZEFRAME, dpi);
    if is_vista_or_newer() {
        base + system_metrics_for_dpi(SM_CXPADDEDBORDER, dpi)
    } else {
        base
    }
}

/// Opportunistically applies dark titlebar chrome on Windows 10 2004+ via dynamic `dwmapi.dll`.
/// Silent no-op on Windows XP / Vista / 7 / 8.1.
pub(crate) fn try_configure_dwm_dark_mode(hwnd: HWND, appearance: WindowAppearance) {
    if windows_version().major < 10 {
        return;
    }
    type DwmSetWindowAttributeFn =
        unsafe extern "system" fn(HWND, u32, *const c_void, u32) -> HRESULT;
    static DWM_SET_ATTR: OnceLock<Option<DwmSetWindowAttributeFn>> = OnceLock::new();

    if let Some(func) = *DWM_SET_ATTR.get_or_init(|| unsafe {
        let dwmapi = LoadLibraryW(w!("dwmapi.dll")).ok()?;
        let proc = GetProcAddress(dwmapi, PCSTR(c"DwmSetWindowAttribute".as_ptr().cast()))?;
        Some(std::mem::transmute(proc))
    }) {
        const DWMWA_USE_IMMERSIVE_DARK_MODE: u32 = 20;
        let dark: BOOL = matches!(
            appearance,
            WindowAppearance::Dark | WindowAppearance::VibrantDark
        )
        .into();
        unsafe {
            let _ = func(
                hwnd,
                DWMWA_USE_IMMERSIVE_DARK_MODE,
                (&dark as *const BOOL).cast(),
                std::mem::size_of::<BOOL>() as u32,
            );
        }
    }
}
