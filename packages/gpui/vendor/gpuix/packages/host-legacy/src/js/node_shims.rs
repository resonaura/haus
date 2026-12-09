/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Rust-backed native primitives for `node:fs`, `node:os`, `node:zlib`, and
//! `node:child_process`, delegating crypto to `crypto_shim` and open FDs/locks
//! to `fs_locks`.

use std::io::{Read, Write};
use std::path::PathBuf;
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::UNIX_EPOCH;

use flate2::read::{DeflateDecoder, GzDecoder, ZlibDecoder};
use flate2::write::{DeflateEncoder, GzEncoder, ZlibEncoder};
use flate2::Compression;
use rquickjs::{Ctx, Function, Object, Result as JsResult, TypedArray};
use serde::Serialize;

use crate::net::ifaces::list_network_interfaces;

use super::crypto_shim::register_crypto_shim;
use super::fs_locks::FdTable;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StatJson {
    size: u64,
    is_file: bool,
    is_directory: bool,
    is_symbolic_link: bool,
    mtime_ms: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ExecResultJson {
    status: i32,
    stdout: String,
    stderr: String,
    error: Option<String>,
}

fn os_release_string() -> String {
    #[cfg(all(target_os = "windows", feature = "target-win95"))]
    {
        #[repr(C)]
        struct OsVersionInfoA {
            dw_os_version_info_size: u32,
            dw_major_version: u32,
            dw_minor_version: u32,
            dw_build_number: u32,
            dw_platform_id: u32,
            sz_csd_version: [u8; 128],
        }
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn GetVersionExA(lpVersionInfo: *mut OsVersionInfoA) -> i32;
        }
        let mut info = OsVersionInfoA {
            dw_os_version_info_size: std::mem::size_of::<OsVersionInfoA>() as u32,
            dw_major_version: 0,
            dw_minor_version: 0,
            dw_build_number: 0,
            dw_platform_id: 0,
            sz_csd_version: [0; 128],
        };
        unsafe {
            if GetVersionExA(&mut info) != 0 {
                return format!(
                    "{}.{}.{}",
                    info.dw_major_version,
                    info.dw_minor_version,
                    info.dw_build_number & 0xFFFF
                );
            }
        }
        return "4.0.950".to_string();
    }
    #[cfg(all(target_os = "windows", not(feature = "target-win95")))]
    {
        use windows::Win32::System::SystemInformation::{GetVersionExW, OSVERSIONINFOW};
        let mut info = OSVERSIONINFOW {
            dwOSVersionInfoSize: std::mem::size_of::<OSVERSIONINFOW>() as u32,
            ..Default::default()
        };
        unsafe {
            if GetVersionExW(&mut info).is_ok() {
                return format!(
                    "{}.{}.{}",
                    info.dwMajorVersion, info.dwMinorVersion, info.dwBuildNumber
                );
            }
        }
        return "5.1.2600".to_string();
    }
    #[cfg(not(target_os = "windows"))]
    {
        "5.1.2600".to_string()
    }
}

fn user_home_dir() -> String {
    if let Ok(home) = std::env::var("USERPROFILE") {
        if !home.is_empty() {
            return home;
        }
    }
    if let Ok(home) = std::env::var("HOME") {
        if !home.is_empty() {
            return home;
        }
    }
    std::env::temp_dir().to_string_lossy().into_owned()
}

pub(super) fn resolve_host_path(raw: &str) -> PathBuf {
    #[cfg(not(target_os = "windows"))]
    {
        if raw.contains('\\') {
            return PathBuf::from(raw.replace('\\', "/"));
        }
    }
    PathBuf::from(raw)
}

fn copy_typed_bytes(arr: TypedArray<'_, u8>) -> Vec<u8> {
    unsafe { arr.as_bytes().map(|s| s.to_vec()).unwrap_or_default() }
}

