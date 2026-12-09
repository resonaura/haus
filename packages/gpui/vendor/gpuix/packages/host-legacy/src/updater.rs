/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Ed25519-verified self-updater for `haus-desktop-xp.exe` over `rustls` +
//! `webpki-root-certs`, compatible with `cargo-packager-updater` JSON manifests
//! and Minisign/Ed25519 signatures.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use aws_lc_rs::signature::{self, UnparsedPublicKey};
use base64::Engine as _;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Deserialize)]
pub struct PlatformAsset {
    pub url: String,
    pub signature: String,
    #[serde(default)]
    pub format: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpdateManifest {
    pub version: String,
    #[serde(default)]
    pub notes: Option<String>,
    #[serde(default)]
    pub pub_date: Option<String>,
    pub platforms: HashMap<String, PlatformAsset>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SelectedUpdate {
    pub current_version: String,
    pub version: String,
    pub notes: Option<String>,
    pub pub_date: Option<String>,
    pub url: String,
    pub signature: String,
}

fn decode_b64_text_or_bytes(input: &str) -> Result<Vec<u8>, String> {
    let trimmed = input.trim();
    base64::engine::general_purpose::STANDARD
        .decode(trimmed.as_bytes())
        .map_err(|e| format!("Invalid base64 updater payload: {e}"))
}

fn second_non_comment_line(text: &str) -> Option<&str> {
    text.lines()
        .map(str::trim)
        .find(|line| !line.is_empty() && !line.starts_with("untrusted comment:") && !line.starts_with("trusted comment:"))
}

/// Decodes a `cargo-packager` / Minisign Ed25519 public key into its raw 32-byte key.
pub fn parse_minisign_pubkey(pubkey: &str) -> Result<[u8; 32], String> {
    let first_bytes = decode_b64_text_or_bytes(pubkey)?;
    if first_bytes.len() == 32 {
        let mut raw = [0u8; 32];
        raw.copy_from_slice(&first_bytes);
        return Ok(raw);
    }
    if first_bytes.len() == 42 && first_bytes.starts_with(b"Ed") {
        let mut raw = [0u8; 32];
        raw.copy_from_slice(&first_bytes[10..42]);
        return Ok(raw);
    }
    let text = std::str::from_utf8(&first_bytes)
        .map_err(|_| "Updater public key must be UTF-8 Minisign text or 32-byte raw key".to_string())?;
    let line = second_non_comment_line(text)
        .ok_or_else(|| "Updater public key missing key line".to_string())?;
    let key_bytes = decode_b64_text_or_bytes(line)?;
    if key_bytes.len() == 42 && key_bytes.starts_with(b"Ed") {
        let mut raw = [0u8; 32];
        raw.copy_from_slice(&key_bytes[10..42]);
        return Ok(raw);
    }
    if key_bytes.len() == 32 {
        let mut raw = [0u8; 32];
        raw.copy_from_slice(&key_bytes);
        return Ok(raw);
    }
    Err(format!("Unsupported updater public key length: {}", key_bytes.len()))
}

/// Decodes a `cargo-packager` / Minisign Ed25519 signature into its raw 64-byte signature.
pub fn parse_minisign_signature(sig: &str) -> Result<[u8; 64], String> {
    let first_bytes = decode_b64_text_or_bytes(sig)?;
    if first_bytes.len() == 64 {
        let mut raw = [0u8; 64];
        raw.copy_from_slice(&first_bytes);
        return Ok(raw);
    }
    if first_bytes.len() == 74 && first_bytes.starts_with(b"Ed") {
        let mut raw = [0u8; 64];
        raw.copy_from_slice(&first_bytes[10..74]);
        return Ok(raw);
    }
    let text = std::str::from_utf8(&first_bytes)
        .map_err(|_| "Updater signature must be UTF-8 Minisign text or 64-byte raw sig".to_string())?;
    let line = second_non_comment_line(text)
        .ok_or_else(|| "Updater signature missing signature line".to_string())?;
    let sig_bytes = decode_b64_text_or_bytes(line)?;
    if sig_bytes.len() == 74 && sig_bytes.starts_with(b"Ed") {
        let mut raw = [0u8; 64];
        raw.copy_from_slice(&sig_bytes[10..74]);
        return Ok(raw);
    }
    if sig_bytes.len() == 64 {
        let mut raw = [0u8; 64];
        raw.copy_from_slice(&sig_bytes);
        return Ok(raw);
    }
    Err(format!("Unsupported updater signature length: {}", sig_bytes.len()))
}

/// Verifies an update artifact payload strictly with Ed25519 (`aws-lc-rs`).
pub fn verify_ed25519_update(payload: &[u8], pubkey: &str, signature_b64: &str) -> Result<(), String> {
    let raw_key = parse_minisign_pubkey(pubkey)?;
    let raw_sig = parse_minisign_signature(signature_b64)?;
    let verifier = UnparsedPublicKey::new(&signature::ED25519, raw_key);
    verifier
        .verify(payload, &raw_sig)
        .map_err(|_| "Update artifact failed Ed25519 signature verification".to_string())
}

pub fn legacy_platform_target_key() -> &'static str {
    if cfg!(feature = "target-win95") {
        "windows-x86-win95"
    } else if cfg!(feature = "target-win2k") {
        "windows-x86-win2k"
    } else if cfg!(target_arch = "x86") {
        "windows-x86"
    } else if cfg!(target_arch = "x86_64") {
        "windows-x86_64"
    } else if cfg!(target_os = "macos") {
        "darwin-aarch64"
    } else {
        "linux-x86_64"
    }
}

/// Evaluates an update JSON manifest against `current_version` and target platform.
pub fn select_update_from_manifest(
    current_version: &str,
    manifest_json: &str,
    target_key: &str,
) -> Result<Option<SelectedUpdate>, String> {
    let current = semver::Version::parse(current_version.trim_start_matches('v'))
        .map_err(|e| format!("Invalid current version `{current_version}`: {e}"))?;
    let manifest: UpdateManifest = serde_json::from_str(manifest_json)
        .map_err(|e| format!("Invalid update manifest JSON: {e}"))?;
    let next = semver::Version::parse(manifest.version.trim_start_matches('v'))
        .map_err(|e| format!("Invalid manifest version `{}`: {e}", manifest.version))?;
    if next <= current {
        return Ok(None);
    }
    let asset = manifest
        .platforms
        .get(target_key)
        .or_else(|| manifest.platforms.get("windows-i686"))
        .ok_or_else(|| format!("No update asset published for target `{target_key}`"))?;
    let parsed_url = url::Url::parse(&asset.url)
        .map_err(|e| format!("Invalid update asset URL `{}`: {e}", asset.url))?;
    if parsed_url.scheme() != "https" {
        return Err("Refusing non-HTTPS update download URL".to_string());
    }
    if asset.signature.trim().is_empty() {
        return Err("Refusing unsigned update asset (missing signature)".to_string());
    }
    Ok(Some(SelectedUpdate {
        current_version: current.to_string(),
        version: next.to_string(),
        notes: manifest.notes,
        pub_date: manifest.pub_date,
        url: asset.url.clone(),
        signature: asset.signature.clone(),
    }))
}

/// Verifies `payload` with Ed25519 and atomically stages/replaces `target_exe`
/// while preserving `backup_dir/previous` for rollback.
pub fn stage_verified_update(
    payload: &[u8],
    pubkey: &str,
    signature_b64: &str,
    target_exe: &Path,
    backup_dir: &Path,
) -> Result<PathBuf, String> {
    verify_ed25519_update(payload, pubkey, signature_b64)?;
    std::fs::create_dir_all(backup_dir).map_err(|e| e.to_string())?;
    let staged = target_exe.with_extension("staged");
    std::fs::write(&staged, payload).map_err(|e| format!("Failed writing staged update: {e}"))?;

    let backup = backup_dir.join("previous");
    if target_exe.exists() {
        if backup.exists() {
            let _ = std::fs::remove_file(&backup);
        }
        std::fs::rename(target_exe, &backup)
            .map_err(|e| format!("Failed rotating previous executable: {e}"))?;
    }
    if let Err(err) = std::fs::rename(&staged, target_exe) {
        if backup.exists() {
            let _ = std::fs::rename(&backup, target_exe);
        }
        return Err(format!("Failed activating verified update: {err}"));
    }
    Ok(backup)
}

#[cfg(test)]
mod tests {
    use super::*;
    use aws_lc_rs::rand as lc_rand;
    use aws_lc_rs::signature::Ed25519KeyPair;
    use aws_lc_rs::signature::KeyPair as _;

