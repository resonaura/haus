/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

use std::rc::Rc;

use anyhow::Result;
use gpui::{Bounds, DevicePixels, DisplayId, Pixels, PlatformDisplay, Point, size};
use uuid::Uuid;
use windows::Win32::Foundation::{HWND, LPARAM, POINT, RECT};
use windows::Win32::Graphics::Gdi::{HDC, HMONITOR, MONITOR_DEFAULTTONEAREST, MONITOR_DEFAULTTOPRIMARY};
use windows::Win32::UI::WindowsAndMessaging::MONITORINFOF_PRIMARY;
use windows::core::BOOL;

#[cfg(not(feature = "target-win95"))]
use windows::Win32::Graphics::Gdi::{
    EnumDisplayMonitors, GetMonitorInfoW, MONITORINFO, MONITORINFOEXW, MonitorFromPoint,
    MonitorFromWindow,
};

#[cfg(feature = "target-win95")]
use std::sync::OnceLock;
#[cfg(feature = "target-win95")]
use windows::Win32::Graphics::Gdi::{MONITORINFO, MONITORINFOEXA};
#[cfg(feature = "target-win95")]
use windows::Win32::System::LibraryLoader::{GetModuleHandleA, GetProcAddress};
#[cfg(feature = "target-win95")]
use windows::Win32::UI::WindowsAndMessaging::{
    GetSystemMetrics, SM_CXSCREEN, SM_CYSCREEN, SPI_GETWORKAREA, SystemParametersInfoA,
};
#[cfg(feature = "target-win95")]
use windows::core::PCSTR;

use super::dpi::{USER_DEFAULT_SCREEN_DPI, dpi_for_monitor};
#[cfg(feature = "target-win95")]
use super::util::acp_to_utf8;

#[cfg(feature = "target-win95")]
type MonitorEnumProc = unsafe extern "system" fn(HMONITOR, HDC, *mut RECT, LPARAM) -> BOOL;

#[cfg(feature = "target-win95")]
struct Win98MultiMonApi {
    enum_monitors:
        unsafe extern "system" fn(HDC, *const RECT, Option<MonitorEnumProc>, LPARAM) -> BOOL,
    monitor_from_point: unsafe extern "system" fn(POINT, u32) -> HMONITOR,
    monitor_from_window: unsafe extern "system" fn(HWND, u32) -> HMONITOR,
    get_monitor_info_a: unsafe extern "system" fn(HMONITOR, *mut MONITORINFO) -> BOOL,
}

#[cfg(feature = "target-win95")]
fn multimon_api() -> Option<&'static Win98MultiMonApi> {
    static API: OnceLock<Option<Win98MultiMonApi>> = OnceLock::new();
    API.get_or_init(|| unsafe {
        let user32 = GetModuleHandleA(PCSTR(c"user32.dll".as_ptr().cast())).ok()?;
        let enum_monitors =
            GetProcAddress(user32, PCSTR(c"EnumDisplayMonitors".as_ptr().cast()))?;
        let monitor_from_point =
            GetProcAddress(user32, PCSTR(c"MonitorFromPoint".as_ptr().cast()))?;
        let monitor_from_window =
            GetProcAddress(user32, PCSTR(c"MonitorFromWindow".as_ptr().cast()))?;
        let get_monitor_info_a =
            GetProcAddress(user32, PCSTR(c"GetMonitorInfoA".as_ptr().cast()))?;
        Some(Win98MultiMonApi {
            enum_monitors: std::mem::transmute(enum_monitors),
            monitor_from_point: std::mem::transmute(monitor_from_point),
            monitor_from_window: std::mem::transmute(monitor_from_window),
            get_monitor_info_a: std::mem::transmute(get_monitor_info_a),
        })
    })
    .as_ref()
}

