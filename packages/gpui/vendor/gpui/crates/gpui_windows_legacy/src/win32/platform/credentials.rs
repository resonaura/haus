/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

#[cfg(not(feature = "target-win95"))]
use std::ffi::c_void;
use std::path::Path;
#[cfg(not(feature = "target-win95"))]
use std::path::PathBuf;
#[cfg(not(feature = "target-win95"))]
use std::sync::OnceLock;

use anyhow::{Result, anyhow};
#[cfg(not(feature = "target-win95"))]
use windows::Win32::Foundation::{GetLastError, HLOCAL, LocalFree};
#[cfg(not(feature = "target-win95"))]
use windows::Win32::System::LibraryLoader::{GetModuleHandleW, GetProcAddress, LoadLibraryW};
#[cfg(not(feature = "target-win95"))]
use windows::Win32::System::SystemInformation::GetSystemTimeAsFileTime;
#[cfg(not(feature = "target-win95"))]
use windows::Win32::UI::Shell::{
    CSIDL_APPDATA, CSIDL_LOCAL_APPDATA, SHGFP_TYPE_CURRENT, SHGetFolderPathW, ShellExecuteW,
};
#[cfg(feature = "target-win95")]
use windows::Win32::UI::Shell::ShellExecuteA;
use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
#[cfg(not(feature = "target-win95"))]
use windows::core::{HRESULT, PCSTR, PCWSTR, w};
#[cfg(feature = "target-win95")]
use windows::core::PCSTR;

#[cfg(not(feature = "target-win95"))]
use super::super::util::{credentials_target_name, to_wide_null};
#[cfg(feature = "target-win95")]
use super::super::util::utf8_to_acp_null;

#[cfg(feature = "target-win95")]
pub(super) fn write_credential(_url: &str, _username: &str, _password: &[u8]) -> Result<()> {
    Err(anyhow!(
        "OS credential vault (CredMan/DPAPI) unavailable on Windows 95; use Haus ChaCha20 store"
    ))
}

#[cfg(feature = "target-win95")]
pub(super) fn read_credential(_url: &str) -> Result<Option<(String, Vec<u8>)>> {
    Ok(None)
}

#[cfg(feature = "target-win95")]
pub(super) fn delete_credential(_url: &str) -> Result<()> {
    Ok(())
}

#[cfg(feature = "target-win95")]
pub(super) fn reveal_in_explorer(path: &Path) {
    let arg = format!("/select,\"{}\"", path.display());
    shell_open("explorer.exe", Some(&arg));
}

#[cfg(feature = "target-win95")]
pub(super) fn shell_open(target: &str, params: Option<&str>) {
    let target_a = utf8_to_acp_null(target);
    let params_a = params.map(utf8_to_acp_null);
    unsafe {
        let _ = ShellExecuteA(
            None,
            PCSTR(c"open".as_ptr().cast()),
            PCSTR(target_a.as_ptr()),
            params_a.as_ref().map_or(PCSTR::null(), |p| PCSTR(p.as_ptr())),
            PCSTR::null(),
            SW_SHOWNORMAL,
        );
    }
}

