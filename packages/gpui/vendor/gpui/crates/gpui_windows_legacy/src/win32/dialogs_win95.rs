/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Stock Windows 95 RTM (4.00.950) ANSI file/folder/message dialogs:
//! - Uses 76-byte `OPENFILENAMEA` V4 struct size (`comdlg32.dll` rejects 88-byte Win2K+ struct).
//! - Uses `SHBrowseForFolderA` + `SHGetPathFromIDListA` + `shell32.dll!SHGetMalloc` (zero `ole32.dll`).
//! - Uses `MessageBoxA`.

use std::ffi::c_void;
use std::path::{Path, PathBuf};

use anyhow::Result;
use futures::channel::oneshot;
use gpui::{PathPromptOptions, PromptButton, PromptLevel};
use windows::Win32::Foundation::{HWND, MAX_PATH};
use windows::Win32::UI::Controls::Dialogs::{
    GetOpenFileNameA, GetSaveFileNameA, OFN_ALLOWMULTISELECT, OFN_EXPLORER, OFN_FILEMUSTEXIST,
    OFN_NOCHANGEDIR, OFN_OVERWRITEPROMPT, OFN_PATHMUSTEXIST, OPENFILENAMEA,
};
use windows::Win32::UI::Shell::{
    BIF_RETURNONLYFSDIRS, BROWSEINFOA, SHBrowseForFolderA, SHGetPathFromIDListA,
};
use windows::Win32::UI::WindowsAndMessaging::{
    IDCANCEL, IDNO, IDOK, IDYES, MB_ICONERROR, MB_ICONINFORMATION, MB_ICONWARNING, MB_OK,
    MB_OKCANCEL, MB_YESNO, MB_YESNOCANCEL, MESSAGEBOX_RESULT, MessageBoxA,
};
use windows::core::{PCSTR, PSTR};

use super::util::{acp_to_utf8, utf8_to_acp_null};

#[link(name = "shell32")]
unsafe extern "system" {
    fn SHGetMalloc(pp_malloc: *mut *mut c_void) -> i32;
}

/// Win95/NT4 `OPENFILENAME_SIZE_VERSION_400A` (stops before Win2000's `pvReserved`).
const fn openfilename_v4_size() -> u32 {
    std::mem::offset_of!(OPENFILENAMEA, pvReserved) as u32
}

unsafe fn free_pidl_shell_malloc(pidl: *const c_void) {
    if pidl.is_null() {
        return;
    }
    let mut malloc: *mut c_void = std::ptr::null_mut();
    if unsafe { SHGetMalloc(&mut malloc) } == 0 && !malloc.is_null() {
        // IUnknown::Release = vtable[2], IMalloc::Free = vtable[5]
        let vtbl = unsafe { *(malloc as *const *const usize) };
        let free_fn: unsafe extern "system" fn(*mut c_void, *const c_void) =
            unsafe { std::mem::transmute(*vtbl.add(5)) };
        let release_fn: unsafe extern "system" fn(*mut c_void) -> u32 =
            unsafe { std::mem::transmute(*vtbl.add(2)) };
        unsafe {
            free_fn(malloc, pidl);
            release_fn(malloc);
        }
    }
}

pub(crate) fn file_open_dialog(
    options: PathPromptOptions,
    owner: Option<HWND>,
) -> Result<Option<Vec<PathBuf>>> {
    if options.directories && !options.files {
        return browse_for_folder(owner, options.prompt.as_deref()).map(|p| p.map(|dir| vec![dir]));
    }

    let mut file_buf = vec![0u8; 32768];
    let title_a = options.prompt.as_deref().map(utf8_to_acp_null);
    let filter_a = b"All Files (*.*)\0*.*\0\0";

    let mut flags = OFN_EXPLORER | OFN_PATHMUSTEXIST | OFN_FILEMUSTEXIST | OFN_NOCHANGEDIR;
    if options.multiple {
        flags |= OFN_ALLOWMULTISELECT;
    }

    let mut ofn = OPENFILENAMEA {
        lStructSize: openfilename_v4_size(),
        hwndOwner: owner.unwrap_or_default(),
        lpstrFilter: PCSTR(filter_a.as_ptr()),
        nFilterIndex: 1,
        lpstrFile: PSTR(file_buf.as_mut_ptr()),
        nMaxFile: file_buf.len() as u32,
        lpstrTitle: title_a
            .as_ref()
            .map_or(PCSTR::null(), |a| PCSTR(a.as_ptr())),
        Flags: flags,
        ..Default::default()
    };

    if !unsafe { GetOpenFileNameA(&mut ofn) }.as_bool() {
        return Ok(None);
    }
    Ok(parse_open_filename_buffer_a(&file_buf, options.multiple))
}

