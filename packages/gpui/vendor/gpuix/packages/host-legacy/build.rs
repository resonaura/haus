/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

mod imp;

use std::env;
use std::path::{Path, PathBuf};

use imp::{CDECL_CRT_THUNKS, WIN2K_THUNKS, WIN95_THUNKS, emit_imp_coff};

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

fn compile_c_object(
    compiler: &str,
    cflags_env: Option<&str>,
    source: &Path,
    output: &Path,
    extra_clang: &[&str],
    extra_cl: &[&str],
) {
    let is_clang = Path::new(compiler)
        .file_name()
        .and_then(|n| n.to_str())
        .map(|n| n.to_ascii_lowercase().contains("clang"))
        .unwrap_or(false);

    let mut cmd = std::process::Command::new(compiler);
    if is_clang {
        if let Some(cflags) = cflags_env {
            for flag in cflags.split_whitespace() {
                cmd.arg(flag);
            }
        } else {
            cmd.args([
                "--target=i586-pc-windows-msvc",
                "/clang:-march=pentium",
                "/clang:-mno-sse",
                "/clang:-mno-sse2",
            ]);
        }
        cmd.args(["/nologo", "/O1", "/GS-", "/c"]);
        cmd.args(extra_clang);
        cmd.arg(format!("/Fo{}", output.display()));
        cmd.arg("--");
        cmd.arg(source);
    } else {
        cmd.args(["/nologo", "/O1", "/arch:IA32", "/MT", "/GS-", "/c"]);
        cmd.args(extra_cl);
        cmd.arg(format!("/Fo{}", output.display()));
        cmd.arg(source);
    }
    let status = cmd
        .status()
        .unwrap_or_else(|e| panic!("Failed to invoke `{compiler}` for {}: {e}", source.display()));
    assert!(status.success(), "`{compiler}` failed compiling {}", source.display());
}

fn compile_win2k_thunks(manifest_dir: &Path) -> (Vec<PathBuf>, PathBuf) {
    let src = manifest_dir.join("src").join("win2k_thunks.c");
    let crt_src = manifest_dir.join("compat").join("win95_crt.c");
    let crt_aux_src = manifest_dir.join("compat").join("win2k_crt_aux.c");
    let synch_src = manifest_dir.join("compat").join("synch_shim.c");
    for p in [&src, &crt_src, &crt_aux_src, &synch_src] {
        println!("cargo:rerun-if-changed={}", p.display());
    }
    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR missing"));
    let obj = out_dir.join("haus_win2k_thunks.obj");
    let crt_obj = out_dir.join("haus_win2k_crt.obj");
    let crt_aux_obj = out_dir.join("haus_win2k_crt_aux.obj");
    let synch_obj = out_dir.join("haus_win2k_synch_shim.obj");
    let compiler = env::var("CC_i586_haus_windows_msvc")
        .or_else(|_| env::var("CC"))
        .unwrap_or_else(|_| "cl.exe".to_string());
    let cflags = env::var("CFLAGS_i586_haus_windows_msvc").ok();

    let crt_fl = &["/DHAUS_USE_MSVCRT", "/clang:-fno-builtin"];
    let cl_fl = &["/DHAUS_USE_MSVCRT", "/Oi-"];
    let msvcrt_fl = &["/DHAUS_USE_MSVCRT"];
    compile_c_object(&compiler, cflags.as_deref(), &src, &obj, &[], &[]);
    compile_c_object(&compiler, cflags.as_deref(), &crt_src, &crt_obj, crt_fl, cl_fl);
    compile_c_object(&compiler, cflags.as_deref(), &crt_aux_src, &crt_aux_obj, &[], &[]);
    compile_c_object(&compiler, cflags.as_deref(), &synch_src, &synch_obj, msvcrt_fl, msvcrt_fl);
    let imp_obj = emit_imp_coff(&out_dir, "haus_win2k_thunks_imp.obj", WIN2K_THUNKS, CDECL_CRT_THUNKS);
    let msvcrt_lib = build_def_lib(
        &manifest_dir.join("compat").join("msvcrt_win2k.def"),
        &out_dir.join("msvcrt_win2k.lib"),
    );
    (vec![obj, imp_obj, crt_obj, crt_aux_obj, synch_obj], msvcrt_lib)
}