#[cfg(feature = "target-win95")]
fn win95_single_screen_rects() -> (RECT, RECT) {
    let w = unsafe { GetSystemMetrics(SM_CXSCREEN) }.max(640);
    let h = unsafe { GetSystemMetrics(SM_CYSCREEN) }.max(480);
    let monitor = RECT {
        left: 0,
        top: 0,
        right: w,
        bottom: h,
    };
    let mut work = monitor;
    unsafe {
        let _ = SystemParametersInfoA(
            SPI_GETWORKAREA,
            0,
            Some((&mut work as *mut RECT).cast()),
            Default::default(),
        );
    }
    if work.right <= work.left || work.bottom <= work.top {
        work = monitor;
    }
    (monitor, work)
}

#[cfg(feature = "target-win95")]
fn win95_primary_fallback() -> LegacyDisplay {
    let (rc_monitor, rc_work) = win95_single_screen_rects();
    let handle = HMONITOR(1 as *mut _);
    let dpi = dpi_for_monitor(handle);
    let scale_factor = (dpi as f32) / (USER_DEFAULT_SCREEN_DPI as f32);
    LegacyDisplay {
        handle,
        display_id: DisplayId::new(1),
        scale_factor,
        bounds: rect_to_logical_bounds(rc_monitor, scale_factor),
        visible_bounds: rect_to_logical_bounds(rc_work, scale_factor),
        uuid: Uuid::new_v5(&Uuid::NAMESPACE_OID, b"WIN95-PRIMARY"),
    }
}

/// Display descriptor supporting Win95 RTM single-display fallback, Win98+ dynamic multimon,
/// and NT 5.0+ `EnumDisplayMonitors` + `GetMonitorInfoW`.
#[derive(Debug, Clone, Copy)]
pub(crate) struct LegacyDisplay {
    pub(crate) handle: HMONITOR,
    display_id: DisplayId,
    scale_factor: f32,
    bounds: Bounds<Pixels>,
    visible_bounds: Bounds<Pixels>,
    uuid: Uuid,
}

impl LegacyDisplay {
    pub(crate) fn from_monitor(handle: HMONITOR) -> Option<Self> {
        if handle.is_invalid() {
            return None;
        }
        #[cfg(feature = "target-win95")]
        {
            let Some(api) = multimon_api() else {
                return Some(win95_primary_fallback());
            };
            let mut info = MONITORINFOEXA::default();
            info.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXA>() as u32;
            if !unsafe { (api.get_monitor_info_a)(handle, (&mut info as *mut MONITORINFOEXA).cast()) }
                .as_bool()
            {
                return None;
            }
            let dpi = dpi_for_monitor(handle);
            let scale_factor = (dpi as f32) / (USER_DEFAULT_SCREEN_DPI as f32);
            let bounds = rect_to_logical_bounds(info.monitorInfo.rcMonitor, scale_factor);
            let visible_bounds = rect_to_logical_bounds(info.monitorInfo.rcWork, scale_factor);
            let raw_bytes: Vec<u8> = info.szDevice.iter().map(|&c| c as u8).collect();
            let device_name = acp_to_utf8(&raw_bytes);
            let uuid = Uuid::new_v5(&Uuid::NAMESPACE_OID, device_name.as_bytes());
            let display_id = DisplayId::new(handle.0 as usize as u64);
            Some(Self {
                handle,
                display_id,
                scale_factor,
                bounds,
                visible_bounds,
                uuid,
            })
        }

        #[cfg(not(feature = "target-win95"))]
        {
            let mut info = MONITORINFOEXW::default();
            info.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
            if !unsafe { GetMonitorInfoW(handle, (&mut info as *mut MONITORINFOEXW).cast()) }
                .as_bool()
            {
                return None;
            }

            let dpi = dpi_for_monitor(handle);
            let scale_factor = (dpi as f32) / (USER_DEFAULT_SCREEN_DPI as f32);

            let bounds = rect_to_logical_bounds(info.monitorInfo.rcMonitor, scale_factor);
            let visible_bounds = rect_to_logical_bounds(info.monitorInfo.rcWork, scale_factor);

            let name_len = info
                .szDevice
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(info.szDevice.len());
            let device_name = String::from_utf16_lossy(&info.szDevice[..name_len]);
            let uuid = Uuid::new_v5(&Uuid::NAMESPACE_OID, device_name.as_bytes());
            let display_id = DisplayId::new(handle.0 as usize as u64);

            Some(Self {
                handle,
                display_id,
                scale_factor,
                bounds,
                visible_bounds,
                uuid,
            })
        }
    }