#[cfg(not(feature = "target-win95"))]
mod nt_impl {
use super::*;

const CRED_TYPE_GENERIC: u32 = 1;
const CRED_PERSIST_LOCAL_MACHINE: u32 = 2;
const CRED_MAX_CREDENTIAL_BLOB_SIZE: usize = 512;
const ERROR_NOT_FOUND_CODE: u32 = 1168;
const CRYPTPROTECT_UI_FORBIDDEN: u32 = 0x1;

#[repr(C)]
struct Win32CredentialW {
    flags: u32,
    cred_type: u32,
    target_name: *mut u16,
    comment: *mut u16,
    last_written_low: u32,
    last_written_high: u32,
    credential_blob_size: u32,
    credential_blob: *mut u8,
    persist: u32,
    attribute_count: u32,
    attributes: *mut c_void,
    target_alias: *mut u16,
    user_name: *mut u16,
}

#[repr(C)]
struct CryptoapiBlob {
    cb_data: u32,
    pb_data: *mut u8,
}

struct CredManApi {
    read: unsafe extern "system" fn(*const u16, u32, u32, *mut *mut Win32CredentialW) -> i32,
    write: unsafe extern "system" fn(*const Win32CredentialW, u32) -> i32,
    delete: unsafe extern "system" fn(*const u16, u32, u32) -> i32,
    free: unsafe extern "system" fn(*mut c_void),
}

struct DpapiApi {
    protect: unsafe extern "system" fn(
        *const CryptoapiBlob,
        *const u16,
        *const CryptoapiBlob,
        *mut c_void,
        *mut c_void,
        u32,
        *mut CryptoapiBlob,
    ) -> i32,
    unprotect: unsafe extern "system" fn(
        *const CryptoapiBlob,
        *mut *mut u16,
        *const CryptoapiBlob,
        *mut c_void,
        *mut c_void,
        u32,
        *mut CryptoapiBlob,
    ) -> i32,
}

struct ShellRevealApi {
    open_folder_and_select:
        unsafe extern "system" fn(*const c_void, u32, *const *const c_void, u32) -> HRESULT,
    il_create_from_path: unsafe extern "system" fn(*const u16) -> *mut c_void,
    il_free: unsafe extern "system" fn(*mut c_void),
}

/// Dynamically probes `advapi32.dll` for XP+ Credential Manager exports.
/// Returns `None` on Windows 2000 SP4 so callers fall back cleanly to DPAPI.
fn credman_api() -> Option<&'static CredManApi> {
    static API: OnceLock<Option<CredManApi>> = OnceLock::new();
    API.get_or_init(|| unsafe {
        let advapi = LoadLibraryW(w!("advapi32.dll")).ok()?;
        let read = GetProcAddress(advapi, PCSTR(c"CredReadW".as_ptr().cast()))?;
        let write = GetProcAddress(advapi, PCSTR(c"CredWriteW".as_ptr().cast()))?;
        let delete = GetProcAddress(advapi, PCSTR(c"CredDeleteW".as_ptr().cast()))?;
        let free = GetProcAddress(advapi, PCSTR(c"CredFree".as_ptr().cast()))?;
        Some(CredManApi {
            read: std::mem::transmute(read),
            write: std::mem::transmute(write),
            delete: std::mem::transmute(delete),
            free: std::mem::transmute(free),
        })
    })
    .as_ref()
}

fn dpapi_api() -> Option<&'static DpapiApi> {
    static API: OnceLock<Option<DpapiApi>> = OnceLock::new();
    API.get_or_init(|| unsafe {
        let crypt32 = LoadLibraryW(w!("crypt32.dll")).ok()?;
        let protect = GetProcAddress(crypt32, PCSTR(c"CryptProtectData".as_ptr().cast()))?;
        let unprotect = GetProcAddress(crypt32, PCSTR(c"CryptUnprotectData".as_ptr().cast()))?;
        Some(DpapiApi {
            protect: std::mem::transmute(protect),
            unprotect: std::mem::transmute(unprotect),
        })
    })
    .as_ref()
}

fn shell_reveal_api() -> Option<&'static ShellRevealApi> {
    static API: OnceLock<Option<ShellRevealApi>> = OnceLock::new();
    API.get_or_init(|| unsafe {
        let shell32 = GetModuleHandleW(w!("shell32.dll"))
            .or_else(|_| LoadLibraryW(w!("shell32.dll")))
            .ok()?;
        let open_folder_and_select =
            GetProcAddress(shell32, PCSTR(c"SHOpenFolderAndSelectItems".as_ptr().cast()))?;
        let il_create_from_path =
            GetProcAddress(shell32, PCSTR(c"ILCreateFromPathW".as_ptr().cast()))?;
        let il_free = GetProcAddress(shell32, PCSTR(c"ILFree".as_ptr().cast()))?;
        Some(ShellRevealApi {
            open_folder_and_select: std::mem::transmute(open_folder_and_select),
            il_create_from_path: std::mem::transmute(il_create_from_path),
            il_free: std::mem::transmute(il_free),
        })
    })
    .as_ref()
}

fn local_appdata_dir() -> PathBuf {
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
    std::env::var_os("LOCALAPPDATA")
        .or_else(|| std::env::var_os("APPDATA"))
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("USERPROFILE")
                .map(|p| PathBuf::from(p).join("Local Settings").join("Application Data"))
        })
        .unwrap_or_else(std::env::temp_dir)
}