fn build_def_lib(def_path: &Path, lib_path: &Path) -> PathBuf {
    println!("cargo:rerun-if-changed={}", def_path.display());
    let dlltool = env::var("HAUS_DLLTOOL")
        .ok()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "llvm-dlltool".to_string());
    let mut cmd = std::process::Command::new(&dlltool);
    if Path::new(&dlltool)
        .file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|n| {
            n.eq_ignore_ascii_case("lib.exe")
                || n.eq_ignore_ascii_case("llvm-lib")
                || n.eq_ignore_ascii_case("llvm-lib.exe")
        })
    {
        cmd.arg("/NOLOGO")
            .arg("/MACHINE:X86")
            .arg(format!("/DEF:{}", def_path.display()))
            .arg(format!("/OUT:{}", lib_path.display()));
    } else {
        cmd.args(["-m", "i386", "-d"]).arg(def_path).arg("-l").arg(lib_path);
    }
    let status = cmd
        .status()
        .unwrap_or_else(|e| panic!("Failed to run `{dlltool}` for {}: {e}", lib_path.display()));
    assert!(status.success(), "`{dlltool}` failed generating {}", lib_path.display());
    lib_path.to_path_buf()
}

fn compile_win95_compat(manifest_dir: &Path) -> (Vec<PathBuf>, PathBuf) {
    let compat = manifest_dir.join("compat");
    let files = ["win95_thunks.c", "win95_sync.c", "win95_wide.c", "win95_crt.c", "synch_shim.c"];
    for f in &files {
        println!("cargo:rerun-if-changed={}", compat.join(f).display());
    }
    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR missing"));
    let compiler = env::var("CC_i586_haus_win95_windows_msvc")
        .or_else(|_| env::var("CC"))
        .unwrap_or_else(|_| "cl.exe".to_string());
    let cflags = env::var("CFLAGS_i586_haus_win95_windows_msvc").ok();

    let thunks_obj = out_dir.join("haus_win95_thunks.obj");
    let sync_obj = out_dir.join("haus_win95_sync.obj");
    let wide_obj = out_dir.join("haus_win95_wide.obj");
    let crt_obj = out_dir.join("haus_win95_crt.obj");
    let synch_obj = out_dir.join("haus_win95_synch_shim.obj");
    compile_c_object(&compiler, cflags.as_deref(), &compat.join("win95_thunks.c"), &thunks_obj, &[], &[]);
    compile_c_object(&compiler, cflags.as_deref(), &compat.join("win95_sync.c"), &sync_obj, &[], &[]);
    compile_c_object(&compiler, cflags.as_deref(), &compat.join("win95_wide.c"), &wide_obj, &[], &[]);
    compile_c_object(&compiler, cflags.as_deref(), &compat.join("win95_crt.c"), &crt_obj, &["/clang:-fno-builtin"], &["/Oi-"]);
    compile_c_object(&compiler, cflags.as_deref(), &compat.join("synch_shim.c"), &synch_obj, &[], &[]);
    let imp_obj = emit_imp_coff(&out_dir, "haus_win95_thunks_imp.obj", WIN95_THUNKS, CDECL_CRT_THUNKS);
    let crtdll_lib = build_def_lib(&compat.join("crtdll.def"), &out_dir.join("crtdll.lib"));
    (vec![thunks_obj, sync_obj, wide_obj, crt_obj, synch_obj, imp_obj], crtdll_lib)
}