    pub(crate) fn for_window(hwnd: HWND) -> Option<Self> {
        #[cfg(feature = "target-win95")]
        {
            let Some(api) = multimon_api() else {
                return Some(win95_primary_fallback());
            };
            let monitor = unsafe { (api.monitor_from_window)(hwnd, MONITOR_DEFAULTTONEAREST.0) };
            Self::from_monitor(monitor).or_else(|| Some(win95_primary_fallback()))
        }
        #[cfg(not(feature = "target-win95"))]
        {
            let monitor = unsafe { MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST) };
            Self::from_monitor(monitor)
        }
    }

    /// Returns `(rcMonitor, rcWork)` in physical screen coordinates for the display hosting `hwnd`.
    pub(crate) fn monitor_rects_for_window(hwnd: HWND) -> Option<(RECT, RECT)> {
        #[cfg(feature = "target-win95")]
        {
            let Some(api) = multimon_api() else {
                return Some(win95_single_screen_rects());
            };
            let monitor = unsafe { (api.monitor_from_window)(hwnd, MONITOR_DEFAULTTONEAREST.0) };
            let mut info = MONITORINFO {
                cbSize: std::mem::size_of::<MONITORINFO>() as u32,
                ..Default::default()
            };
            if unsafe { (api.get_monitor_info_a)(monitor, &mut info) }.as_bool() {
                Some((info.rcMonitor, info.rcWork))
            } else {
                Some(win95_single_screen_rects())
            }
        }
        #[cfg(not(feature = "target-win95"))]
        {
            let monitor = unsafe { MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST) };
            let mut info = MONITORINFO {
                cbSize: std::mem::size_of::<MONITORINFO>() as u32,
                ..Default::default()
            };
            if unsafe { GetMonitorInfoW(monitor, &mut info) }.as_bool() {
                Some((info.rcMonitor, info.rcWork))
            } else {
                None
            }
        }
    }

    pub(crate) fn primary_monitor() -> Option<Self> {
        #[cfg(feature = "target-win95")]
        {
            let Some(api) = multimon_api() else {
                return Some(win95_primary_fallback());
            };
            let primary = unsafe {
                (api.monitor_from_point)(POINT { x: 0, y: 0 }, MONITOR_DEFAULTTOPRIMARY.0)
            };
            Self::from_monitor(primary).or_else(|| Some(win95_primary_fallback()))
        }
        #[cfg(not(feature = "target-win95"))]
        {
            let primary =
                unsafe { MonitorFromPoint(POINT { x: 0, y: 0 }, MONITOR_DEFAULTTOPRIMARY) };
            Self::from_monitor(primary).or_else(|| {
                enumerate_monitors()
                    .into_iter()
                    .find_map(|(h, is_primary)| {
                        is_primary.then(|| Self::from_monitor(h)).flatten()
                    })
                    .or_else(|| {
                        enumerate_monitors()
                            .into_iter()
                            .find_map(|(h, _)| Self::from_monitor(h))
                    })
            })
        }
    }

    pub(crate) fn displays() -> Vec<Rc<dyn PlatformDisplay>> {
        let list: Vec<Rc<dyn PlatformDisplay>> = enumerate_monitors()
            .into_iter()
            .filter_map(|(h, _)| Self::from_monitor(h).map(|d| Rc::new(d) as Rc<dyn PlatformDisplay>))
            .collect();
        #[cfg(feature = "target-win95")]
        if list.is_empty() {
            return vec![Rc::new(win95_primary_fallback()) as Rc<dyn PlatformDisplay>];
        }
        list
    }

    pub(crate) fn find_by_id(id: DisplayId) -> Option<Self> {
        let found = enumerate_monitors()
            .into_iter()
            .filter_map(|(h, _)| Self::from_monitor(h))
            .find(|display| display.display_id == id);
        #[cfg(feature = "target-win95")]
        if found.is_none() {
            let fallback = win95_primary_fallback();
            if fallback.display_id == id {
                return Some(fallback);
            }
        }
        found
    }

    pub(crate) fn scale_factor(&self) -> f32 {
        self.scale_factor
    }

    pub(crate) fn check_given_bounds(&self, bounds: Bounds<Pixels>) -> bool {
        let center = bounds.center();
        center.x >= self.bounds.left()
            && center.x <= self.bounds.right()
            && center.y >= self.bounds.top()
            && center.y <= self.bounds.bottom()
    }
}

