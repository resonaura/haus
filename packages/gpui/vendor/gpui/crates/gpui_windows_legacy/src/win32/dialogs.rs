/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

use std::path::{Path, PathBuf};

use anyhow::Result;
use futures::channel::oneshot;
use gpui::{PathPromptOptions, PromptButton, PromptLevel};
use windows::Win32::Foundation::{HWND, MAX_PATH};
use windows::Win32::System::Com::CoTaskMemFree;
use windows::Win32::UI::Controls::Dialogs::{
    GetOpenFileNameW, GetSaveFileNameW, OFN_ALLOWMULTISELECT, OFN_EXPLORER, OFN_FILEMUSTEXIST,
    OFN_NOCHANGEDIR, OFN_OVERWRITEPROMPT, OFN_PATHMUSTEXIST, OPENFILENAMEW,
};
use windows::Win32::UI::Shell::{
    BIF_NEWDIALOGSTYLE, BIF_RETURNONLYFSDIRS, BROWSEINFOW, SHBrowseForFolderW,
    SHGetPathFromIDListW,
};
use windows::Win32::UI::WindowsAndMessaging::{
    IDCANCEL, IDNO, IDOK, IDYES, MB_ICONERROR, MB_ICONINFORMATION, MB_ICONWARNING, MB_OK,
    MB_OKCANCEL, MB_YESNO, MB_YESNOCANCEL, MessageBoxW,
};
use windows::core::{PCWSTR, PWSTR};

use super::util::to_wide_null;

/// Opens a classic NT 5.1-compatible file or folder picker (`GetOpenFileNameW` / `SHBrowseForFolderW`).
pub(crate) fn file_open_dialog(
    options: PathPromptOptions,
    owner: Option<HWND>,
) -> Result<Option<Vec<PathBuf>>> {
    if options.directories && !options.files {
        return browse_for_folder(owner, options.prompt.as_deref()).map(|p| p.map(|dir| vec![dir]));
    }

    let mut file_buf = vec![0u16; 65536];
    let title_w = options.prompt.as_deref().map(to_wide_null);
    let filter_w: Vec<u16> = "All Files (*.*)\0*.*\0\0".encode_utf16().collect();

    let mut flags = OFN_EXPLORER | OFN_PATHMUSTEXIST | OFN_FILEMUSTEXIST | OFN_NOCHANGEDIR;
    if options.multiple {
        flags |= OFN_ALLOWMULTISELECT;
    }

    let mut ofn = OPENFILENAMEW {
        lStructSize: std::mem::size_of::<OPENFILENAMEW>() as u32,
        hwndOwner: owner.unwrap_or_default(),
        lpstrFilter: PCWSTR(filter_w.as_ptr()),
        nFilterIndex: 1,
        lpstrFile: PWSTR(file_buf.as_mut_ptr()),
        nMaxFile: file_buf.len() as u32,
        lpstrTitle: title_w
            .as_ref()
            .map_or(PCWSTR::null(), |w| PCWSTR(w.as_ptr())),
        Flags: flags,
        ..Default::default()
    };

    let accepted = unsafe { GetOpenFileNameW(&mut ofn) }.as_bool();
    if !accepted {
        return Ok(None);
    }

    Ok(parse_open_filename_buffer(&file_buf, options.multiple))
}

/// Opens a classic NT 5.1-compatible save-file dialog (`GetSaveFileNameW`).
pub(crate) fn file_save_dialog(
    directory: &Path,
    suggested_name: Option<&str>,
    owner: Option<HWND>,
) -> Result<Option<PathBuf>> {
    file_save_dialog_with_options(directory, suggested_name, None, None, owner)
}

/// Public Win32 save-file dialog helper for legacy desktop callers without PowerShell.
pub fn native_save_file_dialog(
    directory: &Path,
    suggested_name: Option<&str>,
    title: Option<&str>,
    filters: Option<&str>,
) -> Result<Option<PathBuf>> {
    file_save_dialog_with_options(directory, suggested_name, title, filters, None)
}