fn zlib_transform(mode: &str, data: &[u8]) -> Result<Vec<u8>, String> {
    match mode {
        "gzip" => {
            let mut enc = GzEncoder::new(Vec::new(), Compression::default());
            enc.write_all(data).map_err(|e| e.to_string())?;
            enc.finish().map_err(|e| e.to_string())
        }
        "gunzip" => {
            let mut dec = GzDecoder::new(data);
            let mut out = Vec::new();
            dec.read_to_end(&mut out).map_err(|e| e.to_string())?;
            Ok(out)
        }
        "deflate" => {
            let mut enc = ZlibEncoder::new(Vec::new(), Compression::default());
            enc.write_all(data).map_err(|e| e.to_string())?;
            enc.finish().map_err(|e| e.to_string())
        }
        "inflate" => {
            let mut dec = ZlibDecoder::new(data);
            let mut out = Vec::new();
            dec.read_to_end(&mut out).map_err(|e| e.to_string())?;
            Ok(out)
        }
        "deflateRaw" => {
            let mut enc = DeflateEncoder::new(Vec::new(), Compression::default());
            enc.write_all(data).map_err(|e| e.to_string())?;
            enc.finish().map_err(|e| e.to_string())
        }
        "inflateRaw" => {
            let mut dec = DeflateDecoder::new(data);
            let mut out = Vec::new();
            dec.read_to_end(&mut out).map_err(|e| e.to_string())?;
            Ok(out)
        }
        other => Err(format!("Unsupported zlib mode: {other}")),
    }
}