fn dpapi_credential_path(url: &str) -> PathBuf {
    // 128-bit FNV-1a key digest avoids adding crypto crate deps to gpui_windows_legacy.
    let mut hash: u128 = 0x6c62_272e_07bb_0142_62b8_2175_6295_c58d;
    for byte in credentials_target_name(url).as_bytes() {
        hash ^= *byte as u128;
        hash = hash.wrapping_mul(0x0000_0000_0100_0000_0000_0000_0000_013b);
    }
    local_appdata_dir()
        .join("Haus GPUIX")
        .join("gpui-credentials")
        .join(format!("{hash:032x}.dpapi"))
}

fn dpapi_protect(plaintext: &[u8]) -> Result<Vec<u8>> {
    let api = dpapi_api().ok_or_else(|| anyhow!("crypt32.dll DPAPI unavailable"))?;
    let input = CryptoapiBlob {
        cb_data: plaintext.len() as u32,
        pb_data: plaintext.as_ptr().cast_mut(),
    };
    let mut output = CryptoapiBlob {
        cb_data: 0,
        pb_data: std::ptr::null_mut(),
    };
    unsafe {
        let ok = (api.protect)(
            &input,
            std::ptr::null(),
            std::ptr::null(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        );
        if ok == 0 || output.pb_data.is_null() {
            return Err(anyhow!("CryptProtectData failed (win32 error {})", GetLastError().0));
        }
        let sealed = std::slice::from_raw_parts(output.pb_data, output.cb_data as usize).to_vec();
        let _ = LocalFree(Some(HLOCAL(output.pb_data.cast())));
        Ok(sealed)
    }
}

fn dpapi_unprotect(ciphertext: &[u8]) -> Result<Vec<u8>> {
    let api = dpapi_api().ok_or_else(|| anyhow!("crypt32.dll DPAPI unavailable"))?;
    let input = CryptoapiBlob {
        cb_data: ciphertext.len() as u32,
        pb_data: ciphertext.as_ptr().cast_mut(),
    };
    let mut output = CryptoapiBlob {
        cb_data: 0,
        pb_data: std::ptr::null_mut(),
    };
    unsafe {
        let ok = (api.unprotect)(
            &input,
            std::ptr::null_mut(),
            std::ptr::null(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        );
        if ok == 0 || output.pb_data.is_null() {
            return Err(anyhow!(
                "CryptUnprotectData failed (win32 error {})",
                GetLastError().0
            ));
        }
        let plain = std::slice::from_raw_parts(output.pb_data, output.cb_data as usize).to_vec();
        let _ = LocalFree(Some(HLOCAL(output.pb_data.cast())));
        Ok(plain)
    }
}

fn write_dpapi_credential(url: &str, username: &str, password: &[u8]) -> Result<()> {
    let user_bytes = username.as_bytes();
    let mut payload = Vec::with_capacity(4 + user_bytes.len() + password.len());
    payload.extend_from_slice(&(user_bytes.len() as u32).to_le_bytes());
    payload.extend_from_slice(user_bytes);
    payload.extend_from_slice(password);

    let sealed = dpapi_protect(&payload)?;
    let path = dpapi_credential_path(url);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension("dpapi.tmp");
    std::fs::write(&tmp, &sealed)?;
    std::fs::rename(&tmp, &path)?;
    Ok(())
}

fn read_dpapi_credential(url: &str) -> Result<Option<(String, Vec<u8>)>> {
    let path = dpapi_credential_path(url);
    if !path.is_file() {
        return Ok(None);
    }
    let sealed = std::fs::read(&path)?;
    let plain = dpapi_unprotect(&sealed)?;
    if plain.len() < 4 {
        return Ok(None);
    }
    let user_len = u32::from_le_bytes([plain[0], plain[1], plain[2], plain[3]]) as usize;
    if 4 + user_len > plain.len() {
        return Ok(None);
    }
    let username = String::from_utf8(plain[4..4 + user_len].to_vec())?;
    let password = plain[4 + user_len..].to_vec();
    Ok(Some((username, password)))
}

fn delete_dpapi_credential(url: &str) -> Result<()> {
    let path = dpapi_credential_path(url);
    if path.exists() {
        std::fs::remove_file(&path)?;
    }
    Ok(())
}

pub(crate) fn write_credential(url: &str, username: &str, password: &[u8]) -> Result<()> {
    if password.len() <= CRED_MAX_CREDENTIAL_BLOB_SIZE {
        if let Some(api) = credman_api() {
            let mut user_w = to_wide_null(username);
            let mut target_w = to_wide_null(&credentials_target_name(url));
            let ft = unsafe { GetSystemTimeAsFileTime() };
            let cred = Win32CredentialW {
                flags: 0,
                cred_type: CRED_TYPE_GENERIC,
                target_name: target_w.as_mut_ptr(),
                comment: std::ptr::null_mut(),
                last_written_low: ft.dwLowDateTime,
                last_written_high: ft.dwHighDateTime,
                credential_blob_size: password.len() as u32,
                credential_blob: password.as_ptr().cast_mut(),
                persist: CRED_PERSIST_LOCAL_MACHINE,
                attribute_count: 0,
                attributes: std::ptr::null_mut(),
                target_alias: std::ptr::null_mut(),
                user_name: user_w.as_mut_ptr(),
            };
            if unsafe { (api.write)(&cred, 0) } != 0 {
                let _ = delete_dpapi_credential(url);
                return Ok(());
            }
        }
    }
    let _ = delete_credman_only(url);
    write_dpapi_credential(url, username, password)
}

pub(crate) fn read_credential(url: &str) -> Result<Option<(String, Vec<u8>)>> {
    if let Some(api) = credman_api() {
        let target_w = to_wide_null(&credentials_target_name(url));
        let mut ptr: *mut Win32CredentialW = std::ptr::null_mut();
        unsafe {
            if (api.read)(target_w.as_ptr(), CRED_TYPE_GENERIC, 0, &mut ptr) != 0 {
                if !ptr.is_null() {
                    let cred = &*ptr;
                    let username = if cred.user_name.is_null() {
                        String::new()
                    } else {
                        let mut len = 0usize;
                        while *cred.user_name.add(len) != 0 {
                            len += 1;
                        }
                        String::from_utf16_lossy(std::slice::from_raw_parts(cred.user_name, len))
                    };
                    let blob = if cred.credential_blob.is_null() || cred.credential_blob_size == 0 {
                        Vec::new()
                    } else {
                        std::slice::from_raw_parts(
                            cred.credential_blob,
                            cred.credential_blob_size as usize,
                        )
                        .to_vec()
                    };
                    (api.free)(ptr.cast());
                    return Ok(Some((username, blob)));
                }
            } else {
                let err = GetLastError().0;
                if err != ERROR_NOT_FOUND_CODE {
                    return Err(anyhow!("CredReadW failed (win32 error {err})"));
                }
            }
        }
    }
    read_dpapi_credential(url)
}

fn delete_credman_only(url: &str) -> Result<()> {
    if let Some(api) = credman_api() {
        let target_w = to_wide_null(&credentials_target_name(url));
        unsafe {
            if (api.delete)(target_w.as_ptr(), CRED_TYPE_GENERIC, 0) == 0 {
                let err = GetLastError().0;
                if err != ERROR_NOT_FOUND_CODE {
                    return Err(anyhow!("CredDeleteW failed (win32 error {err})"));
                }
            }
        }
    }
    Ok(())
}

pub(crate) fn delete_credential(url: &str) -> Result<()> {
    delete_credman_only(url)?;
    delete_dpapi_credential(url)
}

/// Reveals `path` in Windows Explorer: dynamically probes XP+ `SHOpenFolderAndSelectItems`
/// and falls back cleanly to `explorer.exe /select,"<path>"` on Windows 2000 SP4.
pub(crate) fn reveal_in_explorer(path: &Path) {
    if let Some(api) = shell_reveal_api() {
        let wide = to_wide_null(&path.to_string_lossy());
        unsafe {
            let pidl = (api.il_create_from_path)(wide.as_ptr());
            if !pidl.is_null() {
                let hr = (api.open_folder_and_select)(pidl, 0, std::ptr::null(), 0);
                (api.il_free)(pidl);
                if hr.is_ok() {
                    return;
                }
            }
        }
    }
    let arg = format!("/select,\"{}\"", path.display());
    shell_open("explorer.exe", Some(&arg));
}

pub(crate) fn shell_open(target: &str, params: Option<&str>) {
    let target_w = to_wide_null(target);
    let params_w = params.map(to_wide_null);
    unsafe {
        let _ = ShellExecuteW(
            None,
            w!("open"),
            PCWSTR(target_w.as_ptr()),
            params_w
                .as_ref()
                .map_or(PCWSTR::null(), |p| PCWSTR(p.as_ptr())),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        );
    }
}
}

#[cfg(not(feature = "target-win95"))]
pub(super) use nt_impl::{
    delete_credential, read_credential, reveal_in_explorer, shell_open, write_credential,
};