    #[test]
    fn ed25519_update_verification_and_rollback_staging_work() {
        let mut seed = [0u8; 32];
        lc_rand::fill(&mut seed).unwrap();
        let kp = Ed25519KeyPair::from_seed_unchecked(&seed).unwrap();
        let pub_b64 = base64::engine::general_purpose::STANDARD.encode(kp.public_key().as_ref());

        let payload = b"HAUS-LEGACY-PE32-IMAGE-DATA";
        let sig = kp.sign(payload);
        let sig_b64 = base64::engine::general_purpose::STANDARD.encode(sig.as_ref());

        verify_ed25519_update(payload, &pub_b64, &sig_b64).expect("valid signature verifies");
        assert!(verify_ed25519_update(b"TAMPERED", &pub_b64, &sig_b64).is_err());

        let dir = std::env::temp_dir().join(format!("haus-upd-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let exe = dir.join("haus-desktop-xp.exe");
        std::fs::write(&exe, b"OLD-EXE").unwrap();

        let backup = stage_verified_update(payload, &pub_b64, &sig_b64, &exe, &dir.join("backup"))
            .expect("verified stage succeeds");
        assert_eq!(std::fs::read(&exe).unwrap(), payload);
        assert_eq!(std::fs::read(&backup).unwrap(), b"OLD-EXE");

        let manifest = serde_json::json!({
            "version": "1.2.0",
            "notes": "XP security release",
            "platforms": {
                "windows-x86": {
                    "url": "https://updates.haus.invalid/haus-1.2.0-x86.exe",
                    "signature": sig_b64
                }
            }
        })
        .to_string();
        let selected = select_update_from_manifest("1.1.0", &manifest, "windows-x86")
            .unwrap()
            .expect("newer version selected");
        assert_eq!(selected.version, "1.2.0");
        assert!(select_update_from_manifest("1.2.0", &manifest, "windows-x86")
            .unwrap()
            .is_none());

        let _ = std::fs::remove_dir_all(&dir);
    }
}

/// Registers `@gpuix/native` Ed25519 update verification bindings on `__hausGpuix`.
pub fn register_updater_bridge<'js>(
    ctx: &rquickjs::Ctx<'js>,
    obj: &rquickjs::Object<'js>,
) -> rquickjs::Result<()> {
    use rquickjs::{Function, TypedArray};
    obj.set(
        "selectUpdateFromManifest",
        Function::new(
            ctx.clone(),
            |current_version: String, manifest_json: String| -> rquickjs::Result<Option<String>> {
                let target = legacy_platform_target_key();
                let selected =
                    select_update_from_manifest(&current_version, &manifest_json, target).map_err(
                        |e| rquickjs::Error::new_from_js_message("updater", "selectUpdate", e),
                    )?;
                Ok(selected.and_then(|s| serde_json::to_string(&s).ok()))
            },
        )?,
    )?;
    obj.set(
        "verifyUpdateSignature",
        Function::new(
            ctx.clone(),
            |payload: TypedArray<'_, u8>, pubkey: String, sig: String| -> rquickjs::Result<bool> {
                let raw = unsafe { payload.as_bytes().map(|s| s.to_vec()).unwrap_or_default() };
                verify_ed25519_update(&raw, &pubkey, &sig).map_err(|e| {
                    rquickjs::Error::new_from_js_message("updater", "verifySignature", e)
                })?;
                Ok(true)
            },
        )?,
    )?;
    Ok(())
}
