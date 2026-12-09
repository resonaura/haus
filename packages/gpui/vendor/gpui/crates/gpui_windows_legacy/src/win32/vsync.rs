/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

use std::time::{Duration, Instant};

use parking_lot::{Condvar, Mutex};
use windows::Win32::Graphics::Gdi::ENUM_CURRENT_SETTINGS;
use windows::Win32::Media::{timeBeginPeriod, timeEndPeriod};

#[cfg(feature = "target-win95")]
use windows::Win32::Graphics::Gdi::{DEVMODEA, EnumDisplaySettingsA};
#[cfg(feature = "target-win95")]
use windows::core::PCSTR;

#[cfg(not(feature = "target-win95"))]
use windows::Win32::Foundation::{CloseHandle, FreeLibrary, HANDLE};
#[cfg(not(feature = "target-win95"))]
use windows::Win32::Graphics::Gdi::{DEVMODEW, EnumDisplaySettingsW};
#[cfg(not(feature = "target-win95"))]
use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};
#[cfg(not(feature = "target-win95"))]
use windows::Win32::System::Threading::{
    CreateWaitableTimerW, INFINITE, SetWaitableTimer, WaitForSingleObject,
};
#[cfg(not(feature = "target-win95"))]
use windows::core::{BOOL, HRESULT, PCSTR, PCWSTR, w};

#[cfg(not(feature = "target-win95"))]
use super::dpi::is_vista_or_newer;

#[cfg(not(feature = "target-win95"))]
type DwmIsCompositionEnabledFn = unsafe extern "system" fn(*mut BOOL) -> HRESULT;
#[cfg(not(feature = "target-win95"))]
type DwmFlushFn = unsafe extern "system" fn() -> HRESULT;

#[cfg(not(feature = "target-win95"))]
struct DynamicDwm {
    module: windows::Win32::Foundation::HMODULE,
    is_composition_enabled: DwmIsCompositionEnabledFn,
    flush: DwmFlushFn,
}

#[cfg(not(feature = "target-win95"))]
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

#[cfg(not(feature = "target-win95"))]
impl Drop for DynamicDwm {
    fn drop(&mut self) {
        unsafe {
            let _ = FreeLibrary(self.module);
        }
    }
}

/// Demand-driven frame wake signal shared between platform windows and the VSync pacer.
/// Parks the pacer thread with zero CPU wakeups when idle and wakes immediately on dirty frames.
pub(crate) struct FrameSignal {
    state: Mutex<(bool, bool)>, // (requested, stopped)
    cv: Condvar,
}

impl FrameSignal {
    pub(crate) fn new() -> Self {
        Self {
            state: Mutex::new((false, false)),
            cv: Condvar::new(),
        }
    }

    pub(crate) fn reset(&self) {
        let mut s = self.state.lock();
        s.1 = false;
    }

    pub(crate) fn request(&self) {
        let mut s = self.state.lock();
        if !s.0 {
            s.0 = true;
            self.cv.notify_one();
        }
    }

    pub(crate) fn stop(&self) {
        let mut s = self.state.lock();
        s.1 = true;
        self.cv.notify_all();
    }

    pub(crate) fn is_stopped(&self) -> bool {
        self.state.lock().1
    }

    pub(crate) fn wait_for_request(&self) -> bool {
        let mut s = self.state.lock();
        while !s.0 && !s.1 {
            self.cv.wait(&mut s);
        }
        if s.1 {
            return false;
        }
        s.0 = false;
        true
    }
}

/// Frame pacer compatible with Windows 95 RTM through Windows 11.
/// - On Win95 RTM (`target-win95`): paces frames using `winmm.dll!timeBeginPeriod(1)` + `Sleep`
///   (zero `CreateWaitableTimerW`, `SetWaitableTimer`, or `dwmapi.dll` references).
/// - On XP/2000 Classic: paces frames using `timeBeginPeriod(1)` + `CreateWaitableTimerW`.
/// - On Vista/7+ with Aero/DWM active: dynamically calls `dwmapi.dll!DwmFlush()`.
pub(crate) struct LegacyVsyncProvider {
    #[cfg(not(feature = "target-win95"))]
    dwm: Option<DynamicDwm>,
    #[cfg(not(feature = "target-win95"))]
    waitable_timer: Option<HANDLE>,
    frame_interval: Duration,
    next_deadline: Instant,
    timer_period_active: bool,
}

impl LegacyVsyncProvider {
    pub(crate) fn new() -> Self {
        let refresh_hz = query_primary_refresh_hz();
        let frame_interval = Duration::from_secs_f64(1.0 / (refresh_hz as f64));
        let timer_period_active = unsafe { timeBeginPeriod(1) == 0 };

        #[cfg(feature = "target-win95")]
        {
            Self {
                frame_interval,
                next_deadline: Instant::now() + frame_interval,
                timer_period_active,
            }
        }
        #[cfg(not(feature = "target-win95"))]
        {
            let dwm = DynamicDwm::load();
            let waitable_timer = unsafe { CreateWaitableTimerW(None, false, PCWSTR::null()).ok() };
            Self {
                dwm,
                waitable_timer,
                frame_interval,
                next_deadline: Instant::now() + frame_interval,
                timer_period_active,
            }
        }
    }

    pub(crate) fn wait_for_vsync(&mut self) {
        #[cfg(not(feature = "target-win95"))]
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
        #[cfg(not(feature = "target-win95"))]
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
        #[cfg(feature = "target-win95")]
        {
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
        #[cfg(not(feature = "target-win95"))]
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
    #[cfg(feature = "target-win95")]
    {
        let mut mode = DEVMODEA {
            dmSize: std::mem::size_of::<DEVMODEA>() as u16,
            ..Default::default()
        };
        let ok = unsafe { EnumDisplaySettingsA(PCSTR::null(), ENUM_CURRENT_SETTINGS, &mut mode) };
        if ok.as_bool() && mode.dmDisplayFrequency >= 30 && mode.dmDisplayFrequency <= 240 {
            mode.dmDisplayFrequency
        } else {
            60
        }
    }
    #[cfg(not(feature = "target-win95"))]
    {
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
}
