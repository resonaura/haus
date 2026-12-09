/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Startup diagnostics, fatal error logging (`haus-legacy.log`), and native
//! Win32 `MessageBox` reporting so `/SUBSYSTEM:WINDOWS` executables never exit
//! silently on Windows 95/98/ME/2000/XP when initialization fails or panics.

use std::io::Write as _;
use std::path::PathBuf;

fn log_file_candidates() -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            out.push(dir.join("haus-legacy.log"));
        }
    }
    out.push(std::env::temp_dir().join("haus-legacy.log"));
    out
}

/// Appends a diagnostic message to `haus-legacy.log` (exe directory or `%TEMP%`).
pub fn write_diagnostic_log(category: &str, message: &str) {
    let pid = std::process::id();
    for path in log_file_candidates() {
        if let Ok(mut f) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&path)
        {
            let _ = writeln!(f, "[haus-legacy pid={pid} {category}] {message}");
            let _ = f.flush();
            break;
        }
    }
}

fn should_show_gui_dialog(args: &[String]) -> bool {
    if cfg!(feature = "console") {
        return false;
    }
    if std::env::var("HAUS_LEGACY_NO_DIALOG").as_deref() == Ok("1") {
        return false;
    }
    !args
        .iter()
        .any(|a| a == "--self-test" || a == "--check-native" || a == "--no-dialog")
}

#[cfg(all(target_os = "windows", feature = "target-win95"))]
fn show_error_dialog(title: &str, message: &str) {
    use std::ffi::CString;

    #[link(name = "user32")]
    unsafe extern "system" {
        fn MessageBoxA(hwnd: *mut core::ffi::c_void, text: *const i8, caption: *const i8, kind: u32) -> i32;
    }
    const MB_OK_ICONERROR: u32 = 0x0000_0010;
    let clean_msg: String = message.chars().take(1800).map(|c| if c == '\0' { ' ' } else { c }).collect();
    let clean_title: String = title.chars().map(|c| if c == '\0' { ' ' } else { c }).collect();
    if let (Ok(c_msg), Ok(c_title)) = (CString::new(clean_msg), CString::new(clean_title)) {
        unsafe {
            let _ = MessageBoxA(std::ptr::null_mut(), c_msg.as_ptr(), c_title.as_ptr(), MB_OK_ICONERROR);
        }
    }
}

#[cfg(all(target_os = "windows", not(feature = "target-win95")))]
fn show_error_dialog(title: &str, message: &str) {
    #[link(name = "user32")]
    unsafe extern "system" {
        fn MessageBoxW(hwnd: *mut core::ffi::c_void, text: *const u16, caption: *const u16, kind: u32) -> i32;
    }
    const MB_OK_ICONERROR: u32 = 0x0000_0010;
    let msg_w: Vec<u16> = message
        .chars()
        .take(1800)
        .map(|c| if c == '\0' { ' ' } else { c })
        .collect::<String>()
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    let title_w: Vec<u16> = title.encode_utf16().chain(std::iter::once(0)).collect();
    unsafe {
        let _ = MessageBoxW(std::ptr::null_mut(), msg_w.as_ptr(), title_w.as_ptr(), MB_OK_ICONERROR);
    }
}

#[cfg(not(target_os = "windows"))]
fn show_error_dialog(_title: &str, _message: &str) {}

/// Installs a panic hook that logs panics to `haus-legacy.log` and displays a
/// Win32 error box in GUI subsystem builds before aborting.
pub fn install_panic_hook() {
    let args: Vec<String> = std::env::args().collect();
    let show_dialog = should_show_gui_dialog(&args);
    let prev = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let location = info
            .location()
            .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
            .unwrap_or_else(|| "unknown".to_string());
        let payload = if let Some(s) = info.payload().downcast_ref::<&str>() {
            (*s).to_string()
        } else if let Some(s) = info.payload().downcast_ref::<String>() {
            s.clone()
        } else {
            "non-string panic payload".to_string()
        };
        let thread = std::thread::current();
        let tname = thread.name().unwrap_or("<unnamed>");
        let text = format!("Thread '{tname}' panicked at {location}:\n{payload}");
        write_diagnostic_log("PANIC", &text);
        prev(info);
        if show_dialog {
            show_error_dialog("Haus Desktop - Fatal Error", &text);
        }
    }));
}

/// Top-level binary entrypoint wrapper: installs panic diagnostics and surfaces
/// any startup error to `haus-legacy.log` + a native Win32 dialog in GUI mode.
pub fn run_entrypoint() -> ! {
    install_panic_hook();
    let args: Vec<String> = std::env::args().collect();
    match crate::cli::run_cli() {
        Ok(()) => std::process::exit(0),
        Err(err) => {
            let text = format!("{err:#}");
            let _ = writeln!(std::io::stderr(), "Error: {text}");
            write_diagnostic_log("ERROR", &text);
            if should_show_gui_dialog(&args) {
                show_error_dialog(
                    "Haus Desktop - Startup Error",
                    &format!("{text}\n\nDetails were also saved to haus-legacy.log."),
                );
            }
            std::process::exit(1);
        }
    }
}
