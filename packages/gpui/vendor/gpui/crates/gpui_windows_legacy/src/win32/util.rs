/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

use std::sync::OnceLock;

use gpui::{CursorStyle, Pixels, Point, WindowAppearance, px};
use gpui_util::ResultExt;
use windows::Win32::Foundation::{ERROR_SUCCESS, HMODULE, HWND, LPARAM, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Registry::{
    HKEY, HKEY_CURRENT_USER, KEY_READ, REG_DWORD, REG_SZ, REG_VALUE_TYPE, RegCloseKey,
    RegOpenKeyExW, RegQueryValueExW,
};
use windows::Win32::UI::WindowsAndMessaging::{
    HCURSOR, IDC_ARROW, IDC_CROSS, IDC_HAND, IDC_IBEAM, IDC_NO, IDC_SIZENESW, IDC_SIZENS,
    IDC_SIZENWSE, IDC_SIZEWE, IMAGE_CURSOR, LR_DEFAULTSIZE, LR_SHARED, LoadImageW,
    WINDOW_LONG_PTR_INDEX, WM_APP,
};
use windows::core::{PCWSTR, w};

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

pub(crate) unsafe fn get_window_long(hwnd: HWND, nindex: WINDOW_LONG_PTR_INDEX) -> isize {
    #[cfg(target_pointer_width = "64")]
    unsafe {
        windows::Win32::UI::WindowsAndMessaging::GetWindowLongPtrW(hwnd, nindex)
    }
    #[cfg(target_pointer_width = "32")]
    unsafe {
        windows::Win32::UI::WindowsAndMessaging::GetWindowLongW(hwnd, nindex) as isize
    }
}

pub(crate) unsafe fn set_window_long(
    hwnd: HWND,
    nindex: WINDOW_LONG_PTR_INDEX,
    dwnewlong: isize,
) -> isize {
    #[cfg(target_pointer_width = "64")]
    unsafe {
        windows::Win32::UI::WindowsAndMessaging::SetWindowLongPtrW(hwnd, nindex, dwnewlong)
    }
    #[cfg(target_pointer_width = "32")]
    unsafe {
        windows::Win32::UI::WindowsAndMessaging::SetWindowLongW(hwnd, nindex, dwnewlong as i32)
            as isize
    }
}

#[inline]
pub(crate) fn logical_point(x: f32, y: f32, scale_factor: f32) -> Point<Pixels> {
    Point {
        x: px(x / scale_factor),
        y: px(y / scale_factor),
    }
}

pub(crate) fn to_wide_null(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

pub(crate) fn get_module_handle() -> HMODULE {
    unsafe { GetModuleHandleW(None).unwrap_or_default() }
}

pub(crate) fn credentials_target_name(url: &str) -> String {
    format!("haus:url={url}")
}

/// Reads a `REG_SZ` string value using NT 5.1-safe `RegOpenKeyExW` + `RegQueryValueExW`
/// (avoiding `RegGetValueW`, which is missing on Windows XP x86).
pub(crate) fn read_registry_string(root: HKEY, subkey: &str, value_name: &str) -> Option<String> {
    let subkey_w = to_wide_null(subkey);
    let value_w = to_wide_null(value_name);
    let mut hkey = HKEY::default();

    unsafe {
        if RegOpenKeyExW(
            root,
            PCWSTR(subkey_w.as_ptr()),
            Some(0),
            KEY_READ,
            &mut hkey,
        ) != ERROR_SUCCESS
        {
            return None;
        }
    }

    let mut reg_type = REG_VALUE_TYPE::default();
    let mut byte_len: u32 = 0;
    let query_size = unsafe {
        RegQueryValueExW(
            hkey,
            PCWSTR(value_w.as_ptr()),
            None,
            Some(&mut reg_type),
            None,
            Some(&mut byte_len),
        )
    };
    if query_size != ERROR_SUCCESS || reg_type != REG_SZ || byte_len == 0 {
        unsafe {
            let _ = RegCloseKey(hkey);
        }
        return None;
    }

    let mut buf = vec![0u16; (byte_len as usize).div_ceil(2)];
    let mut actual_bytes = (buf.len() * 2) as u32;
    let status = unsafe {
        RegQueryValueExW(
            hkey,
            PCWSTR(value_w.as_ptr()),
            None,
            Some(&mut reg_type),
            Some(buf.as_mut_ptr().cast::<u8>()),
            Some(&mut actual_bytes),
        )
    };
    unsafe {
        let _ = RegCloseKey(hkey);
    }

    if status != ERROR_SUCCESS {
        return None;
    }
    let words = (actual_bytes as usize) / 2;
    let slice = &buf[..words.min(buf.len())];
    let trimmed_len = slice.iter().position(|&c| c == 0).unwrap_or(slice.len());
    Some(String::from_utf16_lossy(&slice[..trimmed_len]))
}

/// Reads a `REG_DWORD` value using NT 5.1-safe `RegOpenKeyExW` + `RegQueryValueExW`.
pub(crate) fn read_registry_dword(root: HKEY, subkey: PCWSTR, value_name: PCWSTR) -> Option<u32> {
    let mut hkey = HKEY::default();
    unsafe {
        if RegOpenKeyExW(root, subkey, Some(0), KEY_READ, &mut hkey) != ERROR_SUCCESS {
            return None;
        }
    }
    let mut reg_type = REG_VALUE_TYPE::default();
    let mut value: u32 = 0;
    let mut byte_len = std::mem::size_of::<u32>() as u32;
    let status = unsafe {
        RegQueryValueExW(
            hkey,
            value_name,
            None,
            Some(&mut reg_type),
            Some((&mut value as *mut u32).cast::<u8>()),
            Some(&mut byte_len),
        )
    };
    unsafe {
        let _ = RegCloseKey(hkey);
    }
    if status == ERROR_SUCCESS && reg_type == REG_DWORD {
        Some(value)
    } else {
        None
    }
}

/// Detects system light/dark preference without WinRT `UISettings`.
/// On XP/Vista/7 (where `AppsUseLightTheme` does not exist), defaults to `Light`.
pub(crate) fn system_appearance() -> WindowAppearance {
    match read_registry_dword(
        HKEY_CURRENT_USER,
        w!("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize"),
        w!("AppsUseLightTheme"),
    ) {
        Some(0) => WindowAppearance::Dark,
        _ => WindowAppearance::Light,
    }
}

pub(crate) fn should_auto_hide_scrollbars() -> bool {
    matches!(
        read_registry_dword(
            HKEY_CURRENT_USER,
            w!("Control Panel\\Accessibility"),
            w!("DynamicScrollbars"),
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
