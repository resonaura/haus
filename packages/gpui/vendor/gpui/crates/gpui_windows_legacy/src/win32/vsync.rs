/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

use std::time::{Duration, Instant};

use windows::Win32::Foundation::{CloseHandle, FreeLibrary, HANDLE};
use windows::Win32::Graphics::Gdi::{DEVMODEW, ENUM_CURRENT_SETTINGS, EnumDisplaySettingsW};
use windows::Win32::Media::{timeBeginPeriod, timeEndPeriod};
use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};
use windows::Win32::System::Threading::{
    CreateWaitableTimerW, INFINITE, SetWaitableTimer, WaitForSingleObject,
};
use windows::core::{BOOL, HRESULT, PCSTR, PCWSTR, w};

use super::dpi::is_vista_or_newer;

type DwmIsCompositionEnabledFn = unsafe extern "system" fn(*mut BOOL) -> HRESULT;
type DwmFlushFn = unsafe extern "system" fn() -> HRESULT;

struct DynamicDwm {
    module: windows::Win32::Foundation::HMODULE,
    is_composition_enabled: DwmIsCompositionEnabledFn,
    flush: DwmFlushFn,
}

impl DynamicDwm {
    fn load() -> Option<Self> {
        if !is_vista_or_newer() {
            return None;
        }
        unsafe {
            let module = LoadLibraryW(w!("dwmapi.dll")).ok()?;
            let is_comp = GetProcAddress(
                module,
                PCSTR(c"DwmIsCompositionEnabled".as_ptr().cast()),
            );
            let flush = GetProcAddress(module, PCSTR(c"DwmFlush".as_ptr().cast()));
            match (is_comp, flush) {
                (Some(is_comp), Some(flush)) => Some(Self {
                    module,
                    is_composition_enabled: std::mem::transmute(is_comp),
                    flush: std::mem::transmute(flush),
                }),
                _ => {
                    let _ = FreeLibrary(module);
                    None
                }
            }
        }
    }

    fn try_wait(&self) -> bool {
        unsafe {
            let mut enabled = BOOL(0);
            if (self.is_composition_enabled)(&mut enabled).is_ok() && enabled.as_bool() {
                return (self.flush)().is_ok();
            }
            false
        }
    }
}

impl Drop for DynamicDwm {
    fn drop(&mut self) {
        unsafe {
            let _ = FreeLibrary(self.module);
        }
    }
}

/// Frame pacer compatible with Windows XP SP3 through Windows 11.
/// - On Vista/7+ with Aero/DWM active: dynamically calls `dwmapi.dll!DwmFlush()`.
/// - On XP SP3 / Server 2003 / Classic theme: paces frames to monitor refresh rate
///   using `timeBeginPeriod(1)` + a kernel waitable timer (`CreateWaitableTimerW`).
pub(crate) struct LegacyVsyncProvider {
    dwm: Option<DynamicDwm>,
    waitable_timer: Option<HANDLE>,
    frame_interval: Duration,
    next_deadline: Instant,
    timer_period_active: bool,
}

impl LegacyVsyncProvider {
    pub(crate) fn new() -> Self {
        let dwm = DynamicDwm::load();
        let refresh_hz = query_primary_refresh_hz();
        let frame_interval = Duration::from_secs_f64(1.0 / (refresh_hz as f64));
        let waitable_timer = unsafe { CreateWaitableTimerW(None, false, PCWSTR::null()).ok() };
        let timer_period_active = unsafe { timeBeginPeriod(1) == 0 };

        Self {
            dwm,
            waitable_timer,
            frame_interval,
            next_deadline: Instant::now() + frame_interval,
            timer_period_active,
        }
    }

    pub(crate) fn wait_for_vsync(&mut self) {
        if let Some(dwm) = &self.dwm {
            if dwm.try_wait() {
                self.next_deadline = Instant::now() + self.frame_interval;
                return;
            }
        }

        let now = Instant::now();
        if self.next_deadline <= now {
            self.next_deadline = now + self.frame_interval;
            return;
        }
        let remaining = self.next_deadline - now;
        if let Some(timer) = self.waitable_timer {
            let ticks_100ns = (remaining.as_nanos() / 100).max(1).min(i64::MAX as u128) as i64;
            let due_time = -ticks_100ns;
            let armed =
                unsafe { SetWaitableTimer(timer, &due_time, 0, None, None, false).is_ok() };
            if armed {
                unsafe {
                    WaitForSingleObject(timer, INFINITE);
                }
            } else {
                std::thread::sleep(remaining);
            }
        } else {
            std::thread::sleep(remaining);
        }
        self.next_deadline += self.frame_interval;
        let after = Instant::now();
        if self.next_deadline < after {
            self.next_deadline = after + self.frame_interval;
        }
    }
}

impl Drop for LegacyVsyncProvider {
    fn drop(&mut self) {
        if let Some(timer) = self.waitable_timer.take() {
            unsafe {
                let _ = CloseHandle(timer);
            }
        }
        if self.timer_period_active {
            unsafe {
                timeEndPeriod(1);
            }
        }
    }
}

fn query_primary_refresh_hz() -> u32 {
    let mut mode = DEVMODEW {
        dmSize: std::mem::size_of::<DEVMODEW>() as u16,
        ..Default::default()
    };
    let ok = unsafe { EnumDisplaySettingsW(PCWSTR::null(), ENUM_CURRENT_SETTINGS, &mut mode) };
    if ok.as_bool() && mode.dmDisplayFrequency >= 30 && mode.dmDisplayFrequency <= 240 {
        mode.dmDisplayFrequency
    } else {
        60
    }
}