fn register_fs_and_os<'js>(ctx: &Ctx<'js>, globals: &Object<'js>) -> JsResult<()> {
    let fd_table = Arc::new(Mutex::new(FdTable::default()));
    let fs_obj = Object::new(ctx.clone())?;
    fs_obj.set(
        "readFile",
        Function::new(ctx.clone(), |ctx: Ctx<'js>, path: String| -> JsResult<TypedArray<'js, u8>> {
            let p = resolve_host_path(&path);
            let bytes = std::fs::read(&p).map_err(|e| rquickjs::Error::new_from_js_message("fs", "readFile", e.to_string()))?;
            TypedArray::new_copy(ctx, bytes)
        })?,
    )?;
    fs_obj.set(
        "writeFile",
        Function::new(ctx.clone(), |path: String, data: TypedArray<'js, u8>| -> JsResult<()> {
            let p = resolve_host_path(&path);
            let bytes = copy_typed_bytes(data);
            if let Some(parent) = p.parent() {
                if !parent.as_os_str().is_empty() {
                    let _ = std::fs::create_dir_all(parent);
                }
            }
            std::fs::write(&p, bytes).map_err(|e| rquickjs::Error::new_from_js_message("fs", "writeFile", e.to_string()))
        })?,
    )?;
    fs_obj.set(
        "exists",
        Function::new(ctx.clone(), |path: String| resolve_host_path(&path).exists())?,
    )?;
    fs_obj.set(
        "mkdir",
        Function::new(ctx.clone(), |path: String, recursive: bool| -> JsResult<()> {
            let p = resolve_host_path(&path);
            let res = if recursive {
                std::fs::create_dir_all(&p)
            } else {
                std::fs::create_dir(&p)
            };
            res.map_err(|e| rquickjs::Error::new_from_js_message("fs", "mkdir", e.to_string()))
        })?,
    )?;
    fs_obj.set(
        "stat",
        Function::new(ctx.clone(), |path: String| -> JsResult<String> {
            let p = resolve_host_path(&path);
            let meta = std::fs::metadata(&p)
                .map_err(|e| rquickjs::Error::new_from_js_message("fs", "stat", e.to_string()))?;
            let mtime_ms = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_secs_f64() * 1000.0)
                .unwrap_or(0.0);
            let json = StatJson {
                size: meta.len(),
                is_file: meta.is_file(),
                is_directory: meta.is_dir(),
                is_symbolic_link: meta.file_type().is_symlink(),
                mtime_ms,
            };
            Ok(serde_json::to_string(&json).unwrap_or_else(|_| "{}".to_string()))
        })?,
    )?;
    fs_obj.set(
        "readdir",
        Function::new(ctx.clone(), |path: String| -> JsResult<String> {
            let mut names = Vec::new();
            let p = resolve_host_path(&path);
            let entries = std::fs::read_dir(&p)
                .map_err(|e| rquickjs::Error::new_from_js_message("fs", "readdir", e.to_string()))?;
            for entry in entries.flatten() {
                names.push(entry.file_name().to_string_lossy().into_owned());
            }
            Ok(serde_json::to_string(&names).unwrap_or_else(|_| "[]".to_string()))
        })?,
    )?;
    fs_obj.set(
        "unlink",
        Function::new(ctx.clone(), |path: String| -> JsResult<()> {
            let p = resolve_host_path(&path);
            std::fs::remove_file(&p)
                .map_err(|e| rquickjs::Error::new_from_js_message("fs", "unlink", e.to_string()))
        })?,
    )?;
    fs_obj.set(
        "rm",
        Function::new(ctx.clone(), |path: String, recursive: bool, force: bool| -> JsResult<()> {
            let p = resolve_host_path(&path);
            if !p.exists() {
                return if force {
                    Ok(())
                } else {
                    Err(rquickjs::Error::new_from_js_message("fs", "rm", "ENOENT"))
                };
            }
            let res = if p.is_dir() && recursive {
                std::fs::remove_dir_all(&p)
            } else if p.is_dir() {
                std::fs::remove_dir(&p)
            } else {
                std::fs::remove_file(&p)
            };
            res.map_err(|e| rquickjs::Error::new_from_js_message("fs", "rm", e.to_string()))
        })?,
    )?;
    fs_obj.set(
        "rename",
        Function::new(ctx.clone(), |from: String, to: String| -> JsResult<()> {
            let src = resolve_host_path(&from);
            let dst = resolve_host_path(&to);
            std::fs::rename(&src, &dst)
                .map_err(|e| rquickjs::Error::new_from_js_message("fs", "rename", e.to_string()))
        })?,
    )?;
    let fds = fd_table.clone();
    fs_obj.set(
        "open",
        Function::new(ctx.clone(), move |path: String, flags: String| -> JsResult<i32> {
            fds.lock()
                .unwrap()
                .open(&path, &flags)
                .map_err(|e| rquickjs::Error::new_from_js_message("fs", "open", e))
        })?,
    )?;
    let fds = fd_table.clone();
    fs_obj.set(
        "closeFd",
        Function::new(ctx.clone(), move |fd: i32| {
            fds.lock().unwrap().close(fd);
        })?,
    )?;
    let fds = fd_table.clone();
    fs_obj.set(
        "readFd",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, fd: i32| -> JsResult<TypedArray<'js, u8>> {
            let bytes = fds
                .lock()
                .unwrap()
                .read_all(fd)
                .map_err(|e| rquickjs::Error::new_from_js_message("fs", "readFd", e))?;
            TypedArray::new_copy(ctx, bytes)
        })?,
    )?;
    let fds = fd_table.clone();
    fs_obj.set(
        "writeFd",
        Function::new(
            ctx.clone(),
            move |fd: i32, data: TypedArray<'js, u8>| -> JsResult<()> {
                let bytes = copy_typed_bytes(data);
                fds.lock()
                    .unwrap()
                    .write_all(fd, &bytes)
                    .map_err(|e| rquickjs::Error::new_from_js_message("fs", "writeFd", e))
            },
        )?,
    )?;
    let fds = fd_table;
    fs_obj.set(
        "lockFd",
        Function::new(ctx.clone(), move |fd: i32| -> bool {
            fds.lock().unwrap().try_lock_exclusive(fd)
        })?,
    )?;
    globals.set("__hausFs", fs_obj)?;

    let os_obj = Object::new(ctx.clone())?;
    os_obj.set("homedir", Function::new(ctx.clone(), user_home_dir)?)?;
    os_obj.set(
        "tmpdir",
        Function::new(ctx.clone(), || {
            std::env::temp_dir().to_string_lossy().into_owned()
        })?,
    )?;
    os_obj.set("release", Function::new(ctx.clone(), os_release_string)?)?;
    os_obj.set(
        "hostname",
        Function::new(ctx.clone(), || {
            std::env::var("COMPUTERNAME")
                .or_else(|_| std::env::var("HOSTNAME"))
                .unwrap_or_else(|_| "haus-legacy".to_string())
        })?,
    )?;
    os_obj.set(
        "cpuCount",
        Function::new(ctx.clone(), || {
            std::thread::available_parallelism()
                .map(|n| n.get() as u32)
                .unwrap_or(1)
        })?,
    )?;
    os_obj.set(
        "cwd",
        Function::new(ctx.clone(), || {
            std::env::current_dir()
                .unwrap_or_else(|_| PathBuf::from("."))
                .to_string_lossy()
                .into_owned()
        })?,
    )?;
    os_obj.set(
        "execPath",
        Function::new(ctx.clone(), || {
            std::env::current_exe()
                .unwrap_or_else(|_| PathBuf::from("haus-desktop-xp.exe"))
                .to_string_lossy()
                .into_owned()
        })?,
    )?;
    os_obj.set(
        "networkInterfaces",
        Function::new(ctx.clone(), || -> String {
            serde_json::to_string(&list_network_interfaces()).unwrap_or_else(|_| "{}".to_string())
        })?,
    )?;
    globals.set("__hausOs", os_obj)?;
    Ok(())
}

