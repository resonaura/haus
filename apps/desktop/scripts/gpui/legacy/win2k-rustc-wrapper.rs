/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Native Windows `RUSTC` wrapper avoiding `cmd.exe`'s 8,191-character command-line
//! limit (e.g. `compiler_builtins` under `-Z build-std`) while forwarding
//! `--sysroot`, `fearless_simd` staging, and `filtra_kernels` SIMD disable flags.

use std::env;
use std::ffi::OsString;
use std::process::{Command, ExitCode};

fn get_arg_value(args: &[OsString], flag: &str) -> Option<String> {
    let prefix = format!("{flag}=");
    for i in 0..args.len() {
        let s = args[i].to_string_lossy();
        if s == flag && i + 1 < args.len() {
            return Some(args[i + 1].to_string_lossy().into_owned());
        }
        if let Some(rest) = s.strip_prefix(&prefix) {
            return Some(rest.to_owned());
        }
    }
    None
}

fn main() -> ExitCode {
    let raw_args: Vec<OsString> = env::args_os().skip(1).collect();
    let crate_name = get_arg_value(&raw_args, "--crate-name").unwrap_or_default();
    let target_arg = get_arg_value(&raw_args, "--target").unwrap_or_default();
    let is_legacy_i586 = target_arg.contains("i586-haus-windows-msvc")
        || target_arg.contains("i586-haus-win95-windows-msvc")
        || target_arg.contains("i586-haus-win95-windows-gnu");

    if is_legacy_i586 && crate_name == "fearless_simd" {
        if let Ok(script) = env::var("HAUS_WIN2K_RUSTC_MJS") {
            let status = Command::new("node")
                .arg(&script)
                .args(&raw_args)
                .status();
            return match status {
                Ok(s) => ExitCode::from(s.code().unwrap_or(1) as u8),
                Err(err) => {
                    eprintln!("win2k-rustc-wrapper failed to run node `{script}`: {err}");
                    ExitCode::FAILURE
                }
            };
        }
    }

    let override_sysroot = env::var_os("HAUS_LEGACY_SYSROOT")
        .or_else(|| env::var_os("HAUS_WIN2K_SYSROOT"));
    let has_sysroot = raw_args.iter().any(|a| a == "--sysroot");
    let is_version_probe = raw_args.iter().any(|a| a == "-vV");

    let mut forwarded = Vec::with_capacity(raw_args.len() + 10);
    if let Some(sysroot) = override_sysroot {
        if !sysroot.is_empty() && !has_sysroot && !is_version_probe {
            forwarded.push(OsString::from("--sysroot"));
            forwarded.push(sysroot);
        }
    }
    forwarded.extend(raw_args);

    if is_legacy_i586 && crate_name == "filtra_kernels" {
        for flag in [
            "disable_dispatch_avx512",
            "disable_dispatch_avx2",
            "disable_dispatch_sse4_2",
            "disable_dispatch_sse2",
        ] {
            forwarded.push(OsString::from("--cfg"));
            forwarded.push(OsString::from(flag));
        }
    }

    let real_rustc = env::var_os("HAUS_REAL_RUSTC").unwrap_or_else(|| OsString::from("rustc"));
    match Command::new(&real_rustc).args(&forwarded).status() {
        Ok(s) => ExitCode::from(s.code().unwrap_or(1) as u8),
        Err(err) => {
            eprintln!(
                "win2k-rustc-wrapper failed to invoke `{}`: {err}",
                real_rustc.to_string_lossy()
            );
            ExitCode::FAILURE
        }
    }
}