fn build_win32_filter_utf16(filters: Option<&str>) -> Vec<u16> {
    let mut out = Vec::new();
    if let Some(raw) = filters {
        let mut parts = raw.split('|').filter(|s| !s.is_empty());
        while let (Some(label), Some(pattern)) = (parts.next(), parts.next()) {
            out.extend(label.encode_utf16());
            out.push(0);
            out.extend(pattern.encode_utf16());
            out.push(0);
        }
    }
    if out.is_empty() {
        out.extend("All Files (*.*)\0*.*\0".encode_utf16());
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
    let mut file_buf = vec![0u16; 32768];
    let max_units = file_buf.len() - 1;
    if let Some(name) = suggested_name {
        for (slot, unit) in file_buf.iter_mut().take(max_units).zip(name.encode_utf16()) {
            *slot = unit;
        }
    }

    let initial_dir_w = directory
        .to_str()
        .filter(|s| !s.is_empty())
        .map(to_wide_null);
    let title_w = title.filter(|s| !s.is_empty()).map(to_wide_null);
    let filter_w = build_win32_filter_utf16(filters);

    let mut ofn = OPENFILENAMEW {
        lStructSize: std::mem::size_of::<OPENFILENAMEW>() as u32,
        hwndOwner: owner.unwrap_or_default(),
        lpstrFilter: PCWSTR(filter_w.as_ptr()),
        nFilterIndex: 1,
        lpstrFile: PWSTR(file_buf.as_mut_ptr()),
        nMaxFile: file_buf.len() as u32,
        lpstrInitialDir: initial_dir_w
            .as_ref()
            .map_or(PCWSTR::null(), |w| PCWSTR(w.as_ptr())),
        lpstrTitle: title_w
            .as_ref()
            .map_or(PCWSTR::null(), |w| PCWSTR(w.as_ptr())),
        Flags: OFN_EXPLORER | OFN_OVERWRITEPROMPT | OFN_NOCHANGEDIR,
        ..Default::default()
    };

    if !unsafe { GetSaveFileNameW(&mut ofn) }.as_bool() {
        return Ok(None);
    }

    let end = file_buf.iter().position(|&c| c == 0).unwrap_or(file_buf.len());
    if end == 0 {
        return Ok(None);
    }
    Ok(Some(PathBuf::from(String::from_utf16_lossy(&file_buf[..end]))))
}

fn browse_for_folder(owner: Option<HWND>, prompt: Option<&str>) -> Result<Option<PathBuf>> {
    let mut display_name = vec![0u16; MAX_PATH as usize];
    let title_w = prompt.map(to_wide_null);

    let bi = BROWSEINFOW {
        hwndOwner: owner.unwrap_or_default(),
        pszDisplayName: PWSTR(display_name.as_mut_ptr()),
        lpszTitle: title_w
            .as_ref()
            .map_or(PCWSTR::null(), |w| PCWSTR(w.as_ptr())),
        ulFlags: BIF_RETURNONLYFSDIRS | BIF_NEWDIALOGSTYLE,
        ..Default::default()
    };

    let pidl = unsafe { SHBrowseForFolderW(&bi) };
    if pidl.is_null() {
        return Ok(None);
    }

    let mut path_buf = [0u16; MAX_PATH as usize];
    let ok = unsafe { SHGetPathFromIDListW(pidl, &mut path_buf) }.as_bool();
    unsafe { CoTaskMemFree(Some(pidl.cast())) };

    if !ok {
        return Ok(None);
    }
    let end = path_buf.iter().position(|&c| c == 0).unwrap_or(path_buf.len());
    if end == 0 {
        return Ok(None);
    }
    Ok(Some(PathBuf::from(String::from_utf16_lossy(&path_buf[..end]))))
}

fn parse_open_filename_buffer(buffer: &[u16], multiple: bool) -> Option<Vec<PathBuf>> {
    let first_end = buffer.iter().position(|&c| c == 0)?;
    if first_end == 0 {
        return None;
    }
    let first = String::from_utf16_lossy(&buffer[..first_end]);

    if !multiple {
        return Some(vec![PathBuf::from(first)]);
    }

    // With OFN_EXPLORER | OFN_ALLOWMULTISELECT:
    // - Multiple files: `dir\0file1\0file2\0\0`
    // - Single file:    `dir\file1\0\0`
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
        let name = String::from_utf16_lossy(&rest[..len]);
        paths.push(base_dir.join(name));
        rest = &rest[len + 1..];
    }
    if paths.is_empty() {
        None
    } else {
        Some(paths)
    }
}

/// Classic NT 5.1-compatible modal alert using `MessageBoxW` (avoiding Vista+ `TaskDialogIndirect`).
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

    let (buttons, map_result): (_, fn(windows::Win32::UI::WindowsAndMessaging::MESSAGEBOX_RESULT, usize) -> usize) =
        match answers.len() {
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
        PromptLevel::Warning => "Haus — Warning",
        PromptLevel::Critical => "Haus — Error",
    };

    let body_w = to_wide_null(&body);
    let caption_w = to_wide_null(caption);
    let result = unsafe {
        MessageBoxW(
            Some(owner),
            PCWSTR(body_w.as_ptr()),
            PCWSTR(caption_w.as_ptr()),
            icon | buttons,
        )
    };
    let index = map_result(result, answers.len());
    let _ = tx.send(index);
    Some(rx)
}