pub(crate) fn file_save_dialog(
    directory: &Path,
    suggested_name: Option<&str>,
    owner: Option<HWND>,
) -> Result<Option<PathBuf>> {
    file_save_dialog_with_options(directory, suggested_name, None, None, owner)
}

pub fn native_save_file_dialog(
    directory: &Path,
    suggested_name: Option<&str>,
    title: Option<&str>,
    filters: Option<&str>,
) -> Result<Option<PathBuf>> {
    file_save_dialog_with_options(directory, suggested_name, title, filters, None)
}

fn build_win32_filter_ansi(filters: Option<&str>) -> Vec<u8> {
    let mut out = Vec::new();
    if let Some(raw) = filters {
        let mut parts = raw.split('|').filter(|s| !s.is_empty());
        while let (Some(label), Some(pattern)) = (parts.next(), parts.next()) {
            out.extend_from_slice(&utf8_to_acp_null(label));
            out.extend_from_slice(&utf8_to_acp_null(pattern));
        }
    }
    if out.is_empty() {
        out.extend_from_slice(b"All Files (*.*)\0*.*\0");
    }
    out.push(0);
    out
}

fn file_save_dialog_with_options(
    directory: &Path,
    suggested_name: Option<&str>,
    title: Option<&str>,
    filters: Option<&str>,
    owner: Option<HWND>,
) -> Result<Option<PathBuf>> {
    let mut file_buf = vec![0u8; 16384];
    if let Some(name) = suggested_name {
        let ansi = utf8_to_acp_null(name);
        let copy_len = ansi.len().min(file_buf.len() - 1);
        file_buf[..copy_len].copy_from_slice(&ansi[..copy_len]);
    }

    let initial_dir_a = directory
        .to_str()
        .filter(|s| !s.is_empty())
        .map(utf8_to_acp_null);
    let title_a = title.filter(|s| !s.is_empty()).map(utf8_to_acp_null);
    let filter_a = build_win32_filter_ansi(filters);

    let mut ofn = OPENFILENAMEA {
        lStructSize: openfilename_v4_size(),
        hwndOwner: owner.unwrap_or_default(),
        lpstrFilter: PCSTR(filter_a.as_ptr()),
        nFilterIndex: 1,
        lpstrFile: PSTR(file_buf.as_mut_ptr()),
        nMaxFile: file_buf.len() as u32,
        lpstrInitialDir: initial_dir_a
            .as_ref()
            .map_or(PCSTR::null(), |a| PCSTR(a.as_ptr())),
        lpstrTitle: title_a
            .as_ref()
            .map_or(PCSTR::null(), |a| PCSTR(a.as_ptr())),
        Flags: OFN_EXPLORER | OFN_OVERWRITEPROMPT | OFN_NOCHANGEDIR,
        ..Default::default()
    };

    if !unsafe { GetSaveFileNameA(&mut ofn) }.as_bool() {
        return Ok(None);
    }

    let path_str = acp_to_utf8(&file_buf);
    if path_str.is_empty() {
        return Ok(None);
    }
    Ok(Some(PathBuf::from(path_str)))
}