fn main() {
    println!("cargo:rerun-if-env-changed=HAUS_YY_THUNKS_DIR");
    println!("cargo:rerun-if-env-changed=HAUS_LEGACY_CONSOLE");
    println!("cargo:rerun-if-env-changed=HAUS_DLLTOOL");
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
    let win95 = env::var("CARGO_FEATURE_TARGET_WIN95").is_ok();
    let win2k = env::var("CARGO_FEATURE_TARGET_WIN2K").is_ok();
    let console = env::var("CARGO_FEATURE_CONSOLE").is_ok()
        || env::var("HAUS_LEGACY_CONSOLE").as_deref() == Ok("1");

    let subsys_kind = if console { "CONSOLE" } else { "WINDOWS" };

    if win95 {
        assert!(target_arch == "x86", "target-win95 requires x86 (i586)");
        if target_env == "msvc" {
            let (objs, crtdll_lib) = compile_win95_compat(&manifest_dir);
            for obj in objs {
                println!("cargo:rustc-link-arg={}", obj.display());
            }
            println!("cargo:rustc-link-arg={}", crtdll_lib.display());
            for lib in ["kernel32", "user32", "gdi32", "advapi32", "shell32", "comdlg32", "wsock32", "winmm"] {
                println!("cargo:rustc-link-lib={lib}");
            }
            println!("cargo:rustc-link-arg=/NODEFAULTLIB");
            println!("cargo:rustc-link-arg=/ENTRY:mainCRTStartup");
            println!("cargo:rustc-link-arg=/SUBSYSTEM:{subsys_kind},4.00");
            println!("cargo:rustc-link-arg=/OSVERSION:4.00");
            println!("cargo:rustc-link-arg=/STACK:4194304");
            println!("cargo:rustc-link-arg=/OPT:REF");
            println!("cargo:rustc-link-arg=/OPT:ICF");
        } else if target_env == "gnu" {
            let gnu_subsys = if console { "console" } else { "windows" };
            println!("cargo:rustc-link-arg=-Wl,--subsystem,{gnu_subsys}:4.00");
            println!("cargo:rustc-link-arg=-Wl,--stack,4194304");
            for lib in ["crtdll", "kernel32", "user32", "gdi32", "advapi32", "shell32", "comdlg32", "wsock32", "winmm"] {
                println!("cargo:rustc-link-lib={lib}");
            }
        }
        embed_resource::compile("resources/haus-legacy.rc", embed_resource::NONE)
            .manifest_required()
            .expect("Failed to embed haus-legacy.manifest.xml resource");
        return;
    }

    let (arch_dir, obj_name, subsys_ver) = match (target_arch.as_str(), win2k) {
        ("x86", true) => ("x86", "YY_Thunks_for_Win2K.obj", "5.00"),
        ("x86", false) => ("x86", "YY_Thunks_for_WinXP.obj", "5.01"),
        ("x86_64", false) => ("x64", "YY_Thunks_for_WinXP.obj", "5.02"),
        other => panic!("Unsupported legacy Windows target configuration: {other:?}"),
    };

    let thunk_obj = resolve_yy_thunks_obj(&manifest_dir, arch_dir, obj_name);
    println!("cargo:rerun-if-changed={}", thunk_obj.display());

    if target_env == "msvc" {
        if target_arch == "x86" && win2k {
            let (win2k_objs, msvcrt_lib) = compile_win2k_thunks(&manifest_dir);
            for obj in &win2k_objs {
                println!("cargo:rustc-link-arg={}", obj.display());
            }
            println!("cargo:rustc-link-arg={}", msvcrt_lib.display());
            println!("cargo:rustc-link-arg=/ALTERNATENAME:??_7type_info@@6B@=_haus_win2k_type_info_vftable");
            for crt_lib in [
                "libcmt.lib", "msvcrt.lib", "libvcruntime.lib", "vcruntime.lib",
                "libucrt.lib", "ucrt.lib", "oldnames.lib", "legacy_stdio_definitions.lib",
            ] {
                println!("cargo:rustc-link-arg=/NODEFAULTLIB:{crt_lib}");
            }
            println!("cargo:rustc-link-arg=/ENTRY:mainCRTStartup");
        }
        println!("cargo:rustc-link-arg={}", thunk_obj.display());
        println!("cargo:rustc-link-arg=/SUBSYSTEM:{subsys_kind},{subsys_ver}");
        println!("cargo:rustc-link-arg=/OSVERSION:{subsys_ver}");
        println!("cargo:rustc-link-arg=/STACK:4194304");
        println!("cargo:rustc-link-arg=/OPT:REF");
        println!("cargo:rustc-link-arg=/OPT:ICF");
        if target_arch == "x86" {
            println!("cargo:rustc-link-arg=/LARGEADDRESSAWARE");
        }
    } else if target_env == "gnu" {
        let gnu_subsys = if console { "console" } else { "windows" };
        println!("cargo:rustc-link-arg={}", thunk_obj.display());
        println!("cargo:rustc-link-arg=-Wl,--subsystem,{gnu_subsys}:{subsys_ver}");
        println!("cargo:rustc-link-arg=-Wl,--stack,4194304");
        if target_arch == "x86" {
            println!("cargo:rustc-link-arg=-Wl,--large-address-aware");
        }
    }

    embed_resource::compile("resources/haus-legacy.rc", embed_resource::NONE)
        .manifest_required()
        .expect("Failed to embed haus-legacy.manifest.xml resource");
}