pub fn register_node_shims<'js>(ctx: &Ctx<'js>, globals: &Object<'js>) -> JsResult<()> {
    register_fs_and_os(ctx, globals)?;
    register_crypto_shim(ctx, globals)?;

    let zlib_obj = Object::new(ctx.clone())?;
    zlib_obj.set(
        "transform",
        Function::new(
            ctx.clone(),
            |ctx: Ctx<'js>, mode: String, data: TypedArray<'js, u8>| -> JsResult<TypedArray<'js, u8>> {
                let bytes = copy_typed_bytes(data);
                let out = zlib_transform(&mode, &bytes)
                    .map_err(|e| rquickjs::Error::new_from_js_message("zlib", "transform", e))?;
                TypedArray::new_copy(ctx, out)
            },
        )?,
    )?;
    globals.set("__hausZlib", zlib_obj)?;

    let proc_obj = Object::new(ctx.clone())?;
    proc_obj.set(
        "execFileSync",
        Function::new(ctx.clone(), |file: String, args_json: String| -> String {
            let args: Vec<String> = serde_json::from_str(&args_json).unwrap_or_default();
            let mut cmd = Command::new(&file);
            cmd.args(&args);
            #[cfg(target_os = "windows")]
            {
                use std::os::windows::process::CommandExt;
                const CREATE_NO_WINDOW: u32 = 0x0800_0000;
                cmd.creation_flags(CREATE_NO_WINDOW);
            }
            let res = match cmd.output() {
                Ok(out) => ExecResultJson {
                    status: out.status.code().unwrap_or(-1),
                    stdout: String::from_utf8_lossy(&out.stdout).into_owned(),
                    stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
                    error: if out.status.success() {
                        None
                    } else {
                        Some(format!("Process exited with status {:?}", out.status.code()))
                    },
                },
                Err(err) => ExecResultJson {
                    status: -1,
                    stdout: String::new(),
                    stderr: String::new(),
                    error: Some(err.to_string()),
                },
            };
            serde_json::to_string(&res).unwrap_or_else(|_| r#"{"status":-1,"stdout":"","stderr":"","error":"serialize"}"#.into())
        })?,
    )?;
    globals.set("__hausProc", proc_obj)?;
    Ok(())
}