fn browse_for_folder(owner: Option<HWND>, prompt: Option<&str>) -> Result<Option<PathBuf>> {
    let mut display_name = vec![0u8; MAX_PATH as usize];
    let title_a = prompt.map(utf8_to_acp_null);

    let bi = BROWSEINFOA {
        hwndOwner: owner.unwrap_or_default(),
        pszDisplayName: PSTR(display_name.as_mut_ptr()),
        lpszTitle: title_a
            .as_ref()
            .map_or(PCSTR::null(), |a| PCSTR(a.as_ptr())),
        ulFlags: BIF_RETURNONLYFSDIRS,
        ..Default::default()
    };

    let pidl = unsafe { SHBrowseForFolderA(&bi) };
    if pidl.is_null() {
        return Ok(None);
    }

    let mut path_buf = [0u8; MAX_PATH as usize];
    let ok = unsafe { SHGetPathFromIDListA(pidl, &mut path_buf) }.as_bool();
    unsafe { free_pidl_shell_malloc(pidl.cast()) };

    if !ok {
        return Ok(None);
    }
    let path_str = acp_to_utf8(&path_buf);
    if path_str.is_empty() {
        return Ok(None);
    }
    Ok(Some(PathBuf::from(path_str)))
}

fn parse_open_filename_buffer_a(buffer: &[u8], multiple: bool) -> Option<Vec<PathBuf>> {
    let first_end = buffer.iter().position(|&c| c == 0)?;
    if first_end == 0 {
        return None;
    }
    let first = acp_to_utf8(&buffer[..first_end]);
    if !multiple {
        return Some(vec![PathBuf::from(first)]);
    }

    let mut rest = &buffer[first_end + 1..];
    if rest.first().copied() == Some(0) || rest.is_empty() {
        return Some(vec![PathBuf::from(first)]);
    }

    let base_dir = PathBuf::from(first);
    let mut paths = Vec::new();
    while let Some(len) = rest.iter().position(|&c| c == 0) {
        if len == 0 {
            break;
        }
        paths.push(base_dir.join(acp_to_utf8(&rest[..len])));
        rest = &rest[len + 1..];
    }
    (!paths.is_empty()).then_some(paths)
}

pub(crate) fn prompt_message_box(
    owner: HWND,
    level: PromptLevel,
    msg: &str,
    detail: Option<&str>,
    answers: &[PromptButton],
) -> Option<oneshot::Receiver<usize>> {
    let (tx, rx) = oneshot::channel();
    let icon = match level {
        PromptLevel::Info => MB_ICONINFORMATION,
        PromptLevel::Warning => MB_ICONWARNING,
        PromptLevel::Critical => MB_ICONERROR,
    };
    let (buttons, map_result): (_, fn(MESSAGEBOX_RESULT, usize) -> usize) = match answers.len() {
        0 | 1 => (MB_OK, |_, _| 0),
        2 => {
            if answers.iter().any(PromptButton::is_cancel) {
                (MB_OKCANCEL, |res, _| if res == IDOK { 0 } else { 1 })
            } else {
                (MB_YESNO, |res, _| if res == IDYES { 0 } else { 1 })
            }
        }
        _ => (MB_YESNOCANCEL, |res, count| match res {
            r if r == IDYES => 0,
            r if r == IDNO => 1,
            r if r == IDCANCEL => count.saturating_sub(1),
            _ => 0,
        }),
    };

    let body = match detail {
        Some(detail) if !detail.is_empty() => format!("{msg}\n\n{detail}"),
        _ => msg.to_string(),
    };
    let caption = match level {
        PromptLevel::Info => "Haus",
        PromptLevel::Warning => "Haus - Warning",
        PromptLevel::Critical => "Haus - Error",
    };

    let body_a = utf8_to_acp_null(&body);
    let caption_a = utf8_to_acp_null(caption);
    let result = unsafe {
        MessageBoxA(
            Some(owner),
            PCSTR(body_a.as_ptr()),
            PCSTR(caption_a.as_ptr()),
            icon | buttons,
        )
    };
    let _ = tx.send(map_result(result, answers.len()));
    Some(rx)
}
