/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Win32 Credential Manager (`CredReadW`/`CredWriteW`/`CredDeleteW`), dynamic
//! Win32 DPAPI (`CryptProtectData`/`CryptUnprotectData` for payloads exceeding
//! Windows XP's 512-byte `CRED_MAX_CREDENTIAL_BLOB_SIZE`), & memory fallback
//! backing `@napi-rs/keyring` in single-EXE legacy Windows builds.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use rquickjs::{Ctx, Function, Object, Result as JsResult};

#[derive(Default)]
pub struct KeyringStore {
    memory: Mutex<HashMap<(String, String), String>>,
    use_memory_only: bool,
}

impl KeyringStore {
    pub fn new(use_memory_only: bool) -> Self {
        Self {
            memory: Mutex::new(HashMap::new()),
            use_memory_only,
        }
    }

    pub fn get_password(&self, service: &str, account: &str) -> Result<Option<String>, String> {
        if self.use_memory_only {
            return Ok(self
                .memory
                .lock()
                .unwrap()
                .get(&(service.to_string(), account.to_string()))
                .cloned());
        }
        #[cfg(target_os = "windows")]
        {
            if let Some(found) = win32_cred_read(service, account)? {
                return Ok(Some(found));
            }
            win32_dpapi_read(service, account)
        }
        #[cfg(not(target_os = "windows"))]
        {
            Ok(self
                .memory
                .lock()
                .unwrap()
                .get(&(service.to_string(), account.to_string()))
                .cloned())
        }
    }

    pub fn set_password(&self, service: &str, account: &str, password: &str) -> Result<(), String> {
        if self.use_memory_only {
            self.memory
                .lock()
                .unwrap()
                .insert((service.to_string(), account.to_string()), password.to_string());
            return Ok(());
        }
        #[cfg(target_os = "windows")]
        {
            // XP CredWriteW enforces a strict 512-byte blob limit; prefer CredMan for small entries
            // and fall back automatically to user-scoped Win32 DPAPI (`CryptProtectData`) on larger blobs.
            if password.len() <= 512 && win32_cred_write(service, account, password).is_ok() {
                let _ = win32_dpapi_delete(service, account);
                return Ok(());
            }
            let _ = win32_cred_delete(service, account);
            win32_dpapi_write(service, account, password)
        }
        #[cfg(not(target_os = "windows"))]
        {
            self.memory
                .lock()
                .unwrap()
                .insert((service.to_string(), account.to_string()), password.to_string());
            Ok(())
        }
    }

    pub fn delete_credential(&self, service: &str, account: &str) -> Result<bool, String> {
        if self.use_memory_only {
            return Ok(self
                .memory
                .lock()
                .unwrap()
                .remove(&(service.to_string(), account.to_string()))
                .is_some());
        }
        #[cfg(target_os = "windows")]
        {
            let cred_deleted = win32_cred_delete(service, account)?;
            let dpapi_deleted = win32_dpapi_delete(service, account)?;
            Ok(cred_deleted || dpapi_deleted)
        }
        #[cfg(not(target_os = "windows"))]
        {
            Ok(self
                .memory
                .lock()
                .unwrap()
                .remove(&(service.to_string(), account.to_string()))
                .is_some())
        }
    }
}

#[cfg(target_os = "windows")]
fn cred_target_name(service: &str, account: &str) -> Vec<u16> {
    format!("{account}.{service}")
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect()
}

#[cfg(target_os = "windows")]
fn win32_cred_read(service: &str, account: &str) -> Result<Option<String>, String> {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::ERROR_NOT_FOUND;
    use windows::Win32::Security::Credentials::{
        CredFree, CredReadW, CREDENTIALW, CRED_TYPE_GENERIC,
    };

    let target = cred_target_name(service, account);
    let mut cred_ptr: *mut CREDENTIALW = std::ptr::null_mut();
    unsafe {
        match CredReadW(PCWSTR(target.as_ptr()), CRED_TYPE_GENERIC, Some(0), &mut cred_ptr) {
            Ok(()) => {
                let cred = &*cred_ptr;
                let slice = if cred.CredentialBlob.is_null() || cred.CredentialBlobSize == 0 {
                    &[]
                } else {
                    std::slice::from_raw_parts(
                        cred.CredentialBlob,
                        cred.CredentialBlobSize as usize,
                    )
                };
                let text = String::from_utf8(slice.to_vec())
                    .map_err(|e| format!("Invalid UTF-8 in Windows credential store: {e}"))?;
                CredFree(cred_ptr as *const _);
                Ok(Some(text))
            }
            Err(err) if err.code() == ERROR_NOT_FOUND.to_hresult() => Ok(None),
            Err(err) => Err(format!("CredReadW failed: {err}")),
        }
    }
}

