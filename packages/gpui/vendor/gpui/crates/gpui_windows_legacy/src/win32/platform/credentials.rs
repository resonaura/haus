/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

use anyhow::{Result, anyhow};
use windows::Win32::Foundation::ERROR_NOT_FOUND;
use windows::Win32::Security::Credentials::{
    CRED_FLAGS, CRED_MAX_CREDENTIAL_BLOB_SIZE, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC,
    CREDENTIALW, CredDeleteW, CredFree, CredReadW, CredWriteW,
};
use windows::Win32::System::SystemInformation::GetSystemTimeAsFileTime;
use windows::Win32::UI::Shell::ShellExecuteW;
use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
use windows::core::{PCWSTR, PWSTR, w};

use super::super::util::{credentials_target_name, to_wide_null};

pub(super) fn write_credential(url: &str, username: &str, password: &[u8]) -> Result<()> {
    if password.len() > CRED_MAX_CREDENTIAL_BLOB_SIZE as usize {
        return Err(anyhow!(
            "Credential for {url} exceeds Windows Credential Manager limit ({} bytes)",
            CRED_MAX_CREDENTIAL_BLOB_SIZE
        ));
    }
    let mut user_w = to_wide_null(username);
    let mut target_w = to_wide_null(&credentials_target_name(url));
    let cred = CREDENTIALW {
        LastWritten: unsafe { GetSystemTimeAsFileTime() },
        Flags: CRED_FLAGS(0),
        Type: CRED_TYPE_GENERIC,
        TargetName: PWSTR(target_w.as_mut_ptr()),
        CredentialBlobSize: password.len() as u32,
        CredentialBlob: password.as_ptr().cast_mut(),
        Persist: CRED_PERSIST_LOCAL_MACHINE,
        UserName: PWSTR(user_w.as_mut_ptr()),
        ..Default::default()
    };
    unsafe { CredWriteW(&cred, 0) }.map_err(|err| anyhow!("CredWriteW failed: {err}"))?;
    Ok(())
}

pub(super) fn read_credential(url: &str) -> Result<Option<(String, Vec<u8>)>> {
    let target_w = to_wide_null(&credentials_target_name(url));
    let mut ptr: *mut CREDENTIALW = std::ptr::null_mut();
    let res = unsafe {
        CredReadW(
            PCWSTR(target_w.as_ptr()),
            CRED_TYPE_GENERIC,
            None,
            &mut ptr,
        )
    };
    if let Err(err) = res {
        if err.code() == ERROR_NOT_FOUND.to_hresult() {
            return Ok(None);
        }
        return Err(err.into());
    }
    if ptr.is_null() {
        return Ok(None);
    }
    let username = unsafe { (*ptr).UserName.to_string()? };
    let blob = unsafe {
        std::slice::from_raw_parts((*ptr).CredentialBlob, (*ptr).CredentialBlobSize as usize)
    }
    .to_vec();
    unsafe { CredFree(ptr.cast()) };
    Ok(Some((username, blob)))
}

pub(super) fn delete_credential(url: &str) -> Result<()> {
    let target_w = to_wide_null(&credentials_target_name(url));
    unsafe { CredDeleteW(PCWSTR(target_w.as_ptr()), CRED_TYPE_GENERIC, None)? };
    Ok(())
}

pub(super) fn shell_open(target: &str, params: Option<&str>) {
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
