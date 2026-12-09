/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Windows 2000 SP4 (`NT 5.0`) runtime compatibility probes and folder helpers.
//!
//! All post-Win2000 Win32 APIs (`HeapSetInformation`, `AttachConsole`,
//! `WTSRegisterSessionNotification`) are resolved strictly via `GetProcAddress`
//! so they never enter the static PE import table and gracefully no-op on stock
//! Windows 2000 SP4.

use std::path::PathBuf;

/// Applies optional process-level runtime tweaks (such as LFH via dynamic
/// `HeapSetInformation`) without introducing static XP+ imports.
pub fn init_win2k_process_compat() {
    #[cfg(target_os = "windows")]
    {
        let _ = try_enable_lfh();
    }
    #[cfg(all(target_os = "windows", feature = "target-win2k"))]
    {
        crate::win95_math::keep_alive();
    }
}

/// Dynamically probes `kernel32.dll!HeapSetInformation` and enables the
/// Low-Fragmentation Heap when available; silent no-op on Windows 2000 RTM/SP4.
#[cfg(target_os = "windows")]
pub fn try_enable_lfh() -> bool {
    use core::ffi::c_void;
    use windows::Win32::System::LibraryLoader::{GetModuleHandleW, GetProcAddress};
    use windows::core::{PCSTR, w};

    type GetProcessHeapFn = unsafe extern "system" fn() -> *mut c_void;
    type HeapSetInformationFn = unsafe extern "system" fn(*mut c_void, u32, *const c_void, usize) -> i32;

    const HEAP_COMPATIBILITY_INFORMATION: u32 = 0;
    let lfh: u32 = 2;

    unsafe {
        let Ok(kernel32) = GetModuleHandleW(w!("kernel32.dll")) else {
            return false;
        };
        let Some(get_heap_proc) = GetProcAddress(kernel32, PCSTR(c"GetProcessHeap".as_ptr().cast())) else {
            return false;
        };
        let Some(set_info_proc) =
            GetProcAddress(kernel32, PCSTR(c"HeapSetInformation".as_ptr().cast()))
        else {
            return false;
        };
        let get_heap: GetProcessHeapFn = std::mem::transmute(get_heap_proc);
        let set_info: HeapSetInformationFn = std::mem::transmute(set_info_proc);
        let heap = get_heap();
        if heap.is_null() {
            return false;
        }
        set_info(
            heap,
            HEAP_COMPATIBILITY_INFORMATION,
            (&lfh as *const u32).cast(),
            std::mem::size_of::<u32>(),
        ) != 0
    }
}

#[cfg(not(target_os = "windows"))]
pub fn try_enable_lfh() -> bool {
    false
}

/// Dynamically probes `kernel32.dll!AttachConsole(ATTACH_PARENT_PROCESS)`;
/// returns `false` without static import on Windows 2000 SP4.
#[cfg(target_os = "windows")]
pub fn try_attach_parent_console() -> bool {
    use windows::Win32::System::LibraryLoader::{GetModuleHandleW, GetProcAddress};
    use windows::core::{PCSTR, w};

    type AttachConsoleFn = unsafe extern "system" fn(u32) -> i32;
    const ATTACH_PARENT_PROCESS: u32 = u32::MAX;

    unsafe {
        let Ok(kernel32) = GetModuleHandleW(w!("kernel32.dll")) else {
            return false;
        };
        let Some(proc) = GetProcAddress(kernel32, PCSTR(c"AttachConsole".as_ptr().cast())) else {
            return false;
        };
        let attach: AttachConsoleFn = std::mem::transmute(proc);
        attach(ATTACH_PARENT_PROCESS) != 0
    }
}

#[cfg(not(target_os = "windows"))]
pub fn try_attach_parent_console() -> bool {
    false
}

/// Dynamically probes `wtsapi32.dll!WTSRegisterSessionNotification`;
/// returns `false` without static import on Windows 2000 SP4.
#[cfg(target_os = "windows")]
pub fn try_register_session_notification(hwnd: isize, flags: u32) -> bool {
    use core::ffi::c_void;
    use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};
    use windows::core::{PCSTR, w};

    type WtsRegisterFn = unsafe extern "system" fn(*mut c_void, u32) -> i32;

    unsafe {
        let Ok(wtsapi) = LoadLibraryW(w!("wtsapi32.dll")) else {
            return false;
        };
        let Some(proc) = GetProcAddress(
            wtsapi,
            PCSTR(c"WTSRegisterSessionNotification".as_ptr().cast()),
        ) else {
            return false;
        };
        let register: WtsRegisterFn = std::mem::transmute(proc);
        register(hwnd as *mut c_void, flags) != 0
    }
}

#[cfg(not(target_os = "windows"))]
pub fn try_register_session_notification(_hwnd: isize, _flags: u32) -> bool {
    false
}

/// Resolves the per-user local application data directory on Windows 2000 / XP+:
/// tries `SHGetFolderPathW(CSIDL_LOCAL_APPDATA)`, falls back to
/// `SHGetFolderPathW(CSIDL_APPDATA)`, then environment variables, then temp dir.
#[cfg(target_os = "windows")]
pub fn resolve_win32_local_appdata() -> PathBuf {
    use windows::Win32::UI::Shell::{
        CSIDL_APPDATA, CSIDL_LOCAL_APPDATA, SHGFP_TYPE_CURRENT, SHGetFolderPathW,
    };

    for csidl in [CSIDL_LOCAL_APPDATA, CSIDL_APPDATA] {
        let mut buf = [0u16; 260];
        let hr = unsafe {
            SHGetFolderPathW(None, csidl as i32, None, SHGFP_TYPE_CURRENT.0 as u32, &mut buf)
        };
        if hr.is_ok() {
            let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
            if end > 0 {
                return PathBuf::from(String::from_utf16_lossy(&buf[..end]));
            }
        }
    }

    if let Some(dir) = std::env::var_os("LOCALAPPDATA").filter(|v| !v.is_empty()) {
        return PathBuf::from(dir);
    }
    if let Some(dir) = std::env::var_os("APPDATA").filter(|v| !v.is_empty()) {
        return PathBuf::from(dir);
    }
    if let Some(profile) = std::env::var_os("USERPROFILE").filter(|v| !v.is_empty()) {
        return PathBuf::from(profile)
            .join("Local Settings")
            .join("Application Data");
    }
    std::env::temp_dir()
}

#[cfg(not(target_os = "windows"))]
pub fn resolve_win32_local_appdata() -> PathBuf {
    std::env::var_os("LOCALAPPDATA")
        .or_else(|| std::env::var_os("APPDATA"))
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
}
