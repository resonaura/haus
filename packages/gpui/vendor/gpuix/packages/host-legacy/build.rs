/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

use std::env;
use std::path::{Path, PathBuf};

const YY_THUNKS_VERSION: &str = "v1.2.3";
const YY_THUNKS_SHA256: &str = "4dc68ec8784e0afed7284e4393aec672873608161c3a5ae52faf618875d95b81";

fn resolve_yy_thunks_obj(manifest_dir: &Path, arch_dir: &str, obj_name: &str) -> PathBuf {
    let mut candidates = Vec::new();

    if let Ok(explicit_dir) = env::var("HAUS_YY_THUNKS_DIR") {
        let base = PathBuf::from(explicit_dir);
        candidates.push(base.join("objs").join(arch_dir).join(obj_name));
        candidates.push(base.join(arch_dir).join(obj_name));
        candidates.push(base.join(obj_name));
    }

    candidates.push(
        manifest_dir
            .join("vendor")
            .join("yy-thunks")
            .join(arch_dir)
            .join(obj_name),
    );

    // Repo root `.cache/yy-thunks/extracted/objs/{x86,x64}/YY_Thunks_for_*.obj`
    if let Some(repo_root) = manifest_dir
        .ancestors()
        .nth(6)
    {
        candidates.push(
            repo_root
                .join(".cache")
                .join("yy-thunks")
                .join("extracted")
                .join("objs")
                .join(arch_dir)
                .join(obj_name),
        );
    }

    for candidate in &candidates {
        if candidate.is_file() {
            return candidate.clone();
        }
    }

    panic!(
        "Missing MIT-licensed YY-Thunks object `{obj_name}` (looked in: {candidates:?}).\n\
         Download YY-Thunks {YY_THUNKS_VERSION} (MIT, SHA-256 {YY_THUNKS_SHA256}) from:\n\
         https://github.com/Chuyu-Team/YY-Thunks/releases/download/{YY_THUNKS_VERSION}/YY-Thunks-Objs.zip\n\
         and extract into `.cache/yy-thunks/extracted/` or set HAUS_YY_THUNKS_DIR."
    );
}

fn stage_embedded_bundle(manifest_dir: &Path) {
    println!("cargo:rerun-if-env-changed=HAUS_LEGACY_BUNDLE_GZ");
    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR missing"));
    let dest = out_dir.join("haus-legacy-bundle.js.gz");

    let mut candidates = Vec::new();
    if let Ok(explicit) = env::var("HAUS_LEGACY_BUNDLE_GZ") {
        if !explicit.is_empty() {
            candidates.push(PathBuf::from(explicit));
        }
    }
    if let Some(repo_root) = manifest_dir.ancestors().nth(6) {
        candidates.push(
            repo_root
                .join("apps")
                .join("desktop")
                .join("out")
                .join("gpui-legacy")
                .join("haus-legacy-bundle.js.gz"),
        );
    }

    for candidate in &candidates {
        println!("cargo:rerun-if-changed={}", candidate.display());
        if candidate.is_file() {
            std::fs::copy(candidate, &dest).expect("Failed to copy embedded legacy JS bundle");
            return;
        }
    }

    std::fs::write(&dest, []).expect("Failed to write placeholder legacy JS bundle");
}

fn main() {
    println!("cargo:rerun-if-env-changed=HAUS_YY_THUNKS_DIR");
    println!("cargo:rerun-if-env-changed=HAUS_LEGACY_CONSOLE");
    println!("cargo:rerun-if-changed=resources/haus-legacy.rc");
    println!("cargo:rerun-if-changed=resources/haus-legacy.manifest.xml");

    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap());
    stage_embedded_bundle(&manifest_dir);

    let target_os = env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    if target_os != "windows" {
        return;
    }

    let target_arch = env::var("CARGO_CFG_TARGET_ARCH").unwrap_or_default();
    let target_env = env::var("CARGO_CFG_TARGET_ENV").unwrap_or_default();
    let win2k = env::var("CARGO_FEATURE_TARGET_WIN2K").is_ok();
    let console = env::var("CARGO_FEATURE_CONSOLE").is_ok()
        || env::var("HAUS_LEGACY_CONSOLE").as_deref() == Ok("1");

    let (arch_dir, obj_name, subsys_ver) = match (target_arch.as_str(), win2k) {
        ("x86", true) => ("x86", "YY_Thunks_for_Win2K.obj", "5.00"),
        ("x86", false) => ("x86", "YY_Thunks_for_WinXP.obj", "5.01"),
        ("x86_64", false) => ("x64", "YY_Thunks_for_WinXP.obj", "5.02"),
        other => panic!("Unsupported legacy Windows target configuration: {other:?}"),
    };

    let thunk_obj = resolve_yy_thunks_obj(&manifest_dir, arch_dir, obj_name);
    println!("cargo:rerun-if-changed={}", thunk_obj.display());

    let subsys_kind = if console { "CONSOLE" } else { "WINDOWS" };

    if target_env == "msvc" {
        println!("cargo:rustc-link-arg={}", thunk_obj.display());
        println!("cargo:rustc-link-arg=/SUBSYSTEM:{subsys_kind},{subsys_ver}");
        println!("cargo:rustc-link-arg=/OSVERSION:{subsys_ver}");
        println!("cargo:rustc-link-arg=/OPT:REF");
        println!("cargo:rustc-link-arg=/OPT:ICF");
        if target_arch == "x86" {
            println!("cargo:rustc-link-arg=/LARGEADDRESSAWARE");
        }
    } else if target_env == "gnu" {
        let gnu_subsys = if console { "console" } else { "windows" };
        println!("cargo:rustc-link-arg={}", thunk_obj.display());
        println!("cargo:rustc-link-arg=-Wl,--subsystem,{gnu_subsys}:{subsys_ver}");
        if target_arch == "x86" {
            println!("cargo:rustc-link-arg=-Wl,--large-address-aware");
        }
    }

    embed_resource::compile("resources/haus-legacy.rc", embed_resource::NONE)
        .manifest_required()
        .expect("Failed to embed haus-legacy.manifest.xml resource");
}