#[cfg(target_os = "windows")]
fn win32_cred_write(service: &str, account: &str, password: &str) -> Result<(), String> {
    use windows::core::PWSTR;
    use windows::Win32::Security::Credentials::{
        CredWriteW, CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC,
    };

    let mut target = cred_target_name(service, account);
    let mut user: Vec<u16> = account.encode_utf16().chain(std::iter::once(0)).collect();
    let mut blob = password.as_bytes().to_vec();
    let cred = CREDENTIALW {
        Type: CRED_TYPE_GENERIC,
        TargetName: PWSTR(target.as_mut_ptr()),
        CredentialBlobSize: blob.len() as u32,
        CredentialBlob: blob.as_mut_ptr(),
        Persist: CRED_PERSIST_LOCAL_MACHINE,
        UserName: PWSTR(user.as_mut_ptr()),
        ..Default::default()
    };
    unsafe { CredWriteW(&cred, 0).map_err(|e| format!("CredWriteW failed: {e}")) }
}

#[cfg(target_os = "windows")]
fn win32_cred_delete(service: &str, account: &str) -> Result<bool, String> {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::ERROR_NOT_FOUND;
    use windows::Win32::Security::Credentials::{CredDeleteW, CRED_TYPE_GENERIC};

    let target = cred_target_name(service, account);
    unsafe {
        match CredDeleteW(PCWSTR(target.as_ptr()), CRED_TYPE_GENERIC, Some(0)) {
            Ok(()) => Ok(true),
            Err(err) if err.code() == ERROR_NOT_FOUND.to_hresult() => Ok(false),
            Err(err) => Err(format!("CredDeleteW failed: {err}")),
        }
    }
}

#[cfg(target_os = "windows")]
#[repr(C)]
struct CryptoapiBlob {
    cb_data: u32,
    pb_data: *mut u8,
}

#[cfg(target_os = "windows")]
fn dpapi_blob_path(service: &str, account: &str) -> std::path::PathBuf {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(service.as_bytes());
    hasher.update([0]);
    hasher.update(account.as_bytes());
    let hex = format!("{:x}", hasher.finalize());
    let base = std::env::var_os("LOCALAPPDATA")
        .map(std::path::PathBuf::from)
        .or_else(|| {
            std::env::var_os("USERPROFILE").map(|p| {
                std::path::PathBuf::from(p)
                    .join("Local Settings")
                    .join("Application Data")
            })
        })
        .unwrap_or_else(std::env::temp_dir);
    base.join("Haus GPUIX")
        .join("credentials")
        .join(format!("{hex}.dpapi"))
}

#[cfg(target_os = "windows")]
fn dpapi_protect(plaintext: &[u8]) -> Result<Vec<u8>, String> {
    use windows::Win32::Foundation::LocalFree;
    use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};
    use windows::core::{PCSTR, w};
    type CryptProtectDataFn = unsafe extern "system" fn(
        *const CryptoapiBlob,
        *const u16,
        *const CryptoapiBlob,
        *mut core::ffi::c_void,
        *mut core::ffi::c_void,
        u32,
        *mut CryptoapiBlob,
    ) -> i32;
    const CRYPTPROTECT_UI_FORBIDDEN: u32 = 0x1;

    unsafe {
        let lib = LoadLibraryW(w!("crypt32.dll"))
            .map_err(|e| format!("LoadLibraryW(crypt32.dll) failed: {e}"))?;
        let proc = GetProcAddress(lib, PCSTR(c"CryptProtectData".as_ptr().cast()))
            .ok_or_else(|| "CryptProtectData missing in crypt32.dll".to_string())?;
        let protect: CryptProtectDataFn = std::mem::transmute(proc);
        let input = CryptoapiBlob {
            cb_data: plaintext.len() as u32,
            pb_data: plaintext.as_ptr().cast_mut(),
        };
        let mut output = CryptoapiBlob {
            cb_data: 0,
            pb_data: std::ptr::null_mut(),
        };
        let ok = protect(
            &input,
            std::ptr::null(),
            std::ptr::null(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        );
        if ok == 0 || output.pb_data.is_null() {
            return Err("CryptProtectData failed".to_string());
        }
        let sealed = std::slice::from_raw_parts(output.pb_data, output.cb_data as usize).to_vec();
        let _ = LocalFree(Some(windows::Win32::Foundation::HLOCAL(output.pb_data.cast())));
        Ok(sealed)
    }
}

