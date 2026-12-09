/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Thin Win95 ANSI (`A`-API) / NT Unicode (`W`-API) dispatch helpers for `gpui_windows_legacy`.

use windows::Win32::Foundation::{ERROR_SUCCESS, HMODULE, HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::Registry::{
    HKEY, KEY_READ, REG_DWORD, REG_SZ, REG_VALUE_TYPE, RegCloseKey,
};
use windows::Win32::UI::WindowsAndMessaging::{
    MSG, PEEK_MESSAGE_REMOVE_TYPE, SYSTEM_PARAMETERS_INFO_ACTION, WINDOW_LONG_PTR_INDEX,
};
use windows::core::BOOL;

#[cfg(feature = "target-win95")]
use windows::Win32::System::LibraryLoader::GetModuleHandleA;
#[cfg(feature = "target-win95")]
use windows::Win32::System::Registry::{RegOpenKeyExA, RegQueryValueExA};
#[cfg(feature = "target-win95")]
use windows::Win32::UI::WindowsAndMessaging::{
    DefWindowProcA, DispatchMessageA, GetMessageA, PeekMessageA, PostMessageA, SendMessageA,
    SetWindowTextA, SystemParametersInfoA,
};
#[cfg(feature = "target-win95")]
use windows::core::PCSTR;

#[cfg(not(feature = "target-win95"))]
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
#[cfg(not(feature = "target-win95"))]
use windows::Win32::System::Registry::{RegOpenKeyExW, RegQueryValueExW};
#[cfg(not(feature = "target-win95"))]
use windows::Win32::UI::WindowsAndMessaging::{
    DefWindowProcW, DispatchMessageW, GetMessageW, PeekMessageW, PostMessageW, SendMessageW,
    SetWindowTextW, SystemParametersInfoW,
};
#[cfg(not(feature = "target-win95"))]
use windows::core::PCWSTR;

#[cfg(feature = "target-win95")]
#[link(name = "kernel32")]
unsafe extern "system" {
    fn WideCharToMultiByte(
        code_page: u32,
        flags: u32,
        wide_str: *const u16,
        wide_len: i32,
        mb_str: *mut u8,
        mb_len: i32,
        default_char: *const u8,
        used_default_char: *mut i32,
    ) -> i32;
    fn MultiByteToWideChar(
        code_page: u32,
        flags: u32,
        mb_str: *const u8,
        mb_len: i32,
        wide_str: *mut u16,
        wide_len: i32,
    ) -> i32;
}

#[allow(dead_code)]
pub(crate) fn to_wide_null(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// Converts UTF-8 to a NUL-terminated active-codepage (`CP_ACP`) string via Win95 RTM `WideCharToMultiByte`.
#[cfg(feature = "target-win95")]
pub(crate) fn utf8_to_acp_null(s: &str) -> Vec<u8> {
    if s.is_empty() {
        return vec![0u8];
    }
    let wide: Vec<u16> = s.encode_utf16().collect();
    let needed = unsafe {
        WideCharToMultiByte(
            0,
            0,
            wide.as_ptr(),
            wide.len() as i32,
            std::ptr::null_mut(),
            0,
            std::ptr::null(),
            std::ptr::null_mut(),
        )
    };
    if needed <= 0 {
        let mut fallback: Vec<u8> = s.bytes().map(|b| if b == 0 { b'?' } else { b }).collect();
        fallback.push(0);
        return fallback;
    }
    let mut out = vec![0u8; needed as usize + 1];
    let written = unsafe {
        WideCharToMultiByte(
            0,
            0,
            wide.as_ptr(),
            wide.len() as i32,
            out.as_mut_ptr(),
            needed,
            std::ptr::null(),
            std::ptr::null_mut(),
        )
    };
    let len = if written > 0 { written as usize } else { 0 };
    out.truncate(len);
    out.push(0);
    out
}

/// Converts active-codepage (`CP_ACP`) bytes (stopping at NUL) to UTF-8 via Win95 RTM `MultiByteToWideChar`.
#[cfg(feature = "target-win95")]
pub(crate) fn acp_to_utf8(bytes: &[u8]) -> String {
    let end = bytes.iter().position(|&b| b == 0).unwrap_or(bytes.len());
    let slice = &bytes[..end];
    if slice.is_empty() {
        return String::new();
    }
    let needed = unsafe {
        MultiByteToWideChar(0, 0, slice.as_ptr(), slice.len() as i32, std::ptr::null_mut(), 0)
    };
    if needed <= 0 {
        return String::from_utf8_lossy(slice).into_owned();
    }
    let mut wide = vec![0u16; needed as usize];
    let written = unsafe {
        MultiByteToWideChar(0, 0, slice.as_ptr(), slice.len() as i32, wide.as_mut_ptr(), needed)
    };
    if written <= 0 {
        String::from_utf8_lossy(slice).into_owned()
    } else {
        String::from_utf16_lossy(&wide[..written as usize])
    }
}

pub(crate) unsafe fn get_window_long(hwnd: HWND, nindex: WINDOW_LONG_PTR_INDEX) -> isize {
    #[cfg(feature = "target-win95")]
    unsafe {
        windows::Win32::UI::WindowsAndMessaging::GetWindowLongA(hwnd, nindex) as isize
    }
    #[cfg(all(not(feature = "target-win95"), target_pointer_width = "64"))]
    unsafe {
        windows::Win32::UI::WindowsAndMessaging::GetWindowLongPtrW(hwnd, nindex)
    }
    #[cfg(all(not(feature = "target-win95"), target_pointer_width = "32"))]
    unsafe {
        windows::Win32::UI::WindowsAndMessaging::GetWindowLongW(hwnd, nindex) as isize
    }
}

pub(crate) unsafe fn set_window_long(
    hwnd: HWND,
    nindex: WINDOW_LONG_PTR_INDEX,
    dwnewlong: isize,
) -> isize {
    #[cfg(feature = "target-win95")]
    unsafe {
        windows::Win32::UI::WindowsAndMessaging::SetWindowLongA(hwnd, nindex, dwnewlong as i32)
            as isize
    }
    #[cfg(all(not(feature = "target-win95"), target_pointer_width = "64"))]
    unsafe {
        windows::Win32::UI::WindowsAndMessaging::SetWindowLongPtrW(hwnd, nindex, dwnewlong)
    }
    #[cfg(all(not(feature = "target-win95"), target_pointer_width = "32"))]
    unsafe {
        windows::Win32::UI::WindowsAndMessaging::SetWindowLongW(hwnd, nindex, dwnewlong as i32)
            as isize
    }
}

#[inline]
pub(crate) unsafe fn def_window_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    #[cfg(feature = "target-win95")]
    unsafe { DefWindowProcA(hwnd, msg, wparam, lparam) }
    #[cfg(not(feature = "target-win95"))]
    unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
}

#[inline]
pub(crate) unsafe fn post_message(
    hwnd: Option<HWND>,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> windows::core::Result<()> {
    #[cfg(feature = "target-win95")]
    unsafe { PostMessageA(hwnd, msg, wparam, lparam) }
    #[cfg(not(feature = "target-win95"))]
    unsafe { PostMessageW(hwnd, msg, wparam, lparam) }
}

#[inline]
pub(crate) unsafe fn send_message(
    hwnd: HWND,
    msg: u32,
    wparam: Option<WPARAM>,
    lparam: Option<LPARAM>,
) -> LRESULT {
    #[cfg(feature = "target-win95")]
    unsafe {
        SendMessageA(hwnd, msg, wparam.unwrap_or_default(), lparam.unwrap_or_default())
    }
    #[cfg(not(feature = "target-win95"))]
    unsafe { SendMessageW(hwnd, msg, wparam, lparam) }
}

#[inline]
pub(crate) unsafe fn dispatch_message(msg: &MSG) -> LRESULT {
    #[cfg(feature = "target-win95")]
    unsafe { DispatchMessageA(msg) }
    #[cfg(not(feature = "target-win95"))]
    unsafe { DispatchMessageW(msg) }
}

#[inline]
pub(crate) unsafe fn get_message(msg: &mut MSG) -> BOOL {
    #[cfg(feature = "target-win95")]
    unsafe { GetMessageA(msg, None, 0, 0) }
    #[cfg(not(feature = "target-win95"))]
    unsafe { GetMessageW(msg, None, 0, 0) }
}

#[inline]
pub(crate) unsafe fn peek_message(msg: &mut MSG, flags: PEEK_MESSAGE_REMOVE_TYPE) -> BOOL {
    #[cfg(feature = "target-win95")]
    unsafe { PeekMessageA(msg, None, 0, 0, flags) }
    #[cfg(not(feature = "target-win95"))]
    unsafe { PeekMessageW(msg, None, 0, 0, flags) }
}

pub(crate) fn set_window_text(hwnd: HWND, title: &str) {
    #[cfg(feature = "target-win95")]
    {
        let ansi = utf8_to_acp_null(title);
        unsafe { let _ = SetWindowTextA(hwnd, PCSTR(ansi.as_ptr())); }
    }
    #[cfg(not(feature = "target-win95"))]
    {
        let wide = to_wide_null(title);
        unsafe { let _ = SetWindowTextW(hwnd, PCWSTR(wide.as_ptr())); }
    }
}

pub(crate) unsafe fn system_parameters_info(
    action: SYSTEM_PARAMETERS_INFO_ACTION,
    param: *mut core::ffi::c_void,
) -> windows::core::Result<()> {
    #[cfg(feature = "target-win95")]
    unsafe { SystemParametersInfoA(action, 0, Some(param), Default::default()) }
    #[cfg(not(feature = "target-win95"))]
    unsafe { SystemParametersInfoW(action, 0, Some(param), Default::default()) }
}

pub(crate) fn get_module_handle() -> HMODULE {
    #[cfg(feature = "target-win95")]
    unsafe { GetModuleHandleA(None).unwrap_or_default() }
    #[cfg(not(feature = "target-win95"))]
    unsafe { GetModuleHandleW(None).unwrap_or_default() }
}

pub(crate) fn read_registry_string(root: HKEY, subkey: &str, value_name: &str) -> Option<String> {
    let mut hkey = HKEY::default();
    let mut reg_type = REG_VALUE_TYPE::default();
    let mut byte_len: u32 = 0;

    #[cfg(feature = "target-win95")]
    {
        let subkey_a = utf8_to_acp_null(subkey);
        let value_a = utf8_to_acp_null(value_name);
        if unsafe { RegOpenKeyExA(root, PCSTR(subkey_a.as_ptr()), Some(0), KEY_READ, &mut hkey) }
            != ERROR_SUCCESS
        {
            return None;
        }
        let q = unsafe {
            RegQueryValueExA(hkey, PCSTR(value_a.as_ptr()), None, Some(&mut reg_type), None, Some(&mut byte_len))
        };
        if q != ERROR_SUCCESS || reg_type != REG_SZ || byte_len == 0 {
            unsafe { let _ = RegCloseKey(hkey); }
            return None;
        }
        let mut buf = vec![0u8; byte_len as usize + 1];
        let mut actual = byte_len;
        let s = unsafe {
            RegQueryValueExA(hkey, PCSTR(value_a.as_ptr()), None, Some(&mut reg_type), Some(buf.as_mut_ptr()), Some(&mut actual))
        };
        unsafe { let _ = RegCloseKey(hkey); }
        (s == ERROR_SUCCESS).then(|| acp_to_utf8(&buf[..(actual as usize).min(buf.len())]))
    }

    #[cfg(not(feature = "target-win95"))]
    {
        let subkey_w = to_wide_null(subkey);
        let value_w = to_wide_null(value_name);
        if unsafe { RegOpenKeyExW(root, PCWSTR(subkey_w.as_ptr()), Some(0), KEY_READ, &mut hkey) }
            != ERROR_SUCCESS
        {
            return None;
        }
        let q = unsafe {
            RegQueryValueExW(hkey, PCWSTR(value_w.as_ptr()), None, Some(&mut reg_type), None, Some(&mut byte_len))
        };
        if q != ERROR_SUCCESS || reg_type != REG_SZ || byte_len == 0 {
            unsafe { let _ = RegCloseKey(hkey); }
            return None;
        }
        let mut buf = vec![0u16; (byte_len as usize).div_ceil(2)];
        let mut actual = (buf.len() * 2) as u32;
        let s = unsafe {
            RegQueryValueExW(hkey, PCWSTR(value_w.as_ptr()), None, Some(&mut reg_type), Some(buf.as_mut_ptr().cast::<u8>()), Some(&mut actual))
        };
        unsafe { let _ = RegCloseKey(hkey); }
        if s != ERROR_SUCCESS {
            return None;
        }
        let slice = &buf[..((actual as usize) / 2).min(buf.len())];
        let trimmed = slice.iter().position(|&c| c == 0).unwrap_or(slice.len());
        Some(String::from_utf16_lossy(&slice[..trimmed]))
    }
}

pub(crate) fn read_registry_dword(root: HKEY, subkey: &str, value_name: &str) -> Option<u32> {
    let mut hkey = HKEY::default();
    let mut reg_type = REG_VALUE_TYPE::default();
    let mut value: u32 = 0;
    let mut byte_len = std::mem::size_of::<u32>() as u32;

    #[cfg(feature = "target-win95")]
    let status = {
        let subkey_a = utf8_to_acp_null(subkey);
        let value_a = utf8_to_acp_null(value_name);
        if unsafe { RegOpenKeyExA(root, PCSTR(subkey_a.as_ptr()), Some(0), KEY_READ, &mut hkey) }
            != ERROR_SUCCESS
        {
            return None;
        }
        unsafe {
            RegQueryValueExA(hkey, PCSTR(value_a.as_ptr()), None, Some(&mut reg_type), Some((&mut value as *mut u32).cast::<u8>()), Some(&mut byte_len))
        }
    };

    #[cfg(not(feature = "target-win95"))]
    let status = {
        let subkey_w = to_wide_null(subkey);
        let value_w = to_wide_null(value_name);
        if unsafe { RegOpenKeyExW(root, PCWSTR(subkey_w.as_ptr()), Some(0), KEY_READ, &mut hkey) }
            != ERROR_SUCCESS
        {
            return None;
        }
        unsafe {
            RegQueryValueExW(hkey, PCWSTR(value_w.as_ptr()), None, Some(&mut reg_type), Some((&mut value as *mut u32).cast::<u8>()), Some(&mut byte_len))
        }
    };

    unsafe { let _ = RegCloseKey(hkey); }
    (status == ERROR_SUCCESS && reg_type == REG_DWORD).then_some(value)
}
