/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

use std::sync::OnceLock;

use gpui::{CursorStyle, Pixels, Point, WindowAppearance, px};
use gpui_util::ResultExt;
use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
use windows::Win32::System::Registry::HKEY_CURRENT_USER;
use windows::Win32::UI::WindowsAndMessaging::{
    HCURSOR, IDC_ARROW, IDC_CROSS, IDC_HAND, IDC_IBEAM, IDC_NO, IDC_SIZENESW, IDC_SIZENS,
    IDC_SIZENWSE, IDC_SIZEWE, IMAGE_CURSOR, LR_DEFAULTSIZE, LR_SHARED, WM_APP,
};
#[cfg(feature = "target-win95")]
use windows::Win32::UI::WindowsAndMessaging::LoadImageA;
#[cfg(feature = "target-win95")]
use windows::core::PCSTR;
#[cfg(not(feature = "target-win95"))]
use windows::Win32::UI::WindowsAndMessaging::LoadImageW;

#[cfg(feature = "target-win95")]
pub(crate) use super::winapi::{acp_to_utf8, utf8_to_acp_null};
#[cfg(not(feature = "target-win95"))]
pub(crate) use super::winapi::to_wide_null;
pub(crate) use super::winapi::{
    def_window_proc, dispatch_message, get_message, get_module_handle, get_window_long,
    peek_message, post_message, read_registry_dword, read_registry_string, send_message,
    set_window_long, set_window_text, system_parameters_info,
};

pub(crate) const WM_GPUI_CURSOR_STYLE_CHANGED: u32 = WM_APP + 1;
pub(crate) const WM_GPUI_CLOSE_ONE_WINDOW: u32 = WM_APP + 2;
pub(crate) const WM_GPUI_TASK_DISPATCHED_ON_MAIN_THREAD: u32 = WM_APP + 3;
pub(crate) const WM_GPUI_FORCE_UPDATE_WINDOW: u32 = WM_APP + 4;
pub(crate) const WM_GPUI_KEYBOARD_LAYOUT_CHANGED: u32 = WM_APP + 5;
pub(crate) const WM_GPUI_KEYDOWN: u32 = WM_APP + 6;
pub(crate) const WM_GPUI_END_SESSION: u32 = WM_APP + 7;
pub(crate) const WM_GPUI_TRAY_NOTIFY: u32 = WM_APP + 8;

/// Thread-safe wrapper around Win32 `HWND`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct SafeHwnd(pub HWND);

unsafe impl Send for SafeHwnd {}
unsafe impl Sync for SafeHwnd {}

impl SafeHwnd {
    #[inline]
    pub(crate) fn as_raw(self) -> HWND {
        self.0
    }
}

impl From<HWND> for SafeHwnd {
    fn from(hwnd: HWND) -> Self {
        Self(hwnd)
    }
}

/// Thread-safe wrapper around Win32 `HCURSOR`.
#[derive(Clone, Copy, Debug)]
pub(crate) struct SafeCursor(pub HCURSOR);

unsafe impl Send for SafeCursor {}
unsafe impl Sync for SafeCursor {}

pub(crate) trait HiLoWord {
    fn hiword(&self) -> u16;
    fn loword(&self) -> u16;
    fn signed_hiword(&self) -> i16;
    fn signed_loword(&self) -> i16;
}

impl HiLoWord for WPARAM {
    #[inline]
    fn hiword(&self) -> u16 {
        ((self.0 >> 16) & 0xFFFF) as u16
    }

    #[inline]
    fn loword(&self) -> u16 {
        (self.0 & 0xFFFF) as u16
    }

    #[inline]
    fn signed_hiword(&self) -> i16 {
        ((self.0 >> 16) & 0xFFFF) as i16
    }

    #[inline]
    fn signed_loword(&self) -> i16 {
        (self.0 & 0xFFFF) as i16
    }
}

impl HiLoWord for LPARAM {
    #[inline]
    fn hiword(&self) -> u16 {
        ((self.0 >> 16) & 0xFFFF) as u16
    }

    #[inline]
    fn loword(&self) -> u16 {
        (self.0 & 0xFFFF) as u16
    }

    #[inline]
    fn signed_hiword(&self) -> i16 {
        ((self.0 >> 16) & 0xFFFF) as i16
    }