#[cfg(target_os = "windows")]
fn dpapi_unprotect(ciphertext: &[u8]) -> Result<Vec<u8>, String> {
    use windows::Win32::Foundation::LocalFree;
    use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};
    use windows::core::{PCSTR, w};
    type CryptUnprotectDataFn = unsafe extern "system" fn(
        *const CryptoapiBlob,
        *mut *mut u16,
        *const CryptoapiBlob,
        *mut core::ffi::c_void,
        *mut core::ffi::c_void,
        u32,
        *mut CryptoapiBlob,
    ) -> i32;
    const CRYPTPROTECT_UI_FORBIDDEN: u32 = 0x1;

    unsafe {
        let lib = LoadLibraryW(w!("crypt32.dll"))
            .map_err(|e| format!("LoadLibraryW(crypt32.dll) failed: {e}"))?;
        let proc = GetProcAddress(lib, PCSTR(c"CryptUnprotectData".as_ptr().cast()))
            .ok_or_else(|| "CryptUnprotectData missing in crypt32.dll".to_string())?;
        let unprotect: CryptUnprotectDataFn = std::mem::transmute(proc);
        let input = CryptoapiBlob {
            cb_data: ciphertext.len() as u32,
            pb_data: ciphertext.as_ptr().cast_mut(),
        };
        let mut output = CryptoapiBlob {
            cb_data: 0,
            pb_data: std::ptr::null_mut(),
        };
        let ok = unprotect(
            &input,
            std::ptr::null_mut(),
            std::ptr::null(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        );
        if ok == 0 || output.pb_data.is_null() {
            return Err("CryptUnprotectData failed".to_string());
        }
        let plain = std::slice::from_raw_parts(output.pb_data, output.cb_data as usize).to_vec();
        let _ = LocalFree(Some(windows::Win32::Foundation::HLOCAL(output.pb_data.cast())));
        Ok(plain)
    }
}

#[cfg(target_os = "windows")]
fn win32_dpapi_read(service: &str, account: &str) -> Result<Option<String>, String> {
    let path = dpapi_blob_path(service, account);
    if !path.is_file() {
        return Ok(None);
    }
    let sealed = std::fs::read(&path).map_err(|e| format!("DPAPI read failed: {e}"))?;
    let plain = dpapi_unprotect(&sealed)?;
    String::from_utf8(plain)
        .map(Some)
        .map_err(|e| format!("Invalid UTF-8 in DPAPI credential: {e}"))
}

#[cfg(target_os = "windows")]
fn win32_dpapi_write(service: &str, account: &str, password: &str) -> Result<(), String> {
    let path = dpapi_blob_path(service, account);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("DPAPI dir creation failed: {e}"))?;
    }
    let sealed = dpapi_protect(password.as_bytes())?;
    let tmp = path.with_extension("dpapi.tmp");
    std::fs::write(&tmp, &sealed).map_err(|e| format!("DPAPI write failed: {e}"))?;
    std::fs::rename(&tmp, &path).map_err(|e| format!("DPAPI rename failed: {e}"))?;
    Ok(())
}

#[cfg(target_os = "windows")]
fn win32_dpapi_delete(service: &str, account: &str) -> Result<bool, String> {
    let path = dpapi_blob_path(service, account);
    if !path.exists() {
        return Ok(false);
    }
    std::fs::remove_file(&path)
        .map(|()| true)
        .map_err(|e| format!("DPAPI delete failed: {e}"))
}

pub fn register_keyring_shim<'js>(
    ctx: &Ctx<'js>,
    globals: &Object<'js>,
    keyring: Arc<KeyringStore>,
) -> JsResult<()> {
    let kr_obj = Object::new(ctx.clone())?;
    let kr_get = keyring.clone();
    kr_obj.set(
        "getPassword",
        Function::new(ctx.clone(), move |service: String, account: String| -> JsResult<Option<String>> {
            kr_get
                .get_password(&service, &account)
                .map_err(|e| rquickjs::Error::new_from_js_message("keyring", "getPassword", e))
        })?,
    )?;
    let kr_set = keyring.clone();
    kr_obj.set(
        "setPassword",
        Function::new(
            ctx.clone(),
            move |service: String, account: String, password: String| -> JsResult<()> {
                kr_set
                    .set_password(&service, &account, &password)
                    .map_err(|e| rquickjs::Error::new_from_js_message("keyring", "setPassword", e))
            },
        )?,
    )?;
    let kr_del = keyring;
    kr_obj.set(
        "deleteCredential",
        Function::new(ctx.clone(), move |service: String, account: String| -> JsResult<bool> {
            kr_del
                .delete_credential(&service, &account)
                .map_err(|e| rquickjs::Error::new_from_js_message("keyring", "deleteCredential", e))
        })?,
    )?;
    globals.set("__hausKeyring", kr_obj)?;
    Ok(())
}
