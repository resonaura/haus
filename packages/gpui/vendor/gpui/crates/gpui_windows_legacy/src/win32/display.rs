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
use windows::Win32::Foundation::{LPARAM, POINT, RECT};
use windows::Win32::Graphics::Gdi::{
    EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITOR_DEFAULTTOPRIMARY, MONITORINFOEXW,
    MonitorFromPoint,
};
use windows::Win32::UI::WindowsAndMessaging::MONITORINFOF_PRIMARY;
use windows::core::BOOL;

use super::dpi::{USER_DEFAULT_SCREEN_DPI, dpi_for_monitor};

/// NT 5.0+ display descriptor backed exclusively by `EnumDisplayMonitors` + `GetMonitorInfoW`.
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
        let mut info = MONITORINFOEXW::default();
        info.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
        if !unsafe { GetMonitorInfoW(handle, (&mut info as *mut MONITORINFOEXW).cast()) }.as_bool()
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

    pub(crate) fn primary_monitor() -> Option<Self> {
        let primary = unsafe { MonitorFromPoint(POINT { x: 0, y: 0 }, MONITOR_DEFAULTTOPRIMARY) };
        Self::from_monitor(primary).or_else(|| {
            enumerate_monitors()
                .into_iter()
                .find_map(|(h, is_primary)| is_primary.then(|| Self::from_monitor(h)).flatten())
                .or_else(|| {
                    enumerate_monitors()
                        .into_iter()
                        .find_map(|(h, _)| Self::from_monitor(h))
                })
        })
    }

    pub(crate) fn displays() -> Vec<Rc<dyn PlatformDisplay>> {
        enumerate_monitors()
            .into_iter()
            .filter_map(|(h, _)| Self::from_monitor(h).map(|d| Rc::new(d) as Rc<dyn PlatformDisplay>))
            .collect()
    }

    pub(crate) fn find_by_id(id: DisplayId) -> Option<Self> {
        enumerate_monitors()
            .into_iter()
            .filter_map(|(h, _)| Self::from_monitor(h))
            .find(|display| display.display_id == id)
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