    #[inline]
    fn signed_loword(&self) -> i16 {
        (self.0 & 0xFFFF) as i16
    }
}

#[inline]
pub(crate) fn logical_point(x: f32, y: f32, scale_factor: f32) -> Point<Pixels> {
    Point {
        x: px(x / scale_factor),
        y: px(y / scale_factor),
    }
}

#[allow(dead_code)]
pub(crate) fn credentials_target_name(url: &str) -> String {
    format!("haus:url={url}")
}

/// Detects system light/dark preference without WinRT `UISettings`.
/// On Win95/2000/XP/Vista/7 (where `AppsUseLightTheme` does not exist), defaults to `Light`.
pub(crate) fn system_appearance() -> WindowAppearance {
    match read_registry_dword(
        HKEY_CURRENT_USER,
        "Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize",
        "AppsUseLightTheme",
    ) {
        Some(0) => WindowAppearance::Dark,
        _ => WindowAppearance::Light,
    }
}

pub(crate) fn should_auto_hide_scrollbars() -> bool {
    matches!(
        read_registry_dword(
            HKEY_CURRENT_USER,
            "Control Panel\\Accessibility",
            "DynamicScrollbars",
        ),
        Some(1)
    )
}

pub(crate) fn load_cursor(style: CursorStyle) -> Option<HCURSOR> {
    static ARROW: OnceLock<SafeCursor> = OnceLock::new();
    static IBEAM: OnceLock<SafeCursor> = OnceLock::new();
    static CROSS: OnceLock<SafeCursor> = OnceLock::new();
    static HAND: OnceLock<SafeCursor> = OnceLock::new();
    static SIZEWE: OnceLock<SafeCursor> = OnceLock::new();
    static SIZENS: OnceLock<SafeCursor> = OnceLock::new();
    static SIZENWSE: OnceLock<SafeCursor> = OnceLock::new();
    static SIZENESW: OnceLock<SafeCursor> = OnceLock::new();
    static NO: OnceLock<SafeCursor> = OnceLock::new();

    let (lock, name) = match style {
        CursorStyle::IBeam | CursorStyle::IBeamCursorForVerticalLayout => (&IBEAM, IDC_IBEAM),
        CursorStyle::Crosshair => (&CROSS, IDC_CROSS),
        CursorStyle::PointingHand | CursorStyle::DragLink => (&HAND, IDC_HAND),
        CursorStyle::ResizeLeft
        | CursorStyle::ResizeRight
        | CursorStyle::ResizeLeftRight
        | CursorStyle::ResizeColumn => (&SIZEWE, IDC_SIZEWE),
        CursorStyle::ResizeUp
        | CursorStyle::ResizeDown
        | CursorStyle::ResizeUpDown
        | CursorStyle::ResizeRow => (&SIZENS, IDC_SIZENS),
        CursorStyle::ResizeUpLeftDownRight => (&SIZENWSE, IDC_SIZENWSE),
        CursorStyle::ResizeUpRightDownLeft => (&SIZENESW, IDC_SIZENESW),
        CursorStyle::OperationNotAllowed => (&NO, IDC_NO),
        _ => (&ARROW, IDC_ARROW),
    };

    Some(
        lock.get_or_init(|| {
            #[cfg(feature = "target-win95")]
            let h = unsafe {
                // `IDC_HAND` was introduced in Windows 98 / 2000; fall back to `IDC_ARROW` on Win95 RTM.
                LoadImageA(
                    None,
                    PCSTR(name.0 as *const u8),
                    IMAGE_CURSOR,
                    0,
                    0,
                    LR_DEFAULTSIZE | LR_SHARED,
                )
                .or_else(|_| {
                    LoadImageA(
                        None,
                        PCSTR(IDC_ARROW.0 as *const u8),
                        IMAGE_CURSOR,
                        0,
                        0,
                        LR_DEFAULTSIZE | LR_SHARED,
                    )
                })
            }
            .log_err()
            .unwrap_or_default();

            #[cfg(not(feature = "target-win95"))]
            let h = unsafe {
                LoadImageW(None, name, IMAGE_CURSOR, 0, 0, LR_DEFAULTSIZE | LR_SHARED)
            }
            .log_err()
            .unwrap_or_default();

            SafeCursor(HCURSOR(h.0))
        })
        .0,
    )
}