impl PlatformDisplay for LegacyDisplay {
    fn id(&self) -> DisplayId {
        self.display_id
    }

    fn uuid(&self) -> Result<Uuid> {
        Ok(self.uuid)
    }

    fn bounds(&self) -> Bounds<Pixels> {
        self.bounds
    }

    fn visible_bounds(&self) -> Bounds<Pixels> {
        self.visible_bounds
    }
}

fn rect_to_logical_bounds(rect: RECT, scale_factor: f32) -> Bounds<Pixels> {
    let origin = Point {
        x: gpui::px((rect.left as f32) / scale_factor),
        y: gpui::px((rect.top as f32) / scale_factor),
    };
    let physical = size(
        DevicePixels((rect.right - rect.left).max(1)),
        DevicePixels((rect.bottom - rect.top).max(1)),
    );
    Bounds {
        origin,
        size: physical.to_pixels(scale_factor),
    }
}

fn enumerate_monitors() -> Vec<(HMONITOR, bool)> {
    #[cfg(feature = "target-win95")]
    {
        let Some(api) = multimon_api() else {
            return Vec::new();
        };
        unsafe extern "system" fn callback(
            hmonitor: HMONITOR,
            _hdc: HDC,
            _rect: *mut RECT,
            lparam: LPARAM,
        ) -> BOOL {
            let list = unsafe { &mut *(lparam.0 as *mut Vec<(HMONITOR, bool)>) };
            let is_primary = multimon_api().is_some_and(|api| {
                let mut info = MONITORINFO {
                    cbSize: std::mem::size_of::<MONITORINFO>() as u32,
                    ..Default::default()
                };
                unsafe { (api.get_monitor_info_a)(hmonitor, &mut info) }.as_bool()
                    && (info.dwFlags & MONITORINFOF_PRIMARY) != 0
            });
            list.push((hmonitor, is_primary));
            BOOL(1)
        }

        let mut monitors: Vec<(HMONITOR, bool)> = Vec::new();
        unsafe {
            let _ = (api.enum_monitors)(
                HDC::default(),
                std::ptr::null(),
                Some(callback),
                LPARAM((&mut monitors as *mut Vec<(HMONITOR, bool)>) as isize),
            );
        }
        monitors
    }

    #[cfg(not(feature = "target-win95"))]
    {
        unsafe extern "system" fn callback(
            hmonitor: HMONITOR,
            _hdc: HDC,
            _rect: *mut RECT,
            lparam: LPARAM,
        ) -> BOOL {
            let list = unsafe { &mut *(lparam.0 as *mut Vec<(HMONITOR, bool)>) };
            let mut info = MONITORINFOEXW::default();
            info.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
            let is_primary = unsafe {
                GetMonitorInfoW(hmonitor, (&mut info as *mut MONITORINFOEXW).cast()).as_bool()
            } && (info.monitorInfo.dwFlags & MONITORINFOF_PRIMARY) != 0;
            list.push((hmonitor, is_primary));
            BOOL(1)
        }

        let mut monitors: Vec<(HMONITOR, bool)> = Vec::new();
        unsafe {
            let _ = EnumDisplayMonitors(
                None,
                None,
                Some(callback),
                LPARAM((&mut monitors as *mut Vec<(HMONITOR, bool)>) as isize),
            );
        }
        monitors
    }
}
